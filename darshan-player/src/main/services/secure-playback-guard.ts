import { EventEmitter } from 'events'
import { getConfigManager } from '../../common/config'
import { evaluateSecurePlaybackState, isSecureOfflinePlaybackEnabled, type SecurePlaybackEvaluation } from '../../common/offline-security-policy'
import type { AppConfig, PlayerSecurityLockStatus, SecurePlaybackRecoveryPhase } from '../../common/types'
import { getLogger } from '../../common/logger'

const logger = getLogger('secure-playback-guard')

export interface SecurePlaybackGuardOptions {
  now?: () => number
  configProvider?: () => AppConfig
}

export interface SecurePlaybackGuardStatus extends PlayerSecurityLockStatus {
  allowed: boolean
  purgeDueAt?: string
}

export class SecurePlaybackGuard extends EventEmitter {
  private readonly now: () => number
  private readonly configProvider: () => AppConfig
  private lastBackendSuccessAtMs?: number
  private authorityDeadline?: number
  private backendDeadline?: number
  private firstBackendFailureAtMs?: number
  private currentStatus: SecurePlaybackGuardStatus
  private timer?: NodeJS.Timeout
  private purgeRequested = false
  private recoveryRequested = false
  private recoveryPhase: SecurePlaybackRecoveryPhase = 'READY'

  constructor(options: SecurePlaybackGuardOptions = {}) {
    super()
    this.now = options.now || Date.now
    this.configProvider = options.configProvider || (() => getConfigManager().getConfig())
    this.currentStatus = this.evaluate()
  }

  seedBackendSuccess(timestampMs?: number | null): void {
    // Persisted pairing validation can seed legacy grace, never the backend
    // anchor of a protocol-required playback authority lease.
    if (this.authorityDeadline !== undefined) return
    const now = this.now()
    if (!Number.isFinite(timestampMs) || Number(timestampMs) <= 0 || Number(timestampMs) > now) {
      return
    }

    if (!this.lastBackendSuccessAtMs || Number(timestampMs) > this.lastBackendSuccessAtMs) {
      this.lastBackendSuccessAtMs = Number(timestampMs)
      const leaseMs = this.configProvider().security.playbackLeaseMs ?? 120000
      this.backendDeadline = performance.now() + Math.max(0, leaseMs - (now - Number(timestampMs)))
      this.refresh('seed-backend-success')
    }
  }

  markBackendSuccess(source: string): void {
    this.lastBackendSuccessAtMs = this.now()
    this.backendDeadline = performance.now() + (this.configProvider().security.playbackLeaseMs ?? 120000)
    this.firstBackendFailureAtMs = undefined
    this.purgeRequested = false
    this.recoveryRequested = false
    this.recoveryPhase = 'READY'
    logger.debug({ source }, 'Secure playback backend success observed')
    this.refresh(source)
  }

  markPlaybackAuthoritySuccess(source: string, remainingMs: number): void {
    const locked = this.isPlaybackLocked()
    this.authorityDeadline = performance.now() + remainingMs
    if (locked) { this.markBackendReachable(source); return }
    this.markBackendSuccess(source)
    const leaseMs = this.configProvider().security.playbackLeaseMs ?? 120000
    this.lastBackendSuccessAtMs = this.now() - Math.max(0, leaseMs - Math.min(remainingMs, leaseMs))
    this.refresh(source)
  }

  invalidatePlaybackAuthority(source = 'suspend'): void {
    // Monotonic clocks can pause during native suspend. No pre-suspend lease
    // may authorize resumed playback until fresh authority is accepted.
    if (this.authorityDeadline === undefined && this.backendDeadline === undefined) return
    if (this.authorityDeadline !== undefined) this.authorityDeadline = performance.now()
    if (this.backendDeadline !== undefined) this.backendDeadline = performance.now()
    this.refresh(source)
  }

  requireFreshPlaybackAuthority(source = 'restart'): void {
    this.authorityDeadline = performance.now()
    this.refresh(source)
  }

  markBackendReachable(source: string): void {
    if (!this.isPlaybackLocked()) {
      this.markBackendSuccess(source)
      return
    }

    if (this.recoveryRequested) {
      return
    }

    this.recoveryRequested = true
    this.recoveryPhase = 'REVALIDATING_IDENTITY'
    this.refresh(source)
    this.emit('recovery-requested', { ...this.currentStatus }, source)
  }

  setRecoveryPhase(phase: SecurePlaybackRecoveryPhase, source = 'recovery'): void {
    this.recoveryPhase = phase
    this.refresh(source)
  }

  markRecoveryFailed(source: string, error?: unknown): void {
    this.recoveryRequested = false
    this.recoveryPhase = 'LOCKED'
    this.markBackendFailure(source, error)
  }

  markBackendFailure(source: string, error?: unknown): void {
    if (!this.evaluateRaw().enabled) {
      return
    }

    if (!this.firstBackendFailureAtMs) {
      this.firstBackendFailureAtMs = this.now()
    }
    logger.warn({ source, error }, 'Secure playback backend failure observed')
    this.refresh(source)
  }

  reset(): void {
    this.authorityDeadline = undefined
    this.backendDeadline = undefined
    this.lastBackendSuccessAtMs = undefined
    this.firstBackendFailureAtMs = undefined
    this.purgeRequested = false
    this.recoveryRequested = false
    this.recoveryPhase = 'READY'
    this.clearTimer()
    this.refresh('reset')
  }

  getStatus(): SecurePlaybackGuardStatus {
    // Reads can be the first observer of a deadline (before the +1ms timer).
    // Publish through the same transition path so a read cannot consume a lock
    // silently and cancel the only callback that would stop the renderer.
    this.refresh('status-read')
    return { ...this.currentStatus }
  }

  isPlaybackLocked(): boolean {
    return this.getStatus().locked
  }

  private refresh(source: string): void {
    const previous = this.currentStatus
    const next = this.evaluate()
    this.currentStatus = next
    this.scheduleTimer(next)

    if (this.hasMeaningfulChange(previous, next)) {
      this.emit('changed', { ...next }, source)
    }

    if (next.purgeDue === true && !this.purgeRequested) {
      this.purgeRequested = true
      this.emit('purge-requested', { ...next }, source)
    }
  }

  private evaluateRaw(): SecurePlaybackEvaluation {
    const security = this.configProvider().security
    const leaseMs = security.playbackLeaseMs ?? 120000
    const now = this.now(), monotonicNow = performance.now()
    let anchor = this.lastBackendSuccessAtMs
    const enforceFreshness = this.authorityDeadline !== undefined || isSecureOfflinePlaybackEnabled(security)
    for (const deadline of [enforceFreshness ? this.backendDeadline : undefined, this.authorityDeadline]) {
      if (deadline === undefined) continue
      anchor = Math.min(anchor ?? Number.NEGATIVE_INFINITY,
        now - Math.max(0, leaseMs - (deadline - monotonicNow)))
    }
    return evaluateSecurePlaybackState({
      security: this.authorityDeadline === undefined ? security : { ...security, backendRequiredForPlayback: true },
      nowMs: now,
      lastBackendSuccessAtMs: anchor,
      firstBackendFailureAtMs: this.firstBackendFailureAtMs,
    })
  }

  private evaluate(): SecurePlaybackGuardStatus {
    const status = toGuardStatus(this.evaluateRaw())
    status.recoveryPhase = status.locked ? this.recoveryPhase === 'READY' ? 'LOCKED' : this.recoveryPhase : 'READY'
    return status
  }

  private scheduleTimer(status: SecurePlaybackGuardStatus): void {
    this.clearTimer()
    if (!status.enabled) {
      return
    }

    const nowMs = this.now()
    const nextAt = status.locked ? parseIsoMs(status.purgeDueAt) : parseIsoMs(status.lockAt)

    if (!nextAt || nextAt <= nowMs) {
      return
    }

    const delayMs = Math.min(nextAt - nowMs + 1, 2147483647)
    this.timer = setTimeout(() => this.refresh('timer'), delayMs)
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private hasMeaningfulChange(previous: SecurePlaybackGuardStatus, next: SecurePlaybackGuardStatus): boolean {
    return (
      previous.enabled !== next.enabled ||
      previous.locked !== next.locked ||
      previous.inGrace !== next.inGrace ||
      previous.reason !== next.reason ||
      previous.lastBackendSuccessAt !== next.lastBackendSuccessAt ||
      previous.firstBackendFailureAt !== next.firstBackendFailureAt ||
      previous.lockAt !== next.lockAt ||
      previous.purgeDue !== next.purgeDue
      || previous.recoveryPhase !== next.recoveryPhase
    )
  }
}

function toGuardStatus(evaluation: SecurePlaybackEvaluation): SecurePlaybackGuardStatus {
  return {
    enabled: evaluation.enabled,
    allowed: evaluation.allowed,
    locked: evaluation.locked,
    inGrace: evaluation.inGrace,
    reason: evaluation.reason,
    lastBackendSuccessAt: isoOrUndefined(evaluation.lastBackendSuccessAtMs),
    firstBackendFailureAt: isoOrUndefined(evaluation.firstBackendFailureAtMs),
    lockedAt: isoOrUndefined(evaluation.lockedAtMs),
    lockAt: isoOrUndefined(evaluation.lockAtMs),
    purgeCacheAfterOfflineMs: evaluation.purgeCacheAfterOfflineMs,
    purgeDue: evaluation.purgeDue,
    purgeDueAt: isoOrUndefined(evaluation.purgeDueAtMs),
  }
}

function isoOrUndefined(value?: number): string | undefined {
  return Number.isFinite(value) ? new Date(value as number).toISOString() : undefined
}

function parseIsoMs(value?: string): number | undefined {
  if (!value) {
    return undefined
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

let securePlaybackGuard: SecurePlaybackGuard | null = null

export function getSecurePlaybackGuard(): SecurePlaybackGuard {
  if (!securePlaybackGuard) {
    securePlaybackGuard = new SecurePlaybackGuard()
  }
  return securePlaybackGuard
}

export function resetSecurePlaybackGuard(): void {
  securePlaybackGuard?.reset()
  securePlaybackGuard = null
}

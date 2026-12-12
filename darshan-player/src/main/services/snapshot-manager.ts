/**
 * Snapshot Manager - Fetches device snapshots, caches media, and builds playlists
 */

import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as path from 'path'
import { pathToFileURL } from 'url'
import { createHash } from 'crypto'
import { getLogger } from '../../common/logger'
import { getConfigManager } from '../../common/config'
import { CacheError, DeviceApiError, LayoutScene, PlaybackMode, TimelineItem } from '../../common/types'
import { atomicWrite, ensureDir } from '../../common/utils'
import { getHttpClient } from './network/http-client'
import { getPairingService } from './pairing-service'
import { getCertificateManager } from './cert-manager'
import { validatePlaybackRevocation } from './playback-revocation'
import { getCacheManager, buildRevisionedCacheKey, type PublishedCachePinOwner, type CachePinAsset } from './cache/cache-manager'
import { immutableMediaDescriptor } from '../../common/media-integrity'
import { NormalizedSnapshot, parseSnapshotResponse } from './snapshot-parser'
import { getLifecycleEvents } from './lifecycle-events'
import { getSecurePlaybackGuard } from './secure-playback-guard'
import { getHeartbeatService } from './telemetry/heartbeat'
import { NormalizedScheduleWindow, evaluateScheduleWindows } from './snapshot-evaluator'
import type { LiveOccurrence } from '../../common/live-playback'
import { LiveFallbackCache, type PreparedLiveFallback } from './live-fallback-cache'
import { validatePlaybackControl, playbackSelectionKey, type PlaybackControl, type PlaybackReceipt, type PlaybackSelection, type AuthorityWatermark, type PlaybackRevocation } from '../../common/playback-control'
import { getDeviceStateStore } from './device-state-store'
import { getContentOwner } from './playback/content-owner'
import { getDefaultMediaService } from './settings/default-media-service'
import { OFFLINE_DEFAULT_RECEIPT_FILE } from '../../common/offline-default-receipt'

const logger = getLogger('snapshot-manager')

export interface PlaybackPlaylist {
  mode: PlaybackMode
  items: TimelineItem[]
  scheduleId?: string
  snapshotId?: string
  publishId?: string
  lastSnapshotAt?: string
  live?: LiveOccurrence
  unavailableReason?: string
}

export interface SnapshotRefreshOutcome {
  playlist: PlaybackPlaylist | null
  authorityAccepted: boolean
  persisted: boolean
  mediaReady: boolean
  superseded: boolean
  error?: string
}

type LayoutSlotSpec = {
  id?: string
  slot_id?: string
  x?: number | string
  y?: number | string
  w?: number | string
  h?: number | string
  width?: number | string
  height?: number | string
  zIndex?: number
  z_index?: number
}

export class SnapshotManager extends EventEmitter {
  private currentSnapshot?: NormalizedSnapshot
  private currentPlaylist?: PlaybackPlaylist
  private pollInterval?: NodeJS.Timeout
  private evaluationTimer?: NodeJS.Timeout
  private isPolling = false
  private snapshotPath: string
  private lastError?: string
  private lastRefreshSucceeded = false
  private serverClockOffsetMs = 0
  private representationEtag?: string
  private lastImmediateEvaluationKey?: string
  // Every refresh captures this generation. A pairing reset or newer refresh
  // invalidates older async work before it can replace visible playback.
  private refreshGeneration = 0
  private fetchSequence = 0
  private acceptedPersisted = false
  private authority?: PlaybackControl
  private revocationFence?: PlaybackRevocation
  private revocationRequest?: Promise<boolean>
  private cachedAuthorityRequiresBootstrap = false
  private playbackReceipt?: PlaybackReceipt
  private rendererReplacementReady = false
  private ordinaryPins = new Map<string, PublishedCachePinOwner>()
  private futurePreparation?: AbortController
  private authorityBoundaryTimer?: NodeJS.Timeout
  private authorityBoundaryDeadline?: number
  private readonly liveCache: LiveFallbackCache
  private liveKnown = new Map<string, LiveOccurrence>()
  private liveRetained = new Set<string>()
  private liveReady = new Map<string, { fingerprint: string; result: PreparedLiveFallback }>()
  private livePreparing = new Map<string, { fingerprint: string; controller: AbortController; download: boolean; published: boolean; promise: Promise<PreparedLiveFallback> }>()
  private mediaCompletion?: Promise<PlaybackPlaylist | null>
  private discoveredLive: LiveOccurrence[] = []
  private unsubscribeCacheInvalidation?: () => void

  private observeCacheInvalidation(): void {
    this.unsubscribeCacheInvalidation ??= this.mediaCache.onInvalidated(() => {
      for (const preparation of this.livePreparing.values()) preparation.controller.abort()
      this.livePreparing.clear(); this.liveReady.clear()
      this.emit('live-fallback-invalidated')
    })
  }

  constructor(private readonly mediaCache = getCacheManager()) {
    super()
    this.liveCache = new LiveFallbackCache(mediaCache)
    const config = getConfigManager().getConfig()
    this.snapshotPath = path.join(config.cache.path, 'last-snapshot.json')
    ensureDir(path.dirname(this.snapshotPath), 0o755)
    this.observeCacheInvalidation()
    if (getDeviceStateStore().getState().offlineDefaultReceipt !== undefined || fs.existsSync(path.join(config.cache.path, OFFLINE_DEFAULT_RECEIPT_FILE))) {
      this.cachedAuthorityRequiresBootstrap = true
      getSecurePlaybackGuard().requireFreshPlaybackAuthority('offline-default-receipt-restart')
    }
    const savedRevocation = getDeviceStateStore().getState().playbackRevocation
    if (savedRevocation) {
      try { this.revocationFence = this.verifyRevocation(savedRevocation, savedRevocation.publish_id, savedRevocation.snapshot_id) }
      catch { getSecurePlaybackGuard().requireFreshPlaybackAuthority('invalid-persisted-revocation') }
    }
    this.loadCachedSnapshot()
  }

  start(options: { networkPolling?: boolean } = {}): void {
    this.observeCacheInvalidation()
    if (this.isPolling) {
      return
    }

    const networkPolling = options.networkPolling !== false
    const intervalMs = getConfigManager().getConfig().intervals.schedulePollMs

    this.isPolling = true
    if (!networkPolling) {
      logger.info('Snapshot manager started; realtime desired-state reconciliation owns network refreshes')
      return
    }

    this.refreshSnapshot().catch((error) => {
      logger.error({ error }, 'Initial snapshot fetch failed')
    }).finally(() => {
      this.scheduleNextPoll(intervalMs)
    })

    logger.info({ intervalMs }, 'Snapshot manager started with fallback network polling')
  }

  stop(): void {
    if (this.pollInterval) {
      clearTimeout(this.pollInterval)
      this.pollInterval = undefined
    }
    if (this.evaluationTimer) {
      clearTimeout(this.evaluationTimer)
      this.evaluationTimer = undefined
    }
    this.isPolling = false
    this.unsubscribeCacheInvalidation?.(); this.unsubscribeCacheInvalidation = undefined
    for (const preparation of this.livePreparing.values()) preparation.controller.abort()
  }

  getCurrentPlaylist(): PlaybackPlaylist | undefined {
    return this.currentPlaylist
  }

  getLastSnapshotAt(): string | undefined {
    return this.currentPlaylist?.lastSnapshotAt
  }

  getLastError(): string | undefined {
    return this.lastError
  }

  didLastRefreshSucceed(): boolean {
    return this.lastRefreshSucceeded
  }

  getReportedPublication(): { publish_id: string; snapshot_id: string } | undefined {
    const playlist = this.currentPlaylist
    if (playlist?.mode === 'default' || playlist?.mode === 'empty') return undefined
    return playlist?.publishId && playlist.snapshotId ? { publish_id: playlist.publishId, snapshot_id: playlist.snapshotId } : undefined
  }

  private currentWatermark(): AuthorityWatermark | undefined {
    let current: AuthorityWatermark | undefined
    for (const candidate of [getDeviceStateStore().getState().playbackAuthority, this.authority, this.revocationFence]) {
      if (candidate && (!current || BigInt(candidate.generation) > BigInt(current.generation) ||
        (candidate.generation === current.generation && candidate.epoch === current.epoch && BigInt(candidate.revision) > BigInt(current.revision)))) current = candidate
    }
    return current
  }

  private revocationTarget(): { publish_id: string; snapshot_id: string } | undefined {
    return this.authority?.selection.kind === 'scheduled'
      ? { publish_id: this.authority.selection.publish_id, snapshot_id: this.authority.selection.snapshot_id } : this.getReportedPublication()
  }

  private verifyRevocation(value: unknown, publishId: string, snapshotId: string, watermark?: AuthorityWatermark): PlaybackRevocation {
    const deviceId = getPairingService().getDeviceId()
    const deploymentId = getConfigManager().getConfig().environment?.deploymentId ?? this.authority?.deployment_id ??
      getDeviceStateStore().getState().lastValidatedServerIdentity?.deploymentId
    if (!deviceId || !deploymentId) throw new Error('Negative authority requires a bound device/deployment')
    return validatePlaybackRevocation(value, { deviceId, deploymentId, publishId, snapshotId, watermark,
      caCertificate: fs.readFileSync(getCertificateManager().getCertificatePaths().ca) })
  }

  acceptPlaybackRevocation(value: unknown): boolean {
    const target = this.revocationTarget(), watermark = this.currentWatermark()
    if (!target || !watermark) return false
    const proof = this.verifyRevocation(value, target.publish_id, target.snapshot_id, watermark)
    if (this.revocationFence?.generation === proof.generation && this.revocationFence.epoch === proof.epoch &&
      this.revocationFence.revision === proof.revision && this.revocationFence.publish_id === proof.publish_id &&
      this.revocationFence.snapshot_id === proof.snapshot_id) return true
    this.revocationFence = proof
    this.refreshGeneration++; this.fetchSequence++
    this.futurePreparation?.abort()
    this.representationEtag = undefined
    this.currentSnapshot = undefined
    this.playbackReceipt = undefined
    this.rendererReplacementReady = false
    this.lastRefreshSucceeded = false
    if (this.currentPlaylist?.mode !== 'emergency') {
      this.authority = undefined
      this.currentPlaylist = { mode: 'empty', items: [], unavailableReason: 'Publication withdrawn; waiting for current authority' }
      this.releaseOrdinaryPin()
      getDefaultMediaService().fenceForPlaybackSelection({ kind: 'empty' })
      // No positive control accompanies this disposal, so it cannot produce a
      // positive renderer receipt or install any replacement selection.
      this.emit('authority-fenced', undefined)
      this.fenceObsoletePlaylist('Publication withdrawn; waiting for current authority')
    }
    void getDeviceStateStore().update({ playbackAuthority: { generation: proof.generation, epoch: proof.epoch, revision: proof.revision },
      playbackRevocation: proof }).catch(() => logger.warn('Negative playback authority persistence degraded'))
    return true
  }

  async refreshRevocations(): Promise<boolean> {
    if (this.revocationRequest) return await this.revocationRequest
    const target = this.revocationTarget(), deviceId = getPairingService().getDeviceId()
    if (!target || !deviceId || !this.currentWatermark()) return false
    const fingerprint = getDeviceStateStore().getState().fingerprint
    const request = (async () => {
      try {
        const response = await getHttpClient().get<{ playback_revocation?: unknown }>(`/api/v1/device/${deviceId}/revocations?${new URLSearchParams(target)}`, { timeout: 1500, retry: false })
        const current = this.revocationTarget()
        if (getPairingService().getDeviceId() !== deviceId || getDeviceStateStore().getState().fingerprint !== fingerprint ||
          !current || current.publish_id !== target.publish_id || current.snapshot_id !== target.snapshot_id || !response.playback_revocation) return false
        return this.acceptPlaybackRevocation(response.playback_revocation)
      } catch (error) {
        if (error instanceof DeviceApiError && (error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED')) {
          getLifecycleEvents().emitRuntimeAuthFailure({ source: 'snapshot', error })
        }
        logger.debug('No usable negative playback authority was received')
        return false
      }
    })()
    this.revocationRequest = request
    try { return await request } finally { if (this.revocationRequest === request) this.revocationRequest = undefined }
  }

  /** Accept database-derived control before any disk or replacement-media work. */
  acceptPlaybackControl(value: unknown, request: { elapsedMs: number; reported?: { publish_id: string; snapshot_id: string } }): boolean {
    const deviceId = getPairingService().getDeviceId()
    if (!deviceId) throw new Error('Playback control requires device identity')
    const watermark = this.currentWatermark()
    const { control, leaseRemainingMs } = validatePlaybackControl(value, { deviceId,
      deploymentId: getConfigManager().getConfig().environment?.deploymentId,
      previous: watermark, reported: request.reported, requestElapsedMs: request.elapsedMs, nowMs: Date.now() })
    if (control.selection.kind === 'scheduled' && this.revocationFence?.publish_id === control.selection.publish_id &&
      this.revocationFence.snapshot_id === control.selection.snapshot_id) throw new Error('A revoked publication cannot be authorized again')
    const previousAuthority = this.authority
    const sameAuthority = this.authority && this.authority.generation === control.generation && this.authority.epoch === control.epoch &&
      this.authority.revision === control.revision && playbackSelectionKey(this.authority.selection) === playbackSelectionKey(control.selection)
    if (!sameAuthority) {
      this.refreshGeneration++
      this.futurePreparation?.abort()
      if (this.evaluationTimer) clearTimeout(this.evaluationTimer)
      this.evaluationTimer = undefined
    }
    this.authority = control
    if (!sameAuthority) this.rendererReplacementReady = false
    if (control.receipt_token) {
      this.playbackReceipt = sameAuthority && this.playbackReceipt
        ? { ...this.playbackReceipt, control }
        : { control, phase: 'CONTROL_ACCEPTED', runtime_session_id: getPairingService().getRuntimeSessionId(),
          content_epoch: getContentOwner().getEpoch(), selection: control.selection }
    } else this.playbackReceipt = undefined
    getDefaultMediaService().fenceForPlaybackSelection(control.selection, control)
    const current = this.getReportedPublication()
    const authorized = control.selection.kind === 'scheduled' && current && control.selection.publish_id === current.publish_id && control.selection.snapshot_id === current.snapshot_id
    const installedEmergency = this.currentPlaylist?.mode === 'emergency' ? this.getPlaylistSelection() : undefined
    const emergencyUnchanged = installedEmergency?.kind === 'emergency' && control.selection.kind === 'emergency' &&
      playbackSelectionKey(installedEmergency) === playbackSelectionKey(control.selection)
    const crossedBoundary = previousAuthority?.next_transition_at && Date.parse(control.issued_at) >= Date.parse(previousAuthority.next_transition_at)
    if ((this.currentPlaylist?.mode === 'emergency' && !emergencyUnchanged) ||
      (this.currentPlaylist?.mode !== 'emergency' && current && (!authorized || crossedBoundary))) {
      this.refreshGeneration++
      this.currentSnapshot = undefined
      this.representationEtag = undefined
      this.releaseOrdinaryPin()
      this.emit('authority-fenced', control)
      this.fenceObsoletePlaylist('Awaiting current authorized content')
    }
    getSecurePlaybackGuard().markPlaybackAuthoritySuccess('playback-control', leaseRemainingMs)
    // Persist only after the synchronous fence. Failure cannot restore old authority.
    void getDeviceStateStore().update({ playbackAuthority: { generation: control.generation, epoch: control.epoch, revision: control.revision } })
      .catch(error => logger.warn({ error }, 'Playback authority watermark persistence degraded'))
    this.emit('authority-accepted', control)
    this.scheduleAuthorityBoundary(control, request.elapsedMs)
    return !sameAuthority
  }

  private scheduleAuthorityBoundary(control: PlaybackControl, elapsedMs: number): void {
    if (this.authorityBoundaryTimer) clearTimeout(this.authorityBoundaryTimer)
    this.authorityBoundaryTimer = undefined
    this.authorityBoundaryDeadline = undefined
    let boundary = control.next_transition_at
    const installed = this.getPlaylistSelection()
    const sameEmergency = installed?.kind === 'emergency' && control.selection.kind === 'emergency' &&
      playbackSelectionKey(installed) === playbackSelectionKey(control.selection)
    const expires = this.currentSnapshot?.emergencyExpiresAt ?? this.currentPlaylist?.items[0]?.meta?.['expires_at']
    const knownEmergencyExpiry = typeof expires === 'string' && Number.isFinite(Date.parse(expires)) ? expires : undefined
    // Older frames may report an ordinary transition while E still owns the
    // surface. Only E's known exact expiry or a changed signed selection can
    // dispose that emergency; an ordinary schedule boundary cannot do so.
    if (sameEmergency && knownEmergencyExpiry) boundary = knownEmergencyExpiry
    if (!boundary) return
    // Both signed timestamps use the same server clock. Subtract the entire
    // monotonic request duration rather than using a potentially stale local
    // wall-clock offset; this can stop early but never adds client clock drift.
    const remaining = Date.parse(boundary) - Date.parse(control.issued_at) - elapsedMs
    if (!sameEmergency || knownEmergencyExpiry) this.authorityBoundaryDeadline = performance.now() + remaining
    this.authorityBoundaryTimer = setTimeout(() => {
      if (this.authority !== control) return
      this.futurePreparation?.abort()
      if (this.currentPlaylist?.mode !== 'emergency' || (control.selection.kind === 'emergency' && (!sameEmergency || knownEmergencyExpiry))) {
        this.refreshGeneration++
        this.currentSnapshot = undefined
        this.representationEtag = undefined
        this.releaseOrdinaryPin()
        this.emit('authority-fenced', control)
        this.fenceObsoletePlaylist('Awaiting current authority at schedule boundary')
      }
      void this.refreshSnapshot({ force: true })
    }, Math.min(2147483647, Math.max(0, remaining)))
  }

  hasAcceptedPlaybackControl(): boolean { const state = getDeviceStateStore().getState(); return Boolean(this.authority || this.cachedAuthorityRequiresBootstrap || state.playbackAuthority || state.offlineDefaultReceipt !== undefined) }

  getPlaybackReceipt(): PlaybackReceipt | undefined { return this.playbackReceipt }

  getPlaybackControl(): PlaybackControl | undefined { return this.authority }

  getPlaylistSelection(): PlaybackSelection | undefined {
    const playlist = this.currentPlaylist
    if (playlist?.mode === 'emergency') {
      const item = this.currentSnapshot?.emergencyItem ?? playlist.items[0]
      const version = item?.meta?.['emergency_version']
      return item && typeof version === 'string' ? { kind: 'emergency', emergency_id: item.id, version } : undefined
    }
    return playlist?.publishId && playlist.snapshotId
      ? { kind: 'scheduled', publish_id: playlist.publishId, snapshot_id: playlist.snapshotId } : undefined
  }

  acknowledgeRendererSelection(control: PlaybackControl, contentEpoch: string, installed: PlaybackSelection, ready: boolean): boolean {
    if (!this.playbackReceipt || this.authority !== control || getContentOwner().getEpoch() !== contentEpoch ||
      (installed.kind !== 'empty' && playbackSelectionKey(installed) !== playbackSelectionKey(control.selection))) return false
    // An empty observation must never be used to clear an independent emergency.
    if (installed.kind === 'empty' && this.currentPlaylist?.mode === 'emergency') return false
    this.playbackReceipt = { ...this.playbackReceipt, phase: 'RENDERER_APPLIED', content_epoch: contentEpoch, selection: installed }
    this.rendererReplacementReady = ready && playbackSelectionKey(installed) === playbackSelectionKey(control.selection)
    return true
  }

  acknowledgeRendererReceipt(receipt: PlaybackReceipt): boolean {
    const current = this.playbackReceipt
    if (!this.rendererReplacementReady || !current || current.phase !== 'RENDERER_APPLIED' || receipt.phase !== 'RENDERER_APPLIED' ||
      receipt.content_epoch !== current.content_epoch || getContentOwner().getEpoch() !== current.content_epoch ||
      receipt.control.generation !== current.control.generation || receipt.control.epoch !== current.control.epoch || receipt.control.revision !== current.control.revision ||
      playbackSelectionKey(receipt.selection) !== playbackSelectionKey(current.control.selection)) return false
    this.playbackReceipt = { ...current, phase: 'REPLACEMENT_READY' }
    this.rendererReplacementReady = false
    return true
  }

  acknowledgeOrdinaryDisposal(control: PlaybackControl, contentEpoch: string): boolean {
    if (!this.playbackReceipt || this.authority !== control || getContentOwner().getEpoch() !== contentEpoch ||
      this.currentPlaylist?.mode === 'emergency') return false
    this.playbackReceipt = { ...this.playbackReceipt, phase: 'RENDERER_APPLIED', content_epoch: contentEpoch, selection: { kind: 'empty' } }
    return true
  }

  async refreshSnapshotWithOutcome(options: { force?: boolean; allowWhileSecurityLocked?: boolean } = {}): Promise<SnapshotRefreshOutcome> {
    let result: SnapshotRefreshOutcome = { playlist: this.currentPlaylist ?? null, authorityAccepted: false, persisted: false, mediaReady: false, superseded: false }
    await this.refreshSnapshot({ ...options, onOutcome: outcome => { result = outcome } })
    return result
  }

  private fenceObsoletePlaylist(reason: string): void {
    if (this.evaluationTimer) clearTimeout(this.evaluationTimer)
    this.evaluationTimer = undefined
    this.clearAppliedSnapshot()
    this.currentPlaylist = { mode: 'empty', items: [], unavailableReason: reason }
    this.emit('playlist-updated', this.currentPlaylist)
  }

  getScheduleNowMs(): number { return this.getServerNowMs() }

  /** Same owner registry for snapshot delivery and independently discovered
   * published occurrences; one path cannot release the other's active pins. */
  updateDiscoveredLiveOccurrences(current?: LiveOccurrence, next?: LiveOccurrence): void {
    this.discoveredLive = [current, next].filter((item): item is LiveOccurrence => Boolean(item))
    this.reconcileLiveOwners(this.currentSnapshot)
  }

  getLiveFallbackPlaylist(occurrence: LiveOccurrence): PlaybackPlaylist {
    const ready = this.getPreparedLiveFallback(occurrence)
    const window: NormalizedScheduleWindow = { id: occurrence.itemId, startAt: occurrence.startAt, endAt: occurrence.endAt,
      priority: occurrence.priority, items: [], live: occurrence,
      layout: occurrence.policy?.fallback.manifest.presentation.layout as NormalizedScheduleWindow['layout'] }
    return { mode: 'live', live: occurrence, publishId: occurrence.publishId, scheduleId: occurrence.scheduleId,
      items: ready.ready ? this.buildLayoutSceneItems(window, ready.items, occurrence.scheduleId, undefined, occurrence.publishId) : [],
      ...(ready.ready ? {} : { unavailableReason: ready.reason ?? 'FALLBACK_NOT_READY' }) }
  }

  private liveKey(occurrence: LiveOccurrence): string { return `${occurrence.publishId}:${occurrence.itemId}` }
  private liveFingerprint(occurrence: LiveOccurrence): string {
    return createHash('sha256').update(JSON.stringify(occurrence.policy ?? null)).digest('hex')
  }

  private reconcileLiveOwners(snapshot?: NormalizedSnapshot): void {
    const all = [...(snapshot?.scheduleWindows ?? []).flatMap(window => window.live?.policy && !window.live.invalidReason ? [window.live] : []), ...this.discoveredLive.filter(item => item.policy && !item.invalidReason)]
    const occurrences = [...new Map(all.map(occurrence => [this.liveKey(occurrence), occurrence])).values()]
    const now = this.getServerNowMs()
    const upcoming = occurrences.filter(occurrence => Date.parse(occurrence.endAt) > now)
      .sort((a, b) => {
        const activeA = Date.parse(a.startAt) <= now, activeB = Date.parse(b.startAt) <= now
        if (activeA !== activeB) return activeA ? -1 : 1
        return activeA ? b.priority - a.priority || Date.parse(b.startAt) - Date.parse(a.startAt)
          : Date.parse(a.startAt) - Date.parse(b.startAt) || b.priority - a.priority
      })
    const previousRetained = this.liveRetained
    this.liveRetained = new Set(upcoming.slice(0, 2).map(occurrence => this.liveKey(occurrence)))
    const current = new Map(occurrences.map(occurrence => [this.liveKey(occurrence), occurrence]))
    for (const [key, old] of this.liveKnown) {
      const next = current.get(key)
      if (!next || this.liveFingerprint(old) !== this.liveFingerprint(next)) {
        this.livePreparing.get(key)?.controller.abort()
        this.livePreparing.delete(key); this.liveReady.delete(key)
        this.liveCache.release(old)
      } else if (!this.liveRetained.has(key) && !this.livePreparing.has(key)) this.liveCache.release(old)
    }
    this.liveKnown = current
    for (const occurrence of upcoming.slice(0, 2)) if (!previousRetained.has(this.liveKey(occurrence))) {
      this.liveReady.delete(this.liveKey(occurrence))
      void this.prepareLiveFallback(occurrence, { force: true, download: false }).catch(() => undefined)
    }
  }

  getPreparedLiveFallback(occurrence: LiveOccurrence): PreparedLiveFallback {
    if (getConfigManager().getConfig().livePlayback?.enabled !== true) return { ready: false, items: [], reason: 'LIVE_PLAYBACK_DISABLED' }
    const cached = this.liveReady.get(this.liveKey(occurrence))
    return cached?.fingerprint === this.liveFingerprint(occurrence) && (!cached.result.ready || this.liveCache.isReady(occurrence))
      ? cached.result : { ready: false, items: [], reason: occurrence.invalidReason ?? 'FALLBACK_NOT_READY' }
  }

  async prepareLiveFallback(occurrence: LiveOccurrence, options: { download?: boolean; force?: boolean } = {}): Promise<PreparedLiveFallback> {
    if (getConfigManager().getConfig().livePlayback?.enabled !== true) return { ready: false, items: [], reason: 'LIVE_PLAYBACK_DISABLED' }
    if (!occurrence.policy || occurrence.invalidReason) return { ready: false, items: [], reason: 'INVALID_LIVE_POLICY' }
    const key = this.liveKey(occurrence), fingerprint = this.liveFingerprint(occurrence)
    const known = this.liveKnown.get(key)
    if (!known || this.liveFingerprint(known) !== fingerprint) return { ready: false, items: [], reason: 'FALLBACK_CANCELLED' }
    const pending = this.livePreparing.get(key)
    if (pending?.fingerprint === fingerprint && !pending.published) {
      pending.download ||= options.download !== false
      return pending.promise
    }
    const existing = this.liveReady.get(key)
    if (!options.force && existing?.fingerprint === fingerprint && existing.result.ready && this.liveCache.isReady(occurrence)) return existing.result
    pending?.controller.abort()
    const state = { fingerprint, controller: new AbortController(), download: options.download !== false, published: false, promise: Promise.resolve<PreparedLiveFallback>({ ready: false, items: [] }) }
    this.livePreparing.set(key, state)
    const current = (): boolean => !state.controller.signal.aborted && this.livePreparing.get(key) === state &&
      this.liveKnown.get(key)?.policy !== undefined && this.liveFingerprint(this.liveKnown.get(key)!) === fingerprint
    state.promise = this.liveCache.prepare(occurrence, { signal: state.controller.signal, download: state.download }).then(async result => {
      if (!current()) {
        return { ready: false, items: [], reason: 'FALLBACK_CANCELLED' }
      }
      // A current/next validation may start first. A required downloader joins
      // that same operation and upgrades its intent, rather than completing
      // the snapshot early with a verification-only miss. One upgrade only.
      if (!result.ready && state.download && options.download === false) {
        result = await this.liveCache.prepare(occurrence, { signal: state.controller.signal, download: true })
        if (!current()) return { ready: false, items: [], reason: 'FALLBACK_CANCELLED' }
      }
      const old = this.liveReady.get(key)
      // The result cannot be upgraded after this point, even though promise
      // adoption/finally still owns a microtask. A late downloader starts a new
      // state; the old state's finally must not release that new owner's pin.
      state.published = true
      this.liveReady.set(key, { fingerprint, result })
      if (this.currentSnapshot && old?.result.ready !== result.ready) void this.rebuildFromCachedSnapshot(this.currentSnapshot.snapshotId)
      return result
    }).finally(() => {
      if (this.livePreparing.get(key) === state) {
        this.livePreparing.delete(key)
        if (!this.liveRetained.has(key)) this.liveCache.release(occurrence)
      }
    })
    return state.promise
  }

  clearIdentityBoundState(): void {
    this.releaseOrdinaryPin()
    if (this.authorityBoundaryTimer) clearTimeout(this.authorityBoundaryTimer)
    this.authorityBoundaryTimer = undefined
    this.authorityBoundaryDeadline = undefined
    this.refreshGeneration += 1
    this.fetchSequence += 1
    this.authority = undefined
    this.revocationFence = undefined
    this.cachedAuthorityRequiresBootstrap = false
    this.playbackReceipt = undefined
    this.rendererReplacementReady = false
    if (this.evaluationTimer) {
      clearTimeout(this.evaluationTimer)
      this.evaluationTimer = undefined
    }

    this.currentSnapshot = undefined
    for (const preparation of this.livePreparing.values()) preparation.controller.abort()
    this.livePreparing.clear()
    for (const occurrence of this.liveKnown.values()) this.liveCache.release(occurrence)
    this.liveKnown.clear(); this.liveReady.clear(); this.liveRetained.clear()
    this.discoveredLive = []
    this.clearAppliedSnapshot()
    this.lastError = undefined
    this.lastRefreshSucceeded = false

    if (fs.existsSync(this.snapshotPath)) {
      try {
        fs.unlinkSync(this.snapshotPath)
      } catch (error) {
        logger.warn({ error, snapshotPath: this.snapshotPath }, 'Failed to remove cached snapshot metadata')
      }
    }

    const playlist: PlaybackPlaylist = {
      mode: 'empty',
      items: [],
    }

    this.currentPlaylist = playlist
    this.emit('playlist-updated', playlist)
  }

  async refreshSnapshot(
    options: {
      retryOnExpired?: boolean
      force?: boolean
      onSnapshotFetched?: () => void
      allowWhileSecurityLocked?: boolean
      onOutcome?: (outcome: SnapshotRefreshOutcome) => void
    } = {}
  ): Promise<PlaybackPlaylist | null> {
    const pairingService = getPairingService()
    const deviceId = pairingService.getDeviceId()

    if (!deviceId) {
      return null
    }
    if (getSecurePlaybackGuard().isPlaybackLocked() && options.allowWhileSecurityLocked !== true) {
      this.lastRefreshSucceeded = false
      logger.warn('Ignoring snapshot refresh while the playback security lock is active')
      return this.currentPlaylist ?? null
    }

    const sequence = ++this.fetchSequence
    let generation = this.refreshGeneration
    const requestedSnapshot = this.currentSnapshot
    const reported = this.getReportedPublication()
    const requestStarted = performance.now()
    const requestFingerprint = getDeviceStateStore().getState().fingerprint
    const retryOnExpired = options.retryOnExpired !== false
    let accepted = false, persisted = false, mediaReady = false
    const finish = (playlist: PlaybackPlaylist | null, error?: string) => {
      options.onOutcome?.({ playlist, authorityAccepted: accepted, persisted, mediaReady,
        superseded: sequence !== this.fetchSequence || generation !== this.refreshGeneration, ...(error ? { error } : {}) })
      return playlist
    }

    try {
      const httpClient = getHttpClient()
      const reportedQuery = reported ? `&reported_publish_id=${encodeURIComponent(reported.publish_id)}&reported_snapshot_id=${encodeURIComponent(reported.snapshot_id)}` : ''
      const response = await httpClient.getResponse(`/api/v1/device/${deviceId}/snapshot?include_urls=true${reportedQuery}`, {
        headers: this.representationEtag && !options.force
          ? {
              'If-None-Match': this.representationEtag,
            }
          : undefined,
        validateStatus: (status) => (status >= 200 && status < 300) || status === 304,
      })
      if (getPairingService().getDeviceId() !== deviceId || getDeviceStateStore().getState().fingerprint !== requestFingerprint) {
        return finish(this.currentPlaylist ?? null, 'Identity changed during snapshot request')
      }

      if (response.status === 304 && this.currentSnapshot && requestedSnapshot === this.currentSnapshot) {
        if (sequence !== this.fetchSequence) return finish(this.currentPlaylist ?? null)
        const encoded = response.headers?.['x-darshan-playback-control']
        if (encoded !== undefined || this.hasAcceptedPlaybackControl()) {
          const previous = (requestedSnapshot.raw as any)?.playback_control
          let fresh: PlaybackControl | undefined
          let matches = false
          try {
            fresh = typeof encoded === 'string' && encoded.length <= 6000 ? JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) : undefined
            matches = Boolean(fresh && previous && fresh.generation === previous.generation && fresh.epoch === previous.epoch && fresh.revision === previous.revision &&
              playbackSelectionKey(fresh.selection) === playbackSelectionKey(previous.selection))
          } catch { /* A malformed conditional response requires a full body. */ }
          if (!matches || !fresh) {
            if (options.force) throw new Error('304 authority has no matching accepted representation')
            return await this.refreshSnapshot({ ...options, force: true })
          }
          try { this.acceptPlaybackControl(fresh, { elapsedMs: performance.now() - requestStarted, reported }) }
          catch (error) {
            if (options.force) throw error
            return await this.refreshSnapshot({ ...options, force: true })
          }
          generation = this.refreshGeneration
        }
        logger.debug({ snapshotId: this.currentSnapshot.snapshotId }, 'Snapshot not modified, reusing cached payload')
        const playlist = await this.buildPlaylist(this.currentSnapshot, 'normal', { waitForPreparation: false })
        const verifiedCurrent = await this.requiredSnapshotMediaIsReady(this.currentSnapshot, { waitForPreparation: false })
        if (generation !== this.refreshGeneration) return finish(this.currentPlaylist ?? null)
        this.currentPlaylist = playlist
        this.lastError = undefined
        this.lastRefreshSucceeded = true
        accepted = true
        persisted = this.acceptedPersisted
        mediaReady = verifiedCurrent
        this.emit('playlist-updated', playlist)
        if (!this.mediaCompletion && (this.currentSnapshot.invalidLiveControls || this.currentSnapshot.emergencyActive || this.currentSnapshot.scheduleWindows.some(window => window.live))) {
          this.beginMediaCompletion(this.currentSnapshot, generation, { retryOnExpired, allowWhileSecurityLocked: options.allowWhileSecurityLocked })
        }
        return finish(playlist)
      }
      if (response.status === 304) throw new Error('304 has no matching accepted representation')

      if (response.data && typeof response.data === 'object' && (response.data as any).success === false) {
        const message = (response.data as any)?.error?.message || 'Snapshot request failed'
        throw new Error(message)
      }

      const control = (response.data as any)?.playback_control
      if (control !== undefined) {
        if (sequence !== this.fetchSequence) return finish(this.currentPlaylist ?? null)
        this.acceptPlaybackControl(control, { elapsedMs: performance.now() - requestStarted, reported })
        accepted = true
        generation = this.refreshGeneration
      } else if (this.hasAcceptedPlaybackControl()) throw new Error('Playback control downgrade rejected')

      const normalized = parseSnapshotResponse(response.data, { deviceId })
      if (control && this.authority?.selection.kind === 'scheduled' &&
        (normalized.publishId !== this.authority.selection.publish_id || normalized.snapshotId !== this.authority.selection.snapshot_id)) throw new Error('Snapshot/control selection mismatch')
      const responseEtag = response.headers?.['etag']
      if (sequence !== this.fetchSequence) {
        logger.debug({ generation }, 'Discarding stale snapshot response before cache hydration')
        return finish(this.currentPlaylist ?? null)
      }
      options.onSnapshotFetched?.()
      this.updateServerClock(normalized.serverTime)
      generation = ++this.refreshGeneration
      const previous = this.currentSnapshot
      // Payload and ETag become one accepted representation before persistence
      // or hydration. A concurrent conditional GET can never validate old A as B.
      this.currentSnapshot = normalized
      this.futurePreparation?.abort()
      if (this.authority) this.scheduleAuthorityBoundary(this.authority, performance.now() - requestStarted)
      accepted = true
      this.acceptedPersisted = false
      this.representationEtag = typeof responseEtag === 'string' ? responseEtag : undefined
      if (previous && (previous.publishId !== normalized.publishId || previous.snapshotId !== normalized.snapshotId ||
        (previous.contentState === 'scheduled' && normalized.contentState !== 'scheduled'))) this.fenceObsoletePlaylist('Preparing authorized replacement')
      this.reconcileLiveOwners(normalized)
      // Publish the new control surface before potentially long immutable
      // downloads. A LIVE/emergency window cannot reveal an ordinary default.
      const immediateControl = normalized.invalidLiveControls || normalized.emergencyActive || normalized.scheduleWindows.some(window => window.live) || this.currentPlaylist?.mode === 'live'
      if (immediateControl) {
        const control = await this.buildPlaylist(normalized, 'normal')
        if (generation !== this.refreshGeneration) return finish(this.currentPlaylist ?? null)
        this.currentSnapshot = normalized
        this.currentPlaylist = control
        this.emit('playlist-updated', control)
      }
      if (generation !== this.refreshGeneration) return finish(this.currentPlaylist ?? null)
      try { await this.persistSnapshot(normalized); persisted = true; if (generation === this.refreshGeneration) this.acceptedPersisted = true }
      catch (error) { logger.warn({ error }, 'Accepted snapshot persistence degraded'); this.lastError = 'Snapshot persistence degraded' }
      if (generation !== this.refreshGeneration) return finish(this.currentPlaylist ?? null)
      if (immediateControl) {
        this.lastError = undefined
        this.lastRefreshSucceeded = true
        this.beginMediaCompletion(normalized, generation, { retryOnExpired, allowWhileSecurityLocked: options.allowWhileSecurityLocked })
        return finish(this.currentPlaylist ?? null)
      }
      const playlist = await this.completeSnapshotMedia(normalized, generation, persisted, ready => { mediaReady = ready })
      return finish(playlist, persisted ? undefined : 'Snapshot persistence degraded')
    } catch (error: any) {
      if (error instanceof DeviceApiError && error.code === 'TIME_SYNC_REQUIRED') await this.refreshRevocations()
      if (sequence !== this.fetchSequence || generation !== this.refreshGeneration) {
        logger.debug({ generation }, 'Discarding stale snapshot refresh failure')
        return finish(this.currentPlaylist ?? null)
      }
      if (error instanceof DeviceApiError && (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND')) {
        getLifecycleEvents().emitRuntimeAuthFailure({
          source: 'snapshot',
          error,
        })
      }

      const status = error?.response?.status

      if (status === 404) {
        logger.warn('Snapshot not found (404), clearing scheduled content instead of reusing cached snapshot')
        this.lastRefreshSucceeded = true
        return this.applyIntentionalNoContent(undefined, 'empty', 'No published snapshot available')
      }

      if (error instanceof CacheError && error.details?.['reason'] === 'URL_EXPIRED' && retryOnExpired) {
        logger.warn('Media URL expired, refetching snapshot')
        return await this.refreshSnapshot({
          retryOnExpired: false,
          force: true,
          onSnapshotFetched: options.onSnapshotFetched,
          allowWhileSecurityLocked: options.allowWhileSecurityLocked,
          onOutcome: options.onOutcome,
        })
      }

      logger.error({ error }, 'Snapshot fetch failed, using offline fallback')
      this.lastRefreshSucceeded = false
      return finish(await this.applyOfflineFallback((error as Error).message), (error as Error).message)
    }
  }

  private beginMediaCompletion(snapshot: NormalizedSnapshot, generation: number, options: { retryOnExpired: boolean; allowWhileSecurityLocked?: boolean }): void {
    this.clearAppliedSnapshot()
    const completion = this.completeSnapshotMedia(snapshot, generation).catch(async error => {
      if (generation === this.refreshGeneration) {
        this.clearAppliedSnapshot()
        this.lastError = 'Snapshot content preparation is incomplete'
        if (error instanceof CacheError && error.details?.['reason'] === 'URL_EXPIRED' && options.retryOnExpired) {
          return await this.refreshSnapshot({ force: true, retryOnExpired: false, allowWhileSecurityLocked: options.allowWhileSecurityLocked })
        }
      }
      return this.currentPlaylist ?? null
    })
    this.mediaCompletion = completion
    void completion.finally(() => {
      if (this.mediaCompletion === completion) this.mediaCompletion = undefined
    })
  }

  private async completeSnapshotMedia(snapshot: NormalizedSnapshot, generation: number, persisted = this.acceptedPersisted, onReady?: (ready: boolean) => void): Promise<PlaybackPlaylist | null> {
    const mediaReady = await this.cacheSnapshotMedia(snapshot)
    if (generation !== this.refreshGeneration) return this.currentPlaylist ?? null
    const playlist = await this.buildPlaylist(snapshot, 'normal')
    if (generation !== this.refreshGeneration) return this.currentPlaylist ?? null
    this.currentSnapshot = snapshot
    this.currentPlaylist = playlist
    this.lastError = undefined
    this.lastRefreshSucceeded = true
    onReady?.(mediaReady)
    if (mediaReady && persisted) this.recordAppliedSnapshot(snapshot, true)
    else this.clearAppliedSnapshot()
    this.emit('playlist-updated', playlist)
    return playlist
  }

  private loadCachedSnapshot(): void {
    if (!fs.existsSync(this.snapshotPath)) {
      return
    }

    try {
      const data = JSON.parse(fs.readFileSync(this.snapshotPath, 'utf-8'))
      const watermark = getDeviceStateStore().getState().playbackAuthority
      const cachedControl = data?.playback_control
      if (cachedControl !== undefined && cachedControl !== null) this.cachedAuthorityRequiresBootstrap = true
      if (watermark || this.cachedAuthorityRequiresBootstrap) {
        // A durable envelope proves protocol use, never a fresh lease. Fence
        // synchronously, before cached evaluation or pairing grace can run.
        getSecurePlaybackGuard().requireFreshPlaybackAuthority('cached-authority-restart')
      }
      if (this.cachedAuthorityRequiresBootstrap && !watermark) {
        this.lastError = 'Cached playback authority has no durable watermark; fresh bootstrap required'
        logger.warn(this.lastError)
        return
      }
      if (watermark) {
        const cached = data?.playback_control
        // Disk may still contain A after accepting B when a write failed.
        // A cached envelope is never a fresh lease; require the exact persisted
        // authority watermark before it is even considered for offline use.
        if (!cached || cached.generation !== watermark.generation || cached.epoch !== watermark.epoch || cached.revision !== watermark.revision) {
          logger.warn('Ignoring cached snapshot older than accepted playback authority')
          return
        }
      }
      const cacheMetadata = data?.__darshan_cache
      if (cacheMetadata && typeof cacheMetadata === 'object') {
        if (typeof cacheMetadata.server_clock_offset_ms === 'number' && Number.isFinite(cacheMetadata.server_clock_offset_ms)) {
          this.serverClockOffsetMs = cacheMetadata.server_clock_offset_ms
        }
        if (typeof cacheMetadata.representation_etag === 'string') {
          this.representationEtag = cacheMetadata.representation_etag
        }
      }
      const normalized = parseSnapshotResponse(data, { deviceId: getPairingService().getDeviceId() ?? undefined })
      this.reconcileLiveOwners(normalized)
      this.currentSnapshot = normalized
      const generation = this.refreshGeneration
      this.buildPlaylist(normalized, 'offline').then((playlist) => {
        if (generation !== this.refreshGeneration || this.currentSnapshot !== normalized) return
        this.currentPlaylist = playlist
        this.emit('playlist-updated', playlist)
        void this.requiredSnapshotMediaIsReady(normalized)
          .then((mediaReady) => {
            if (mediaReady && generation === this.refreshGeneration && this.currentSnapshot === normalized) {
              this.recordAppliedSnapshot(normalized, false)
            }
          })
          .catch((error) => {
            logger.warn({ error }, 'Could not validate cached snapshot media readiness')
          })
      })
      logger.info('Loaded cached snapshot for offline fallback')
    } catch (error) {
      logger.error({ error }, 'Failed to load cached snapshot')
    }
  }

  private async persistSnapshot(snapshot: NormalizedSnapshot): Promise<void> {
    const payload = snapshot.raw ?? snapshot
    const cachedPayload = payload && typeof payload === 'object'
      ? {
          ...(payload as Record<string, unknown>),
          __darshan_cache: {
            representation_etag: this.representationEtag ?? null,
            server_clock_offset_ms: this.serverClockOffsetMs,
            cached_at: new Date().toISOString(),
          },
        }
      : payload
    await atomicWrite(this.snapshotPath, JSON.stringify(cachedPayload, null, 2))
  }

  private async cacheSnapshotMedia(snapshot: NormalizedSnapshot): Promise<boolean> {
    const generation = this.refreshGeneration
    if (this.hasAcceptedPlaybackControl() && !await this.pinOrdinarySnapshot(snapshot)) return false
    if (generation !== this.refreshGeneration) return false
    const cacheManager = getCacheManager()
    const liveWindows = snapshot.scheduleWindows.filter(window => window.live)
      .sort((a, b) => (this.liveRetained.has(this.liveKey(a.live!)) ? 0 : 1) - (this.liveRetained.has(this.liveKey(b.live!)) ? 0 : 1) || Date.parse(a.startAt!) - Date.parse(b.startAt!))
    // Each owner is released after non-current preparation; only the current
    // and next occurrence retain pins. Every dependency is rechecked for ACK.
    for (const window of liveWindows) await this.prepareLiveFallback(window.live!)
    const prioritizedItems: TimelineItem[] = []
    const activeWindow = snapshot.scheduleWindows.length > 0
      ? evaluateScheduleWindows(snapshot.scheduleWindows, this.getServerNowMs()).activeWindow
      : undefined
    const required = new Set(this.hasAcceptedPlaybackControl() ? this.currentRequiredItems(snapshot) : [])
    const approvedFuture = this.hasAcceptedPlaybackControl() ? this.nextRequiredItems(snapshot) : undefined
    const future = new AbortController()
    this.futurePreparation?.abort()
    this.futurePreparation = future

    if (activeWindow) {
      prioritizedItems.push(...activeWindow.items)
    }
    if (snapshot.emergencyItem) prioritizedItems.push(snapshot.emergencyItem)
    if (snapshot.defaultItem) prioritizedItems.push(snapshot.defaultItem)
    prioritizedItems.push(...snapshot.items)
    snapshot.scheduleWindows.forEach((window) => {
      if (window.id !== activeWindow?.id) {
        prioritizedItems.push(...window.items)
      }
    })

    const prefetchItems: Array<{
      mediaId: string
      url: string
      sha256?: string
      expectedSize?: number
      signal?: AbortSignal
      contentType?: string
      source?: 'SNAPSHOT' | 'DEFAULT_MEDIA' | 'EMERGENCY'
      snapshotId?: string
      scheduleId?: string
      playbackMode?: Exclude<PlaybackMode, 'live'>
    }> = []
    for (const item of prioritizedItems) {
      if (item.type === 'url') continue
      if (this.hasAcceptedPlaybackControl() && item.type !== 'message' && !immutableMediaDescriptor(item)) continue
      if (approvedFuture && !required.has(item) && !approvedFuture.has(item)) continue
      if (!item.mediaId) {
        continue
      }

      const source =
        snapshot.emergencyItem === item
          ? 'EMERGENCY'
          : snapshot.defaultItem === item
            ? 'DEFAULT_MEDIA'
            : 'SNAPSHOT'

      const cacheUrl = item.remoteUrl

      if (!cacheUrl) {
        continue
      }

      prefetchItems.push({
        mediaId: this.hasAcceptedPlaybackControl() || immutableMediaDescriptor(item) ? buildRevisionedCacheKey(item.mediaId, item.sha256) : item.mediaId,
        url: cacheUrl,
        sha256: item.sha256,
        expectedSize: immutableMediaDescriptor(item)?.size,
        signal: this.hasAcceptedPlaybackControl() && !required.has(item) ? future.signal : undefined,
        contentType:
          typeof item.meta?.['content_type'] === 'string' ? String(item.meta?.['content_type']) : undefined,
        source,
        snapshotId: snapshot.snapshotId,
        scheduleId: snapshot.scheduleId,
        playbackMode: source === 'EMERGENCY' ? 'emergency' : source === 'DEFAULT_MEDIA' ? 'default' : 'normal',
      })
    }

    try {
      await cacheManager.prefetch(prefetchItems.filter(item => !item.signal))
      if (generation === this.refreshGeneration && !future.signal.aborted) {
        const futureWork = prefetchItems.filter(item => item.signal)
        if (futureWork.length) void cacheManager.prefetch(futureWork).catch(error => {
          if (!future.signal.aborted) logger.warn({ error }, 'Future immutable media preparation is incomplete')
        })
      }
    } catch (error) {
      if (error instanceof CacheError && error.details?.['reason'] === 'URL_EXPIRED') {
        throw error
      }
      logger.warn({ error }, 'Failed to prefetch snapshot media')
    }

    return await this.requiredSnapshotMediaIsReady(snapshot)
  }

  private async requiredSnapshotMediaIsReady(snapshot: NormalizedSnapshot, options: { waitForPreparation?: boolean } = {}): Promise<boolean> {
    if (snapshot.invalidLiveControls) return false
    const activeWindow = evaluateScheduleWindows(snapshot.scheduleWindows, this.getServerNowMs()).activeWindow
    const liveWindows = this.hasAcceptedPlaybackControl() ? this.authority?.selection.kind === 'scheduled' && activeWindow?.live ? [activeWindow] : [] : snapshot.scheduleWindows
    for (const window of liveWindows) {
      if (window.live && options.waitForPreparation === false && this.livePreparing.has(this.liveKey(window.live))) return false
      if (window.live && !(await this.prepareLiveFallback(window.live, { download: false, force: true })).ready) return false
    }
    const cacheManager = getCacheManager()
    const scheduledItems = [
      ...snapshot.items,
      ...snapshot.scheduleWindows.flatMap((window) => window.items),
    ]
    const requiredKeys = new Set<string>()
    const strictItems: Array<{ key: string; sha256: string; size: number }> = []
    const selectedItems = this.hasAcceptedPlaybackControl() ? this.currentRequiredItems(snapshot)
      : [...scheduledItems, snapshot.defaultItem, snapshot.emergencyItem].filter(Boolean) as TimelineItem[]
    for (const item of selectedItems) {
      if (item.type === 'message' || item.type === 'url') {
        continue
      }
      if (!item.mediaId) {
        return false
      }
      const descriptor = immutableMediaDescriptor(item)
      if (this.hasAcceptedPlaybackControl() || descriptor) {
        if (!descriptor) return false
        strictItems.push({ key: buildRevisionedCacheKey(item.mediaId, descriptor.sha256), ...descriptor })
        continue
      }
      requiredKeys.add(item.mediaId)
    }
    if (strictItems.length || this.hasAcceptedPlaybackControl()) {
      let index = 0, ready = true
      const worker = async () => {
        while (index < strictItems.length) {
          const item = strictItems[index++]!
          if (!await cacheManager.getVerified(item.key, item.sha256, item.size, undefined, { waitForWrites: options.waitForPreparation !== false })) ready = false
        }
      }
      await Promise.all(Array.from({ length: Math.min(10, getConfigManager().getConfig().cache.prefetchConcurrency, strictItems.length) }, worker))
      if (!ready) return false
    }
    const readiness = await Promise.all([...requiredKeys].map((cacheKey) => cacheManager.has(cacheKey)))
    return readiness.every(Boolean)
  }

  private releaseOrdinaryPin(): void {
    this.futurePreparation?.abort()
    for (const owner of this.ordinaryPins.values()) getCacheManager().releasePublishedOccurrence(owner)
    this.ordinaryPins.clear()
  }

  private async pinOrdinarySnapshot(snapshot: NormalizedSnapshot): Promise<boolean> {
    const control = this.authority
    if (!control) return false // A persisted watermark is not fresh authority.
    const required = new Set(this.currentRequiredItems(snapshot))
    const validId = (id?: string): id is string => Boolean(id && /^[a-f0-9-]{36}$/i.test(id))
    const groups: Array<{ owner: PublishedCachePinOwner; assets: CachePinAsset[]; protectKeys: string[] }> = []
    const manifest = [...snapshot.items, ...snapshot.scheduleWindows.filter(window => !window.live).flatMap(window => window.items)]
    if (validId(snapshot.publishId) && validId(snapshot.snapshotId)) groups.push({ owner: { publishId: snapshot.publishId, scheduleItemId: snapshot.snapshotId }, assets: [], protectKeys: [] })
    const manifestGroup = groups[0]
    for (const item of manifest) {
      if (item.type === 'message' || item.type === 'url') continue
      const descriptor = immutableMediaDescriptor(item)
      if (!descriptor || !item.mediaId || !manifestGroup) { if (required.has(item)) return false; else continue }
      const cacheKey = buildRevisionedCacheKey(item.mediaId, descriptor.sha256)
      manifestGroup.assets.push({ cacheKey, ...descriptor })
      if (required.has(item)) manifestGroup.protectKeys.push(cacheKey)
    }
    const future = this.nextRequiredItems(snapshot)
    for (const item of [snapshot.defaultItem, snapshot.emergencyItem]) {
      if (!item || item.type === 'message' || item.type === 'url' || (!required.has(item) && !future.has(item))) continue
      const descriptor = immutableMediaDescriptor(item)
      if (!descriptor || !item.mediaId) { if (required.has(item)) return false; else continue }
      const identity = item === snapshot.defaultItem ? control.selection.kind === 'default' ? control.selection : control.next_selection?.selection
        : control.selection.kind === 'emergency' ? control.selection : control.next_selection?.selection
      if (!identity) continue
      const hash = createHash('sha256').update(playbackSelectionKey(identity)).digest('hex')
      const selectionId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
      const cacheKey = buildRevisionedCacheKey(item.mediaId, descriptor.sha256)
      groups.push({ owner: { publishId: control.epoch, scheduleItemId: selectionId }, assets: [{ cacheKey, ...descriptor }], protectKeys: required.has(item) ? [cacheKey] : [] })
    }
    const next = new Map<string, PublishedCachePinOwner>()
    try {
      for (const group of groups.filter(group => group.assets.length)) {
        const key = `${group.owner.publishId}:${group.owner.scheduleItemId}`
        void getCacheManager().pinPublishedOccurrence(group.owner, group.assets, { retainMissing: true, protectKeys: group.protectKeys })
          .catch(error => logger.warn({ error }, 'Immutable snapshot pin verification incomplete'))
        next.set(key, group.owner)
      }
    } catch (error) {
      for (const [key, owner] of next) if (!this.ordinaryPins.has(key)) getCacheManager().releasePublishedOccurrence(owner)
      throw error
    }
    for (const [key, owner] of this.ordinaryPins) if (!next.has(key)) getCacheManager().releasePublishedOccurrence(owner)
    this.ordinaryPins = next
    return true
  }

  private nextRequiredItems(snapshot: NormalizedSnapshot): Set<TimelineItem> {
    const next = this.authority?.next_selection
    if (!next) return new Set()
    const selection = next.selection
    if (selection.kind === 'scheduled' && snapshot.publishId === selection.publish_id && snapshot.snapshotId === selection.snapshot_id) {
      return new Set(snapshot.scheduleWindows.filter(window => Date.parse(window.startAt!) === Date.parse(next.starts_at) && Date.parse(window.endAt!) === Date.parse(next.ends_at)).flatMap(window => window.items))
    }
    if (selection.kind === 'default' && snapshot.defaultItem?.mediaId === selection.media_id && snapshot.defaultItem.meta?.['default_media_version'] === selection.version) return new Set([snapshot.defaultItem])
    if (selection.kind === 'emergency' && snapshot.emergencyItem?.id === selection.emergency_id && snapshot.emergencyItem.meta?.['emergency_version'] === selection.version) return new Set([snapshot.emergencyItem])
    return new Set()
  }

  private currentRequiredItems(snapshot: NormalizedSnapshot): TimelineItem[] {
    const control = this.authority
    if (control?.selection.kind === 'empty') return []
    if (control?.selection.kind === 'default') return snapshot.defaultItem?.mediaId === control.selection.media_id && snapshot.defaultItem.meta?.['default_media_version'] === control.selection.version ? [snapshot.defaultItem] : []
    if (control?.selection.kind === 'emergency') return snapshot.emergencyItem?.id === control.selection.emergency_id && snapshot.emergencyItem.meta?.['emergency_version'] === control.selection.version ? [snapshot.emergencyItem] : []
    if (!control && snapshot.emergencyActive && snapshot.emergencyItem) return [snapshot.emergencyItem]
    const active = evaluateScheduleWindows(snapshot.scheduleWindows, this.getServerNowMs()).activeWindow
    return active ? active.items : snapshot.items.length ? snapshot.items : snapshot.defaultItem ? [snapshot.defaultItem] : []
  }

  private async buildPlaylist(snapshot: NormalizedSnapshot, _fallbackMode: PlaybackMode, options: { waitForPreparation?: boolean } = {}): Promise<PlaybackPlaylist> {
    const authority = this.authority
    if (authority) {
      if (this.authorityBoundaryDeadline !== undefined && performance.now() >= this.authorityBoundaryDeadline) {
        return { mode: 'empty', items: [], unavailableReason: 'Awaiting fresh schedule boundary authority' }
      }
      if (authority.selection.kind === 'empty') return { mode: 'empty', items: [] }
      if (authority.selection.kind === 'default') return { mode: 'default', items: snapshot.defaultItem?.mediaId === authority.selection.media_id && snapshot.defaultItem.meta?.['default_media_version'] === authority.selection.version ? await this.attachLocalMedia([snapshot.defaultItem], options) : [] }
      if (authority.selection.kind === 'scheduled' && (snapshot.publishId !== authority.selection.publish_id || snapshot.snapshotId !== authority.selection.snapshot_id)) {
        return { mode: 'empty', items: [], unavailableReason: 'Snapshot does not match current authority' }
      }
      if (authority.selection.kind === 'emergency' && (snapshot.emergencyItem?.id !== authority.selection.emergency_id || snapshot.emergencyItem?.meta?.['emergency_version'] !== authority.selection.version)) {
        return { mode: 'emergency', items: [], unavailableReason: 'Current emergency media is unavailable' }
      }
    }
    let mode: PlaybackMode = 'normal'
    let items: TimelineItem[] = []
    let nextTransitionAt: number | undefined
    let live: LiveOccurrence | undefined
    let unavailableReason: string | undefined
    const emergencyExpiresAtMs = snapshot.emergencyExpiresAt ? Date.parse(snapshot.emergencyExpiresAt) : Number.NaN
    const allowEmergency = !authority || authority.selection.kind === 'emergency'
    const emergencyItem =
      allowEmergency && snapshot.emergencyItem &&
      (!Number.isFinite(emergencyExpiresAtMs) || emergencyExpiresAtMs > this.getServerNowMs())
        ? snapshot.emergencyItem
        : undefined

    this.reconcileLiveOwners(snapshot)
    if (allowEmergency && snapshot.emergencyActive && (!Number.isFinite(emergencyExpiresAtMs) || emergencyExpiresAtMs > this.getServerNowMs()) && !emergencyItem) {
      mode = 'emergency'; items = []; unavailableReason = 'EMERGENCY_CONTENT_UNAVAILABLE'
      nextTransitionAt = Number.isFinite(emergencyExpiresAtMs) ? emergencyExpiresAtMs : undefined
    } else if (snapshot.invalidLiveControls && !emergencyItem) {
      mode = 'live'; items = []; unavailableReason = 'INVALID_LIVE_WINDOW'
    } else if (snapshot.contentState === 'empty' && !emergencyItem) {
      mode = 'empty'
      items = []
    } else if (snapshot.contentState === 'default' && !emergencyItem) {
      if (snapshot.defaultItem) {
        mode = 'default'
        items = await this.attachLocalMedia([snapshot.defaultItem], options)
      } else {
        mode = 'empty'
        items = []
      }
    } else if (emergencyItem) {
      mode = 'emergency'
      items = await this.attachLocalMedia([emergencyItem], options)
      nextTransitionAt =
        snapshot.emergencyExpiresAt && Number.isFinite(Date.parse(snapshot.emergencyExpiresAt))
          ? Date.parse(snapshot.emergencyExpiresAt)
          : undefined
    } else if (snapshot.scheduleWindows.length > 0) {
      const evaluation = evaluateScheduleWindows(snapshot.scheduleWindows, this.getServerNowMs())
      nextTransitionAt = evaluation.nextTransitionAt

      if (evaluation.activeWindow?.live) {
        mode = 'live'
        live = evaluation.activeWindow.live
        const prepared = this.getPreparedLiveFallback(live)
        items = prepared.ready ? this.buildLayoutSceneItems(evaluation.activeWindow, prepared.items, snapshot.scheduleId, snapshot.snapshotId, snapshot.publishId) : []
        unavailableReason = prepared.ready ? undefined : prepared.reason ?? 'FALLBACK_NOT_READY'
      } else if (evaluation.activeWindow && evaluation.items.length > 0) {
        mode = 'normal'
        const hydratedWindowItems = await this.attachLocalMedia(evaluation.items, options)
        items = this.buildLayoutSceneItems(
          evaluation.activeWindow,
          hydratedWindowItems,
          snapshot.scheduleId,
          snapshot.snapshotId,
          snapshot.publishId
        )
      } else if (snapshot.defaultItem) {
        mode = 'default'
        items = await this.attachLocalMedia([snapshot.defaultItem], options)
      } else {
        mode = 'empty'
        items = []
      }
    } else if (snapshot.items.length > 0) {
      mode = 'normal'
      items = await this.attachLocalMedia(snapshot.items, options)
    } else if (snapshot.defaultItem) {
      mode = 'default'
      items = await this.attachLocalMedia([snapshot.defaultItem], options)
    } else {
      mode = 'empty'
      items = []
    }

    const signedUrlRefreshAt = this.findSignedUrlRefreshAt(snapshot)
    const forceRefreshAt = signedUrlRefreshAt && (!nextTransitionAt || signedUrlRefreshAt < nextTransitionAt)
      ? signedUrlRefreshAt
      : undefined
    this.scheduleLocalEvaluation(snapshot, forceRefreshAt ?? nextTransitionAt, Boolean(forceRefreshAt))
    if (this.hasAcceptedPlaybackControl() && !items.length && (mode === 'normal' || mode === 'emergency' || mode === 'default')) unavailableReason = 'Current authorized media is unavailable'

    return {
      mode,
      items,
      scheduleId: snapshot.scheduleId,
      snapshotId: snapshot.snapshotId,
      publishId: snapshot.publishId,
      lastSnapshotAt: snapshot.fetchedAt,
      ...(live ? { live } : {}),
      ...(unavailableReason ? { unavailableReason } : {}),
    }
  }

  private recordAppliedSnapshot(snapshot: NormalizedSnapshot, sendImmediately: boolean): void {
    if (!snapshot.publishId || !snapshot.snapshotId) {
      return
    }
    const heartbeat = getHeartbeatService()
    heartbeat.setAppliedSnapshot(snapshot.publishId, snapshot.snapshotId)
    if (sendImmediately) {
      void heartbeat.sendImmediate().catch((error) => {
        logger.warn(
          { error, publishId: snapshot.publishId, snapshotId: snapshot.snapshotId },
          'Immediate applied-snapshot heartbeat failed; the next heartbeat will retry'
        )
      })
    }
  }

  private clearAppliedSnapshot(): void {
    getHeartbeatService().clearAppliedSnapshot()
  }

  private scheduleLocalEvaluation(snapshot: NormalizedSnapshot, nextTransitionAt?: number, forceRefresh = false): void {
    if (this.evaluationTimer) {
      clearTimeout(this.evaluationTimer)
      this.evaluationTimer = undefined
    }
    // Complete-control clients refresh/fence at the signed boundary. An old
    // cached window may not activate a future publication removed by a newer
    // control revision while replacement payload retrieval is unavailable.
    if (this.authority && !forceRefresh) return

    if (!nextTransitionAt || !Number.isFinite(nextTransitionAt)) {
      return
    }

    const remainingMs = nextTransitionAt - this.getServerNowMs()
    // Schedule boundaries are authoritative and must be applied immediately
    // when already due. Signed-URL refreshes keep a small floor so a backend
    // returning the same expired URL cannot create a tight refresh loop.
    if (!forceRefresh && remainingMs <= 0) {
      const immediateKey = `${snapshot.snapshotId || 'snapshot'}:${nextTransitionAt}`
      if (this.lastImmediateEvaluationKey === immediateKey) {
        logger.warn({ immediateKey }, 'Skipping repeated expired snapshot boundary evaluation')
        return
      }
      this.lastImmediateEvaluationKey = immediateKey
    } else if (remainingMs > 0) {
      this.lastImmediateEvaluationKey = undefined
    }

    const delayMs = forceRefresh ? Math.max(250, remainingMs) : Math.max(0, remainingMs)
    this.evaluationTimer = setTimeout(() => {
      if (forceRefresh) {
        void this.refreshSnapshot({ force: true })
        return
      }
      void this.rebuildFromCachedSnapshot(snapshot.snapshotId)
    }, delayMs)
  }

  private findSignedUrlRefreshAt(snapshot: NormalizedSnapshot): number | undefined {
    const urls = new Set<string>()
    const collect = (item?: TimelineItem) => {
      if (!item || item.type === 'url') return
      if (item.remoteUrl) urls.add(item.remoteUrl)
      const fallback = item.meta?.['fallback_url']
      if (typeof fallback === 'string') urls.add(fallback)
    }
    snapshot.items.forEach(collect)
    snapshot.scheduleWindows.forEach((window) => window.items.forEach(collect))
    snapshot.scheduleWindows.forEach(window => window.live?.downloads.forEach(download => urls.add(download.url)))
    collect(snapshot.defaultItem)
    collect(snapshot.emergencyItem)

    const candidates: number[] = []
    for (const rawUrl of urls) {
      try {
        const url = new URL(rawUrl)
        const date = url.searchParams.get('X-Amz-Date') ?? url.searchParams.get('x-amz-date')
        const expires = Number(url.searchParams.get('X-Amz-Expires') ?? url.searchParams.get('x-amz-expires'))
        if (!date || !Number.isFinite(expires)) continue
        const match = date.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/)
        if (!match) continue
        const issuedAt = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]))
        const refreshAt = issuedAt + expires * 1000 - 60_000
        // Keep already-expired signatures in the candidate set. The scheduler
        // clamps past boundaries to a near-immediate refresh, which prevents a
        // persisted representation ETag from validating otherwise stale URLs
        // after a player restart.
        if (Number.isFinite(refreshAt)) candidates.push(refreshAt)
      } catch {
        // Non-URL and non-S3 media sources do not need signature refresh scheduling.
      }
    }
    return candidates.length > 0 ? Math.min(...candidates) : undefined
  }

  private async rebuildFromCachedSnapshot(expectedSnapshotId?: string): Promise<void> {
    if (!this.currentSnapshot) {
      return
    }

    if (expectedSnapshotId && this.currentSnapshot.snapshotId && expectedSnapshotId !== this.currentSnapshot.snapshotId) {
      return
    }

    const snapshot = this.currentSnapshot, generation = this.refreshGeneration
    const playlist = await this.buildPlaylist(snapshot, 'offline')
    if (generation !== this.refreshGeneration || this.currentSnapshot !== snapshot) return
    this.currentPlaylist = playlist
    this.emit('playlist-updated', playlist)
  }

  private async attachLocalMedia(items: TimelineItem[], options: { waitForPreparation?: boolean } = {}): Promise<TimelineItem[]> {
    const cacheManager = getCacheManager()

    const hydrated: TimelineItem[] = []
    for (const item of items) {
      if (item.type === 'url') {
        hydrated.push({ ...item, remoteUrl: undefined, localPath: undefined, localUrl: undefined, meta: { name: item.meta?.['name'] } })
        continue
      }
      const mediaId = item.mediaId || item.objectKey
      const contentType =
        typeof item.meta?.['content_type'] === 'string' ? String(item.meta?.['content_type']) : undefined
      let localPath: string | undefined
      const descriptor = immutableMediaDescriptor(item)
      const strict = (this.hasAcceptedPlaybackControl() || Boolean(descriptor)) && item.type !== 'message'
      const cacheKey = strict && descriptor && mediaId ? buildRevisionedCacheKey(mediaId, descriptor.sha256) : mediaId
      if (mediaId) {
        localPath = strict ? descriptor && await cacheManager.getVerified(cacheKey!, descriptor.sha256, descriptor.size, contentType, { waitForWrites: options.waitForPreparation !== false })
          : await cacheManager.get(mediaId, contentType, { waitForWrites: options.waitForPreparation !== false })
      }
      if (strict && !localPath) return []

      if (!localPath && item.type !== 'message') {
        logger.warn({ mediaId }, 'Media not cached, keeping remote playback source')
      }

      const fallbackRevision =
        typeof item.meta?.['fallback_revision'] === 'string'
          ? String(item.meta?.['fallback_revision'])
          : undefined
      const fallbackLocalUrl = localPath
        ? `${pathToFileURL(localPath).toString()}${fallbackRevision ? `?revision=${encodeURIComponent(fallbackRevision)}` : ''}`
        : undefined

      hydrated.push({
        ...item,
        ...(strict ? { remoteUrl: undefined } : {}),
        localPath,
        localUrl: fallbackLocalUrl,
        meta: strict ? { ...item.meta, cache_key: cacheKey } : item.meta,
      })
    }

    return hydrated
  }

  private buildLayoutSceneItems(
    window: NormalizedScheduleWindow,
    items: TimelineItem[],
    scheduleId?: string,
    snapshotId?: string,
    publishId?: string,
  ): TimelineItem[] {
    const scheduledItems = this.addScheduleWindowMeta(window, items, scheduleId, snapshotId, publishId)
    const slots = this.extractLayoutSlots(window)
    if (slots.length === 0) {
      return scheduledItems
    }

    const itemsBySlot = new Map<string, TimelineItem[]>()
    for (const item of scheduledItems) {
      const slotId = typeof item.meta?.['slotId'] === 'string' ? String(item.meta?.['slotId']) : undefined
      if (!slotId) {
        return scheduledItems
      }
      const bucket = itemsBySlot.get(slotId) || []
      bucket.push(item)
      itemsBySlot.set(slotId, bucket)
    }

    const sceneSlots = slots
      .map((slot) => {
        const slotId = slot.id || slot.slot_id
        if (!slotId) {
          return null
        }

        const slotItems = itemsBySlot.get(slotId) || []
        if (slotItems.length === 0) {
          return null
        }

        return {
          id: slotId,
          bounds: {
            x: slot.x ?? 0,
            y: slot.y ?? 0,
            w: slot.w ?? slot.width ?? 1,
            h: slot.h ?? slot.height ?? 1,
            zIndex: slot.zIndex ?? slot.z_index,
          },
          items: slotItems,
        }
      })
      .filter(Boolean) as LayoutScene['slots']

    if (sceneSlots.length === 0) {
      return items
    }

    const nowMs = this.getServerNowMs()
    const endAtMs = window.endAt ? Date.parse(window.endAt) : Number.NaN
    // The scene item is the main-process hard-stop guard. Preserve the real
    // remaining window even in the final sub-second interval so the scheduler
    // cannot extend playback by the old one-second minimum.
    const remainingMs = Number.isFinite(endAtMs) ? Math.max(1, endAtMs - nowMs) : 10000

    const scene: LayoutScene = {
      layoutId: window.layout?.id,
      layoutName: window.layout?.name,
      aspectRatio: window.layout?.aspect_ratio,
      startsAt: window.startAt,
      endsAt: window.endAt,
      serverTimeOffsetMs: this.serverClockOffsetMs,
      slots: sceneSlots,
    }

    return [
      {
        id: `scene:${window.id}`,
        type: 'scene',
        displayMs: remainingMs,
        fit: 'contain',
        muted: true,
        loop: false,
        transitionDurationMs: 0,
        meta: {
          source: 'schedule',
          scheduleId,
          snapshotId,
          publishId,
          presentationId: window.presentationId,
          presentationName: window.presentationName,
          layout: window.layout,
          scene,
        },
      },
    ]
  }

  private addScheduleWindowMeta(
    window: NormalizedScheduleWindow,
    items: TimelineItem[],
    scheduleId?: string,
    snapshotId?: string,
    publishId?: string,
  ): TimelineItem[] {
    return items.map((item) => ({
      ...item,
      meta: {
        ...(item.meta ?? {}),
        source: 'schedule',
        scheduleId,
        snapshotId,
        publishId,
        presentationId: window.presentationId,
        presentationName: window.presentationName,
        scheduleWindowId: window.id,
        scheduleWindowStartsAt: window.startAt,
        scheduleWindowEndsAt: window.endAt,
        serverTimeOffsetMs: this.serverClockOffsetMs,
      },
    }))
  }

  private extractLayoutSlots(window: NormalizedScheduleWindow): LayoutSlotSpec[] {
    const spec = window.layout?.spec
    if (!spec || typeof spec !== 'object') {
      return []
    }

    const slots = (spec as { slots?: unknown[] }).slots
    return Array.isArray(slots) ? (slots as LayoutSlotSpec[]) : []
  }

  private async applyOfflineFallback(reason?: string): Promise<PlaybackPlaylist> {
    this.lastError = reason

    if (this.currentSnapshot) {
      const snapshot = this.currentSnapshot, generation = this.refreshGeneration
      const playlist = await this.buildPlaylist(snapshot, 'offline')
      if (generation !== this.refreshGeneration || this.currentSnapshot !== snapshot) return this.currentPlaylist ?? { mode: 'empty', items: [] }
      const effectivePlaylist =
        playlist.mode === 'empty' && snapshot.contentState === 'scheduled'
          ? {
              ...playlist,
              mode: 'offline' as PlaybackMode,
            }
          : playlist
      this.currentPlaylist = effectivePlaylist
      this.emit('playlist-updated', effectivePlaylist)
      return effectivePlaylist
    }

    const playlist: PlaybackPlaylist = {
      mode: 'offline',
      items: [],
      lastSnapshotAt: this.currentPlaylist?.lastSnapshotAt,
    }
    this.currentPlaylist = playlist
    this.emit('playlist-updated', playlist)
    return playlist
  }

  private async applyIntentionalNoContent(
    snapshot: NormalizedSnapshot | undefined,
    contentState: 'default' | 'empty',
    reason?: string
  ): Promise<PlaybackPlaylist> {
    this.lastError = reason
    if (this.evaluationTimer) {
      clearTimeout(this.evaluationTimer)
      this.evaluationTimer = undefined
    }

    const nextSnapshot =
      snapshot ??
      ({
        contentState,
        items: [],
        scheduleWindows: [],
        mediaUrlMap: {},
        fetchedAt: new Date().toISOString(),
      } as NormalizedSnapshot)

    this.currentSnapshot = nextSnapshot
    const generation = this.refreshGeneration
    const playlist = await this.buildPlaylist(nextSnapshot, 'normal')
    if (generation !== this.refreshGeneration || this.currentSnapshot !== nextSnapshot) return this.currentPlaylist ?? { mode: 'empty', items: [] }
    this.currentPlaylist = playlist
    this.clearAppliedSnapshot()
    this.emit('playlist-updated', playlist)
    return playlist
  }

  private updateServerClock(serverTime?: string): void {
    if (!serverTime) {
      return
    }

    const serverMs = Date.parse(serverTime)
    if (!Number.isFinite(serverMs)) {
      return
    }

    this.serverClockOffsetMs = serverMs - Date.now()
  }

  private getServerNowMs(): number {
    return Date.now() + this.serverClockOffsetMs
  }

  private scheduleNextPoll(intervalMs: number): void {
    if (!this.isPolling) {
      return
    }

    if (this.pollInterval) {
      clearTimeout(this.pollInterval)
    }

    const jitter = intervalMs * 0.15 * (Math.random() * 2 - 1)
    const delayMs = Math.max(1000, Math.round(intervalMs + jitter))
    this.pollInterval = setTimeout(() => {
      this.refreshSnapshot()
        .catch((error) => {
          logger.error({ error }, 'Snapshot poll failed')
        })
        .finally(() => {
          this.scheduleNextPoll(intervalMs)
        })
    }, delayMs)
  }
}

// Singleton instance
let snapshotManager: SnapshotManager | null = null

export function getSnapshotManager(): SnapshotManager {
  if (!snapshotManager) {
    snapshotManager = new SnapshotManager()
  }
  return snapshotManager
}

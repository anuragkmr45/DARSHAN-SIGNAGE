import { app } from 'electron'
import { getLogger } from '../../common/logger'
import { getConfigManager } from '../../common/config'
import { Command, CommandResult, CommandSource, CommandType, DeviceApiError } from '../../common/types'
import { ExponentialBackoff } from '../../common/utils'
import { getHttpClient } from './network/http-client'
import { getRequestQueue } from './network/request-queue'
import { getPairingService } from './pairing-service'
import { getSnapshotManager } from './snapshot-manager'
import { getCacheManager } from './cache/cache-manager'
import { getScreenshotService } from './screenshot-service'
import { getDeviceStateStore } from './device-state-store'
import { getLifecycleEvents } from './lifecycle-events'
import { getDefaultMediaService } from './settings/default-media-service'
import { getPlayerMetrics } from './telemetry/player-metrics'
import { getDisplayManager } from './display-manager'

const logger = getLogger('command-processor')

const HEARTBEAT_STALE_MULTIPLIER = 2
const FALLBACK_POLL_JITTER_FACTOR = 0.2
// A deterministic sub-second spread keeps a large fleet from synchronising
// identical refresh work while preserving the publish-to-render latency budget.
// Never use Math.random() here: retry timing must be reproducible and an
// ordinary refresh must not spend several seconds waiting before it starts.
const REFRESH_COMMAND_STAGGER_MAX_MS = 750
const MAX_ACTIVE_COMMAND_EXECUTIONS = 4
const MAX_PENDING_COMMAND_EXECUTIONS = 64
type CommandDelivery = Pick<Command, 'deliveryToken' | 'attemptCount' | 'leaseExpiresAt'>
type CommandRun = {
  command: Command; source: CommandSource; identity: string; latest: CommandDelivery; candidates: CommandDelivery[]
  mode: 'execute' | 'reuse' | 'uncertain'; result?: CommandResult
  accepted: Promise<void>; complete: Promise<void>; accept: () => void; reject: (error: unknown) => void; finish: () => void
}
type CommandAckStatus = 'acknowledged' | 'queued' | 'retired' | 'auth_failure' | 'unpaired'

export class CommandProcessor {
  private pollTimer?: NodeJS.Timeout
  private isPolling = false
  private commandRuns = new Map<string, CommandRun>()
  private pendingExecutions: CommandRun[] = []
  private activeExecutions = 0
  private commandHistory: Map<string, CommandResult> = new Map()
  private maxHistorySize = 100
  private rateLimitMap: Map<CommandType, number> = new Map()
  private rateLimitWindowMs = 60000
  private fallbackPollBackoff = this.createFallbackPollBackoff()
  private realtimeHealthy = false
  private lastCommandCheckAt = 0

  start(): void {
    if (this.isPolling) {
      return
    }

    this.isPolling = true
    this.fallbackPollBackoff = this.createFallbackPollBackoff()
    this.scheduleNextEvaluation(0)
  }

  stop(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = undefined
    }
    this.isPolling = false
    this.fallbackPollBackoff = this.createFallbackPollBackoff()
  }

  async ingestCommands(rawCommands: Command[], source: CommandSource): Promise<void> {
    for (const rawCommand of rawCommands) {
      const run = this.scheduleCommand(this.normalizeCommand(rawCommand), source)
      await run.accepted
      await run.complete
    }
  }

  /** Heartbeat/replay waits for durable acceptance, never a long media effect. */
  async acceptCommands(rawCommands: Command[], source: CommandSource): Promise<void> {
    for (const raw of rawCommands) await this.scheduleCommand(this.normalizeCommand(raw), source).accepted
  }

  async whenIdle(): Promise<void> {
    while (this.commandRuns.size) await Promise.all([...this.commandRuns.values()].map(run => run.complete))
  }

  async pollNow(source: CommandSource = 'poll'): Promise<void> {
    await this.pollCommands(source)
  }

  /** A successful heartbeat carries the same command delta as /commands. */
  markHeartbeatCommandCheck(atMs = Date.now()): void {
    this.lastCommandCheckAt = atMs
    if (this.isPolling && this.realtimeHealthy) {
      this.scheduleNextEvaluation(0)
    }
  }

  setRealtimeHealthy(healthy: boolean): void {
    this.realtimeHealthy = healthy
    if (!healthy) {
      this.fallbackPollBackoff = this.createFallbackPollBackoff()
    }
    if (this.isPolling) {
      this.scheduleNextEvaluation(0)
    }
  }

  isRealtimeHealthy(): boolean {
    return this.realtimeHealthy
  }

  private async pollCommands(source: CommandSource = 'poll'): Promise<void> {
    const deviceId = getPairingService().getDeviceId()
    if (!deviceId) {
      return
    }

    try {
      const httpClient = getHttpClient()
      const response = await httpClient.get<{ commands: Command[] }>(`/api/v1/device/${deviceId}/commands`, {
        retryPolicy: {
          maxAttempts: 3,
          baseDelayMs: 2000,
          maxDelayMs: 30000,
        },
      })
      await this.acceptCommands(response.commands || [], source)
      this.lastCommandCheckAt = Date.now()
    } catch (error) {
      if (
        error instanceof DeviceApiError &&
        (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND')
      ) {
        getLifecycleEvents().emitRuntimeAuthFailure({
          source: 'command-poll',
          error,
        })
        return
      }

      logger.error({ error }, 'Failed to poll commands')
      throw error
    }
  }

  private scheduleNextEvaluation(delayMs: number): void {
    if (!this.isPolling) {
      return
    }

    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
    }

    this.pollTimer = setTimeout(
      () => {
        void this.evaluatePollingState()
      },
      Math.max(0, Math.round(delayMs))
    )
  }

  private async evaluatePollingState(): Promise<void> {
    if (!this.isPolling) {
      return
    }

    const healthyHeartbeatRemainingMs = this.getHealthyHeartbeatDelay()
    if (this.realtimeHealthy && healthyHeartbeatRemainingMs > 0) {
      const safetyPollRemainingMs = this.getSafetyPollRemainingMs()
      if (safetyPollRemainingMs > 0) {
        // The WebSocket has completed HELLO/ACK and heartbeats are current.
        // Do not turn the REST command endpoint into a periodic primary path.
        this.scheduleNextEvaluation(Math.min(safetyPollRemainingMs, healthyHeartbeatRemainingMs))
        return
      }

      try {
        await this.pollCommands('poll')
        // Keep the scheduler correct even when a test double or a future
        // transport implementation owns the actual fetch accounting.
        this.lastCommandCheckAt = Date.now()
        this.fallbackPollBackoff.reset()
        this.scheduleNextEvaluation(Math.min(this.getSafetyPollRemainingMs(), this.getHealthyHeartbeatDelay()))
      } catch {
        this.scheduleNextEvaluation(this.fallbackPollBackoff.getDelay())
      }
      return
    }

    try {
      await this.pollCommands()
      this.fallbackPollBackoff.reset()
      this.scheduleNextEvaluation(this.fallbackPollBackoff.getDelay())
    } catch {
      this.scheduleNextEvaluation(this.fallbackPollBackoff.getDelay())
    }
  }

  private getHealthyHeartbeatDelay(): number {
    const config = getConfigManager().getConfig()
    const staleAfterMs = Math.max(
      config.intervals.heartbeatMs * HEARTBEAT_STALE_MULTIPLIER,
      config.intervals.commandPollMs
    )
    const lastHeartbeatAt = getDeviceStateStore().getState().lastHeartbeatAt
    if (!lastHeartbeatAt) {
      return 0
    }

    const lastHeartbeatTs = Date.parse(lastHeartbeatAt)
    if (Number.isNaN(lastHeartbeatTs)) {
      return 0
    }

    const ageMs = Date.now() - lastHeartbeatTs
    if (ageMs >= staleAfterMs) {
      return 0
    }

    return Math.max(staleAfterMs - ageMs, 1)
  }

  private createFallbackPollBackoff(): ExponentialBackoff {
    const config = getConfigManager().getConfig()
    const baseDelayMs = Math.max(config.intervals.commandPollMs, 5000)
    const maxDelayMs = Math.max(baseDelayMs * 4, config.intervals.heartbeatMs * 4, 60000)
    return new ExponentialBackoff(baseDelayMs, maxDelayMs, 10, FALLBACK_POLL_JITTER_FACTOR)
  }

  private getSafetyPollRemainingMs(): number {
    const config = getConfigManager().getConfig()
    const safetyPollMs = Math.max(config.realtime?.commandSafetyPollMs || config.intervals.commandPollMs, 5000)
    if (!this.lastCommandCheckAt) {
      return 0
    }
    return Math.max(0, this.lastCommandCheckAt + safetyPollMs - Date.now())
  }

  private normalizeCommand(command: Command): Command {
    const payload = command.params || (command as unknown as { payload?: Record<string, unknown> }).payload
    let type = command.type
    if (type === 'TAKE_SCREENSHOT') {
      type = 'SCREENSHOT'
    }
    return {
      ...command,
      type,
      params: payload,
      deliveryToken:
        typeof (command as unknown as { delivery_token?: string }).delivery_token === 'string'
          ? (command as unknown as { delivery_token?: string }).delivery_token
          : command.deliveryToken,
      attemptCount: Number.isSafeInteger((command as any).attempt_count ?? command.attemptCount) && ((command as any).attempt_count ?? command.attemptCount) > 0
        ? (command as any).attempt_count ?? command.attemptCount : undefined,
      leaseExpiresAt: this.validCommandTime((command as any).lease_expires_at ?? command.leaseExpiresAt),
      expiresAt: this.validCommandTime((command as any).expires_at ?? command.expiresAt),
    }
  }

  private validCommandTime(value: unknown): string | undefined {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined
  }

  private reentrant(type: CommandType): boolean { return ['REFRESH', 'REFRESH_SCHEDULE', 'RESYNC', 'PING'].includes(type) }

  private commandIdentity(): string {
    const state = getDeviceStateStore().getState()
    return JSON.stringify([getPairingService().getDeviceId(), state.fingerprint])
  }

  private newerDelivery(next: CommandDelivery, current: CommandDelivery): boolean {
    if (next.attemptCount !== undefined || current.attemptCount !== undefined) {
      if (next.attemptCount === undefined) return false
      if (current.attemptCount === undefined || next.attemptCount !== current.attemptCount) return current.attemptCount === undefined || next.attemptCount > current.attemptCount
    }
    if (next.leaseExpiresAt || current.leaseExpiresAt) {
      if (!next.leaseExpiresAt) return false
      if (!current.leaseExpiresAt || Date.parse(next.leaseExpiresAt) !== Date.parse(current.leaseExpiresAt)) return !current.leaseExpiresAt || Date.parse(next.leaseExpiresAt) > Date.parse(current.leaseExpiresAt)
    }
    return true
  }

  private observeDelivery(run: CommandRun, incoming: CommandDelivery): void {
    const candidate = { deliveryToken: incoming.deliveryToken, attemptCount: incoming.attemptCount, leaseExpiresAt: incoming.leaseExpiresAt }
    const previous = run.candidates.find(item => item.deliveryToken === candidate.deliveryToken)
    if (!previous || this.newerDelivery(candidate, previous)) {
      run.candidates = [...run.candidates.filter(item => item.deliveryToken !== candidate.deliveryToken), candidate].slice(-8)
    }
    if (this.newerDelivery(candidate, run.latest)) run.latest = candidate
  }

  private scheduleCommand(command: Command, source: CommandSource): Pick<CommandRun, 'accepted' | 'complete'> {
    const store = getDeviceStateStore(), running = this.commandRuns.get(command.id)
    if (running) {
      if (running.command.type !== command.type || running.identity !== this.commandIdentity()) throw new Error('Conflicting running command identity')
      this.observeDelivery(running, command)
      getPlayerMetrics().recordCommandOutcome(command.type, source, 'deduplicated')
      const accepted = Promise.all([running.accepted, store.recordCommandSeen(command.id, source, command.deliveryToken)]).then(() => undefined)
      return { ...running, accepted }
    }
    const known = store.getCommandExecution(command.id)
    const acknowledged = (store.getState().recentCommands || []).some(record => record.id === command.id && record.acknowledgedAt &&
      (record.deliveryToken || '') === (command.deliveryToken || ''))
    if (known?.phase === 'COMPLETED' && known.result && acknowledged) {
      getPlayerMetrics().recordCommandOutcome(command.type, source, 'deduplicated')
      return { accepted: Promise.resolve(), complete: Promise.resolve() }
    }
    if (this.commandRuns.size >= MAX_ACTIVE_COMMAND_EXECUTIONS + MAX_PENDING_COMMAND_EXECUTIONS) throw new Error('Command execution queue is full')
    const legacySeen = (store.getState().recentCommands || []).some(record => record.id === command.id)
    const reusable = known?.phase === 'COMPLETED' && known.result && typeof known.result.success === 'boolean' && known.type === command.type
    const uncertain = known?.type && known.type !== command.type || (!this.reentrant(command.type) &&
      (known?.phase === 'RUNNING' || known?.phase === 'UNCERTAIN' || (!known && legacySeen) || (known?.phase === 'COMPLETED' && !reusable)))
    const mode: CommandRun['mode'] = uncertain ? 'uncertain' : reusable ? 'reuse' : 'execute'
    let accept!: () => void, reject!: (error: unknown) => void, finish!: () => void
    const accepted = new Promise<void>((yes, no) => { accept = yes; reject = no })
    const complete = new Promise<void>(yes => { finish = yes })
    const run: CommandRun = { command, source, identity: this.commandIdentity(), latest: command, candidates: [], mode,
      result: mode === 'reuse' ? known!.result : mode === 'uncertain' ? { success: false,
        error: 'Previous execution outcome is uncertain; the action was not repeated', data: { execution_uncertain: true, reexecuted: false }, timestamp: new Date().toISOString() } : undefined,
      accepted, complete, accept, reject, finish }
    if (known?.deliveryToken) this.observeDelivery(run, this.normalizeCommand({ ...command, ...known }))
    this.observeDelivery(run, command)
    this.commandRuns.set(command.id, run)
    void (async () => {
      try {
        await store.recordCommandSeen(command.id, source, command.deliveryToken)
        if (run.identity !== this.commandIdentity()) throw new Error('Command identity changed before acceptance')
        await store.recordCommandExecution({ ...command, ...run.latest }, mode === 'execute' ? 'ACCEPTED' : mode === 'reuse' ? 'COMPLETED' : 'UNCERTAIN', run.result)
        if (run.identity !== this.commandIdentity()) throw new Error('Command identity changed during acceptance')
        this.pendingExecutions.push(run)
        run.accept()
        this.drainExecutions()
      } catch (error) {
        this.commandRuns.delete(command.id)
        run.reject(error); run.finish()
      }
    })()
    return run
  }

  private drainExecutions(): void {
    while (this.activeExecutions < MAX_ACTIVE_COMMAND_EXECUTIONS && this.pendingExecutions.length) {
      const run = this.pendingExecutions.shift()!
      this.activeExecutions++
      void this.executeRun(run).catch(error => logger.error({ error, commandId: run.command.id }, 'Accepted command execution failed')).finally(() => {
        this.activeExecutions--
        if (this.commandRuns.get(run.command.id) === run) this.commandRuns.delete(run.command.id)
        run.finish(); this.drainExecutions()
      })
    }
  }

  private async executeRun(run: CommandRun): Promise<void> {
    const { command, source } = run
    const store = getDeviceStateStore()
    if (run.identity !== this.commandIdentity()) return
    let result = run.result
    if (run.mode === 'execute') {
      let started = false
      try {
        if (command.expiresAt && Date.parse(command.expiresAt) <= Date.now()) {
          result = { success: false, error: 'Command expired before execution', data: { executed: false }, timestamp: new Date().toISOString() }
        } else if (!this.reentrant(command.type) && run.latest.leaseExpiresAt && Date.parse(run.latest.leaseExpiresAt) <= Date.now()) {
          result = { success: false, error: 'Delivery lease expired before execution', data: { executed: false, retryable: true }, timestamp: new Date().toISOString() }
          await this.acknowledgeRun(run, result)
          return // ACCEPTED remains safe to execute only on a fresh redelivery.
        } else {
          await store.recordCommandExecution({ ...command, ...run.latest }, 'RUNNING')
          started = true
          if (run.identity !== this.commandIdentity()) return
          if (this.isRateLimited(command.type)) {
            getPlayerMetrics().recordCommandOutcome(command.type, source, 'rate_limited')
            result = { success: false, error: 'Rate limited', timestamp: new Date().toISOString() }
          } else result = await this.executeAction(command)
        }
        if (run.identity !== this.commandIdentity()) return
        await store.recordCommandExecution({ ...command, ...run.latest }, 'COMPLETED', result)
      } catch (error) {
        result = { success: false, error: started ? 'Command did not produce a durable completion result' : 'RUNNING persistence failed; command was not executed',
          data: { execution_uncertain: started, executed: started ? undefined : false }, timestamp: new Date().toISOString() }
        if (run.identity !== this.commandIdentity()) return
        try { await store.recordCommandExecution({ ...command, ...run.latest }, started ? 'UNCERTAIN' : 'ACCEPTED', result) }
        catch { /* The earlier durable ACCEPTED/RUNNING record remains authoritative after restart. */ }
        logger.error({ error, commandId: command.id }, 'Command outcome persistence failed')
      }
    }
    if (!result || run.identity !== this.commandIdentity()) return
    getPlayerMetrics().recordCommandOutcome(command.type, source, run.mode === 'reuse' ? 'deduplicated' : result.success ? 'success' : 'error')
    this.commandHistory.set(command.id, result)
    if (this.commandHistory.size > this.maxHistorySize) this.commandHistory.delete(this.commandHistory.keys().next().value!)
    await this.acknowledgeRun(run, result)
    this.updateRateLimit(command.type)
  }

  private async acknowledgeRun(run: CommandRun, result: CommandResult): Promise<void> {
    const attempted = new Set<string>()
    while (attempted.size < 8 && run.identity === this.commandIdentity()) {
      const candidate = [run.latest, ...[...run.candidates].reverse()].find(item => !attempted.has(item.deliveryToken || ''))
      if (!candidate) return
      attempted.add(candidate.deliveryToken || '')
      const status = await this.acknowledgeCommand(run.command.id, candidate.deliveryToken, result)
      if (status === 'auth_failure' || status === 'unpaired' || ((status === 'queued' || status === 'acknowledged') && run.latest.deliveryToken === candidate.deliveryToken)) return
    }
  }

  private async executeAction(command: Command): Promise<CommandResult> {
      let result: CommandResult
      switch (command.type) {
        case 'REBOOT':
          result = this.handleReboot()
          break
        case 'REFRESH':
        case 'REFRESH_SCHEDULE':
        case 'RESYNC':
          result = await this.handleRefreshSchedule(command)
          break
        case 'SCREENSHOT':
          result = await this.handleScreenshot()
          break
        case 'SET_SCREENSHOT_INTERVAL':
          result = this.handleSetScreenshotInterval(command)
          break
        case 'TEST_PATTERN':
          result = this.handleTestPattern()
          break
        case 'CLEAR_CACHE':
          result = await this.handleClearCache(command)
          break
        case 'PING':
          result = this.handlePing()
          break
        case 'SET_ACTIVE_DISPLAY':
          result = await this.handleSetActiveDisplay(command)
          break
        default:
          result = {
            success: false,
            error: `Unknown command type: ${command.type}`,
            timestamp: new Date().toISOString(),
          }
      }

      return result
  }

  private handleReboot(): CommandResult {
    setTimeout(() => {
      app.relaunch()
      app.quit()
    }, 2000)

    return {
      success: true,
      message: 'Reboot initiated',
      timestamp: new Date().toISOString(),
    }
  }

  private async handleRefreshSchedule(command: Command): Promise<CommandResult> {
    const reason = typeof command.params?.['reason'] === 'string' ? String(command.params?.['reason']) : undefined
    if (reason !== 'EMERGENCY' && reason !== 'TAKE_DOWN' && reason !== 'DEFAULT_MEDIA') {
      const staggerMs = this.getRefreshCommandStaggerMs(command.id)
      if (staggerMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, staggerMs))
      }
    }
    const outcome = await getSnapshotManager().refreshSnapshotWithOutcome({ force: true })
    try {
      await getDefaultMediaService().refreshNow('refresh-command')
    } catch (error) {
      logger.warn({ error }, 'Default media refresh failed during schedule refresh command')
    }
    return {
      success: outcome.authorityAccepted && outcome.persisted && outcome.mediaReady && !outcome.superseded,
      message: outcome.authorityAccepted && outcome.persisted && outcome.mediaReady && !outcome.superseded ? 'Schedule refreshed' : 'Snapshot refresh incomplete',
      error: outcome.error || (!outcome.authorityAccepted ? 'Snapshot authority was not accepted' : undefined),
      data: { authority_accepted: outcome.authorityAccepted, persisted: outcome.persisted, media_ready: outcome.mediaReady, superseded: outcome.superseded },
      timestamp: new Date().toISOString(),
    }
  }

  private getRefreshCommandStaggerMs(commandId: string): number {
    let hash = 2166136261
    for (const character of commandId) {
      hash ^= character.charCodeAt(0)
      hash = Math.imul(hash, 16777619)
    }
    return (hash >>> 0) % (REFRESH_COMMAND_STAGGER_MAX_MS + 1)
  }

  private async handleScreenshot(): Promise<CommandResult> {
    const objectKey = await getScreenshotService().captureAndUpload()
    return {
      success: true,
      message: 'Screenshot captured',
      data: { objectKey },
      timestamp: new Date().toISOString(),
    }
  }

  private handleSetScreenshotInterval(command: Command): CommandResult {
    const screenshotService = getScreenshotService()
    const enabledParam = command.params?.['enabled']
    if (typeof enabledParam !== 'boolean') {
      return {
        success: false,
        error: 'Missing screenshot enabled flag',
        timestamp: new Date().toISOString(),
      }
    }

    const enabled = enabledParam

    const rawIntervalSeconds = command.params?.['interval_seconds']
    const rawIntervalMilliseconds = command.params?.['interval_ms'] ?? command.params?.['intervalMs']
    const appliedPolicy = screenshotService.applyPolicy({
      enabled,
      interval_seconds: typeof rawIntervalSeconds === 'number' ? rawIntervalSeconds : null,
      interval_ms: typeof rawIntervalMilliseconds === 'number' ? rawIntervalMilliseconds : null,
    })

    if (!enabled) {
      return {
        success: true,
        message: 'Screenshot capture disabled',
        timestamp: new Date().toISOString(),
      }
    }

    if (!appliedPolicy.intervalMs) {
      return {
        success: false,
        error: 'Missing screenshot interval',
        timestamp: new Date().toISOString(),
      }
    }

    return {
      success: true,
      message: `Screenshot interval updated to ${appliedPolicy.intervalMs}ms`,
      timestamp: new Date().toISOString(),
    }
  }

  private handleTestPattern(): CommandResult {
    return {
      success: true,
      message: 'Test pattern command acknowledged',
      timestamp: new Date().toISOString(),
    }
  }

  private async handleClearCache(command: Command): Promise<CommandResult> {
    const force = command.params?.['force'] === true
    await getCacheManager().clear(force)
    return {
      success: true,
      message: 'Cache cleared',
      timestamp: new Date().toISOString(),
    }
  }

  private handlePing(): CommandResult {
    return {
      success: true,
      message: 'Pong',
      data: {
        uptime: process.uptime(),
        version: app.getVersion(),
      },
      timestamp: new Date().toISOString(),
    }
  }

  private async handleSetActiveDisplay(command: Command): Promise<CommandResult> {
    const rawSelection = command.params?.['selection']
    if (!rawSelection || typeof rawSelection !== 'object') {
      return { success: false, error: 'Missing display selection', timestamp: new Date().toISOString() }
    }
    const selection = rawSelection as Record<string, unknown>
    const profile = await getDisplayManager().applyDesiredSelection({
      mode: selection['mode'],
      preferred_key: selection['preferred_key'],
      selection_version: command.params?.['selection_version'],
    })
    return {
      success: profile.output !== null,
      message: profile.output ? `Active display set to ${profile.output.key}` : 'No display is available',
      error: profile.output ? undefined : 'No display is available',
      data: {
        active_display_key: profile.selection.active_key,
        placement: profile.placement,
        fallback_reason: profile.selection.fallback_reason,
      },
      timestamp: new Date().toISOString(),
    }
  }

  private async acknowledgeCommand(
    commandId: string,
    deliveryToken: string | undefined,
    result: CommandResult
  ): Promise<CommandAckStatus> {
    const deviceId = getPairingService().getDeviceId()
    if (!deviceId) {
      getPlayerMetrics().recordCommandAck('skipped_unpaired')
      return 'unpaired'
    }

    const payload = {
      ...(deliveryToken ? { delivery_token: deliveryToken } : {}),
      success: result.success,
      ...(typeof result.error === 'string' && result.error.length > 0 ? { error: result.error } : {}),
      ...(typeof result.message === 'string' && result.message.length > 0 ? { message: result.message } : {}),
      ...(result.data ? { result_payload: result.data, data: result.data } : {}),
      processed_at: result.timestamp,
    }

    try {
      const httpClient = getHttpClient()
      await httpClient.post(`/api/v1/device/${deviceId}/commands/${commandId}/ack`, payload, {
        retryPolicy: {
          maxAttempts: 3,
          baseDelayMs: 2000,
          maxDelayMs: 30000,
        },
      })
      await getDeviceStateStore().recordCommandAcknowledged(commandId, deliveryToken)
      logger.debug({ commandId, success: result.success }, 'Command acknowledged')
      getPlayerMetrics().recordCommandAck('success')
      return 'acknowledged'
    } catch (error) {
      if (error instanceof DeviceApiError && error.code === 'NOT_FOUND') {
        // This endpoint addresses a command/delivery resource. An expired or
        // removed delivery is not evidence that the device identity is bad.
        logger.warn({ commandId }, 'Command acknowledgement resource no longer exists')
        getPlayerMetrics().recordCommandAck('failed')
        return 'retired'
      }
      if (
        error instanceof DeviceApiError &&
        (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN')
      ) {
        getLifecycleEvents().emitRuntimeAuthFailure({
          source: 'command-ack',
          error,
        })
        getPlayerMetrics().recordCommandAck('auth_failure')
        return 'auth_failure'
      }

      const requestQueue = getRequestQueue()
      const queued = await requestQueue.enqueue({
        method: 'POST',
        url: `/api/v1/device/${deviceId}/commands/${commandId}/ack`,
        data: payload,
        maxRetries: 3,
      })
      if (!queued) {
        getPlayerMetrics().recordCommandAck('failed')
        throw new Error('Command acknowledgement retry queue rejected the payload')
      }
      getPlayerMetrics().recordCommandAck('queued')
      return 'queued'
    }
  }

  private shouldSkipRateLimit(commandType: CommandType): boolean {
    return commandType === 'REFRESH' || commandType === 'REFRESH_SCHEDULE' || commandType === 'RESYNC'
  }

  private isRateLimited(commandType: CommandType): boolean {
    if (this.shouldSkipRateLimit(commandType)) {
      return false
    }

    const lastExecution = this.rateLimitMap.get(commandType)
    return lastExecution !== undefined && Date.now() - lastExecution < this.rateLimitWindowMs
  }

  private updateRateLimit(commandType: CommandType): void {
    if (this.shouldSkipRateLimit(commandType)) {
      return
    }

    this.rateLimitMap.set(commandType, Date.now())
  }

  getCommandHistory(): Map<string, CommandResult> {
    return new Map(this.commandHistory)
  }

  isProcessing(commandId: string): boolean {
    return this.commandRuns.has(commandId)
  }
}

let commandProcessor: CommandProcessor | null = null

export function getCommandProcessor(): CommandProcessor {
  if (!commandProcessor) {
    commandProcessor = new CommandProcessor()
  }
  return commandProcessor
}

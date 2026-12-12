import { EventEmitter } from 'events'
import { randomBytes } from 'crypto'
import WebSocket from 'ws'
import { getConfigManager } from '../../common/config'
import { getLogger } from '../../common/logger'
import { CommandType, DeviceApiError, PlayerRealtimeDiagnostics } from '../../common/types'
import { ExponentialBackoff } from '../../common/utils'
import { DEVICE_SOCKET_AUTH_VERSION, getCertificateManager } from './cert-manager'
import { getCommandProcessor } from './command-processor'
import { getDeviceStateStore } from './device-state-store'
import { getHttpClient } from './network/http-client'
import { getPairingService } from './pairing-service'
import { getDefaultMediaService } from './settings/default-media-service'
import { createTransportHttpsAgent } from './network/transport-tls'
import { getSnapshotManager } from './snapshot-manager'
import { buildPlayerCapabilities } from './player-capabilities'
import { getDisplayManager } from './display-manager'
import { getLifecycleEvents } from './lifecycle-events'
import { getSecurePlaybackGuard } from './secure-playback-guard'

const logger = getLogger('realtime-service')
const SOCKET_AUTH_NONCE_BYTES = 16

type RealtimeSocketAuth = Record<string, string>
type RealtimeSocketAuthProvider = () => RealtimeSocketAuth | Promise<RealtimeSocketAuth>
type SocketAuthFallbackReason = 'missing_credentials' | 'signing_failed'

type SocketAuthCertificateManager = {
  hasPrivateKey(): boolean
  areCertificatesPresent(): boolean
  signDeviceSocketAuth(params: { deviceId: string; serial: string; timestamp: string; nonce: string }): Promise<string>
}

export type RealtimeConnectionState = 'disabled' | 'disconnected' | 'connecting' | 'connected'

type RealtimeNotificationType = 'HELLO_ACK' | 'COMMAND_AVAILABLE' | 'RESYNC_REQUIRED' | 'SERVER_TIME' | 'ERROR'

export type RealtimeNotification = {
  type: RealtimeNotificationType
  device_id?: string
  state_version?: number | null
  command_version?: number | null
  command_hint?: {
    command_id?: string | null
    command_type?: CommandType | string | null
    priority?: number | null
    reason?: string | null
  }
  reason?: string
  resources?: string[]
  sent_at?: string
  [key: string]: unknown
}

export type DesiredStateResponse = {
  playback_control?: unknown
  device_id: string
  server_time?: string
  state: {
    state_version: number
    command_version: number
    snapshot_id: string | null
    default_media_version: string | null
    emergency_version: string | null
    last_command_id: string | null
    last_command_type: string | null
    last_command_reason: string | null
    last_changed_reason: string | null
    updated_at: string | null
  }
  resources?: {
    commands?: string
    snapshot?: string
    default_media?: string
  }
  display?: {
    desired_selection?: { mode?: 'PRIMARY' | 'PINNED'; preferred_key?: string | null }
    selection_version?: number
    profile_revision?: number
  }
}

function isDesiredStateResponse(value: unknown): value is DesiredStateResponse {
  if (!value || typeof value !== 'object') return false
  const candidate = value as { device_id?: unknown; state?: Record<string, unknown> }
  const state = candidate.state
  if (typeof candidate.device_id !== 'string' || !state) return false
  if (typeof state['state_version'] !== 'number' || !Number.isFinite(state['state_version'])) return false
  if (typeof state['command_version'] !== 'number' || !Number.isFinite(state['command_version'])) return false
  return [state['snapshot_id'], state['default_media_version'], state['emergency_version']].every(
    (entry) => entry === null || typeof entry === 'string'
  )
}

export interface RealtimeTransport extends EventEmitter {
  connect(): Promise<void>
  disconnect(): void
  sendEvent(event: string, payload: unknown): void
  isConnected(): boolean
}

/** The canonical Engine.IO URL used by both normal runtime and operator diagnostics. */
export function buildRealtimeSocketIoUrl(baseUrl: string): string {
  const parsed = new URL(baseUrl)
  parsed.protocol = parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 'wss:' : 'ws:'
  parsed.pathname = '/socket.io/'
  parsed.search = 'EIO=4&transport=websocket'
  parsed.hash = ''
  return parsed.toString()
}

function buildLegacyRealtimeSocketAuth(deviceId: string, deviceSerial: string): RealtimeSocketAuth {
  return {
    device_id: deviceId,
    device_serial: deviceSerial,
  }
}

function generateSocketAuthNonce(): string {
  return randomBytes(SOCKET_AUTH_NONCE_BYTES).toString('hex')
}

export async function buildRealtimeDeviceSocketAuth(input: {
  deviceId: string
  deviceSerial: string
  signedAuthEnabled: boolean
  certificateManager?: SocketAuthCertificateManager
  nowMs?: () => number
  nonceFactory?: () => string
  onFallback?: (reason: SocketAuthFallbackReason) => void
}): Promise<RealtimeSocketAuth> {
  const legacyAuth = buildLegacyRealtimeSocketAuth(input.deviceId, input.deviceSerial)
  if (!input.signedAuthEnabled) {
    return legacyAuth
  }

  const certificateManager = input.certificateManager ?? getCertificateManager()
  if (!certificateManager.hasPrivateKey() || !certificateManager.areCertificatesPresent()) {
    input.onFallback?.('missing_credentials')
    return legacyAuth
  }

  try {
    const timestamp = (input.nowMs ?? Date.now)().toString()
    const nonce = (input.nonceFactory ?? generateSocketAuthNonce)()
    const signature = await certificateManager.signDeviceSocketAuth({
      deviceId: input.deviceId,
      serial: input.deviceSerial,
      timestamp,
      nonce,
    })

    return {
      ...legacyAuth,
      auth_version: DEVICE_SOCKET_AUTH_VERSION,
      auth_timestamp: timestamp,
      auth_nonce: nonce,
      auth_signature: signature,
    }
  } catch {
    input.onFallback?.('signing_failed')
    return legacyAuth
  }
}

function normalizeNamespace(value?: string): string {
  const namespace = value && value.startsWith('/') ? value : '/device'
  return namespace === '/' ? '' : namespace
}

function encodeSocketIoPacket(namespace: string, event: string, payload: unknown): string {
  const normalizedNamespace = normalizeNamespace(namespace)
  return `42${normalizedNamespace},${JSON.stringify([event, payload])}`
}

function parseSocketIoPacket(raw: string, namespace: string): { event: string; payload: unknown } | null {
  const normalizedNamespace = normalizeNamespace(namespace)
  const prefix = `42${normalizedNamespace},`
  if (!raw.startsWith(prefix)) {
    return null
  }

  const parsed = JSON.parse(raw.slice(prefix.length))
  if (!Array.isArray(parsed) || typeof parsed[0] !== 'string') {
    return null
  }

  return {
    event: parsed[0],
    payload: parsed[1] ?? null,
  }
}

export class SocketIoDeviceTransport extends EventEmitter implements RealtimeTransport {
  private ws: WebSocket | null = null
  private readonly wsUrl: string
  private readonly namespace: string
  private readonly authProvider: RealtimeSocketAuthProvider
  private connected = false
  private intentionalDisconnect = false

  constructor(input: { wsUrl: string; namespace: string; auth: RealtimeSocketAuth | RealtimeSocketAuthProvider }) {
    super()
    this.wsUrl = input.wsUrl
    this.namespace = normalizeNamespace(input.namespace)
    if (typeof input.auth === 'function') {
      this.authProvider = input.auth as RealtimeSocketAuthProvider
    } else {
      const auth = input.auth as RealtimeSocketAuth
      this.authProvider = () => auth
    }
  }

  async connect(): Promise<void> {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true
          const socket = this.ws
          if (socket) {
            // Leave the error listener attached while closing. `ws` emits an
            // error when a CONNECTING socket is closed; removing listeners
            // first turns that expected teardown into an uncaught exception.
            socket.close(1000, 'Realtime connect timeout')
            // Keep the owned socket reachable until disconnect/close joins it.
            // A one-shot diagnostic must not lose a still-closing socket here.
          }
          reject(new Error('Realtime Socket.IO transport connect timeout'))
        }
      }, 10000)

      this.ws = new WebSocket(this.wsUrl, {
        handshakeTimeout: 10000,
        agent: createTransportHttpsAgent(getConfigManager().getConfig().transportTls),
      })

      this.ws.on('open', () => {
        void (async () => {
          try {
            const auth = await this.authProvider()
            this.ws?.send(`40${this.namespace},${JSON.stringify(auth)}`)
          } catch (error) {
            this.emit('error', error)
            if (!settled) {
              settled = true
              clearTimeout(timeout)
              reject(error instanceof Error ? error : new Error('Realtime auth generation failed'))
            }
            this.ws?.close(1000, 'Auth generation failed')
          }
        })()
      })

      this.ws.on('message', (data) => {
        const packet = data.toString()
        if (packet === '2') {
          this.ws?.send('3')
          return
        }

        if (packet === `40${this.namespace}` || packet.startsWith(`40${this.namespace}${this.namespace ? ',' : '{'}`)) {
          this.connected = true
          if (!settled) {
            settled = true
            clearTimeout(timeout)
            resolve()
          }
          this.emit('connect')
          return
        }

        if (packet === `44${this.namespace}` || packet.startsWith(`44${this.namespace}${this.namespace ? ',' : '{'}`)) {
          const error = new Error('Realtime Socket.IO namespace rejected connection')
          this.emit('error', error)
          if (!settled) {
            settled = true
            clearTimeout(timeout)
            reject(error)
          }
          return
        }

        try {
          const eventPacket = parseSocketIoPacket(packet, this.namespace)
          if (eventPacket) this.emit(eventPacket.event, eventPacket.payload)
        } catch {
          this.emit('error', new Error('Malformed realtime Socket.IO event packet'))
          this.ws?.close(1002, 'Malformed Socket.IO packet')
        }
      })

      this.ws.on('close', (code, reason) => {
        this.connected = false
        const intentional = this.intentionalDisconnect
        this.intentionalDisconnect = false
        this.emit('disconnect', { code, reason: reason.toString(), intentional })
      })

      this.ws.on('error', (error) => {
        if (!this.intentionalDisconnect) {
          this.emit('error', error)
        }
        if (!settled) {
          settled = true
          clearTimeout(timeout)
          reject(error)
        }
      })
    })
  }

  disconnect(): void {
    this.connected = false
    if (this.ws) {
      this.intentionalDisconnect = true
      this.ws.close(1000, 'Client disconnect')
      this.ws = null
    }
  }

  /** A bounded, joined close for one-shot diagnostics; normal reconnect semantics are unchanged. */
  async disconnectAndWait(timeoutMs = 2000): Promise<void> {
    const socket = this.ws
    if (!socket || socket.readyState === WebSocket.CLOSED) {
      this.disconnect()
      return
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.terminate()
      }, Math.max(1, Math.floor(timeoutMs / 2)))
      const deadline = setTimeout(() => {
        cleanup()
        reject(new Error('Realtime diagnostic close timeout'))
      }, timeoutMs)
      const cleanup = () => {
        clearTimeout(timer)
        clearTimeout(deadline)
        socket.removeListener('close', closed)
      }
      const closed = () => { cleanup(); resolve() }
      socket.once('close', closed)
      this.disconnect()
    })
  }

  sendEvent(event: string, payload: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.connected) {
      return
    }

    this.ws.send(encodeSocketIoPacket(this.namespace, event, payload))
  }

  isConnected(): boolean {
    return this.connected
  }
}

export class RealtimeService extends EventEmitter {
  private state: RealtimeConnectionState = 'disabled'
  private transport?: RealtimeTransport
  private reconnectTimer?: NodeJS.Timeout
  private desiredStateTimer?: NodeJS.Timeout
  private helloAckTimer?: NodeJS.Timeout
  private reconciliationPromise?: Promise<DesiredStateResponse | null>
  private reconciliationQueued = false
  private reconciliationReasons = new Set<string>()
  private started = false
  private readonly reconnectBackoff: ExponentialBackoff
  private readonly degradedStateBackoff: ExponentialBackoff
  private readonly signedAuthFallbackLogs = new Set<SocketAuthFallbackReason>()
  private lastHelloAckAt?: string
  private lastEventAt?: string
  private lastReconciliationAt?: string
  private lastFallbackFetchAt?: string
  private reconnectCount = 0
  private reconciliationFailureCount = 0
  private serverReleaseId?: string
  private serverCompatibilityGeneration?: number
  private releaseMismatch = false
  private compatibilityMismatch = false

  constructor(transport?: RealtimeTransport) {
    super()
    const realtime = getConfigManager().getConfig().realtime
    this.reconnectBackoff = new ExponentialBackoff(
      realtime?.reconnectMinMs || 1000,
      realtime?.reconnectMaxMs || 60000,
      10,
      0.2
    )
    this.degradedStateBackoff = new ExponentialBackoff(
      Math.max(realtime?.degradedStatePollMs || 30000, 5000),
      60000,
      10,
      0.1
    )
    this.transport = transport
  }

  start(): void {
    const config = getConfigManager().getConfig()
    if (!config.realtime?.enabled) {
      this.state = 'disabled'
      getCommandProcessor().setRealtimeHealthy(false)
      logger.info('Realtime sync disabled; polling fallback remains active')
      return
    }

    if (this.started) {
      return
    }

    this.started = true
    this.state = 'disconnected'
    this.degradedStateBackoff.reset()
    // On a successful HELLO/ACK reconciliation runs immediately. If the
    // connection fails or drops, the bounded degraded loop is scheduled by
    // that transition; do not race normal bootstrap with a second REST pull.
    void this.connect()
  }

  stop(): void {
    this.started = false
    this.state = getConfigManager().getConfig().realtime?.enabled ? 'disconnected' : 'disabled'
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    if (this.desiredStateTimer) {
      clearTimeout(this.desiredStateTimer)
      this.desiredStateTimer = undefined
    }
    if (this.helloAckTimer) {
      clearTimeout(this.helloAckTimer)
      this.helloAckTimer = undefined
    }
    this.transport?.disconnect()
    getCommandProcessor().setRealtimeHealthy(false)
  }

  getState(): RealtimeConnectionState {
    return this.state
  }

  isHealthy(): boolean {
    return this.state === 'connected' && this.transport?.isConnected() === true
  }

  /**
   * Returns bounded, non-secret delivery evidence for the normal heartbeat.
   * The backend persists this with telemetry and CMS reads it from the latest
   * heartbeat; it must never be used as playback authority.
   */
  getDiagnostics(): PlayerRealtimeDiagnostics {
    const config = getConfigManager().getConfig()
    const deviceState = getDeviceStateStore().getState()
    const observed = deviceState.lastObservedStateVersion ?? deviceState.lastDesiredStateVersion
    const applied = deviceState.lastAppliedStateVersion ?? deviceState.lastDesiredStateVersion
    const hasVersionMismatch =
      this.releaseMismatch ||
      this.compatibilityMismatch ||
      (typeof observed === 'number' && typeof applied === 'number' && observed > applied)
    const connectionState = hasVersionMismatch
      ? 'VERSION_MISMATCH'
      : this.isHealthy()
        ? 'WSS_HEALTHY'
        : this.started
          ? 'REST_FALLBACK'
          : 'OFFLINE'

    return {
      release_id: config.environment?.releaseId,
      source_commit: config.environment?.sourceCommit,
      server_release_id: this.serverReleaseId,
      compatibility_generation: this.serverCompatibilityGeneration,
      connection_state: connectionState,
      last_hello_ack_at: this.lastHelloAckAt,
      last_event_at: this.lastEventAt,
      last_reconciliation_at: this.lastReconciliationAt,
      last_fallback_fetch_at: this.lastFallbackFetchAt,
      observed_state_version: observed,
      applied_state_version: applied,
      reconnect_count: this.reconnectCount,
      reconciliation_failure_count: this.reconciliationFailureCount,
    }
  }

  async handleNotification(notification: RealtimeNotification): Promise<void> {
    if (!this.isValidNotification(notification)) {
      logger.warn({ type: notification?.type }, 'Ignoring invalid realtime notification')
      return
    }

    this.lastEventAt = new Date().toISOString()

    switch (notification.type) {
      case 'COMMAND_AVAILABLE':
        if (!(await this.reconcileDesiredState('command-available'))) {
          await getCommandProcessor().pollNow('realtime')
        }
        break
      case 'HELLO_ACK':
        await this.handleHelloAck(notification)
        break
      case 'RESYNC_REQUIRED':
        await this.reconcileDesiredState(notification.reason || 'resync-required')
        break
      case 'SERVER_TIME':
        break
      case 'ERROR':
        logger.warn({ notification }, 'Realtime gateway error notification')
        break
      default:
        break
    }
  }

  async reconcileDesiredState(reason: string): Promise<DesiredStateResponse | null> {
    if (this.reconciliationPromise) {
      this.reconciliationQueued = true
      this.reconciliationReasons.add(reason)
      return this.reconciliationPromise
    }

    this.reconciliationReasons.add(reason)
    const reconcile = async (): Promise<DesiredStateResponse | null> => {
      let latest: DesiredStateResponse | null = null
      do {
        this.reconciliationQueued = false
        const reasons = [...this.reconciliationReasons]
        this.reconciliationReasons.clear()
        latest = await this.fetchAndApplyDesiredState(reasons.join(','))
      } while (this.reconciliationQueued)
      return latest
    }

    const promise = reconcile().finally(() => {
      if (this.reconciliationPromise === promise) {
        this.reconciliationPromise = undefined
      }
    })
    this.reconciliationPromise = promise
    return promise
  }

  private async fetchAndApplyDesiredState(reason: string): Promise<DesiredStateResponse | null> {
    const deviceId = getPairingService().getDeviceId()
    if (!deviceId) {
      return null
    }

    try {
      if (!this.isHealthy()) {
        this.lastFallbackFetchAt = new Date().toISOString()
      }
      const reported = getSnapshotManager().getReportedPublication()
      const query = reported ? `?reported_publish_id=${encodeURIComponent(reported.publish_id)}&reported_snapshot_id=${encodeURIComponent(reported.snapshot_id)}` : ''
      const started = performance.now()
      const requestFingerprint = getDeviceStateStore().getState().fingerprint
      const desired = await getHttpClient().get<DesiredStateResponse>(`/api/v1/device/${deviceId}/desired-state${query}`, {
        retryPolicy: {
          maxAttempts: 3,
          baseDelayMs: 1000,
          maxDelayMs: 10000,
        },
      })

      if (getPairingService().getDeviceId() !== deviceId || getDeviceStateStore().getState().fingerprint !== requestFingerprint) return null

      if (!isDesiredStateResponse(desired) || desired.device_id !== deviceId) {
        throw new Error('Invalid desired-state response')
      }

      if (desired.playback_control !== undefined) getSnapshotManager().acceptPlaybackControl(desired.playback_control, { elapsedMs: performance.now() - started, reported })
      else if (getSnapshotManager().hasAcceptedPlaybackControl()) throw new Error('Playback control downgrade rejected')

      await this.applyDesiredState(desired, reason)
      this.lastReconciliationAt = new Date().toISOString()
      return desired
    } catch (error) {
      this.reconciliationFailureCount += 1
      if (error instanceof DeviceApiError && error.code === 'TIME_SYNC_REQUIRED') await getSnapshotManager().refreshRevocations()
      logger.warn({ error, reason }, 'Desired-state reconciliation failed')
      if (error instanceof DeviceApiError &&
          (error.code === 'NOT_FOUND' || error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN')) {
        getLifecycleEvents().emitRuntimeAuthFailure({ source: 'desired-state', error })
      }
      return null
    }
  }

  private async connect(): Promise<void> {
    if (!this.started) {
      return
    }

    const transport = this.transport || this.createDefaultTransport()
    this.transport = transport
    this.bindTransport(transport)
    this.state = 'connecting'
    this.reconnectCount += 1

    try {
      await transport.connect()
      this.reconnectBackoff.reset()
      this.sendHello()
      this.startHelloAckTimeout()
    } catch (error) {
      if (!this.started) {
        return
      }
      logger.warn({ error }, 'Realtime connection failed; polling fallback remains active')
      this.state = 'disconnected'
      getCommandProcessor().setRealtimeHealthy(false)
      this.scheduleDesiredStatePoll()
      this.scheduleReconnect()
    }
  }

  private createDefaultTransport(): RealtimeTransport {
    const config = getConfigManager().getConfig()
    const deviceId = getPairingService().getDeviceId()
    const authValue = getPairingService().getDeviceAuthHeaderValue()
    if (!deviceId || !authValue) {
      throw new Error('Realtime requires paired device identity')
    }

    return new SocketIoDeviceTransport({
      wsUrl: buildRealtimeSocketIoUrl(config.realtime?.wsUrl || config.wsUrl || config.apiBase),
      namespace: config.realtime?.deviceNamespace || '/device',
      auth: () => this.buildDefaultSocketAuth(deviceId, authValue),
    })
  }

  private async buildDefaultSocketAuth(deviceId: string, authValue: string): Promise<RealtimeSocketAuth> {
    return buildRealtimeDeviceSocketAuth({
      deviceId,
      deviceSerial: authValue,
      signedAuthEnabled: getConfigManager().getConfig().realtime?.signedAuthEnabled === true,
      onFallback: (reason) => this.logSignedAuthFallback(reason),
    })
  }

  private logSignedAuthFallback(reason: SocketAuthFallbackReason): void {
    if (this.signedAuthFallbackLogs.has(reason)) {
      return
    }
    this.signedAuthFallbackLogs.add(reason)
    logger.warn({ reason }, 'Signed realtime socket auth unavailable; falling back to legacy socket auth')
  }

  private bindTransport(transport: RealtimeTransport): void {
    transport.removeAllListeners('COMMAND_AVAILABLE')
    transport.removeAllListeners('HELLO_ACK')
    transport.removeAllListeners('RESYNC_REQUIRED')
    transport.removeAllListeners('SERVER_TIME')
    transport.removeAllListeners('ERROR')
    transport.removeAllListeners('disconnect')
    transport.removeAllListeners('error')

    transport.on('HELLO_ACK', (payload) => {
      void this.handleNotification(payload as RealtimeNotification)
    })
    transport.on('COMMAND_AVAILABLE', (payload) => {
      void this.handleNotification(payload as RealtimeNotification)
    })
    transport.on('RESYNC_REQUIRED', (payload) => {
      void this.handleNotification(payload as RealtimeNotification)
    })
    transport.on('SERVER_TIME', (payload) => {
      void this.handleNotification(payload as RealtimeNotification)
    })
    transport.on('ERROR', (payload) => {
      void this.handleNotification(payload as RealtimeNotification)
    })
    transport.on('disconnect', (event) => {
      if (!this.started) {
        return
      }
      logger.warn({ event }, 'Realtime disconnected; returning to fallback polling')
      this.state = 'disconnected'
      getCommandProcessor().setRealtimeHealthy(false)
      this.scheduleDesiredStatePoll()
      this.scheduleReconnect()
    })
    transport.on('error', (error) => {
      logger.warn({ error }, 'Realtime transport error')
    })
  }

  private sendHello(): void {
    const pairingService = getPairingService()
    const storeState = getDeviceStateStore().getState()
    this.transport?.sendEvent('HELLO', {
      type: 'HELLO',
      protocol_version: '1.0',
      device_id: pairingService.getDeviceId(),
      session_id: `electron-${process.pid}`,
      runtime_session_id: pairingService.getRuntimeSessionId(),
      app: {
        name: 'darshan-electron',
        version: pairingService.getDeviceInfo().appVersion,
      },
      platform: {
        family: 'electron',
        os: process.platform,
        arch: process.arch,
      },
      capabilities: buildPlayerCapabilities(getConfigManager().getConfig()),
      local_state: {
        snapshot_id: getSnapshotManager().getCurrentPlaylist()?.snapshotId ?? storeState.lastDesiredSnapshotId ?? null,
        default_media_version: storeState.lastDesiredDefaultMediaVersion ?? null,
        emergency_version: storeState.lastDesiredEmergencyVersion ?? null,
        command_seq: storeState.lastDesiredCommandVersion ?? 0,
        desired_state_version: storeState.lastDesiredStateVersion ?? 0,
      },
      sent_at: new Date().toISOString(),
    })
  }

  private startHelloAckTimeout(): void {
    if (this.helloAckTimer) {
      clearTimeout(this.helloAckTimer)
    }

    this.helloAckTimer = setTimeout(() => {
      logger.warn('Realtime HELLO_ACK timeout; reconnecting through fallback path')
      this.transport?.disconnect()
      this.state = 'disconnected'
      getCommandProcessor().setRealtimeHealthy(false)
      this.scheduleDesiredStatePoll()
      this.scheduleReconnect()
    }, 10000)
  }

  private async handleHelloAck(notification: RealtimeNotification): Promise<void> {
    if (this.helloAckTimer) {
      clearTimeout(this.helloAckTimer)
      this.helloAckTimer = undefined
    }

    this.state = 'connected'
    this.lastHelloAckAt = new Date().toISOString()
    this.serverReleaseId =
      typeof notification['server_release_id'] === 'string' ? notification['server_release_id'] : undefined
    this.serverCompatibilityGeneration =
      typeof notification['compatibility_generation'] === 'number'
        ? notification['compatibility_generation']
        : undefined
    const playerCompatibilityGeneration = getConfigManager().getConfig().environment?.compatibilityGeneration
    this.compatibilityMismatch =
      playerCompatibilityGeneration !== undefined &&
      this.serverCompatibilityGeneration !== playerCompatibilityGeneration
    if (
      this.compatibilityMismatch
    ) {
      logger.error(
        { playerCompatibilityGeneration, serverCompatibilityGeneration: this.serverCompatibilityGeneration },
        'Player/backend compatibility generation mismatch; rejecting realtime session'
      )
      this.transport?.disconnect()
      this.state = 'disconnected'
      getCommandProcessor().setRealtimeHealthy(false)
      this.scheduleDesiredStatePoll()
      this.scheduleReconnect()
      return
    }
    const playerReleaseId = getConfigManager().getConfig().environment?.releaseId
    this.releaseMismatch = Boolean(playerReleaseId && this.serverReleaseId && playerReleaseId !== this.serverReleaseId)
    if (this.releaseMismatch) {
      logger.warn({ playerReleaseId, serverReleaseId: this.serverReleaseId }, 'Player and backend release identities differ')
    }
    getCommandProcessor().setRealtimeHealthy(true)
    await getDeviceStateStore().update({ lastRealtimeConnectedAt: new Date().toISOString() })
    await this.reconcileDesiredState('realtime-connected')
    this.scheduleDesiredStatePoll()
    this.emit('connected')
  }

  private scheduleReconnect(): void {
    if (!this.started || this.reconnectTimer || getConfigManager().getConfig().realtime?.enabled !== true) {
      return
    }

    const delay = this.reconnectBackoff.getDelay()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.connect()
    }, delay)
  }

  private scheduleDesiredStatePoll(initialDelayMs?: number): void {
    if (!this.started) {
      return
    }

    if (this.desiredStateTimer) {
      clearTimeout(this.desiredStateTimer)
    }

    const realtime = getConfigManager().getConfig().realtime
    const interval =
      initialDelayMs ??
      (this.isHealthy()
        ? realtime?.desiredStatePollMs || 300000
        : this.degradedStateBackoff.getDelay())
    this.desiredStateTimer = setTimeout(() => {
      const reason = this.isHealthy() ? 'safety-poll' : 'realtime-degraded-fallback'
      this.reconcileDesiredState(reason)
        .then((result) => {
          if (result && !this.isHealthy()) {
            this.degradedStateBackoff.reset()
          }
        })
        .catch((error) => logger.warn({ error, reason }, 'Desired-state reconciliation failed'))
        .finally(() => this.scheduleDesiredStatePoll())
    }, interval)
  }

  private isValidNotification(notification: RealtimeNotification): boolean {
    if (!notification || typeof notification !== 'object') {
      return false
    }

    const encodedSize = Buffer.byteLength(JSON.stringify(notification), 'utf8')
    const maxBytes = getConfigManager().getConfig().realtime?.notificationMaxBytes || 32768
    if (encodedSize > maxBytes) {
      return false
    }

    if ('snapshot' in notification || 'media' in notification || 'media_bytes' in notification) {
      return false
    }

    return ['HELLO_ACK', 'COMMAND_AVAILABLE', 'RESYNC_REQUIRED', 'SERVER_TIME', 'ERROR'].includes(notification.type)
  }

  private async applyDesiredState(desired: DesiredStateResponse, reason: string): Promise<void> {
    const current = getDeviceStateStore().getState()
    const state = desired.state

    if (state.state_version < (current.lastObservedStateVersion ?? current.lastDesiredStateVersion ?? 0)) {
      logger.warn(
        { incomingStateVersion: state.state_version, observedStateVersion: current.lastObservedStateVersion },
        'Ignoring stale desired-state response'
      )
      return
    }

    if (current.offlineDefaultReceipt && state.default_media_version !== current.offlineDefaultReceipt.version) {
      getDefaultMediaService().invalidateOfflineDefault()
    }
    await getDeviceStateStore().update({
      lastObservedStateVersion: Math.max(
        current.lastObservedStateVersion ?? current.lastDesiredStateVersion ?? 0,
        state.state_version
      ),
    })

    const commandChanged = state.command_version > (current.lastDesiredCommandVersion ?? 0)
    const snapshotChanged = state.snapshot_id !== (current.lastDesiredSnapshotId ?? null)
    const defaultMediaChanged = state.default_media_version !== (current.lastDesiredDefaultMediaVersion ?? null)
    const emergencyChanged = state.emergency_version !== (current.lastDesiredEmergencyVersion ?? null)
    const displaySelection = desired.display?.desired_selection
    const displaySelectionVersion = desired.display?.selection_version ?? 0
    const displayChanged = displaySelectionVersion > (current.lastDesiredDisplaySelectionVersion ?? 0)

    if (commandChanged) {
      await getCommandProcessor().pollNow('realtime')
    }

    if (desired.playback_control !== undefined || snapshotChanged || emergencyChanged || reason.includes('safety-poll') || reason.includes('realtime-degraded-fallback') || reason.includes('heartbeat-missing-authority')) {
      await getSnapshotManager().refreshSnapshot({ force: true })
      if (!getSnapshotManager().didLastRefreshSucceed()) {
        throw new Error('Snapshot refresh did not reach the backend')
      }
    }

    const defaultService = getDefaultMediaService()
    const control = getSnapshotManager().getPlaybackControl()
    const selectedDefault = control?.selection.kind === 'default' ? control.selection : undefined
    const runtimeDefault = defaultService.getCurrent()
    // Durable reconciliation checkpoints survive restart; current-process
    // default state does not. Repair it without treating an intentional empty
    // response or a different signed selection as missing default playback.
    const repairRuntimeDefault = typeof state.default_media_version === 'string' && state.default_media_version.length > 0 &&
      !getSecurePlaybackGuard().isPlaybackLocked() &&
      (!control || (selectedDefault && selectedDefault.version === state.default_media_version)) &&
      (defaultService.getAcceptedVersion() !== state.default_media_version ||
        (selectedDefault ? runtimeDefault.media_id !== selectedDefault.media_id || !runtimeDefault.media
          : runtimeDefault.source !== 'NONE' && (!runtimeDefault.media_id || !runtimeDefault.media)))
    if (defaultMediaChanged || repairRuntimeDefault) {
      await getDefaultMediaService().refreshNow(`desired-state:${reason}`, state.default_media_version)
      if (!getDefaultMediaService().didLastRefreshSucceed()) {
        throw new Error('Default media refresh did not reach the backend')
      }
    }

    if (displayChanged && displaySelection) {
      await getDisplayManager().applyDesiredSelection({
        mode: displaySelection.mode,
        preferred_key: displaySelection.preferred_key,
        selection_version: displaySelectionVersion,
      })
    }

    await getDeviceStateStore().update({
      lastAppliedStateVersion: state.state_version,
      lastDesiredStateVersion: state.state_version,
      lastDesiredCommandVersion: state.command_version,
      lastDesiredSnapshotId: state.snapshot_id,
      lastDesiredDefaultMediaVersion: defaultMediaChanged ? getDefaultMediaService().getAcceptedVersion() ?? current.lastDesiredDefaultMediaVersion : current.lastDesiredDefaultMediaVersion,
      lastDesiredEmergencyVersion: state.emergency_version,
      lastDesiredDisplaySelectionVersion: displaySelectionVersion,
      lastDesiredStateAt: desired.server_time || new Date().toISOString(),
    })
  }
}

let realtimeService: RealtimeService | null = null

export function getRealtimeService(): RealtimeService {
  if (!realtimeService) {
    realtimeService = new RealtimeService()
  }
  return realtimeService
}

export function resetRealtimeService(): void {
  realtimeService?.stop()
  realtimeService = null
}

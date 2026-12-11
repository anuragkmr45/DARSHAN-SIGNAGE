/** One-shot diagnostic of the existing /device protocol. It grants no playback authority. */
import { createHash, verify, X509Certificate } from 'crypto'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import { performance } from 'perf_hooks'
import type { AppConfig } from '../../common/types'

const CHALLENGE = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DEADLINE_MS = 20000

type SocketAuth = Record<string, string>
export interface DoctorTransport extends EventEmitter {
  connect(): Promise<void>
  sendEvent(event: string, payload: unknown): void
  isConnected(): boolean
  disconnectAndWait(timeoutMs: number): Promise<void>
}
export interface DoctorTransportDependencies {
  buildAuth(input: { deviceId: string; deviceSerial: string; signedAuthEnabled: boolean }): Promise<SocketAuth>
  buildAuthPayload(input: { deviceId: string; serial: string; timestamp: string; nonce: string }): string
  buildUrl(baseUrl: string): string
  createTransport(input: { wsUrl: string; namespace: string; auth: SocketAuth }): DoctorTransport
  deadlineMs?: number
}
type ProbeInput = {
  challenge?: string
  config: AppConfig
  paired: boolean
  deviceId?: string
  deviceSerial?: string
  certificatePath: string
}
export type DoctorTransportProof = {
  schemaVersion: 1
  status: 'not_requested' | 'not_paired' | 'failed' | 'authenticated'
  code?: string
  challenge?: string
  endpoint?: string
  namespace?: string
  deviceIdSha256?: string
  certificateFingerprintSha256?: string
  sessionId?: string
  connectionId?: string
  authVersion?: string
  protocolVersion?: string
  strictTls?: boolean
  serverReleaseId?: string
  compatibilityGeneration?: number
  helloServerTime?: string
  pongServerTime?: string
  pongChallenge?: string
  observedAt?: string
  connectedAtObservation?: boolean
  closed?: boolean
}

class ProbeFailure extends Error {}
function requireProof(condition: unknown, code: string): asserts condition {
  if (!condition) throw new ProbeFailure(code)
}
function object(value: unknown): Record<string, unknown> {
  requireProof(value !== null && typeof value === 'object' && !Array.isArray(value), 'MALFORMED_SERVER_REPLY')
  return value as Record<string, unknown>
}
function isoTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
}
function sha256(value: string | Buffer): string { return createHash('sha256').update(value).digest('hex') }

async function defaultDependencies(): Promise<DoctorTransportDependencies> {
  // The packaged main process is CommonJS. Resolve lazily through the same
  // loader under source diagnostics/tests as well as compiled installed code.
  const canonical: typeof import('./realtime-service') = require('./realtime-service')
  const credentials: typeof import('./cert-manager') = require('./cert-manager')
  return {
    buildAuth: canonical.buildRealtimeDeviceSocketAuth,
    buildAuthPayload: credentials.buildDeviceSocketAuthPayload,
    buildUrl: canonical.buildRealtimeSocketIoUrl,
    createTransport: (input) => new canonical.SocketIoDeviceTransport(input),
  }
}

/** No secrets, auth signatures, serials or private material are returned, including on failure. */
export async function runDoctorTransportProbe(input: ProbeInput, injected?: DoctorTransportDependencies): Promise<DoctorTransportProof> {
  if (input.challenge === undefined) return { schemaVersion: 1, status: 'not_requested' }
  if (!CHALLENGE.test(input.challenge)) return { schemaVersion: 1, status: 'failed', code: 'INVALID_CHALLENGE' }
  if (!input.paired) return { schemaVersion: 1, status: 'not_paired', challenge: input.challenge }
  let transport: DoctorTransport | undefined
  let proof: DoctorTransportProof
  // Keep an error listener throughout teardown. EventEmitter error events must never escape Doctor.
  const onError = () => undefined
  try {
    const { config, deviceId, deviceSerial, challenge } = input
    requireProof(config.realtime?.enabled === true && config.realtime.signedAuthEnabled === true, 'SIGNED_REALTIME_NOT_ENABLED')
    requireProof(config.transportTls.enabled === true && config.transportTls.strictCertificateValidation === true, 'STRICT_TLS_REQUIRED')
    requireProof(config.realtime.deviceNamespace === '/device', 'CANONICAL_DEVICE_NAMESPACE_REQUIRED')
    requireProof(typeof deviceId === 'string' && UUID.test(deviceId) && typeof deviceSerial === 'string' && deviceSerial.length > 0, 'PAIRED_IDENTITY_REQUIRED')
    const certificate = new X509Certificate(fs.readFileSync(input.certificatePath))
    const certificateFingerprintSha256 = sha256(certificate.raw)
    const base = new URL(config.realtime.wsUrl || config.wsUrl || config.apiBase)
    requireProof((base.protocol === 'wss:' || base.protocol === 'https:') && !base.username && !base.password && !base.search && !base.hash, 'STRICT_WSS_ENDPOINT_REQUIRED')
    const dependencies = injected ?? await defaultDependencies()
    const expires = performance.now() + Math.min(DEADLINE_MS, Math.max(1, dependencies.deadlineMs ?? DEADLINE_MS))
    const remaining = () => Math.max(1, expires - performance.now())
    const bounded = async <T>(work: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([work, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ProbeFailure('TRANSPORT_DEADLINE_EXCEEDED')), remaining())
        })])
      } finally { if (timer) clearTimeout(timer) }
    }
    const auth = await bounded(dependencies.buildAuth({ deviceId, deviceSerial, signedAuthEnabled: true }))
    // The normal client permits a legacy compatibility fallback. A diagnostic claiming
    // signed admission must refuse that fallback, rather than infer authentication.
    requireProof(auth['auth_version'] === 'v1' && auth['device_id'] === deviceId && auth['device_serial'] === deviceSerial &&
      /^\d{10,17}$/.test(auth['auth_timestamp'] || '') && /^[0-9a-f]{32,128}$/i.test(auth['auth_nonce'] || '') &&
      /^[A-Za-z0-9+/]{64,2048}={0,2}$/.test(auth['auth_signature'] || ''), 'SIGNED_AUTH_UNAVAILABLE')
    const signedPayload = dependencies.buildAuthPayload({ deviceId, serial: deviceSerial, timestamp: auth['auth_timestamp']!, nonce: auth['auth_nonce']! })
    requireProof(verify('RSA-SHA256', Buffer.from(signedPayload), certificate.publicKey, Buffer.from(auth['auth_signature']!, 'base64')), 'SIGNING_KEY_CERTIFICATE_MISMATCH')
    const endpoint = dependencies.buildUrl(base.toString())
    const sessionId = `doctor-${challenge}`
    transport = dependencies.createTransport({ wsUrl: endpoint, namespace: '/device', auth })
    transport.on('error', onError)
    await bounded(transport.connect())
    requireProof(transport.isConnected(), 'NAMESPACE_NOT_CONNECTED')
    const exchange = (event: string, payload: unknown, reply: string): Promise<unknown> => new Promise((resolve, reject) => {
      const socket = transport!
      const cleanup = () => {
        clearTimeout(timer)
        socket.removeListener(reply, received)
        socket.removeListener('error', failed)
        socket.removeListener('ERROR', failed)
        socket.removeListener('disconnect', disconnected)
      }
      const received = (value: unknown) => { cleanup(); resolve(value) }
      const failed = () => { cleanup(); reject(new ProbeFailure('TRANSPORT_REJECTED')) }
      const disconnected = () => { cleanup(); reject(new ProbeFailure('TRANSPORT_DISCONNECTED')) }
      const timer = setTimeout(() => { cleanup(); reject(new ProbeFailure('TRANSPORT_DEADLINE_EXCEEDED')) }, remaining())
      socket.once(reply, received)
      socket.once('error', failed)
      socket.once('ERROR', failed)
      socket.once('disconnect', disconnected)
      try { socket.sendEvent(event, payload) } catch { failed() }
    })
    // Omit capabilities/local_state/runtime_session_id: no persistence, command
    // processing, desired-state reconciliation or playback. The server's normal
    // transient device registry/fanout membership ends when this socket closes.
    const hello = object(await exchange('HELLO', { type: 'HELLO', protocol_version: '1.0', device_id: deviceId, session_id: sessionId }, 'HELLO_ACK'))
    requireProof(hello['type'] === 'HELLO_ACK' && hello['protocol_version'] === '1.0' && hello['device_id'] === deviceId && hello['session_id'] === sessionId &&
      typeof hello['connection_id'] === 'string' && UUID.test(hello['connection_id']) && isoTime(hello['server_time']), 'HELLO_ACK_IDENTITY_MISMATCH')
    requireProof(typeof hello['server_release_id'] === 'string' && hello['server_release_id'].length > 0 && hello['server_release_id'].length <= 128 &&
      typeof hello['compatibility_generation'] === 'number' && Number.isSafeInteger(hello['compatibility_generation']) && hello['compatibility_generation'] >= 1, 'SERVER_RELEASE_IDENTITY_REQUIRED')
    requireProof(config.environment?.compatibilityGeneration === undefined || hello['compatibility_generation'] === config.environment.compatibilityGeneration, 'SERVER_COMPATIBILITY_MISMATCH')
    const pong = object(await exchange('PING', { type: 'PING', nonce: challenge }, 'PONG'))
    const echo = object(pong['echo'])
    requireProof(pong['type'] === 'PONG' && isoTime(pong['server_time']) && echo['type'] === 'PING' && echo['nonce'] === challenge, 'PONG_CHALLENGE_MISMATCH')
    requireProof(performance.now() < expires && transport.isConnected(), 'CURRENT_CONNECTION_UNPROVEN')
    proof = {
      schemaVersion: 1, status: 'authenticated', challenge, endpoint, namespace: '/device',
      deviceIdSha256: sha256(deviceId), certificateFingerprintSha256, sessionId,
      connectionId: hello['connection_id'], authVersion: 'v1', protocolVersion: '1.0', strictTls: true,
      serverReleaseId: hello['server_release_id'], compatibilityGeneration: hello['compatibility_generation'],
      helloServerTime: hello['server_time'], pongServerTime: pong['server_time'], pongChallenge: challenge,
      observedAt: new Date().toISOString(), connectedAtObservation: true, closed: false,
    }
  } catch (error) {
    proof = { schemaVersion: 1, status: 'failed', challenge: input.challenge, code: error instanceof ProbeFailure ? error.message : 'TRANSPORT_PROBE_FAILED' }
  } finally {
    if (transport) {
      try {
        await transport.disconnectAndWait(2000)
      } catch {
        proof = { schemaVersion: 1, status: 'failed', challenge: input.challenge, code: 'TRANSPORT_CLOSE_UNPROVEN' }
      }
      // Retain the harmless listener even if native close could not be proven;
      // a late transport error must not become an uncaught process exception.
    }
  }
  if (proof.status === 'authenticated') proof.closed = true
  return proof
}

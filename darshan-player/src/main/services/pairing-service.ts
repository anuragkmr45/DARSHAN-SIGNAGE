import * as os from 'os'
import { randomUUID, createHash, createPublicKey } from 'crypto'
import * as fs from 'fs'
import { performance } from 'perf_hooks'
import WebSocket from 'ws'
import { getLogger } from '../../common/logger'
import { getConfigManager } from '../../common/config'
import { redactUrlForDiagnostics } from '../../common/redaction'
import { getElectronApp } from '../../common/platform-paths'
import { getDisplayManager } from './display-manager'
import {
  BackendPairingStatusResponse,
  BackendPairingValidationStatus,
  DeviceInfo,
  PairingCodeRequest,
  PairingCodeResponse,
  PairingRequest,
  PairingResponse,
  PairingStatusResponse,
  PlayerState,
  ScreenshotPolicyResponse,
  isDeviceApiError,
} from '../../common/types'
import { getCertificateManager } from './cert-manager'
import { getHttpClient } from './network/http-client'
import { getDeviceStateStore } from './device-state-store'
import { getPairingCredentialStore } from './pairing-credential-store'
import { createTransportHttpsAgent } from './network/transport-tls'
import { getSiteTimeHealth, type SiteTimeHealth } from './site-time-health'
import { getPairingCompletionStore, type PendingPairingCompletion } from './pairing-completion-store'

const logger = getLogger('pairing-service')
const runtimeSessionId = randomUUID()

const BACKEND_PAIRING_STATUS_VALUES = new Set<BackendPairingValidationStatus>([
  'VALID',
  'VALID_NO_CONTENT',
  'UNPAIRED',
  'INVALID_TOKEN',
  'SCREEN_NOT_FOUND',
  'SCREEN_DELETED',
  'PAIRING_REVOKED',
  'ORPHANED_CREDENTIAL',
  'ENVIRONMENT_MISMATCH',
  'RECLAIM_REQUIRED',
  'BACKEND_REPAIR_REQUIRED',
])

export interface NetworkDiagnostics {
  timeHealth?: SiteTimeHealth
  hostname: string
  ipAddresses: string[]
  dnsResolution: boolean
  apiReachable: boolean
  apiBase?: string
  apiHost?: string
  apiIsLoopback?: boolean
  apiIsPrivate?: boolean
  apiEndpoint?: string
  apiStatus?: number
  apiError?: string
  wsReachable: boolean
  latency?: number
}

export class PairingService {
  private pairingClock?: { remainingMs: number; receivedAt: number }
  private completion?: { code: string; promise: Promise<PairingResponse> }
  private completionRecovery?: { code: string; promise: Promise<PairingResponse | undefined> }

  hasPairingCredential(): boolean {
    return Boolean(getPairingCredentialStore().read())
  }

  getPairingRemainingMs(): number | undefined {
    if (!this.pairingClock) return undefined
    return Math.max(0, this.pairingClock.remainingMs - (performance.now() - this.pairingClock.receivedAt))
  }

  private anchorPairingClock(expiresAt?: string, serverTime?: string, requestStartedAt?: number): void {
    const expiry = expiresAt ? Date.parse(expiresAt) : Number.NaN
    const server = serverTime ? Date.parse(serverTime) : Number.NaN
    if (!Number.isFinite(expiry) || !Number.isFinite(server)) {
      this.pairingClock = undefined
      return
    }
    // Subtract the full request duration so network latency never makes the
    // displayed code look valid longer than the backend considers it valid.
    const elapsed = requestStartedAt === undefined ? 0 : performance.now() - requestStartedAt
    this.pairingClock = {
      remainingMs: Math.max(0, expiry - server - elapsed),
      receivedAt: performance.now(),
    }
  }
  isPairedDevice(): boolean {
    const certManager = getCertificateManager()
    const state = getDeviceStateStore().getState()
    return Boolean(
      this.getDeviceId() &&
      (state.fingerprint || certManager.getCertificateMetadata()?.fingerprint) &&
      certManager.areCertificatesPresent()
    )
  }

  getDeviceId(): string | undefined {
    return getDeviceStateStore().getState().deviceId || getConfigManager().getConfig().deviceId || undefined
  }

  hasTrustworthyDeviceId(): boolean {
    const deviceId = this.getDeviceId()
    return (
      typeof deviceId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)
    )
  }

  getFingerprint(): string | undefined {
    return getDeviceStateStore().getState().fingerprint
  }

  getLastPairingCode(): string | undefined {
    return getDeviceStateStore().getState().pairingCode
  }

  getPairingExpiry(): string | undefined {
    return getDeviceStateStore().getState().pairingExpiresAt
  }

  getLifecycleState(): PlayerState | undefined {
    return getDeviceStateStore().getState().lifecycleState
  }

  getDeviceInfo(): DeviceInfo {
    return {
      deviceId: this.getDeviceId() || '',
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      appVersion: typeof getElectronApp()?.getVersion === 'function' ? getElectronApp()!.getVersion() : 'unknown',
      electronVersion: process.versions.electron || 'unknown',
      nodeVersion: process.versions.node,
    }
  }

  getDeviceAuthHeaderValue(): string | undefined {
    const state = getDeviceStateStore().getState()
    if (state.fingerprint) {
      return state.fingerprint
    }

    const metadata = getCertificateManager().getCertificateMetadata()
    return metadata?.serialNumber || metadata?.fingerprint
  }

  async getInstallInstanceId(): Promise<string> {
    return await getDeviceStateStore().ensureInstallInstanceId()
  }

  getRuntimeSessionId(): string {
    return runtimeSessionId
  }

  getStoredIdentityHealth(): { health: 'missing' | 'partial' | 'complete'; issues: string[] } {
    const certManager = getCertificateManager()
    const store = getDeviceStateStore()
    const paths = certManager.getCertificatePaths()
    return store.classifyIdentity(store.getIdentitySnapshot(paths))
  }

  async requestPairingCode(overrides: Partial<PairingCodeRequest> = {}): Promise<PairingCodeResponse> {
    await getSiteTimeHealth().assertHealthy()
    const payload = this.buildPairingCodeRequest(overrides)
    const httpClient = getHttpClient()
    const current = getDeviceStateStore().getState()
    if (this.isPairedDevice()) {
      throw new Error('Paired device cannot request a fresh identity without authorized recovery')
    }
    if (current.deviceId && current.pairingCode && !this.hasPairingCredential()) {
      throw new Error('The existing pre-upgrade code must expire before a protected pairing session can start')
    }
    const credential = getPairingCredentialStore().ensure()

    try {
      const startedAt = performance.now()
      const response = await httpClient.post<PairingCodeResponse>('/api/v1/device-pairing/request', {
        ...payload,
        pairing_credential: credential,
        pairing_protocol_version: 2,
      }, {
        mtls: false,
        retry: false,
      })
      await this.acceptPairingCode(response, startedAt)
      return response
    } catch (error) {
      logger.error({ error }, 'Failed to request pairing code')
      throw error
    }
  }

  async renewPairingCode(overrides: Partial<PairingCodeRequest> = {}): Promise<PairingCodeResponse> {
    await getSiteTimeHealth().assertHealthy()
    const current = getDeviceStateStore().getState()
    const credential = getPairingCredentialStore().read()
    if (!credential || !current.deviceId) {
      throw new Error('Protected pairing renewal is unavailable for this device')
    }
    const renewalRequestId = current.pendingRenewalRequestId || randomUUID()
    if (!current.pendingRenewalRequestId) {
      await getDeviceStateStore().update({ pendingRenewalRequestId: renewalRequestId })
    }
    const startedAt = performance.now()
    const response = await getHttpClient().post<PairingCodeResponse>('/api/v1/device-pairing/renew', {
      ...this.buildPairingCodeRequest(overrides),
      device_id: current.deviceId,
      pairing_credential: credential,
      renewal_request_id: renewalRequestId,
      pairing_protocol_version: 2,
    }, { mtls: false, retry: false })
    if (response.device_id !== current.deviceId) {
      throw new Error('Pairing renewal changed the device ID unexpectedly')
    }
    await this.acceptPairingCode(response, startedAt)
    return response
  }

  private async acceptPairingCode(response: PairingCodeResponse, startedAt: number): Promise<void> {
    const current = getDeviceStateStore().getState()
    if (
      response.generation !== undefined && current.pairingGeneration !== undefined &&
      response.generation < current.pairingGeneration
    ) {
      throw new Error('Stale pairing response; checking the latest code with the backend')
    }
    this.anchorPairingClock(response.expires_at, response.server_time, startedAt)
    await getDeviceStateStore().update({
      lifecycleState: 'PAIRING_PENDING',
      deviceId: response.device_id,
      pairingCode: response.pairing_code,
      pairingExpiresAt: response.expires_at,
      pairingGeneration: response.generation,
      activePairingId: response.id,
      pendingRenewalRequestId: undefined,
      activePairingMode: 'PAIRING',
      pairingRequestInDoubtAt: undefined,
      recoveryReason: undefined,
      lastPairingValidationStatus: undefined,
      lastPairingValidatedAt: undefined,
      lastValidatedDeviceId: undefined,
      lastValidatedServerIdentity: undefined,
      duplicateIdentity: undefined,
    })
    getConfigManager().updateConfig({ deviceId: response.device_id })
  }

  async fetchPairingStatus(deviceIdOverride?: string, options: { fresh?: boolean } = {}): Promise<PairingStatusResponse> {
    const deviceId = deviceIdOverride || this.getDeviceId()

    if (!deviceId) {
      return {
        device_id: '',
        paired: false,
        confirmed: false,
        screen: null,
        active_pairing: null,
      }
    }

    const httpClient = getHttpClient()
    const startedAt = performance.now()
    // The approval code is a secret. Never disclose this device's binder when
    // diagnostics explicitly inspect another device.
    const credential = deviceId === this.getDeviceId() ? getPairingCredentialStore().read() : null
    const response = await httpClient.get<PairingStatusResponse>(
      `/api/v1/device-pairing/status?device_id=${encodeURIComponent(deviceId)}`,
      { mtls: false, ...(options.fresh ? { retry: false } : {}), headers: {
        ...(credential ? { 'x-darshan-pairing-credential': credential } : {}),
        ...(options.fresh ? { 'Cache-Control': 'no-cache, no-store' } : {}),
      } }
    )
    this.anchorPairingClock(response.active_pairing?.expires_at, response.server_time, startedAt)
    return response
  }

  async fetchBackendPairingStatus(deviceIdOverride?: string): Promise<BackendPairingStatusResponse> {
    const deviceId = deviceIdOverride || this.getDeviceId()
    if (!deviceId) {
      return {
        status: 'UNPAIRED',
        code: 'UNPAIRED',
        message: 'No local device identity is available.',
        deviceId: '',
        screenVisible: false,
        requiresReclaim: false,
        serverTime: new Date().toISOString(),
      }
    }

    const httpClient = getHttpClient()
    const installInstanceId = await this.getInstallInstanceId()
    const config = getConfigManager().getConfig()
    const environmentHeaders: Record<string, string> = {}
    if (config.environment?.name) {
      environmentHeaders['x-signhex-environment-name'] = config.environment.name
    }
    if (config.environment?.deploymentId) {
      environmentHeaders['x-signhex-deployment-id'] = config.environment.deploymentId
    }
    const response = await httpClient.get<BackendPairingStatusResponse>(
      `/api/v1/device/${encodeURIComponent(deviceId)}/pairing-status`,
      {
        retry: false,
        headers: {
          'x-signhex-install-instance-id': installInstanceId,
          'x-signhex-runtime-session-id': this.getRuntimeSessionId(),
          'x-signhex-player-version': this.getDeviceInfo().appVersion,
          ...environmentHeaders,
        },
      }
    )

    if (!response || !BACKEND_PAIRING_STATUS_VALUES.has(response.status)) {
      throw new Error('Backend pairing status response is invalid')
    }

    return response
  }

  async markPairingValidation(response: BackendPairingStatusResponse): Promise<void> {
    await getDeviceStateStore().update({
      lastPairingValidationStatus: response.status,
      lastPairingValidatedAt: new Date().toISOString(),
      lastValidatedDeviceId: response.deviceId || this.getDeviceId(),
      lastValidatedServerIdentity: response.serverIdentity,
      duplicateIdentity: response.duplicateIdentity,
    })
  }

  async fetchScreenshotPolicy(deviceIdOverride?: string): Promise<ScreenshotPolicyResponse | null> {
    const deviceId = deviceIdOverride || this.getDeviceId()
    if (!deviceId) {
      return null
    }

    try {
      const httpClient = getHttpClient()
      return await httpClient.get<ScreenshotPolicyResponse>(
        `/api/v1/device/${encodeURIComponent(deviceId)}/screenshot-policy`,
        {
          retry: false,
        }
      )
    } catch (error) {
      if (isDeviceApiError(error)) {
        logger.warn(
          { deviceId, code: error.code, message: error.message },
          'Screenshot policy unavailable during bootstrap; keeping capture disabled'
        )
        return null
      }

      logger.warn({ deviceId, error }, 'Unexpected screenshot policy fetch failure; keeping capture disabled')
      return null
    }
  }

  async submitPairing(pairingCode: string): Promise<PairingResponse> {
    if (this.completionRecovery) {
      const current = getPairingCompletionStore().read()
      if (pairingCode !== this.completionRecovery.code && pairingCode !== current?.pairing_code) throw new Error('Another pairing approval is being recovered')
      const recovered = await this.completionRecovery.promise
      if (!recovered) throw new Error('Pairing completion recovery has no result')
      return recovered
    }
    return await this.submitOwnedPairing(pairingCode)
  }

  private async submitOwnedPairing(pairingCode: string): Promise<PairingResponse> {
    if (this.completion) {
      if (this.completion.code !== pairingCode) throw new Error('Another pairing completion is already in progress')
      return await this.completion.promise
    }
    const completion = { code: pairingCode, promise: this.performPairingCompletion(pairingCode) }
    this.completion = completion
    try { return await completion.promise }
    finally { if (this.completion === completion) this.completion = undefined }
  }

  private async performPairingCompletion(pairingCode: string): Promise<PairingResponse> {
    await getSiteTimeHealth().assertHealthy()
    if (!/^[A-Z0-9]{6}$/.test(pairingCode)) {
      throw new Error('Invalid pairing code format. Must be 6 alphanumeric characters.')
    }

    const deviceInfo = this.getDeviceInfo()
    const certManager = getCertificateManager()
    const completionStore = getPairingCompletionStore()
    const deviceId = this.getDeviceId()
    let pending = completionStore.read()
    let credential = getPairingCredentialStore().read()
    // A UUID or visible OTP is not proof of ownership. Only an authenticated
    // existing key may migrate a missing binder under a fresh recovery approval.
    if (!pending && !credential && this.hasTrustworthyDeviceId()) {
      const identity = getDeviceStateStore().getState()
      if (!identity.fingerprint || !fs.existsSync(certManager.getCertificatePaths().cert)) throw new Error('Protected pairing credential is unavailable; preserve identity for operator recovery')
      const started = performance.now()
      const status = await this.fetchPairingStatus(deviceId, { fresh: true })
      await getSiteTimeHealth().assertHealthy()
      const elapsed = performance.now() - started, active = status.active_pairing
      const serverTime = Date.parse(status.server_time || ''), expires = Date.parse(active?.expires_at || '')
      if (elapsed < 0 || elapsed > 10000 || status.device_id !== deviceId || this.getDeviceId() !== deviceId ||
        getDeviceStateStore().getState().fingerprint !== identity.fingerprint ||
        active?.mode !== 'RECOVERY' || !active.confirmed || active.pairing_code !== pairingCode ||
        !Number.isFinite(serverTime) || Math.abs(Date.now() - serverTime) > elapsed + 5000 ||
        !Number.isFinite(expires) || expires - serverTime <= elapsed) {
        throw new Error('No fresh authenticated recovery approval; existing identity was preserved')
      }
      credential = getPairingCredentialStore().ensure()
    }
    if (pending && !credential) throw new Error('Protected credential for pending completion is unavailable; preserve identity')
    if (!pending && credential && deviceId) {
      const state = getDeviceStateStore().getState()
      pending = completionStore.reserve({ version: 1, device_id: deviceId, completion_request_id: randomUUID(), pairing_code: pairingCode,
        ...(state.activePairingId ? { pairing_id: state.activePairingId } : {}),
        ...(state.pairingGeneration !== undefined ? { pairing_generation: state.pairingGeneration } : {}) })
    }
    if (pending && (pending.device_id !== this.getDeviceId() || pending.pairing_code !== pairingCode)) {
      throw new Error('A different pairing completion is pending; preserve identity for operator recovery')
    }
    const csr = pending?.csr ?? await certManager.generateCSR(deviceInfo, { commonName: this.getDeviceId() || deviceInfo.hostname })
    if (credential && deviceId) {
      const publicKey = createPublicKey(fs.readFileSync(certManager.getCertificatePaths().key)).export({ type: 'spki', format: 'der' })
      const fingerprint = createHash('sha256').update(publicKey).digest('hex')
      if (pending?.public_key_sha256 && pending.public_key_sha256 !== fingerprint) throw new Error('Pending pairing private key changed; preserve identity for operator recovery')
      if (!pending?.csr) pending = completionStore.create({ ...pending!, csr, public_key_sha256: fingerprint })
      if (pending.device_id !== deviceId || pending.pairing_code !== pairingCode || pending.csr !== csr || pending.public_key_sha256 !== fingerprint) {
        throw new Error('Concurrent pairing completion identity conflict')
      }
    } else if (pending) throw new Error('Protected credential for pending completion is unavailable; preserve identity')

    const request: PairingRequest = {
      pairing_code: pairingCode,
      csr,
      ...(pending ? { device_id: pending.device_id, completion_request_id: pending.completion_request_id, pairing_credential: credential! } : {}),
    }

    await getSiteTimeHealth().assertHealthy()
    const httpClient = getHttpClient()
    // Signature v1 binds the URL, not the JSON body. Bind a recovery's exact
    // request/binder/CSR to that signed URL; the server also checks the old key.
    const recoveryBinding = pending && getDeviceStateStore().getState().fingerprint
      ? createHash('sha256').update(JSON.stringify([pending.device_id, pending.completion_request_id,
        createHash('sha256').update(credential!).digest('hex'), pending.public_key_sha256])).digest('hex') : undefined
    const response = await httpClient.post<PairingResponse>(`/api/v1/device-pairing/complete${recoveryBinding ? `?recovery_binding=${recoveryBinding}` : ''}`, request, {
      mtls: false,
      retry: false,
      headers: { ...(credential ? { 'x-darshan-pairing-credential': credential } : {}) },
    })

    if (response.success === false) {
      throw new Error('Pairing request was rejected by the server')
    }
    if (pending && response.device_id !== pending.device_id) throw new Error('Pairing completion response changed the pending device identity')

    await this.completePairing(response)
    if (pending) completionStore.clear()
    return response
  }

  hasPendingCompletion(): boolean { return getPairingCompletionStore().read() !== undefined }

  async resumePendingCompletion(): Promise<PairingResponse | undefined> {
    const pending = getPairingCompletionStore().read()
    return pending ? await this.submitPairing(pending.pairing_code) : undefined
  }

  async recoverPendingCompletion(): Promise<PairingResponse | undefined> {
    if (this.completionRecovery) return await this.completionRecovery.promise
    const pending = getPairingCompletionStore().read()
    if (!pending) return undefined
    const owner = { code: pending.pairing_code, promise: this.recoverOwnedCompletion(pending) }
    this.completionRecovery = owner
    try { return await owner.promise }
    finally { if (this.completionRecovery === owner) this.completionRecovery = undefined }
  }

  private async recoverOwnedCompletion(pending: PendingPairingCompletion): Promise<PairingResponse> {
    try { return await this.submitOwnedPairing(pending.pairing_code) }
    catch (error) {
      const reason = isDeviceApiError(error) && error.detailsPayload && typeof error.detailsPayload === 'object'
        ? (error.detailsPayload as Record<string, unknown>)['reason'] : undefined
      if (!isDeviceApiError(error) || error.transient ||
        !(error.code === 'NOT_FOUND' || (error.code === 'FORBIDDEN' && reason === 'PAIRING_COMPLETION_REVOKED'))) throw error
    }
    await getSiteTimeHealth().assertHealthy()
    const state = getDeviceStateStore().getState(), started = performance.now()
    const status = await this.fetchPairingStatus(pending.device_id, { fresh: true })
    await getSiteTimeHealth().assertHealthy()
    const elapsed = performance.now() - started, active = status.active_pairing
    const current = getDeviceStateStore().getState(), owner = getPairingCompletionStore().read()
    const serverTime = Date.parse(status.server_time || ''), expires = Date.parse(active?.expires_at || '')
    const generation = active?.generation, baseline = pending.pairing_generation
    const newGeneration = Number.isSafeInteger(generation) && Number(generation) >= 0
    const superseding = (baseline !== undefined && newGeneration && Number(generation) > baseline) ||
      (pending.pairing_id && active?.id && active.id !== pending.pairing_id) ||
      (active?.pairing_code && active.pairing_code !== pending.pairing_code)
    if (elapsed < 0 || elapsed > 10000 || status.device_id !== pending.device_id || this.getDeviceId() !== pending.device_id ||
      current.fingerprint !== state.fingerprint || owner?.completion_request_id !== pending.completion_request_id ||
      !active?.confirmed || !/^[A-Z0-9]{6}$/.test(active.pairing_code || '') || !superseding ||
      (baseline !== undefined && (!newGeneration || Number(generation) <= baseline)) ||
      (current.pairingGeneration !== undefined && (!newGeneration || Number(generation) < current.pairingGeneration)) ||
      !Number.isFinite(serverTime) || Math.abs(Date.now() - serverTime) > elapsed + 5000 || !Number.isFinite(expires) || expires - serverTime <= elapsed) {
      throw new Error('No fresh confirmed superseding pairing approval; existing identity and completion were preserved')
    }
    const next = getPairingCompletionStore().supersede(pending.completion_request_id, { version: 1, device_id: pending.device_id,
      completion_request_id: randomUUID(), pairing_code: active.pairing_code!,
      ...(active.id ? { pairing_id: active.id } : {}), ...(newGeneration ? { pairing_generation: Number(generation) } : {}) })
    await getDeviceStateStore().update({ pairingCode: next.pairing_code, pairingGeneration: next.pairing_generation,
      activePairingId: next.pairing_id, pairingExpiresAt: active.expires_at, activePairingMode: active.mode })
    return await this.submitOwnedPairing(next.pairing_code)
  }

  async completePairing(response: PairingResponse): Promise<void> {
    await getSiteTimeHealth().assertHealthy()
    if (!response.device_id) {
      throw new Error('Pairing response missing device_id')
    }
    if (!response.certificate || !response.ca_certificate) {
      throw new Error('Pairing response missing certificate material')
    }
    if (!response.fingerprint) {
      throw new Error('Pairing response missing fingerprint')
    }

    const certManager = getCertificateManager()
    await certManager.storeCertificate(response.certificate, response.ca_certificate)

    await getDeviceStateStore().update({
      lifecycleState: 'BOOTSTRAP_AUTH',
      deviceId: response.device_id,
      fingerprint: response.fingerprint,
      pairingCode: undefined,
      pairingExpiresAt: undefined,
      pairingGeneration: undefined,
      activePairingId: undefined,
      pendingRenewalRequestId: undefined,
      activePairingMode: undefined,
      pairingRequestInDoubtAt: undefined,
      recoveryReason: undefined,
      hardRecoveryDeadlineAt: undefined,
      lastSuccessfulPairingAt: new Date().toISOString(),
      lastPairingValidationStatus: undefined,
      lastPairingValidatedAt: undefined,
      lastValidatedDeviceId: undefined,
      lastValidatedServerIdentity: undefined,
      duplicateIdentity: undefined,
    })

    getConfigManager().updateConfig({
      deviceId: response.device_id,
      mtls: {
        ...getConfigManager().getConfig().mtls,
        enabled: false,
      },
    })
  }

  async markPairingRequestInDoubt(reason: string): Promise<void> {
    logger.warn({ reason }, 'Pairing request outcome is ambiguous')
    await getDeviceStateStore().update({
      pairingRequestInDoubtAt: new Date().toISOString(),
      recoveryReason: reason,
    })
  }

  async clearPairingMetadata(): Promise<void> {
    await getDeviceStateStore().clearPairingMetadata()
  }

  async markLastHeartbeat(timestamp: string): Promise<void> {
    await getDeviceStateStore().update({
      lastHeartbeatAt: timestamp,
    })
  }

  async resetStoredIdentity(reason?: string): Promise<void> {
    getPairingCompletionStore().clear()
    getPairingCredentialStore().clear()
    this.pairingClock = undefined
    await getCertificateManager().deleteCertificates()
    await getDeviceStateStore().clearIdentity(reason)
    getConfigManager().updateConfig({
      deviceId: '',
      mtls: {
        ...getConfigManager().getConfig().mtls,
        enabled: false,
      },
    })
  }

  async markRecoveryState(
    state: Extract<PlayerState, 'RECOVERY_REQUIRED' | 'HARD_RECOVERY'>,
    reason: string
  ): Promise<void> {
    await getDeviceStateStore().update({
      lifecycleState: state,
      recoveryReason: reason,
    })
  }

  async checkCertificateRenewal(): Promise<void> {
    const identityHealth = this.getStoredIdentityHealth()
    if (identityHealth.health !== 'complete') {
      return
    }

    const config = getConfigManager().getConfig()
    if (!config.mtls.autoRenew) {
      return
    }

    const certManager = getCertificateManager()
    const needsRenewal = await certManager.needsRenewal()
    if (needsRenewal) {
      logger.warn('Certificate is nearing expiry; backend runtime auth does not currently enforce expiry automatically')
    }
  }

  async runDiagnostics(): Promise<NetworkDiagnostics> {
    logger.info('Running network diagnostics')

    const diagnostics: NetworkDiagnostics = {
      timeHealth: await getSiteTimeHealth().refresh(),
      hostname: os.hostname(),
      ipAddresses: this.getIPAddresses(),
      dnsResolution: false,
      apiReachable: false,
      wsReachable: false,
    }

    try {
      const config = getConfigManager().getConfig()
      const apiUrl = new URL(config.apiBase)
      diagnostics.apiBase = redactUrlForDiagnostics(config.apiBase)
      diagnostics.apiHost = apiUrl.hostname
      diagnostics.apiIsLoopback = this.isLoopbackHost(apiUrl.hostname)
      diagnostics.apiIsPrivate = this.isPrivateIpv4(apiUrl.hostname)

      if (diagnostics.apiIsLoopback) {
        diagnostics.dnsResolution = true
      } else {
        const dns = await import('dns')
        await new Promise<void>((resolve, reject) => {
          dns.lookup(apiUrl.hostname, (err) => {
            if (err) reject(err)
            else resolve()
          })
        })
        diagnostics.dnsResolution = true
      }
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'DNS resolution failed')
    }

    try {
      const httpClient = getHttpClient()
      const startTime = Date.now()
      const result = await httpClient.checkConnectivityDetailed()
      diagnostics.apiReachable = result.ok
      diagnostics.apiBase = redactUrlForDiagnostics(result.baseURL)
      diagnostics.apiEndpoint = result.endpoint
      diagnostics.apiStatus = result.status
      diagnostics.apiError = result.error
      diagnostics.latency = Date.now() - startTime
    } catch (error) {
      logger.warn({ error }, 'API reachability test failed')
    }

    diagnostics.wsReachable = await this.probeRealtimeWebSocket()
    return diagnostics
  }

  private async probeRealtimeWebSocket(): Promise<boolean> {
    const config = getConfigManager().getConfig()
    if (config.realtime?.enabled !== true) {
      return false
    }

    try {
      const endpoint = new URL(config.realtime.wsUrl || config.wsUrl || config.apiBase)
      endpoint.protocol = endpoint.protocol === 'https:' || endpoint.protocol === 'wss:' ? 'wss:' : 'ws:'
      endpoint.pathname = '/socket.io/'
      endpoint.search = 'EIO=4&transport=websocket'
      endpoint.hash = ''

      return await new Promise<boolean>((resolve) => {
        const socket = new WebSocket(endpoint.toString(), {
          handshakeTimeout: 5000,
          agent: createTransportHttpsAgent(config.transportTls),
        })
        let settled = false
        const finish = (reachable: boolean) => {
          if (settled) return
          settled = true
          clearTimeout(timeout)
          socket.close()
          resolve(reachable)
        }
        const timeout = setTimeout(() => finish(false), 5000)
        socket.once('open', () => finish(true))
        socket.once('error', () => finish(false))
      })
    } catch (error) {
      logger.warn({ error }, 'Realtime WebSocket diagnostic probe failed')
      return false
    }
  }

  isRetryablePairingRequestError(error: unknown): boolean {
    if (isDeviceApiError(error)) {
      return error.transient
    }
    return false
  }

  shouldRetryPairingComplete(error: unknown): boolean {
    if (!isDeviceApiError(error)) {
      return false
    }
    if (error.code === 'CONFLICT' && error.message.includes('Pairing not confirmed')) {
      return true
    }
    return error.transient
  }

  isExpiredPairingCodeError(error: unknown): boolean {
    return isDeviceApiError(error) && error.code === 'NOT_FOUND'
  }

  isPairingNotConfirmedError(error: unknown): boolean {
    return isDeviceApiError(error) && error.code === 'CONFLICT' && error.message.includes('Pairing not confirmed')
  }

  isDeviceNotRegisteredError(error: unknown): boolean {
    return isDeviceApiError(error) && error.code === 'NOT_FOUND' && error.message.includes('Device not registered')
  }

  isInvalidCredentialError(error: unknown): boolean {
    return isDeviceApiError(error) && (error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED')
  }

  isTransientRuntimeError(error: unknown): boolean {
    return isDeviceApiError(error) ? error.transient : false
  }

  getBackendPairingStatusFromError(error: unknown): BackendPairingValidationStatus | null {
    if (!isDeviceApiError(error)) {
      return null
    }

    if (BACKEND_PAIRING_STATUS_VALUES.has(error.code as BackendPairingValidationStatus)) {
      return error.code as BackendPairingValidationStatus
    }

    const detailStatus =
      error.detailsPayload && typeof error.detailsPayload === 'object'
        ? (error.detailsPayload as Record<string, unknown>)['status'] ||
          (error.detailsPayload as Record<string, unknown>)['reason']
        : null

    if (
      typeof detailStatus === 'string' &&
      BACKEND_PAIRING_STATUS_VALUES.has(detailStatus as BackendPairingValidationStatus)
    ) {
      return detailStatus as BackendPairingValidationStatus
    }

    if (error.code === 'NOT_FOUND' && error.message.includes('Device not registered')) {
      return 'SCREEN_NOT_FOUND'
    }
    if (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN') {
      return error.message.toLowerCase().includes('revoked') ? 'PAIRING_REVOKED' : 'INVALID_TOKEN'
    }

    return null
  }

  private buildPairingCodeRequest(overrides: Partial<PairingCodeRequest> = {}): PairingCodeRequest {
    const displayProfile = getDisplayManager().getProfile()
    const display = displayProfile.output
    const width = display?.estimated_backing_px.width ?? 0
    const height = display?.estimated_backing_px.height ?? 0
    const hasValidDimensions = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    const orientation = hasValidDimensions && width >= height ? 'landscape' : 'portrait'

    const base: PairingCodeRequest = {
      device_label: os.hostname() || 'DARSHAN Screen',
      model: process.env['DARSHAN_DEVICE_MODEL'] || process.env['HEXMON_DEVICE_MODEL'] || os.type(),
      codecs: this.getSupportedCodecs(),
      device_info: {
        os: `${os.platform()} ${os.release()}`,
      },
      display_profile_v1: displayProfile,
    }

    if (hasValidDimensions) {
      base.width = width
      base.height = height
      base.aspect_ratio = this.getAspectRatio(width, height)
      base.orientation = orientation
    } else {
      logger.warn({ width, height }, 'Invalid display dimensions, omitting size fields from pairing request')
    }

    // Renderer input is allowed to supply an operator label only. Physical
    // display observations are main-process authority and must never be
    // replaceable by browser `window.screen` values.
    return {
      ...overrides,
      ...base,
      device_label: overrides.device_label ?? base.device_label,
      device_info: {
        ...base.device_info,
        ...overrides.device_info,
      },
    }
  }

  private getSupportedCodecs(): string[] {
    const value = process.env['DARSHAN_DEVICE_CODECS'] || process.env['HEXMON_DEVICE_CODECS']
    if (!value) {
      return ['h264']
    }

    return value
      .split(',')
      .map((codec) => codec.trim())
      .filter((codec) => codec.length > 0)
  }

  private getAspectRatio(width: number, height: number): string {
    const divisor = this.getGreatestCommonDivisor(width, height)
    return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`
  }

  private getGreatestCommonDivisor(a: number, b: number): number {
    let x = Math.abs(a)
    let y = Math.abs(b)

    while (y !== 0) {
      const temp = y
      y = x % y
      x = temp
    }

    return x || 1
  }

  private getIPAddresses(): string[] {
    const interfaces = os.networkInterfaces()
    const addresses: string[] = []

    for (const name of Object.keys(interfaces)) {
      const iface = interfaces[name]
      if (!iface) continue

      for (const addr of iface) {
        if (addr.family === 'IPv4' && !addr.internal) {
          addresses.push(addr.address)
        }
      }
    }

    return addresses
  }

  private isLoopbackHost(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  }

  private isPrivateIpv4(hostname: string): boolean {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
      return false
    }

    const parts = hostname.split('.')
    if (parts.length !== 4) {
      return false
    }

    const a = Number.parseInt(parts[0] || '', 10)
    const b = Number.parseInt(parts[1] || '', 10)

    if (Number.isNaN(a) || Number.isNaN(b)) {
      return false
    }

    if (a === 10) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    return false
  }
}

let pairingService: PairingService | null = null

export function getPairingService(): PairingService {
  if (!pairingService) {
    pairingService = new PairingService()
  }
  return pairingService
}

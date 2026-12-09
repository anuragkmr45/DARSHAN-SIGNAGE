import axios, { AxiosHeaders, AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios'
import type { AxiosError } from 'axios'
import * as https from 'https'
import { createHash } from 'crypto'
import { getLogger } from '../../../common/logger'
import { getConfigManager } from '../../../common/config'
import { redactUrlForDiagnostics, redactUrlOrPathForDiagnostics } from '../../../common/redaction'
import { getCertificateManager } from '../cert-manager'
import { AppConfig, BackendErrorCode, BackendErrorPayload, DeviceApiError, NetworkError } from '../../../common/types'
import { retryWithBackoff } from '../../../common/utils'
import { getDeviceStateStore } from '../device-state-store'
import { createTransportHttpsAgent, loadTransportCertificateAuthority } from './transport-tls'

const logger = getLogger('http-client')

export interface RetryPolicy {
  maxAttempts: number
  baseDelayMs: number
  maxDelayMs: number
}

declare module 'axios' {
  export interface AxiosRequestConfig {
    mtls?: boolean
    retry?: boolean
    retryPolicy?: RetryPolicy
    darshanTransportGeneration?: number
  }
}

const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 2000,
  maxDelayMs: 30000,
}

interface TransportAgentBinding {
  agent: https.Agent
  origin: string
  generation: number
  credentials: string
  pooled: boolean
  kind: 'mtls' | 'strict'
  trustEpoch: number
}

export class HttpClient {
  private client: AxiosInstance
  private mtlsEnabled: boolean
  private transportTls: AppConfig['transportTls']
  private transportGeneration = 0
  private transportUnavailable = false
  private transportConfigKey: string
  private disposed = false
  private mtlsLoadOrdinal = 0
  private mtlsCredentialDecision?: { ordinal: number; generation: number; credentials?: string }
  private mtlsAgent?: TransportAgentBinding
  private strictAgent?: TransportAgentBinding
  private strictCredentialDecision?: { generation: number; credentials: string }
  private strictBindings = new WeakMap<https.Agent, TransportAgentBinding>()
  private privateTrustObserved = false
  private privateTrustKey?: string
  private privateTrustEpoch = 0

  constructor() {
    const config = getConfigManager().getConfig()
    this.mtlsEnabled = config.mtls.enabled
    this.transportTls = config.transportTls
    const transportAgent = createTransportHttpsAgent(this.transportTls)
    this.transportConfigKey = this.configurationKey(config, transportAgent)

    this.client = axios.create({
      baseURL: config.apiBase,
      timeout: 30000,
      ...(transportAgent ? { httpsAgent: transportAgent } : {}),
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'DARSHAN/1.0.0',
      },
    })

    this.setupInterceptors()
    logger.info(
      { baseURL: redactUrlForDiagnostics(config.apiBase), mtlsEnabled: this.mtlsEnabled },
      'HTTP client initialized'
    )
  }

  private setupInterceptors(): void {
    this.client.interceptors.request.use(
      async (config) => {
        const generation = config.darshanTransportGeneration ?? this.transportGeneration
        if (this.transportUnavailable || generation !== this.transportGeneration) throw this.configurationError()
        config.darshanTransportGeneration = generation
        const shouldUseMtls = this.mtlsEnabled && config.mtls !== false && this.isHttpsRequest(config)
        let preparedMTLS: TransportAgentBinding | undefined
        if (shouldUseMtls) {
          try {
            preparedMTLS = await this.createMTLSAgent(config, generation)
            config.httpsAgent = preparedMTLS.agent
          }
          catch (error) { if (this.transportUnavailable || generation !== this.transportGeneration) throw this.configurationError(); throw error }
        } else if (config.httpsAgent && typeof config.httpsAgent === 'object') {
          preparedMTLS = this.strictBindings.get(config.httpsAgent)
        }

        if (this.isDeviceEndpoint(config.url || '')) {
          const state = getDeviceStateStore().getState()
          const deviceId = state.deviceId || getConfigManager().getConfig().deviceId
          const metadata = getCertificateManager().getCertificateMetadata()
          const headerValue = state.fingerprint || metadata?.serialNumber || metadata?.fingerprint
          const headers = AxiosHeaders.from(config.headers ?? {})
          if (!headerValue) {
            logger.warn(
              { url: redactUrlOrPathForDiagnostics(config.url) },
              'No device auth header value available for device request'
            )
          } else {
            headers.set('x-device-serial', headerValue)
          }

          if (headerValue && deviceId) {
            try {
              const timestamp = Date.now().toString()
              const signature = await getCertificateManager().signDeviceRequest({
                method: (config.method || 'GET').toUpperCase(),
                url: this.buildRequestSignatureUrl(config),
                deviceId,
                timestamp,
              })

              headers.set('x-device-auth-version', 'v1')
              headers.set('x-device-timestamp', timestamp)
              headers.set('x-device-signature', signature)
            } catch (error) {
              logger.debug(
                { url: redactUrlOrPathForDiagnostics(config.url), error: String(error) },
                'Skipping device request signature'
              )
            }
          }

          config.headers = headers
        }

        if (this.transportUnavailable || generation !== this.transportGeneration) throw this.configurationError()
        if (preparedMTLS) {
          try { this.assertAgentBinding(preparedMTLS, config) }
          catch (error) { if (!preparedMTLS.pooled) preparedMTLS.agent.destroy(); throw error }
        }
        return config
      },
      (error) => Promise.reject(error)
    )

    this.client.interceptors.response.use(
      (response) => {
        if (this.transportUnavailable || response.config.darshanTransportGeneration !== this.transportGeneration) throw this.configurationError()
        return response
      },
      async (error) => {
        const generation = (error as AxiosError)?.config?.darshanTransportGeneration
        return Promise.reject(this.transportUnavailable || (generation !== undefined && generation !== this.transportGeneration)
          ? this.configurationError() : this.normalizeError(error))
      }
    )
  }

  async get<T = unknown>(url: string, config?: AxiosRequestConfig): Promise<T> {
    return await this.executeWithRetry(
      async () => {
        const response = await this.client.get<T>(url, this.boundConfiguration(config))
        return response.data
      },
      url,
      'GET',
      config
    )
  }

  async getResponse<T = unknown>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
    return await this.executeWithRetry(async () => await this.client.get<T>(url, this.boundConfiguration(config)), url, 'GET', config)
  }

  async post<T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return await this.executeWithRetry(
      async () => {
        const response = await this.client.post<T>(url, data, this.boundConfiguration(config))
        return response.data
      },
      url,
      'POST',
      config
    )
  }

  async put<T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<T> {
    return await this.executeWithRetry(
      async () => {
        const response = await this.client.put<T>(url, data, this.boundConfiguration(config))
        return response.data
      },
      url,
      'PUT',
      config
    )
  }

  async delete<T = unknown>(url: string, config?: AxiosRequestConfig): Promise<T> {
    return await this.executeWithRetry(
      async () => {
        const response = await this.client.delete<T>(url, this.boundConfiguration(config))
        return response.data
      },
      url,
      'DELETE',
      config
    )
  }

  async head(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse> {
    return await this.client.head(url, this.boundConfiguration(config))
  }

  async checkConnectivity(): Promise<boolean> {
    const result = await this.checkConnectivityDetailed()
    return result.ok
  }

  async checkConnectivityDetailed(): Promise<{
    ok: boolean
    baseURL: string
    endpoint: string
    status?: number
    error?: string
  }> {
    const baseURL = this.client.defaults.baseURL || ''
    const diagnosticBaseURL = redactUrlForDiagnostics(baseURL) || '[invalid-url-redacted]'
    const endpoints = ['/api/v1/health', '/health', '/api/v1/device-pairing?page=1&limit=1']
    let lastError: string | undefined

    for (const endpoint of endpoints) {
      try {
        const response = await this.client.get(endpoint, this.boundConfiguration({
          timeout: 5000,
          validateStatus: () => true,
          mtls: false,
          retry: false,
        }))

        if (response.status >= 200 && response.status < 300) {
          return { ok: true, baseURL: diagnosticBaseURL, endpoint, status: response.status }
        }

        if (endpoint.includes('health') && response.status === 404) {
          lastError = `Health endpoint not found (${response.status})`
          continue
        }

        if (response.status < 500) {
          return { ok: true, baseURL: diagnosticBaseURL, endpoint, status: response.status }
        }

        lastError = `Health check returned ${response.status}`
      } catch (error) {
        const normalized = this.normalizeError(error)
        lastError = normalized.message
      }
    }

    return {
      ok: false,
      baseURL: diagnosticBaseURL,
      endpoint: endpoints[endpoints.length - 1] || '',
      error: lastError || 'Unknown network error',
    }
  }

  enableMTLS(): void {
    if (this.disposed) throw this.configurationError()
    if (!this.mtlsEnabled) this.invalidateMTLSAgent()
    this.mtlsEnabled = true
  }

  disableMTLS(): void {
    if (this.mtlsEnabled) this.invalidateMTLSAgent()
    this.mtlsEnabled = false
  }

  setBaseURL(baseURL: string): void {
    if (this.disposed) throw this.configurationError()
    if (baseURL !== this.client.defaults.baseURL) this.invalidateMTLSAgent()
    this.client.defaults.baseURL = baseURL
  }

  getStrictTransportHttpsAgent(): https.Agent | undefined {
    if (this.transportUnavailable || this.disposed) throw this.configurationError()
    try {
      // This selector is explicit: generic caller-supplied agents and legacy
      // trust defaults retain their previous behavior. Live always forces TLS
      // certificate validation and re-reads the current private CA each call.
      const ca = this.readCurrentTransportCA()
      if (!ca) {
        this.strictCredentialDecision = undefined
        this.destroyStrictAgent()
        return undefined
      }
      const generation = this.transportGeneration
      const credentials = createHash('sha256').update(ca).digest('hex')
      const origin = new URL(this.client.defaults.baseURL || '').origin
      this.strictCredentialDecision = { generation, credentials }
      if (this.strictAgent?.generation === generation && this.strictAgent.credentials === credentials && this.strictAgent.origin === origin) return this.strictAgent.agent
      this.destroyStrictAgent()
      const agent = new https.Agent({ ca, rejectUnauthorized: true, minVersion: 'TLSv1.2', keepAlive: true, maxFreeSockets: 1 })
      const binding = this.bindAgent(agent, origin, generation, credentials, true, 'strict')
      this.strictAgent = binding
      this.strictBindings.set(agent, binding)
      return agent
    } catch (error) {
      this.strictCredentialDecision = undefined
      this.destroyStrictAgent()
      throw error
    }
  }

  private readCurrentTransportCA(): Buffer | undefined {
    let ca: Buffer | undefined
    try { ca = loadTransportCertificateAuthority(this.transportTls) }
    catch (error) {
      this.retirePrivateTrust(undefined)
      throw error
    }
    const key = ca ? createHash('sha256').update(ca).digest('hex') : 'SYSTEM_DEFAULT'
    if (this.privateTrustObserved && this.privateTrustKey !== key) this.retirePrivateTrust(key)
    else {
      this.privateTrustObserved = true
      this.privateTrustKey = key
    }
    return ca
  }

  private retirePrivateTrust(key: string | undefined): void {
    // Both owned pools depend on this configured CA. A failure or rotation in
    // either selector must also fence work awaiting signatures in the other.
    this.privateTrustObserved = true
    this.privateTrustKey = key
    this.privateTrustEpoch += 1
    this.mtlsCredentialDecision = { ordinal: this.mtlsLoadOrdinal, generation: this.transportGeneration }
    this.strictCredentialDecision = undefined
    this.destroyMTLSAgent()
    this.destroyStrictAgent()
  }

  private destroyStrictAgent(): void {
    const previous = this.strictAgent
    this.strictAgent = undefined
    previous?.agent.destroy()
  }

  private destroyMTLSAgent(): void {
    const previous = this.mtlsAgent
    this.mtlsAgent = undefined
    previous?.agent.destroy()
  }

  private invalidateMTLSAgent(): void {
    this.transportGeneration += 1
    this.privateTrustObserved = false
    this.privateTrustKey = undefined
    this.mtlsCredentialDecision = undefined
    this.strictCredentialDecision = undefined
    this.destroyMTLSAgent()
    this.destroyStrictAgent()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.transportUnavailable = true
    this.invalidateMTLSAgent()
    this.client.defaults.httpsAgent?.destroy()
    this.client.defaults.httpsAgent = undefined
  }

  applyConfig(config: AppConfig): void {
    if (this.disposed) throw this.configurationError()
    let agent: https.Agent | undefined
    try { agent = createTransportHttpsAgent(config.transportTls) }
    catch {
      this.transportUnavailable = true
      this.invalidateMTLSAgent()
      throw this.configurationError()
    }
    const key = this.configurationKey(config, agent)
    if (this.transportUnavailable || key !== this.transportConfigKey || config.apiBase !== this.client.defaults.baseURL) this.invalidateMTLSAgent()
    this.mtlsEnabled = config.mtls.enabled
    this.transportTls = config.transportTls
    this.client.defaults.httpsAgent = agent
    this.client.defaults.baseURL = config.apiBase
    this.transportConfigKey = key
    this.transportUnavailable = false
  }

  private configurationKey(config: AppConfig, agent?: https.Agent): string {
    return JSON.stringify([config.apiBase, config.deviceId, config.environment, config.mtls, config.transportTls, agent?.options.ca])
  }

  private configurationError(): DeviceApiError {
    return new DeviceApiError({ code: 'NETWORK_ERROR', message: 'HTTP transport configuration changed or is unavailable', transient: false })
  }

  private boundConfiguration(config?: AxiosRequestConfig): AxiosRequestConfig {
    return { ...config, darshanTransportGeneration: this.transportGeneration }
  }

  getAxiosInstance(): AxiosInstance {
    return this.client
  }

  private async executeWithRetry<T>(
    fn: () => Promise<T>,
    url: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    config?: AxiosRequestConfig
  ): Promise<T> {
    const generation = this.transportGeneration
    const current = (): Promise<T> => {
      if (this.transportUnavailable || generation !== this.transportGeneration) throw this.configurationError()
      return fn()
    }
    if (config?.retry === false) {
      return await current()
    }

    const policy = config?.retryPolicy || DEFAULT_RETRY_POLICY
    return await retryWithBackoff(current, {
      maxAttempts: policy.maxAttempts,
      baseDelayMs: policy.baseDelayMs,
      maxDelayMs: policy.maxDelayMs,
      shouldRetry: (_attempt, error) => this.isRetryableError(error),
      onRetry: (attempt, error) => {
        logger.warn(
          { url: redactUrlOrPathForDiagnostics(url), method, attempt, error: error.message },
          'Retrying request'
        )
      },
    })
  }

  private isHttpsRequest(config: AxiosRequestConfig): boolean {
    const url = config.url || ''
    if (url.startsWith('https://')) return true
    if (url.startsWith('http://')) return false

    const base = config.baseURL || this.client.defaults.baseURL || ''
    if (base.startsWith('https://')) return true
    if (base.startsWith('http://')) return false

    return false
  }

  private buildRequestSignatureUrl(config: AxiosRequestConfig): string {
    const rawUrl = config.url || '/'
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      const parsed = new URL(rawUrl)
      return `${parsed.pathname}${parsed.search}`
    }

    const baseUrl = config.baseURL || this.client.defaults.baseURL || ''
    if (baseUrl.startsWith('http://') || baseUrl.startsWith('https://')) {
      const parsed = new URL(rawUrl, baseUrl)
      return `${parsed.pathname}${parsed.search}`
    }

    return rawUrl
  }

  private isDeviceEndpoint(url: string): boolean {
    if (!url) return false
    if (url.startsWith('/api/v1/device')) return true
    if (url.startsWith('http://') || url.startsWith('https://')) {
      try {
        const parsed = new URL(url)
        return parsed.pathname.startsWith('/api/v1/device')
      } catch {
        return false
      }
    }
    return false
  }

  private assertAgentBinding(binding: TransportAgentBinding, config?: AxiosRequestConfig): void {
    const decision = binding.kind === 'mtls' ? this.mtlsCredentialDecision : this.strictCredentialDecision
    const pool = binding.kind === 'mtls' ? this.mtlsAgent : this.strictAgent
    if (this.transportUnavailable || binding.generation !== this.transportGeneration || binding.trustEpoch !== this.privateTrustEpoch ||
      decision?.generation !== binding.generation || decision.credentials !== binding.credentials ||
      (binding.pooled && pool !== binding) ||
      (config && (config.httpsAgent !== binding.agent ||
        new URL(config.url || '', config.baseURL || this.client.defaults.baseURL).origin !== binding.origin))) {
      throw this.configurationError()
    }
  }

  private bindAgent(agent: https.Agent, origin: string, generation: number, credentials: string, pooled: boolean, kind: 'mtls' | 'strict'): TransportAgentBinding {
    const binding: TransportAgentBinding = Object.freeze({ agent, origin, generation, credentials, pooled, kind, trustEpoch: this.privateTrustEpoch })
    // Axios can yield again after its final request interceptor. Agent.destroy
    // alone does not forbid a later addRequest on that same retired object.
    const addRequest = Reflect.get(agent, 'addRequest')
    if (typeof addRequest !== 'function') throw this.configurationError()
    Object.defineProperty(agent, 'addRequest', {
      configurable: true, writable: true,
      value: (...args: unknown[]) => {
        this.assertAgentBinding(binding)
        return Reflect.apply(addRequest, agent, args)
      },
    })
    return binding
  }

  private async createMTLSAgent(config: AxiosRequestConfig, generation: number): Promise<TransportAgentBinding> {
    const loadOrdinal = ++this.mtlsLoadOrdinal
    const trustEpoch = this.privateTrustEpoch
    try {
      const certManager = getCertificateManager()
      const certs = await certManager.loadCertificates()
      // Re-read current credential/trust bytes on every request. A pooled socket
      // must never keep a removed or rotated on-disk identity usable.
      if (this.transportUnavailable || generation !== this.transportGeneration || trustEpoch !== this.privateTrustEpoch) throw this.configurationError()
      const ca = this.readCurrentTransportCA() ?? certs.ca
      const hash = createHash('sha256')
      for (const bytes of [certs.cert, certs.key, ca]) hash.update(`${bytes.length}:`).update(bytes)
      const credentials = hash.digest('hex')
      const origin = new URL(config.url || '', config.baseURL || this.client.defaults.baseURL).origin
      const apiOrigin = new URL(this.client.defaults.baseURL || '').origin
      const decision = this.mtlsCredentialDecision
      if (decision?.generation === generation && decision.ordinal > loadOrdinal) {
        // A newer successful read (including a cache hit) or failed read wins.
        // Failed reads leave a tombstone even after the old pool is destroyed.
        if (decision.credentials !== credentials) throw this.configurationError()
      } else {
        this.mtlsCredentialDecision = { ordinal: loadOrdinal, generation, credentials }
      }
      if (this.mtlsAgent && (this.mtlsAgent.generation !== generation || this.mtlsAgent.credentials !== credentials)) {
        this.destroyMTLSAgent()
      }
      if (this.mtlsAgent?.origin === origin && this.mtlsAgent.generation === generation) return this.mtlsAgent

      // Requests initially addressed to the configured API origin opt into
      // reuse; redirects retain the caller's existing policy. Explicit other
      // HTTPS origins retain fresh agents and cannot replace the API pool.
      const reusable = origin === apiOrigin
      const agent = new https.Agent({
        cert: certs.cert,
        key: certs.key,
        ca,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        ...(reusable ? { keepAlive: true, maxFreeSockets: 1 } : {}),
      })
      const binding = this.bindAgent(agent, origin, generation, credentials, reusable, 'mtls')
      if (reusable) this.mtlsAgent = binding
      return binding
    } catch (error) {
      // An obsolete credential load must not destroy a newer generation's pool.
      if (generation === this.transportGeneration && (!this.mtlsCredentialDecision || this.mtlsCredentialDecision.ordinal <= loadOrdinal)) {
        this.mtlsCredentialDecision = { ordinal: loadOrdinal, generation }
        this.destroyMTLSAgent()
      }
      logger.error({ error }, 'Failed to create mTLS agent')
      throw new NetworkError('Failed to load mTLS certificates', { error: String(error) })
    }
  }

  private isRetryableError(error: unknown): boolean {
    if (error instanceof DeviceApiError) {
      if (error.code === 'TIME_SYNC_REQUIRED') return false // An older backend may still require site-time provisioning; do not retry in a tight transport loop.
      return error.transient
    }
    return false
  }

  private normalizeError(error: unknown): Error {
    if (error instanceof DeviceApiError) {
      return error
    }

    const axiosError = error as AxiosError<BackendErrorPayload>
    const response = axiosError.response
    const payload = response?.data?.error

    if (response) {
      const status = response.status
      const code = (payload?.code || this.codeFromStatus(status)) as BackendErrorCode
      const message = payload?.message || axiosError.message || `HTTP ${status}`
      return new DeviceApiError({
        status,
        code,
        message,
        traceId: payload?.traceId,
        detailsPayload: payload?.details,
        transient: status === 408 || status === 429 || status >= 500,
      })
    }

    const code = axiosError.code || ''
    const message = axiosError.message || 'Network request failed'
    return new DeviceApiError({
      code: 'NETWORK_ERROR',
      message,
      transient: /ECONNREFUSED|ECONNABORTED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ERR_NETWORK/i.test(
        `${code} ${message}`
      ),
      detailsPayload: { code },
    })
  }

  private codeFromStatus(status: number): BackendErrorCode {
    if (status === 400) return 'BAD_REQUEST'
    if (status === 401) return 'UNAUTHORIZED'
    if (status === 403) return 'FORBIDDEN'
    if (status === 404) return 'NOT_FOUND'
    if (status === 409) return 'CONFLICT'
    if (status === 422) return 'VALIDATION_ERROR'
    return 'INTERNAL_ERROR'
  }
}

let httpClient: HttpClient | null = null

export function getHttpClient(): HttpClient {
  if (!httpClient) {
    httpClient = new HttpClient()
  }
  return httpClient
}

export function disposeHttpClient(): void {
  httpClient?.dispose()
}

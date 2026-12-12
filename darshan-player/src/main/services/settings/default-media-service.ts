/**
 * Default Media Service - Poll the backend for the resolved device fallback media
 */

import { BrowserWindow } from 'electron'
import { EventEmitter } from 'events'
import * as fs from 'fs'
import * as path from 'path'
import { createHash, createPublicKey, randomUUID, X509Certificate } from 'crypto'
import { pathToFileURL } from 'url'
import { getLogger } from '../../../common/logger'
import { getConfigManager } from '../../../common/config'
import { DefaultMediaResponse, CacheError } from '../../../common/types'
import { immutableMediaDescriptor } from '../../../common/media-integrity'
import type { AuthorityWatermark, PlaybackSelection } from '../../../common/playback-control'
import { OFFLINE_DEFAULT_RECEIPT_FILE, isOfflineDefaultReceipt, makeOfflineDefaultReceipt, matchesOfflineDefaultReceipt, sameDefaultAuthority, type OfflineDefaultReceipt } from '../../../common/offline-default-receipt'
import { atomicWrite, ensureDir } from '../../../common/utils'
import { buildRevisionedCacheKey, getCacheManager, type CachePinAsset, type PublishedCachePinOwner } from '../cache/cache-manager'
import { getDeviceStateStore } from '../device-state-store'
import { getPairingService } from '../pairing-service'
import { getSecurePlaybackGuard } from '../secure-playback-guard'
import { getSettingsClient, normalizeDefaultMediaResponse } from './settings-client'

const logger = getLogger('default-media-service')

function normalizeComparableAssetUrl(value?: string): string | undefined {
  if (!value) {
    return undefined
  }

  try {
    const parsed = new URL(value)
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return value
  }
}

export class DefaultMediaService extends EventEmitter {
  private mainWindow?: BrowserWindow
  private pollInterval?: NodeJS.Timeout
  private current: DefaultMediaResponse = { source: 'NONE', aspect_ratio: null, media_id: null, media: null }
  private cachePath: string
  private isRunning = false
  private refreshPromise?: Promise<DefaultMediaResponse>
  private lastRefreshSucceeded = false
  private refreshGeneration = 0
  private requestedVersion?: string
  private targetRevision = 0
  private strictMedia = false
  private currentVerified = false
  private selectedDefault?: Extract<PlaybackSelection, { kind: 'default' }>
  private defaultPin?: PublishedCachePinOwner
  private acceptedDefaultAuthority?: AuthorityWatermark
  private offlineReceiptActive = false
  private startupCacheLoad?: Promise<void>
  private readonly offlineReceiptPath: string
  private offlineRetirementFailed = false
  private offlineReceiptEpoch = 0

  constructor() {
    super()
    const config = getConfigManager().getConfig()
    this.cachePath = path.join(config.cache.path, 'default-media.json')
    this.offlineReceiptPath = path.join(config.cache.path, OFFLINE_DEFAULT_RECEIPT_FILE)
    ensureDir(path.dirname(this.cachePath), 0o755)
    const state = getDeviceStateStore().getState()
    this.strictMedia = Boolean(state.playbackAuthority) || state.offlineDefaultReceipt !== undefined || fs.existsSync(this.offlineReceiptPath)
    getDeviceStateStore().onChange(() => {
      if (this.offlineReceiptActive && !this.offlineReceiptMatches(this.current)) this.invalidateOfflineDefault()
    })
    this.startupCacheLoad = this.loadCached()
  }

  initialize(mainWindow: BrowserWindow): void {
    this.mainWindow = mainWindow
    logger.info('Default media service initialized')
  }

  start(options: { networkPolling?: boolean } = {}): void {
    if (this.isRunning) {
      return
    }

    const networkPolling = options.networkPolling !== false
    const intervalMs = getConfigManager().getConfig().intervals.defaultMediaPollMs || 300000
    this.isRunning = true

    if (!networkPolling) {
      logger.info('Default media service started; realtime desired-state reconciliation owns network refreshes')
      return
    }

    this.refreshNow('startup').catch((error) => {
      logger.warn({ error }, 'Initial default media fetch failed')
    }).finally(() => {
      this.scheduleNextPoll(intervalMs)
    })

    logger.info({ intervalMs }, 'Default media polling started as a fallback')
  }

  stop(): void {
    if (this.pollInterval) {
      clearTimeout(this.pollInterval)
      this.pollInterval = undefined
    }
    this.isRunning = false
  }

  getCurrent(): DefaultMediaResponse {
    return this.current
  }

  getOfflineDefaultAsset(): CachePinAsset | undefined {
    const descriptor = immutableMediaDescriptor(this.current.media)
    if (this.offlineRetirementFailed || !getPairingService().isPairedDevice() || !this.currentVerified ||
      !this.current.media_id || !this.current.media?.local_path || !descriptor ||
      (this.offlineReceiptActive && !this.offlineReceiptMatches(this.current))) return undefined
    return { cacheKey: buildRevisionedCacheKey(this.current.media_id, descriptor.sha256), ...descriptor }
  }

  finishOfflineDefaultRetention(): boolean {
    const asset = this.getOfflineDefaultAsset()
    if (asset && getCacheManager().isOfflineDefaultRetained(asset.cacheKey)) return true
    // An identity/default transition can occur while the forced cache clear
    // drains. Release any candidate committed after that transition.
    this.releaseDefaultPin()
    // Do not offer stale remote URLs or an unverified/missing local file offline.
    this.currentVerified = false
    this.current = { source: 'NONE', aspect_ratio: null, media_id: null, media: null }
    this.emit('changed', this.current)
    if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.webContents.send('default-media:changed', this.current)
    return false
  }

  didLastRefreshSucceed(): boolean {
    return this.lastRefreshSucceeded
  }

  getAcceptedVersion(): string | undefined { return this.current.version }

  fenceForPlaybackSelection(selection: PlaybackSelection, authority?: AuthorityWatermark): void {
    const restored = this.offlineReceiptActive && this.offlineReceiptMatches(this.current)
    const previousAuthority = this.acceptedDefaultAuthority ?? (restored ? getDeviceStateStore().getState().offlineDefaultReceipt?.authority : undefined)
    const boundPreviousDefault = this.selectedDefault ?? (restored ? { media_id: this.current.media_id, version: this.current.version } : undefined)
    if (selection.kind !== 'default' || !sameDefaultAuthority(authority, previousAuthority) ||
      boundPreviousDefault?.media_id !== selection.media_id || boundPreviousDefault?.version !== selection.version) {
      this.invalidateOfflineDefault()
    }
    this.acceptedDefaultAuthority = selection.kind === 'default' && authority
      ? { generation: authority.generation, epoch: authority.epoch, revision: authority.revision } : undefined
    this.strictMedia = true
    const previousDefault = this.selectedDefault
    this.selectedDefault = selection.kind === 'default' ? selection : undefined
    if (!this.current.media_id) {
      if (previousDefault?.media_id !== this.selectedDefault?.media_id || previousDefault?.version !== this.selectedDefault?.version) this.refreshGeneration++
      return
    }
    if (selection.kind !== 'empty' && selection.kind !== 'default') return
    if (selection.kind === 'default' && this.currentVerified && this.current.media_id === selection.media_id && this.current.version === selection.version) {
      const current = this.current, generation = this.refreshGeneration, receiptEpoch = this.offlineReceiptEpoch
      queueMicrotask(() => { void this.persistOfflineDefault(current, generation, receiptEpoch) })
      return
    }
    this.releaseDefaultPin()
    this.refreshGeneration++
    this.lastRefreshSucceeded = false
    this.currentVerified = false
    this.current = { source: 'NONE', aspect_ratio: null, media_id: null, media: null }
    this.emit('changed', this.current)
    if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.webContents.send('default-media:changed', this.current)
  }

  clearIdentityBoundState(): void {
    this.invalidateOfflineDefault()
    this.acceptedDefaultAuthority = undefined
    this.releaseDefaultPin()
    this.strictMedia = false
    this.currentVerified = false
    this.selectedDefault = undefined
    this.refreshGeneration += 1
    this.lastRefreshSucceeded = false
    const hadMedia = Boolean(this.current.media_id)
    this.current = { source: 'NONE', aspect_ratio: null, media_id: null, media: null }

    if (fs.existsSync(this.cachePath)) {
      try {
        fs.unlinkSync(this.cachePath)
      } catch (error) {
        logger.warn({ error, cachePath: this.cachePath }, 'Failed to remove cached default media metadata')
      }
    }

    if (hadMedia) {
      this.emit('changed', this.current)
      if (this.mainWindow) {
        this.mainWindow.webContents.send('default-media:changed', this.current)
      }
    }
  }

  enterSecurityLock(): void {
    this.refreshGeneration += 1
    this.lastRefreshSucceeded = false
  }

  /** Retire the capability before any identity/selection transition can await. */
  invalidateOfflineDefault(): void {
    this.offlineReceiptEpoch++
    this.acceptedDefaultAuthority = undefined
    const wasOffline = this.offlineReceiptActive
    this.offlineReceiptActive = false
    if (wasOffline) {
      this.releaseDefaultPin()
      this.currentVerified = false
      this.current = { source: 'NONE', aspect_ratio: null, media_id: null, media: null }
      this.emit('changed', this.current)
      if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.webContents.send('default-media:changed', this.current)
    }
    if (getDeviceStateStore().getState().offlineDefaultReceipt !== undefined) {
      void getDeviceStateStore().update({ offlineDefaultReceipt: undefined })
        .catch(() => logger.warn('Offline default receipt invalidation persistence degraded'))
    }
    try {
      this.retireOfflineWitness()
    } catch {
      this.offlineRetirementFailed = true
      this.currentVerified = false
      this.current = { source: 'NONE', aspect_ratio: null, media_id: null, media: null }
      this.emit('changed', this.current)
      getSecurePlaybackGuard().requireFreshPlaybackAuthority('offline-default-retirement-failed')
      throw new CacheError('Offline default retirement could not be made durable; online operator recovery is required', { reason: 'OFFLINE_DEFAULT_RETIREMENT_FAILED' })
    }
  }

  private readOfflineWitness(file = this.offlineReceiptPath): OfflineDefaultReceipt | undefined {
    try {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
      try {
        const before = fs.fstatSync(fd)
        if (!before.isFile() || before.nlink !== 1 || before.size > 4096) return undefined
        const raw = fs.readFileSync(fd, 'utf8'), after = fs.fstatSync(fd), value: unknown = JSON.parse(raw)
        if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
          !isOfflineDefaultReceipt(value) || JSON.stringify(value) !== raw) return undefined
        return value
      } finally { fs.closeSync(fd) }
    } catch { return undefined }
  }

  private retireOfflineWitness(): void {
    if (!fs.existsSync(this.offlineReceiptPath)) return
    const value = this.readOfflineWitness(), before = fs.lstatSync(this.offlineReceiptPath)
    if (!value || !before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw new Error('Unknown offline receipt file retained')
    // Retirement precedes the asynchronous state/floor write. A failed state
    // rename can never revive its old receipt without this independent file.
    const retained = path.join(path.dirname(this.offlineReceiptPath), `.offline-default-retired-${randomUUID()}.json`)
    fs.renameSync(this.offlineReceiptPath, retained)
    const after = fs.lstatSync(retained)
    if (before.dev !== after.dev || before.ino !== after.ino || JSON.stringify(this.readOfflineWitness(retained)) !== JSON.stringify(value)) {
      throw new Error('Changed offline receipt retained for operator recovery')
    }
  }

  /** Called after the offline paired lifecycle is established, not as a lease. */
  async restoreOfflineDefault(): Promise<void> {
    await this.startupCacheLoad
    await this.loadCached()
  }

  private offlineIdentitySha256(): string | undefined {
    try {
      const state = getDeviceStateStore().getState(), config = getConfigManager().getConfig()
      const device = getPairingService().getDeviceId(), server = state.lastValidatedServerIdentity
      const age = Date.now() - Date.parse(state.lastPairingValidatedAt ?? '')
      if (!getPairingService().isPairedDevice() || !device || state.lastValidatedDeviceId !== device ||
        !['VALID', 'VALID_NO_CONTENT'].includes(state.lastPairingValidationStatus ?? '') ||
        !Number.isFinite(age) || age < 0 || age > (config.pairing?.offlineValidationGraceMs ?? 7 * 86400000) ||
        !state.fingerprint || !server || !server.environment || !server.deploymentId || !server.serverId) return undefined
      const read = (file: string): Buffer => {
        const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
        try {
          const before = fs.fstatSync(fd)
          if (!before.isFile() || before.nlink !== 1 || before.size > 65536) throw new Error('Invalid offline identity input')
          const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd)
          if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
            before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('Changed offline identity input')
          return bytes
        } finally { fs.closeSync(fd) }
      }
      const hash = (raw: Buffer): string => createHash('sha256').update(raw).digest('hex')
      const certificate = new X509Certificate(read(config.mtls.certPath)), key = read(config.mtls.keyPath)
      if (Date.parse(certificate.validFrom) > Date.now() || Date.parse(certificate.validTo) <= Date.now() ||
        !createPublicKey(key).export({ type: 'spki', format: 'der' }).equals(certificate.publicKey.export({ type: 'spki', format: 'der' }))) return undefined
      const credential = path.join(path.dirname(getConfigManager().getConfigPath()), 'pairing-credential')
      return hash(Buffer.from(JSON.stringify([device, state.fingerprint, state.pairingGeneration ?? null,
        hash(certificate.raw), hash(key), hash(read(config.mtls.caPath)), fs.existsSync(credential) ? hash(read(credential)) : 'ABSENT',
        server.environment, server.deploymentId, server.serverId, config.apiBase, config.wsUrl, config.realtime?.wsUrl ?? null,
        config.environment?.name, config.transportTls.enabled, config.transportTls.strictCertificateValidation,
        config.transportTls.caPath ? hash(read(config.transportTls.caPath)) : 'ABSENT'])))
    } catch { return undefined }
  }

  private offlineReceiptMatches(payload: DefaultMediaResponse, requireWitness = true): boolean {
    const state = getDeviceStateStore().getState(), identity = this.offlineIdentitySha256()
    if (!identity || !matchesOfflineDefaultReceipt(state.offlineDefaultReceipt, identity, state.playbackAuthority, payload)) return false
    if (requireWitness && JSON.stringify(this.readOfflineWitness()) !== JSON.stringify(state.offlineDefaultReceipt)) return false
    const negative = state.playbackRevocation, authority = state.offlineDefaultReceipt.authority
    try {
      if (negative && (BigInt(negative.generation) > BigInt(authority.generation) ||
        (negative.generation === authority.generation && (negative.epoch !== authority.epoch || BigInt(negative.revision) >= BigInt(authority.revision))))) return false
    } catch { return false }
    return true
  }

  private async persistOfflineDefault(payload: DefaultMediaResponse, generation: number, receiptEpoch = this.offlineReceiptEpoch): Promise<void> {
    const identity = this.offlineIdentitySha256(), authority = this.acceptedDefaultAuthority
    if (!identity || !authority || receiptEpoch !== this.offlineReceiptEpoch || generation !== this.refreshGeneration || this.current !== payload || !this.currentVerified ||
      this.selectedDefault?.media_id !== payload.media_id || this.selectedDefault.version !== payload.version ||
      !sameDefaultAuthority(authority, getDeviceStateStore().getState().playbackAuthority) ||
      getSecurePlaybackGuard().isPlaybackLocked() || !this.defaultPin || !getCacheManager().isPublishedOccurrenceReady(this.defaultPin)) return
    const receipt = makeOfflineDefaultReceipt(identity, authority, payload)
    if (!receipt) return
    try {
      await getDeviceStateStore().update({ offlineDefaultReceipt: receipt })
      if (receiptEpoch !== this.offlineReceiptEpoch || generation !== this.refreshGeneration || this.current !== payload || !this.offlineReceiptMatches(payload, false)) {
        if (getDeviceStateStore().getState().offlineDefaultReceipt === receipt) this.invalidateOfflineDefault()
        return
      }
      if (JSON.stringify(this.readOfflineWitness()) !== JSON.stringify(receipt)) {
        this.retireOfflineWitness()
        const fd = fs.openSync(this.offlineReceiptPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600)
        try { fs.writeFileSync(fd, JSON.stringify(receipt)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      }
      this.offlineRetirementFailed = false
    } catch {
      if (getDeviceStateStore().getState().offlineDefaultReceipt === receipt) {
        try { this.invalidateOfflineDefault() } catch { /* The guard is already fenced and the file retained. */ }
      }
      logger.warn('Offline default acceptance persistence degraded')
    }
  }

  async getDefaultMedia(options: { refresh?: boolean } = {}): Promise<DefaultMediaResponse> {
    if (options.refresh !== false) {
      await this.refreshNow('manual')
    }
    return this.current
  }

  async refreshNow(reason: string, expectedVersion?: string | null): Promise<DefaultMediaResponse> {
    if (getSecurePlaybackGuard().isPlaybackLocked()) {
      this.lastRefreshSucceeded = false
      logger.debug({ reason }, 'Ignoring default media refresh while the playback security lock is active')
      return this.current
    }

    if (expectedVersion !== undefined && expectedVersion !== this.requestedVersion) {
      this.requestedVersion = expectedVersion ?? undefined
      this.targetRevision++
      this.refreshGeneration++
    }
    if (this.refreshPromise) {
      return this.refreshPromise
    }

    const drain = async () => {
      while (true) {
        const generation = this.refreshGeneration
        const revision = this.targetRevision
        const result = await this.fetchAndUpdate(reason, generation)
        if (revision === this.targetRevision || getSecurePlaybackGuard().isPlaybackLocked()) return result
      }
    }
    const refreshPromise = drain().finally(() => {
      if (this.refreshPromise === refreshPromise) {
        this.refreshPromise = undefined
      }
    })
    this.refreshPromise = refreshPromise

    return refreshPromise
  }

  private async fetchAndUpdate(reason: string, generation: number, retryOnExpired = true): Promise<DefaultMediaResponse> {
    const pairingService = getPairingService()
    const deviceId = pairingService.getDeviceId()
    if (!pairingService.isPairedDevice() || !deviceId) {
      logger.debug('Skipping default media fetch: device not paired')
      return this.current
    }

    try {
      const settingsClient = getSettingsClient()
      const fetched = await settingsClient.getDefaultMedia(deviceId)
      if (generation !== this.refreshGeneration) {
        logger.debug({ generation, reason }, 'Discarding stale default media response before hydration')
        return this.current
      }
      if (this.strictMedia && this.selectedDefault && (fetched.media_id !== this.selectedDefault.media_id || fetched.version !== this.selectedDefault.version)) {
        throw new CacheError('Default response does not match current signed selection', { reason: 'DEFAULT_AUTHORITY_MISMATCH' })
      }
      if (this.current.media_id && this.current.media_id !== fetched.media_id) {
        // The old fallback is no longer authorized. Fence it before awaiting B.
        this.current = { ...fetched, media_id: null, media: null }
        this.emit('changed', this.current)
        if (this.mainWindow && this.mainWindow.isDestroyed?.() !== true) this.mainWindow.webContents.send('default-media:changed', this.current)
      }
      const next = await this.hydrateWithCache(fetched)
      if (generation !== this.refreshGeneration) {
        logger.debug({ generation, reason }, 'Discarding stale default media refresh result')
        return this.current
      }
      const changed = this.hasChanged(this.current, next)

      this.current = next
      this.currentVerified = Boolean(immutableMediaDescriptor(next.media) && next.media?.local_path)
      this.lastRefreshSucceeded = true
      let persisted = false
      await this.persistCache(next).then(() => { persisted = true }).catch((error) => {
        logger.warn({ error }, 'Failed to persist default media cache')
      })
      if (persisted) await this.persistOfflineDefault(next, generation)
      if (generation !== this.refreshGeneration || this.current !== next) return this.current

      if (changed) {
        this.emit('changed', next)
        if (this.mainWindow) {
          this.mainWindow.webContents.send('default-media:changed', next)
        }
      }

      logger.info(
        { reason, changed, hasMedia: Boolean(next.media_id), source: next.source, aspectRatio: next.aspect_ratio },
        'Default media refreshed'
      )
      return next
    } catch (error) {
      if (generation !== this.refreshGeneration) {
        logger.debug({ generation, reason }, 'Discarding stale default media refresh failure')
        return this.current
      }
      if (error instanceof CacheError && error.details?.['reason'] === 'URL_EXPIRED' && retryOnExpired && !getSecurePlaybackGuard().isPlaybackLocked()) {
        // Re-read resolved URLs once, still requiring the current signed
        // selection/version and generation before any bytes can be installed.
        return await this.fetchAndUpdate(reason, generation, false)
      }
      this.lastRefreshSucceeded = false
      logger.warn({ error, reason }, 'Failed to refresh default media')
      return this.current
    }
  }

  private scheduleNextPoll(intervalMs: number): void {
    if (!this.isRunning) {
      return
    }

    if (this.pollInterval) {
      clearTimeout(this.pollInterval)
    }

    const jitter = intervalMs * 0.15 * (Math.random() * 2 - 1)
    const delayMs = Math.max(1000, Math.round(intervalMs + jitter))
    this.pollInterval = setTimeout(() => {
      this.refreshNow('poll')
        .catch((error) => {
          logger.warn({ error }, 'Default media poll failed')
        })
        .finally(() => {
          this.scheduleNextPoll(intervalMs)
        })
    }, delayMs)
  }

  private hasChanged(previous: DefaultMediaResponse, next: DefaultMediaResponse): boolean {
    if (previous.media_id !== next.media_id) {
      return true
    }

    if (previous.source !== next.source || previous.aspect_ratio !== next.aspect_ratio) {
      return true
    }

    if (!previous.media || !next.media) {
      return previous.media !== next.media
    }

    return (
      previous.media.id !== next.media.id ||
      normalizeComparableAssetUrl(previous.media.media_url) !== normalizeComparableAssetUrl(next.media.media_url) ||
      previous.media.source_url !== next.media.source_url ||
      normalizeComparableAssetUrl(previous.media.fallback_media_url) !==
        normalizeComparableAssetUrl(next.media.fallback_media_url) ||
      previous.media.fallback_media_revision !== next.media.fallback_media_revision ||
      previous.media.fallback_media_sha256 !== next.media.fallback_media_sha256 ||
      previous.media.sha256 !== next.media.sha256 || previous.media.size !== next.media.size ||
      normalizeComparableAssetUrl(previous.media.local_url) !== normalizeComparableAssetUrl(next.media.local_url) ||
      previous.media.type !== next.media.type ||
      previous.media.name !== next.media.name ||
      previous.media.content_type !== next.media.content_type ||
      previous.media.source_content_type !== next.media.source_content_type
    )
  }

  private async loadCached(): Promise<void> {
    const generation = this.refreshGeneration
    if (!fs.existsSync(this.cachePath)) {
      return
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.cachePath, 'utf-8'))
      const cached = normalizeDefaultMediaResponse(raw)
      let hydrated = await this.hydrateFromExistingCache(cached)
      if (generation !== this.refreshGeneration) return
      // Verified bytes are not a fresh playback grant. A strict startup cache
      // cannot populate the current default before authority bootstrap, or
      // overwrite a different signed selection. Reconciliation repairs it.
      let offlineOnly = false
      if (this.strictMedia && (getSecurePlaybackGuard().isPlaybackLocked() || !this.selectedDefault ||
        hydrated.media_id !== this.selectedDefault.media_id || hydrated.version !== this.selectedDefault.version)) {
        if (!this.offlineReceiptMatches(hydrated)) return
        const descriptor = immutableMediaDescriptor(hydrated.media)
        if (!descriptor || !hydrated.media_id || !hydrated.media) return
        const manager = getCacheManager(), cacheKey = buildRevisionedCacheKey(hydrated.media_id, descriptor.sha256)
        const hash = descriptor.sha256
        const owner = { publishId: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`, scheduleItemId: hydrated.media_id }
        this.defaultPin = owner
        const receipt = getDeviceStateStore().getState().offlineDefaultReceipt
        const ready = await manager.pinPublishedOccurrence(owner, [{ cacheKey, ...descriptor }], { protectKeys: [cacheKey] })
        const file = await manager.getVerified(cacheKey, descriptor.sha256, descriptor.size, hydrated.media.content_type)
        if (!ready.ready || !file || generation !== this.refreshGeneration || this.defaultPin !== owner ||
          getDeviceStateStore().getState().offlineDefaultReceipt !== receipt || !this.offlineReceiptMatches(hydrated) ||
          !manager.isPublishedOccurrenceReady(owner)) {
          if (this.defaultPin === owner) this.releaseDefaultPin()
          return
        }
        // Derive the local URL from the verified CAS entry, never disk metadata.
        hydrated = { ...hydrated, media: { ...hydrated.media, local_path: file, local_url: pathToFileURL(file).toString() } }
        offlineOnly = true
      }
      this.current = hydrated
      this.currentVerified = Boolean(immutableMediaDescriptor(hydrated.media) && hydrated.media?.local_path)
      this.offlineReceiptActive = offlineOnly
      if (hydrated.media_id) {
        logger.info({ mediaId: hydrated.media_id }, 'Loaded cached default media')
      }
      // The first renderer request can finish before asynchronous verification.
      // Publish the completed payload through the same event/IPC path as fetch.
      this.emit('changed', hydrated)
      if (generation !== this.refreshGeneration || this.current !== hydrated ||
        (this.strictMedia && getSecurePlaybackGuard().isPlaybackLocked() &&
          !(this.offlineReceiptActive && this.offlineReceiptMatches(hydrated)))) return
      if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.webContents.send('default-media:changed', hydrated)
    } catch (error) {
      logger.warn({ error }, 'Failed to load cached default media')
    }
  }

  private async persistCache(payload: DefaultMediaResponse): Promise<void> {
    await atomicWrite(this.cachePath, JSON.stringify(payload, null, 2))
  }

  private async hydrateWithCache(payload: DefaultMediaResponse): Promise<DefaultMediaResponse> {
    const media = payload.media
    const mediaId = payload.media_id

    if (media?.type === 'WEBPAGE') {
      return { ...payload, media_id: null, media: null }
    }
    if (!media || !mediaId) {
      return payload
    }

    const cacheManager = getCacheManager()
    const generation = this.refreshGeneration
    let invalidated = false
    const unsubscribe = cacheManager.onInvalidated(() => { invalidated = true })
    let pinOwner: PublishedCachePinOwner | undefined
    try {
      const descriptor = immutableMediaDescriptor(media)
      if (this.strictMedia && !descriptor) throw new CacheError('Default media has no immutable delivered-object descriptor', { reason: 'INVALID_MEDIA_DESCRIPTOR' })
      const cacheRevision = descriptor?.sha256
      const cacheKey = buildRevisionedCacheKey(mediaId, cacheRevision)
      const cacheUrl = media.media_url
      if (descriptor && /^[a-f0-9-]{36}$/i.test(mediaId)) {
        const hash = descriptor.sha256
        const owner = { publishId: `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`, scheduleItemId: mediaId }
        if (this.defaultPin && (this.defaultPin.publishId !== owner.publishId || this.defaultPin.scheduleItemId !== owner.scheduleItemId)) this.releaseDefaultPin()
        this.defaultPin = owner
        pinOwner = owner
        await cacheManager.pinPublishedOccurrence(owner, [{ cacheKey, ...descriptor }], { retainMissing: true, protectKeys: [cacheKey] })
      }

      try {
        if (cacheUrl) {
          await cacheManager.add(cacheKey, cacheUrl, descriptor?.sha256 ?? media.fallback_media_sha256, {
            expectedSize: descriptor?.size,
            contentType: media.content_type,
            source: 'DEFAULT_MEDIA',
            defaultMediaVersion: media.fallback_media_revision || media.id,
            playbackMode: 'default',
          })
        }
      } catch (error) {
        if (error instanceof CacheError && error.details?.['reason'] === 'URL_EXPIRED') throw error
        logger.warn({ error, mediaId }, 'Failed to cache resolved default media')
      }

      const verified = descriptor ? await cacheManager.getVerified(cacheKey, descriptor.sha256, descriptor.size, media.content_type) : undefined
      const cached = descriptor ? verified && { cacheKey, localPath: verified } : await cacheManager.resolveRevisioned(mediaId, cacheRevision, media.content_type)
      if (!cached) {
        if (this.strictMedia || descriptor) throw new CacheError('Default immutable media is not verified locally', { reason: 'MEDIA_NOT_VERIFIED' })
        return payload
      }

      if (pinOwner) {
        const assertCurrent = (): void => {
          // A guard read can synchronously fence this preparation. Check its
          // generation/owner only after that read, including after pin I/O.
          const allowed = !this.strictMedia || !getSecurePlaybackGuard().isPlaybackLocked()
          if (!allowed || invalidated || generation !== this.refreshGeneration || this.defaultPin !== pinOwner ||
            (this.strictMedia && (!this.selectedDefault || this.selectedDefault.media_id !== mediaId || this.selectedDefault.version !== payload.version))) {
            throw new CacheError('Obsolete default media preparation cancelled', { reason: 'MEDIA_PREPARATION_CANCELLED' })
          }
        }
        assertCurrent()
        // A missing-key lookup during the download can prune its preparation
        // pin. Claim it again only against the delivered, freshly verified file.
        const readiness = await cacheManager.pinPublishedOccurrence(pinOwner, [{ cacheKey, ...descriptor! }], { protectKeys: [cacheKey] })
        assertCurrent()
        if (!readiness.ready || !cacheManager.isPublishedOccurrenceReady(pinOwner)) {
          throw new CacheError('Default immutable media protection is not ready', { reason: 'MEDIA_NOT_VERIFIED' })
        }
      }

      return {
        ...payload,
        media: {
          ...media,
          local_path: cached.localPath,
          local_url: `${pathToFileURL(cached.localPath).toString()}${
            media.fallback_media_revision
              ? `?revision=${encodeURIComponent(media.fallback_media_revision)}`
              : ''
          }`,
        },
      }
    } catch (error) {
      // A late old preparation must never release a newer same-owner claim.
      if (pinOwner && this.defaultPin === pinOwner) this.releaseDefaultPin()
      throw error
    } finally {
      unsubscribe()
    }
  }

  private async hydrateFromExistingCache(payload: DefaultMediaResponse): Promise<DefaultMediaResponse> {
    const media = payload.media
    const mediaId = payload.media_id

    if (!media || !mediaId) {
      return payload
    }

    try {
      const cacheManager = getCacheManager()
      const descriptor = immutableMediaDescriptor(media)
      if (this.strictMedia && !descriptor) return { ...payload, media_id: null, media: null }
      const cacheKey = buildRevisionedCacheKey(mediaId, descriptor?.sha256)
      const verified = descriptor && await cacheManager.getVerified(cacheKey, descriptor.sha256, descriptor.size, media.content_type)
      const cached = descriptor ? verified && { localPath: verified } : await cacheManager.resolveRevisioned(mediaId, undefined, media.content_type)
      if (!cached) {
        if (this.strictMedia || descriptor) return { ...payload, media_id: null, media: null }
        return payload
      }

      return {
        ...payload,
        media: {
          ...media,
          local_path: cached.localPath,
          local_url: `${pathToFileURL(cached.localPath).toString()}${
            media.fallback_media_revision
              ? `?revision=${encodeURIComponent(media.fallback_media_revision)}`
              : ''
          }`,
        },
      }
    } catch (error) {
      logger.warn({ error, mediaId }, 'Failed to hydrate cached default media')
      return payload
    }
  }

  private releaseDefaultPin(): void {
    getCacheManager().releaseOfflineDefault()
    if (this.defaultPin) getCacheManager().releasePublishedOccurrence(this.defaultPin)
    this.defaultPin = undefined
  }
}

let defaultMediaService: DefaultMediaService | null = null

export function getDefaultMediaService(): DefaultMediaService {
  if (!defaultMediaService) {
    defaultMediaService = new DefaultMediaService()
  }
  return defaultMediaService
}

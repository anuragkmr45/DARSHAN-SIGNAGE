const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('Default Media Service', () => {
  let tempDir
  let sandbox

  beforeEach(() => {
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('default-media-service-test-')

    process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
    const testConfig = {
      apiBase: 'https://api-test.darshan.com',
      wsUrl: 'wss://api-test.darshan.com/ws',
      deviceId: '',
      mtls: {
        enabled: false,
        certPath: path.join(tempDir, 'client.crt'),
        keyPath: path.join(tempDir, 'client.key'),
        caPath: path.join(tempDir, 'ca.crt'),
      },
      cache: {
        path: path.join(tempDir, 'cache'),
        maxBytes: 10485760,
      },
      intervals: {
        heartbeatMs: 30000,
        commandPollMs: 30000,
        schedulePollMs: 60000,
        healthCheckMs: 60000,
        screenshotMs: 300000,
        defaultMediaPollMs: 300000,
      },
    }
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify(testConfig, null, 2))

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  })

  afterEach(() => {
    sandbox.restore()
    cleanupTempDir(tempDir)
    delete process.env.HEXMON_CONFIG_PATH

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  })

  it('fetches resolved default media for the paired device and updates the cache', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    const pairingService = getPairingService()
    const settingsClient = getSettingsClient()
    const cacheManager = getCacheManager()
    const cachedPath = path.join(tempDir, 'cache', 'media', 'media-16-9.mp4')

    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    const addStub = sandbox.stub(cacheManager, 'add').resolves()
    const getStub = sandbox.stub(cacheManager, 'get').resolves(cachedPath)
    const getDefaultMediaStub = sandbox.stub(settingsClient, 'getDefaultMedia').resolves({
      source: 'ASPECT_RATIO',
      aspect_ratio: '16:9',
      media_id: 'media-16-9',
      media: {
        id: 'media-16-9',
        name: 'Lobby Loop',
        type: 'VIDEO',
        media_url: 'https://cdn.example.com/lobby-loop.mp4',
        source_content_type: 'video/mp4',
      },
    })

    const service = new DefaultMediaService()
    const changedSpy = sandbox.spy()
    service.on('changed', changedSpy)

    const result = await service.refreshNow('manual')

    expect(getDefaultMediaStub.calledOnceWithExactly('device-123')).to.equal(true)
    expect(addStub.calledOnce).to.equal(true)
    expect(addStub.firstCall.args[0]).to.equal('media-16-9')
    expect(addStub.firstCall.args[1]).to.equal('https://cdn.example.com/lobby-loop.mp4')
    expect(getStub.calledWith('media-16-9')).to.equal(true)
    expect(result.source).to.equal('ASPECT_RATIO')
    expect(result.aspect_ratio).to.equal('16:9')
    expect(result.media_id).to.equal('media-16-9')
    expect(result.media.local_path).to.equal(cachedPath)
    expect(result.media.local_url).to.equal(pathToFileURL(cachedPath).toString())
    expect(changedSpy.calledOnce).to.equal(true)
    expect(service.getCurrent().media_id).to.equal('media-16-9')
  })

  it('TD-29 drains a newer version requested during hydration without installing the obsolete result', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    sandbox.stub(getPairingService(), 'isPairedDevice').returns(true)
    sandbox.stub(getPairingService(), 'getDeviceId').returns('device-123')
    const a = { source: 'SCREEN', aspect_ratio: null, media_id: 'A', version: 'vA', media: null }
    const b = { source: 'SCREEN', aspect_ratio: null, media_id: 'B', version: 'vB', media: null }
    const fetch = sandbox.stub(getSettingsClient(), 'getDefaultMedia')
    fetch.onFirstCall().resolves(a)
    fetch.onSecondCall().resolves(b)
    const service = new DefaultMediaService()
    let release
    let entered
    const barrier = new Promise(resolve => { entered = resolve })
    sandbox.stub(service, 'hydrateWithCache').callsFake(async value => {
      if (value.media_id === 'A') {
        entered()
        await new Promise(resolve => { release = resolve })
      }
      return value
    })
    const installed = []
    service.on('changed', value => installed.push(value.media_id))
    const first = service.refreshNow('desired-A', 'vA')
    await barrier
    const second = service.refreshNow('desired-B', 'vB')
    release()
    await Promise.all([first, second])
    expect(fetch.callCount).to.equal(2)
    expect(installed).to.deep.equal(['B'])
    expect(service.getAcceptedVersion()).to.equal('vB')
  })

  it('TD-29 clears obsolete fallback before waiting for replacement hydration', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    sandbox.stub(getPairingService(), 'isPairedDevice').returns(true)
    sandbox.stub(getPairingService(), 'getDeviceId').returns('device-123')
    sandbox.stub(getSettingsClient(), 'getDefaultMedia').resolves({ source: 'SCREEN', aspect_ratio: null, media_id: 'B', version: 'vB', media: null })
    const service = new DefaultMediaService()
    service.current = { source: 'SCREEN', aspect_ratio: null, media_id: 'A', media: null }
    let release
    let entered
    const barrier = new Promise(resolve => { entered = resolve })
    sandbox.stub(service, 'hydrateWithCache').callsFake(async value => {
      entered()
      await new Promise(resolve => { release = resolve })
      return value
    })
    const refresh = service.refreshNow('new-default', 'vB')
    await barrier
    expect(service.getCurrent().media_id).to.equal(null)
    release()
    await refresh
    expect(service.getCurrent().media_id).to.equal('B')
  })

  it('loads cached resolved default media and keeps it when refresh fails', async () => {
    const cacheDir = path.join(tempDir, 'cache')
    fs.mkdirSync(cacheDir, { recursive: true })
    fs.writeFileSync(
      path.join(cacheDir, 'default-media.json'),
      JSON.stringify({
        source: 'GLOBAL',
        aspect_ratio: null,
        media_id: 'media-global',
        media: {
          id: 'media-global',
          name: 'Global Fallback',
          type: 'IMAGE',
          media_url: 'https://cdn.example.com/global-fallback.png',
          source_content_type: 'image/png',
        },
      })
    )

    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    const pairingService = getPairingService()
    const settingsClient = getSettingsClient()
    const cacheManager = getCacheManager()
    const cachedMediaPath = path.join(cacheDir, 'media-global.png')

    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    sandbox.stub(cacheManager, 'get').resolves(cachedMediaPath)
    sandbox.stub(settingsClient, 'getDefaultMedia').rejects(new Error('backend unavailable'))

    const service = new DefaultMediaService()
    await flushAsync()

    expect(service.getCurrent().media_id).to.equal('media-global')
    expect(service.getCurrent().media.local_path).to.equal(cachedMediaPath)
    expect(service.getCurrent().media.local_url).to.equal(pathToFileURL(cachedMediaPath).toString())

    const result = await service.refreshNow('poll')

    expect(result.source).to.equal('GLOBAL')
    expect(result.media_id).to.equal('media-global')
    expect(service.getCurrent().media_id).to.equal('media-global')
  })

  it('never falls back to remote media after an explicit immutable descriptor fails verification on a legacy channel', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')
    sandbox.stub(getPairingService(), 'isPairedDevice').returns(true)
    sandbox.stub(getPairingService(), 'getDeviceId').returns('device-123')
    sandbox.stub(getSettingsClient(), 'getDefaultMedia').resolves({ source: 'SCREEN', aspect_ratio: null,
      media_id: '11111111-1111-4111-8111-111111111111', version: 'B', media: { id: '11111111-1111-4111-8111-111111111111',
        name: 'B', type: 'IMAGE', media_url: 'https://cdn.example.test/wrong-B.png', sha256: 'a'.repeat(64), size: 8 } })
    sandbox.stub(getCacheManager(), 'add').rejects(new Error('Delivered checksum mismatch'))
    sandbox.stub(getCacheManager(), 'getVerified').resolves(undefined)
    const service = new DefaultMediaService()
    const result = await service.refreshNow('legacy-with-explicit-descriptor')
    expect(result.media_id).to.equal(null)
    expect(service.didLastRefreshSucceed()).to.equal(false)
  })

  it('discards an in-flight default-media response after identity is cleared', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    const pairingService = getPairingService()
    const settingsClient = getSettingsClient()
    let resolveFetch
    const pendingFetch = new Promise((resolve) => { resolveFetch = resolve })
    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    sandbox.stub(settingsClient, 'getDefaultMedia').returns(pendingFetch)
    sandbox.stub(getCacheManager(), 'add').resolves()
    sandbox.stub(getCacheManager(), 'get').resolves(undefined)

    const service = new DefaultMediaService()
    const pendingRefresh = service.refreshNow('race-test')
    service.clearIdentityBoundState()
    resolveFetch({
      source: 'GLOBAL',
      aspect_ratio: null,
      media_id: 'stale-media',
      media: {
        id: 'stale-media',
        name: 'Stale response',
        type: 'IMAGE',
        media_url: 'https://cdn.example.com/stale.png',
      },
    })

    await pendingRefresh
    expect(service.getCurrent().media_id).to.equal(null)
    expect(service.getCurrent().source).to.equal('NONE')
  })

  it('does not fetch or cache default media while the playback security lock is active', async () => {
    const configured = JSON.parse(fs.readFileSync(process.env.HEXMON_CONFIG_PATH, 'utf8'))
    configured.security = {
      offlinePlaybackPolicy: 'secure',
      backendRequiredForPlayback: true,
      playbackLeaseMs: 120000,
    }
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify(configured, null, 2))

    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    const fetchDefault = sandbox.stub(getSettingsClient(), 'getDefaultMedia').resolves({
      source: 'GLOBAL',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })
    const cacheAdd = sandbox.stub(getCacheManager(), 'add').resolves()
    const service = new DefaultMediaService()

    const result = await service.refreshNow('locked-poll')

    expect(result.source).to.equal('NONE')
    expect(fetchDefault.called).to.equal(false)
    expect(cacheAdd.called).to.equal(false)
    expect(service.didLastRefreshSucceed()).to.equal(false)
  })

  it('rejects a retired webpage default without fetching or caching its URLs', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    const pairingService = getPairingService()
    const settingsClient = getSettingsClient()
    const cacheManager = getCacheManager()

    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    const addStub = sandbox.stub(cacheManager, 'add').resolves()
    const getStub = sandbox.stub(cacheManager, 'get')
    sandbox.stub(settingsClient, 'getDefaultMedia').resolves({
      source: 'GLOBAL',
      aspect_ratio: null,
      media_id: 'media-webpage',
      media: {
        id: 'media-webpage',
        name: 'Status Board',
        type: 'WEBPAGE',
        media_url: undefined,
        source_url: 'https://status.example.com',
        fallback_media_url: 'https://cdn.example.com/webpage-fallback.svg',
        fallback_media_revision: 'preview-revision-1',
        fallback_media_sha256: 'a'.repeat(64),
        source_content_type: 'text/html',
      },
    })

    const service = new DefaultMediaService()
    const result = await service.refreshNow('manual')

    expect(addStub.called).to.equal(false)
    expect(getStub.called).to.equal(false)
    expect(result.media_id).to.equal(null)
    expect(result.media).to.equal(null)
  })

  it('does not emit a change when the same default media only gets fresh presigned asset urls', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    const pairingService = getPairingService()
    const settingsClient = getSettingsClient()
    const cacheManager = getCacheManager()
    const cachedPath = path.join(tempDir, 'cache', 'media', 'media-webpage.png')

    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    sandbox.stub(cacheManager, 'add').resolves()
    sandbox.stub(cacheManager, 'get').resolves(cachedPath)
    const getDefaultMediaStub = sandbox.stub(settingsClient, 'getDefaultMedia')
    getDefaultMediaStub.onFirstCall().resolves({
      source: 'GLOBAL',
      aspect_ratio: null,
      media_id: 'media-webpage',
      media: {
        id: 'media-webpage',
        name: 'Status Board',
        type: 'WEBPAGE',
        media_url: undefined,
        source_url: 'https://status.example.com/dashboard?view=ops',
        fallback_media_url: 'https://cdn.example.com/webpage-fallback.png?X-Amz-Signature=one',
        source_content_type: 'text/html',
      },
    })
    getDefaultMediaStub.onSecondCall().resolves({
      source: 'GLOBAL',
      aspect_ratio: null,
      media_id: 'media-webpage',
      media: {
        id: 'media-webpage',
        name: 'Status Board',
        type: 'WEBPAGE',
        media_url: undefined,
        source_url: 'https://status.example.com/dashboard?view=ops',
        fallback_media_url: 'https://cdn.example.com/webpage-fallback.png?X-Amz-Signature=two',
        source_content_type: 'text/html',
      },
    })

    const service = new DefaultMediaService()
    const changedSpy = sandbox.spy()
    service.on('changed', changedSpy)

    await service.refreshNow('manual')
    await service.refreshNow('poll')

    expect(changedSpy.calledOnce).to.equal(true)
  })

  it('skips resolved fallback fetch when the player is not paired', async () => {
    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')

    const pairingService = getPairingService()
    const settingsClient = getSettingsClient()

    sandbox.stub(pairingService, 'isPairedDevice').returns(false)
    sandbox.stub(pairingService, 'getDeviceId').returns(null)
    const getDefaultMediaStub = sandbox.stub(settingsClient, 'getDefaultMedia').resolves({
      source: 'NONE',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })

    const service = new DefaultMediaService()
    const result = await service.refreshNow('manual')

    expect(getDefaultMediaStub.called).to.equal(false)
    expect(result.source).to.equal('NONE')
    expect(result.media_id).to.equal(null)
  })

  it('clears cached default media metadata during identity reset', async () => {
    const cacheDir = path.join(tempDir, 'cache')
    fs.mkdirSync(cacheDir, { recursive: true })
    fs.writeFileSync(
      path.join(cacheDir, 'default-media.json'),
      JSON.stringify({
        source: 'SCREEN',
        aspect_ratio: '16:9',
        media_id: 'media-clear',
        media: {
          id: 'media-clear',
          name: 'Clear Me',
          type: 'IMAGE',
          media_url: 'https://cdn.example.com/clear.png',
          source_content_type: 'image/png',
        },
      })
    )

    const { DefaultMediaService } = require('../../../src/main/services/settings/default-media-service.ts')
    const service = new DefaultMediaService()

    await flushAsync()
    expect(service.getCurrent().media_id).to.equal('media-clear')

    service.clearIdentityBoundState()

    expect(service.getCurrent().media_id).to.equal(null)
    expect(service.getCurrent().source).to.equal('NONE')
    expect(fs.existsSync(path.join(cacheDir, 'default-media.json'))).to.equal(false)
  })
})

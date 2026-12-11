const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { EventEmitter } = require('events')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

class FakeRealtimeTransport extends EventEmitter {
  connected = false
  compatibilityGeneration = 1
  events: Array<{ event: string; payload: any }> = []

  async connect() {
    this.connected = true
  }

  disconnect() {
    this.connected = false
    this.emit('disconnect', { code: 1000, reason: 'test' })
  }

  sendEvent(event: string, payload: any) {
    this.events.push({ event, payload })
    if (event === 'HELLO') {
      setImmediate(() => {
        this.emit('HELLO_ACK', {
          type: 'HELLO_ACK',
          device_id: payload.device_id,
          protocol_version: '1.0',
          server_time: new Date().toISOString(),
          server_release_id: 'test-r1',
          compatibility_generation: this.compatibilityGeneration,
        })
      })
    }
  }

  isConnected() {
    return this.connected
  }
}

describe('Realtime Service', () => {
  let tempDir: string
  let sandbox: sinon.SinonSandbox
  let inheritedPlayerEnvironment: Record<string, string | undefined>
  const isPlayerEnvironment = (key: string) => /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/i.test(key)

  beforeEach(function () {
    // Compile the cold service graph under a bounded fixture-setup budget;
    // individual reconciliation assertions retain the original 5s timeout.
    this.timeout(20_000)
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('realtime-service-test-')
    // Native/login aliases may name a real paired profile. Isolate every
    // canonical and legacy selector before importing the service graph.
    inheritedPlayerEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => isPlayerEnvironment(key)))
    for (const key of Object.keys(inheritedPlayerEnvironment)) delete process.env[key]
    process.env.DARSHAN_RUNTIME_ROOT = tempDir
    process.env.DARSHAN_CONFIG_PATH = process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
    process.env.DARSHAN_CACHE_PATH = path.join(tempDir, 'cache')
    process.env.DARSHAN_MTLS_CERT_DIR = tempDir
    process.env.DARSHAN_MTLS_CERT_PATH = path.join(tempDir, 'client.crt')
    process.env.DARSHAN_MTLS_KEY_PATH = path.join(tempDir, 'client.key')
    process.env.DARSHAN_MTLS_CA_PATH = path.join(tempDir, 'ca.crt')
    fs.writeFileSync(
      process.env.HEXMON_CONFIG_PATH,
      JSON.stringify(
        {
          apiBase: 'https://api-test.darshan.com',
          wsUrl: 'wss://api-test.darshan.com/ws',
          deviceId: 'device-1',
          environment: {
            releaseId: 'test-r1',
            sourceCommit: '0123456789abcdef0123456789abcdef01234567',
            compatibilityGeneration: 1,
          },
          realtime: {
            enabled: true,
            deviceNamespace: '/device',
            commandSafetyPollMs: 60000,
            desiredStatePollMs: 300000,
            reconnectMinMs: 1000,
            reconnectMaxMs: 60000,
            pingIntervalMs: 25000,
            notificationMaxBytes: 32768,
          },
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
            commandPollMs: 5000,
            schedulePollMs: 60000,
            defaultMediaPollMs: 60000,
            healthCheckMs: 60000,
            screenshotMs: 300000,
          },
        },
        null,
        2
      )
    )

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
    const runtimePaths = require('../../../src/common/platform-paths').resolveRuntimePaths()
    for (const fixturePath of [runtimePaths.runtimeRoot, runtimePaths.configPath, runtimePaths.cachePath, runtimePaths.certDir]) {
      const relative = path.relative(path.resolve(tempDir), path.resolve(fixturePath))
      expect(relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)),
        'runtime selectors must be isolated before constructing configuration/services').to.equal(true)
    }
    const configManager = require('../../../src/common/config').getConfigManager()
    const fixtureConfig = configManager.getConfig()
    for (const fixturePath of [runtimePaths.runtimeRoot, runtimePaths.configPath, runtimePaths.cachePath,
      runtimePaths.certDir, configManager.getConfigPath(), fixtureConfig.cache.path,
      fixtureConfig.mtls.certPath, fixtureConfig.mtls.keyPath, fixtureConfig.mtls.caPath,
      path.join(path.dirname(configManager.getConfigPath()), 'device-state.json')]) {
      const relative = path.relative(path.resolve(tempDir), path.resolve(fixturePath))
      expect(relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)),
        'realtime services must resolve every mutable path inside the owned fixture').to.equal(true)
    }
    require('../../../src/main/services/realtime-service')
  })

  afterEach(async () => {
    try {
      sandbox.restore()
      const cache = require('../../../src/main/services/cache/cache-manager').getCacheManager()
      const relative = path.relative(tempDir, cache.cacheDir)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Refusing cleanup outside owned realtime fixture')
      await cache.clear(true)
      cleanupTempDir(tempDir)
      Object.keys(require.cache).forEach((key) => {
        if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
          delete require.cache[key]
        }
      })
    } finally {
      for (const key of Object.keys(process.env)) if (isPlayerEnvironment(key)) delete process.env[key]
      Object.assign(process.env, inheritedPlayerEnvironment)
    }
  })

  function createFakeSocketAuthCertificateManager(
    options: {
      hasPrivateKey?: boolean
      areCertificatesPresent?: boolean
      failSigning?: boolean
    } = {}
  ) {
    const calls: any[] = []
    return {
      calls,
      manager: {
        hasPrivateKey: () => options.hasPrivateKey ?? true,
        areCertificatesPresent: () => options.areCertificatesPresent ?? true,
        signDeviceSocketAuth: async (params: any) => {
          calls.push(params)
          if (options.failSigning) {
            throw new Error('signing failed')
          }
          return Buffer.from(`signature:${params.nonce}`).toString('base64')
        },
      },
    }
  }

  it('TD-27 safety reconciliation fetches snapshot authority when commands and desired IDs are unchanged', async () => {
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshot = getSnapshotManager()
    const refresh = sandbox.stub(snapshot, 'refreshSnapshot').resolves({ mode: 'empty', items: [] })
    sandbox.stub(snapshot, 'didLastRefreshSucceed').returns(true)
    await new RealtimeService().applyDesiredState({ device_id: 'device-1', state: {
      state_version: 0, command_version: 0, snapshot_id: null, default_media_version: null, emergency_version: null,
      last_command_id: null, last_command_type: null, last_command_reason: null, last_changed_reason: null, updated_at: null,
    } }, 'safety-poll')
    expect(refresh.calledOnceWithExactly({ force: true })).to.equal(true)
  })

  it('repairs a missing runtime default even when its durable desired version is unchanged after restart', async () => {
    const { createHash } = require('crypto')
    const { getConfigManager } = require('../../../src/common/config')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const bytes = Buffer.from('owned verified runtime default')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const mediaId = '2479e663-269e-4118-a59c-e8443fee48f8'
    const version = 'persisted-default-version'
    const mediaDir = path.join(getConfigManager().getConfig().cache.path, 'media')
    fs.mkdirSync(mediaDir, { recursive: true })
    fs.writeFileSync(path.join(mediaDir, `${mediaId}.__revision__.${sha256}.png`), bytes)
    await getDeviceStateStore().update({ lastDesiredDefaultMediaVersion: version, lastDesiredStateVersion: 1 })
    const service = getDefaultMediaService()
    // The durable checkpoint does not imply this process installed its media.
    service.fenceForPlaybackSelection({ kind: 'default', media_id: mediaId, version })
    expect(service.getCurrent().media_id).to.equal(null)
    const fetch = sandbox.stub(getSettingsClient(), 'getDefaultMedia').resolves({
      source: 'GLOBAL', aspect_ratio: null, media_id: mediaId, version,
      media: { id: mediaId, type: 'IMAGE', content_type: 'image/png', media_url: 'https://cdn.example.com/owned-runtime-default.png', sha256, size: bytes.length },
    })
    sandbox.stub(getPairingService(), 'isPairedDevice').returns(true)
    sandbox.stub(getPairingService(), 'getDeviceId').returns('device-1')
    sandbox.stub(getSnapshotManager(), 'refreshSnapshot').resolves({ mode: 'default', items: [] })
    sandbox.stub(getSnapshotManager(), 'didLastRefreshSucceed').returns(true)
    sandbox.stub(getSnapshotManager(), 'getPlaybackControl').returns({ selection: { kind: 'default', media_id: mediaId, version } })
    const changed = sandbox.spy()
    service.on('changed', changed)
    await new RealtimeService().applyDesiredState({ device_id: 'device-1', state: {
      state_version: 1, command_version: 0, snapshot_id: null, default_media_version: version, emergency_version: null,
    } }, 'safety-poll')
    expect(fetch.calledOnce, 'a durable desired checkpoint is not current-process default readiness').to.equal(true)
    expect(service.getAcceptedVersion()).to.equal(version)
    expect(service.getCurrent().media_id).to.equal(mediaId)
    expect(service.getCurrent().media.local_path).to.be.a('string')
    expect(changed.calledOnce).to.equal(true)
  })

  for (const scenario of ['signed-empty', 'security-lock', 'null-version', 'intentional-empty', 'different-signed-default']) it(`does not repair runtime default across ${scenario}`, async () => {
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const { getSettingsClient } = require('../../../src/main/services/settings/settings-client')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const version = scenario === 'null-version' ? null : 'persisted-default-version'
    await getDeviceStateStore().update({ lastDesiredDefaultMediaVersion: version, lastDesiredStateVersion: 1 })
    const service = getDefaultMediaService()
    const fetch = sandbox.stub(getSettingsClient(), 'getDefaultMedia').resolves({ source: 'NONE', aspect_ratio: null, media_id: null, media: null, version })
    sandbox.stub(getPairingService(), 'isPairedDevice').returns(true)
    sandbox.stub(getPairingService(), 'getDeviceId').returns('device-1')
    if (scenario === 'intentional-empty') {
      await service.refreshNow('owned initial empty response', version)
      expect(service.getAcceptedVersion()).to.equal(version)
      fetch.resetHistory()
    }
    const selection = scenario === 'signed-empty' ? { kind: 'empty' }
      : scenario === 'different-signed-default' ? { kind: 'default', media_id: 'new-B', version: 'new-version' }
        : scenario === 'security-lock' ? { kind: 'default', media_id: 'old-A', version } : undefined
    if (selection) service.fenceForPlaybackSelection(selection)
    sandbox.stub(getSnapshotManager(), 'getPlaybackControl').returns(selection ? { selection } : undefined)
    sandbox.stub(getSnapshotManager(), 'refreshSnapshot').resolves({ mode: 'empty', items: [] })
    sandbox.stub(getSnapshotManager(), 'didLastRefreshSucceed').returns(true)
    if (scenario === 'security-lock') sandbox.stub(getSecurePlaybackGuard(), 'isPlaybackLocked').returns(true)
    const refresh = sandbox.spy(service, 'refreshNow')
    await new RealtimeService().applyDesiredState({ device_id: 'device-1', state: {
      state_version: 1, command_version: 0, snapshot_id: null, default_media_version: version, emergency_version: null,
    } }, 'safety-poll')
    expect(refresh.called, 'an extra runtime repair must preserve current authority and explicit empty state').to.equal(false)
    expect(fetch.called).to.equal(false)
    expect(service.getCurrent().media_id).to.equal(null)
  })

  it('keeps realtime socket auth legacy-only by default', async () => {
    const { getConfigManager } = require('../../../src/common/config')
    const { buildRealtimeDeviceSocketAuth } = require('../../../src/main/services/realtime-service')

    expect(getConfigManager().getConfig().realtime.signedAuthEnabled).to.equal(false)

    const auth = await buildRealtimeDeviceSocketAuth({
      deviceId: 'device-1',
      deviceSerial: 'serial-1',
      signedAuthEnabled: false,
    })

    expect(auth).to.deep.equal({
      device_id: 'device-1',
      device_serial: 'serial-1',
    })
  })

  it('reads the realtime signed auth player flag from environment', () => {
    process.env.DARSHAN_REALTIME_SIGNED_AUTH_ENABLED = 'true'
    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })

    const { getConfigManager } = require('../../../src/common/config')

    expect(getConfigManager().getConfig().realtime.signedAuthEnabled).to.equal(true)
  })

  it('builds the exact realtime socket auth canonical payload', () => {
    const { buildDeviceSocketAuthPayload } = require('../../../src/main/services/cert-manager')

    const payload = buildDeviceSocketAuthPayload({
      deviceId: 'device-1',
      serial: 'serial-1',
      timestamp: '1770000000000',
      nonce: '0123456789abcdef0123456789abcdef',
    })

    expect(payload).to.equal(
      [
        'DARSHAN_DEVICE_SOCKET_AUTH_V1',
        'CONNECT',
        '/device',
        'device-1',
        'serial-1',
        '1770000000000',
        '0123456789abcdef0123456789abcdef',
      ].join('\n')
    )
    expect(payload).to.not.contain('DARSHAN_DEVICE_AUTH_V1')
    expect(payload).to.not.contain('GET')
  })

  it('builds signed realtime socket auth with auth_version v1 when enabled', async () => {
    const { buildRealtimeDeviceSocketAuth } = require('../../../src/main/services/realtime-service')
    const fake = createFakeSocketAuthCertificateManager()

    const auth = await buildRealtimeDeviceSocketAuth({
      deviceId: 'device-1',
      deviceSerial: 'serial-1',
      signedAuthEnabled: true,
      certificateManager: fake.manager,
      nowMs: () => 1770000000000,
      nonceFactory: () => '0123456789abcdef0123456789abcdef',
    })

    expect(auth).to.include({
      device_id: 'device-1',
      device_serial: 'serial-1',
      auth_version: 'v1',
      auth_timestamp: '1770000000000',
      auth_nonce: '0123456789abcdef0123456789abcdef',
    })
    expect(auth.auth_signature).to.match(/^[A-Za-z0-9+/]+={0,2}$/)
    expect(fake.calls).to.deep.equal([
      {
        deviceId: 'device-1',
        serial: 'serial-1',
        timestamp: '1770000000000',
        nonce: '0123456789abcdef0123456789abcdef',
      },
    ])
  })

  it('generates fresh realtime socket auth nonce values for reconnect auth factory calls', async () => {
    const { buildRealtimeDeviceSocketAuth } = require('../../../src/main/services/realtime-service')
    const fake = createFakeSocketAuthCertificateManager()

    const first = await buildRealtimeDeviceSocketAuth({
      deviceId: 'device-1',
      deviceSerial: 'serial-1',
      signedAuthEnabled: true,
      certificateManager: fake.manager,
    })
    const second = await buildRealtimeDeviceSocketAuth({
      deviceId: 'device-1',
      deviceSerial: 'serial-1',
      signedAuthEnabled: true,
      certificateManager: fake.manager,
    })

    expect(first.auth_timestamp).to.match(/^\d{10,17}$/)
    expect(second.auth_timestamp).to.match(/^\d{10,17}$/)
    expect(first.auth_nonce).to.match(/^[0-9a-f]{32}$/)
    expect(second.auth_nonce).to.match(/^[0-9a-f]{32}$/)
    expect(first.auth_nonce).to.not.equal(second.auth_nonce)
    expect(fake.calls).to.have.length(2)
  })

  it('falls back to legacy-only realtime auth when signing credentials are missing', async () => {
    const { buildRealtimeDeviceSocketAuth } = require('../../../src/main/services/realtime-service')
    const fake = createFakeSocketAuthCertificateManager({ hasPrivateKey: false })
    const fallbackReasons: string[] = []

    const auth = await buildRealtimeDeviceSocketAuth({
      deviceId: 'device-1',
      deviceSerial: 'serial-1',
      signedAuthEnabled: true,
      certificateManager: fake.manager,
      onFallback: (reason: string) => fallbackReasons.push(reason),
    })

    expect(auth).to.deep.equal({
      device_id: 'device-1',
      device_serial: 'serial-1',
    })
    expect(fake.calls).to.deep.equal([])
    expect(fallbackReasons).to.deep.equal(['missing_credentials'])
  })

  it('falls back to legacy-only realtime auth with bounded logging data when signing fails', async () => {
    const { buildRealtimeDeviceSocketAuth } = require('../../../src/main/services/realtime-service')
    const fake = createFakeSocketAuthCertificateManager({ failSigning: true })
    const fallbackReasons: string[] = []

    const auth = await buildRealtimeDeviceSocketAuth({
      deviceId: 'device-1',
      deviceSerial: 'secret-serial-value',
      signedAuthEnabled: true,
      certificateManager: fake.manager,
      nowMs: () => 1770000000000,
      nonceFactory: () => '0123456789abcdef0123456789abcdef',
      onFallback: (reason: string) => fallbackReasons.push(reason),
    })

    expect(auth).to.deep.equal({
      device_id: 'device-1',
      device_serial: 'secret-serial-value',
    })
    expect(Object.keys(auth)).to.not.include('auth_signature')
    expect(Object.keys(auth)).to.not.include('auth_nonce')
    expect(fallbackReasons).to.deep.equal(['signing_failed'])
    expect(JSON.stringify(fallbackReasons)).to.not.contain('secret-serial-value')
    expect(JSON.stringify(fallbackReasons)).to.not.contain('0123456789abcdef0123456789abcdef')
  })

  it('treats COMMAND_AVAILABLE as a wake-up and pulls commands/desired state by REST', async () => {
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')

    const commandProcessor = getCommandProcessor()
    const httpClient = getHttpClient()
    const snapshotManager = getSnapshotManager()
    const defaultMediaService = getDefaultMediaService()

    const pollStub = sandbox.stub(commandProcessor, 'pollNow').resolves()
    const desiredState = {
      device_id: 'device-1',
      server_time: '2026-05-24T07:30:00.000Z',
      state: {
        state_version: 2,
        command_version: 3,
        snapshot_id: 'snapshot-1',
        default_media_version: 'default-1',
        emergency_version: null,
        last_command_id: 'cmd-1',
        last_command_type: 'REFRESH',
        last_command_reason: 'PUBLISH',
        last_changed_reason: 'PUBLISH',
        updated_at: '2026-05-24T07:29:59.000Z',
      },
    }
    const getStub = sandbox.stub(httpClient, 'get').resolves(desiredState)
    const snapshotStub = sandbox.stub(snapshotManager, 'refreshSnapshot').resolves({ mode: 'normal', items: [] })
    sandbox.stub(snapshotManager, 'didLastRefreshSucceed').returns(true)
    const defaultStub = sandbox.stub(defaultMediaService, 'refreshNow').resolves({
      source: 'NONE',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })
    sandbox.stub(defaultMediaService, 'didLastRefreshSucceed').returns(true)
    sandbox.stub(defaultMediaService, 'getAcceptedVersion').returns('default-1')

    const realtimeService = new RealtimeService()
    await realtimeService.handleNotification({
      type: 'COMMAND_AVAILABLE',
      device_id: 'device-1',
      command_hint: {
        command_id: 'cmd-1',
        command_type: 'REFRESH',
        priority: 10,
        reason: 'PUBLISH',
      },
    })

    expect(pollStub.calledWith('realtime')).to.equal(true)
    expect(getStub.calledWith('/api/v1/device/device-1/desired-state')).to.equal(true)
    expect(snapshotStub.calledOnce).to.equal(true)
    expect(defaultStub.calledOnce).to.equal(true)

    const state = getDeviceStateStore().getState()
    expect(state.lastDesiredStateVersion).to.equal(2)
    expect(state.lastDesiredCommandVersion).to.equal(3)
    expect(state.lastDesiredSnapshotId).to.equal('snapshot-1')
    expect(state.lastDesiredDefaultMediaVersion).to.equal('default-1')
  })

  it('treats RESYNC_REQUIRED only as a wake-up and verifies deletion through REST', async () => {
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')
    const { DeviceApiError } = require('../../../src/common/types')

    const httpClient = getHttpClient()
    const runtimeFailures: any[] = []
    const listener = (event: any) => runtimeFailures.push(event)
    getLifecycleEvents().on('runtime-auth-failure', listener)
    const getStub = sandbox.stub(httpClient, 'get').rejects(new DeviceApiError({
      message: 'Screen was deleted',
      status: 404,
      code: 'NOT_FOUND',
    }))

    try {
      const realtimeService = new RealtimeService()
      await realtimeService.handleNotification({
        type: 'RESYNC_REQUIRED',
        device_id: 'device-1',
        reason: 'screen-deleted',
        // A realtime payload must never be accepted as deletion authority.
        deleted: true,
      } as any)

      expect(getStub.calledOnceWith('/api/v1/device/device-1/desired-state')).to.equal(true)
      expect(runtimeFailures).to.have.length(1)
      expect(runtimeFailures[0]).to.deep.include({ source: 'desired-state' })
      expect(runtimeFailures[0].error).to.be.instanceOf(DeviceApiError)
    } finally {
      getLifecycleEvents().off('runtime-auth-failure', listener)
    }
  })

  it('reconciles by normal REST contact when a healthy socket notification is missed', async () => {
    const clock = sandbox.useFakeTimers({ shouldAdvanceTime: false })
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')
    const { DeviceApiError } = require('../../../src/common/types')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')

    const transport = new FakeRealtimeTransport()
    sandbox.stub(getCommandProcessor(), 'pollNow').resolves()
    const initialState = {
      device_id: 'device-1',
      state: {
        state_version: 0,
        command_version: 0,
        snapshot_id: null,
        default_media_version: null,
        emergency_version: null,
        last_command_id: null,
        last_command_type: null,
        last_command_reason: null,
        last_changed_reason: null,
        updated_at: null,
      },
    }
    const getStub = sandbox.stub(getHttpClient(), 'get')
    getStub.onFirstCall().resolves(initialState)
    getStub.onSecondCall().rejects(new DeviceApiError({
      message: 'Screen was deleted',
      status: 404,
      code: 'NOT_FOUND',
    }))
    const runtimeFailures: any[] = []
    const listener = (event: any) => runtimeFailures.push(event)
    getLifecycleEvents().on('runtime-auth-failure', listener)

    const store = getDeviceStateStore()
    const persist = store.update.bind(store)
    let releasePersistence: () => void
    let persistenceStarted: () => void
    const persistenceGate = new Promise<void>(resolve => { releasePersistence = resolve })
    const persistenceEntered = new Promise<void>(resolve => { persistenceStarted = resolve })
    sandbox.stub(store, 'update').callsFake(async (patch: any) => {
      if (Object.prototype.hasOwnProperty.call(patch, 'lastObservedStateVersion')) {
        persistenceStarted()
        await persistenceGate
      }
      return persist(patch)
    })
    const realtimeService = new RealtimeService(transport)
    let connectionCompleted = false
    const connected = new Promise<void>(resolve => realtimeService.once('connected', () => {
      connectionCompleted = true
      resolve()
    }))
    try {
      realtimeService.start()
      await clock.tickAsync(0)
      await persistenceEntered
      expect(connectionCompleted).to.equal(false)
      expect(realtimeService.isHealthy()).to.equal(true)
      expect(getStub.callCount).to.equal(1)
      // Socket health is set before asynchronous state persistence and the
      // initial REST reconciliation finish. The safety timer is armed only
      // when the real connected lifecycle completes, not after one fake tick.
      releasePersistence()
      await connected
      expect(connectionCompleted).to.equal(true)

      // No RESYNC_REQUIRED event arrives. The next ordinary desired-state
      // safety contact must still treat REST as authoritative.
      await clock.tickAsync(299_999)
      expect(getStub.callCount).to.equal(1)
      expect(runtimeFailures).to.have.length(0)
      await clock.tickAsync(1)
      expect(getStub.callCount).to.equal(2)
      expect(runtimeFailures).to.have.length(1)
      expect(runtimeFailures[0]).to.deep.include({ source: 'desired-state' })
      expect(runtimeFailures[0].error).to.be.instanceOf(DeviceApiError)
    } finally {
      releasePersistence()
      await connected
      getLifecycleEvents().off('runtime-auth-failure', listener)
      realtimeService.stop()
    }
  })

  it('sends HELLO and waits for HELLO_ACK before marking realtime healthy', async () => {
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    sandbox.stub(require('../../../src/main/services/site-time-health').getSiteTimeHealth(), 'refresh').resolves({
      required: true, status: 'healthy', reason: 'SYNCHRONIZED', utc_accuracy: 'site-relative',
    })

    const transport = new FakeRealtimeTransport()
    const commandProcessor = getCommandProcessor()
    const httpClient = getHttpClient()
    sandbox.stub(commandProcessor, 'pollNow').resolves()
    sandbox.stub(httpClient, 'get').resolves({
      device_id: 'device-1',
      state: {
        state_version: 0,
        command_version: 0,
        snapshot_id: null,
        default_media_version: null,
        emergency_version: null,
        last_command_id: null,
        last_command_type: null,
        last_command_reason: null,
        last_changed_reason: null,
        updated_at: null,
      },
    })

    const realtimeService = new RealtimeService(transport)
    const handleHelloAck = sandbox.spy(realtimeService, 'handleHelloAck')
    realtimeService.start()
    // start binds the transport (and deliberately removes old listeners)
    // before its async connection resolves and this fake emits HELLO_ACK.
    const helloAck = new Promise(resolve => transport.once('HELLO_ACK', resolve))
    await helloAck
    // Reconciliation now includes protected time-policy IO. An event-loop turn
    // does not establish completion of the operation started by HELLO_ACK.
    expect(handleHelloAck.calledOnce, 'the actual registered HELLO_ACK handler must run').to.equal(true)
    await handleHelloAck.firstCall.returnValue

    expect(transport.events[0].event).to.equal('HELLO')
    expect(transport.events[0].payload).to.include({
      type: 'HELLO',
      protocol_version: '1.0',
      device_id: 'device-1',
    })
    expect(transport.events[0].payload.snapshot).to.equal(undefined)
    expect(transport.events[0].payload.media).to.equal(undefined)
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    expect(transport.events[0].payload.runtime_session_id).to.equal(getPairingService().getRuntimeSessionId())
    expect(transport.events[0].payload.capabilities.features).to.include('webcontents_view_v1')
    expect(realtimeService.getState()).to.equal('connected')
    expect(commandProcessor.isRealtimeHealthy()).to.equal(true)
    expect(getDeviceStateStore().getState().lastRealtimeConnectedAt).to.be.a('string')
    const diagnostics = realtimeService.getDiagnostics()
    expect(diagnostics).to.include({
      release_id: 'test-r1',
      source_commit: '0123456789abcdef0123456789abcdef01234567',
      server_release_id: 'test-r1',
      compatibility_generation: 1,
      connection_state: 'WSS_HEALTHY',
      reconnect_count: 1,
      reconciliation_failure_count: 0,
    })
    expect(diagnostics.last_hello_ack_at).to.be.a('string')
    expect(diagnostics.last_reconciliation_at).to.be.a('string')

    realtimeService.stop()
  })

  it('rejects a backend with a different compatibility generation', async () => {
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const transport = new FakeRealtimeTransport()
    transport.compatibilityGeneration = 2
    const commandProcessor = getCommandProcessor()
    const httpClient = getHttpClient()
    sandbox.stub(commandProcessor, 'pollNow').resolves()
    sandbox.stub(httpClient, 'get').resolves({
      device_id: 'device-1',
      state: {
        state_version: 0,
        command_version: 0,
        snapshot_id: null,
        default_media_version: null,
        emergency_version: null,
        last_command_id: null,
        last_command_type: null,
        last_command_reason: null,
        last_changed_reason: null,
        updated_at: null,
      },
    })

    const realtimeService = new RealtimeService(transport)
    realtimeService.start()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))

    expect(realtimeService.getState()).to.equal('disconnected')
    expect(commandProcessor.isRealtimeHealthy()).to.equal(false)
    expect(realtimeService.getDiagnostics()).to.include({
      compatibility_generation: 2,
      connection_state: 'VERSION_MISMATCH',
    })

    realtimeService.stop()
  })

  it('rejects oversized or state-bearing realtime payloads instead of treating WebSocket as truth', async () => {
    const { RealtimeService } = require('../../../src/main/services/realtime-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const commandProcessor = getCommandProcessor()
    const httpClient = getHttpClient()
    const pollStub = sandbox.stub(commandProcessor, 'pollNow').resolves()
    const getStub = sandbox.stub(httpClient, 'get').resolves()

    const realtimeService = new RealtimeService()
    await realtimeService.handleNotification({
      type: 'COMMAND_AVAILABLE',
      device_id: 'device-1',
      snapshot: {
        id: 'must-not-be-accepted',
      },
    } as any)

    expect(pollStub.called).to.equal(false)
    expect(getStub.called).to.equal(false)
  })
})

const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

describe('Player Flow', () => {
  let tempDir: string
  let sandbox: sinon.SinonSandbox
  let ownedFlow: any
  let inheritedPlayerEnvironment: Record<string, string | undefined>
  const isPlayerEnvironment = (key: string) => /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/i.test(key)
  const assertFixturePath = (candidate: string) => {
    const relative = path.relative(path.resolve(tempDir), path.resolve(candidate))
    expect(relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
      `Player Flow fixture path escaped its owned root: ${candidate}`).to.equal(true)
  }

  beforeEach(function () {
    this.timeout(20_000)
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('player-flow-test-')
    // Native QA/login environments may point at a real paired profile. Remove
    // all inherited player overrides before importing any service singleton.
    inheritedPlayerEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => isPlayerEnvironment(key)))
    for (const key of Object.keys(inheritedPlayerEnvironment)) delete process.env[key]
    process.env.DARSHAN_RUNTIME_ROOT = tempDir
    process.env.DARSHAN_CONFIG_PATH = process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
    process.env.DARSHAN_CACHE_PATH = path.join(tempDir, 'cache')
    process.env.DARSHAN_MTLS_CERT_DIR = tempDir
    process.env.DARSHAN_MTLS_CERT_PATH = path.join(tempDir, 'client.crt')
    process.env.DARSHAN_MTLS_KEY_PATH = path.join(tempDir, 'client.key')
    process.env.DARSHAN_MTLS_CA_PATH = path.join(tempDir, 'ca.crt')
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
      },
    }
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify(testConfig, null, 2))

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
    const paths = require('../../../src/common/platform-paths').resolveRuntimePaths()
    for (const candidate of [paths.runtimeRoot, paths.configPath, paths.cachePath, paths.certDir]) assertFixturePath(candidate)
    const configManager = require('../../../src/common/config').getConfigManager()
    const config = configManager.getConfig()
    for (const candidate of [configManager.getConfigPath(), config.cache.path, config.mtls.certPath, config.mtls.keyPath,
      config.mtls.caPath, path.join(path.dirname(configManager.getConfigPath()), 'device-state.json')]) assertFixturePath(candidate)
    // Cold graph compilation belongs to fixture setup. A test that changes
    // persisted configuration below must also apply it to this loaded fixture.
    ownedFlow = require('../../../src/main/services/player-flow').getPlayerFlow()
    assertFixturePath(require('../../../src/main/services/device-state-store').getDeviceStateStore().statePath)
  })

  afterEach(() => {
    try {
      ownedFlow?.stop()
      sandbox.restore()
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

  function createCompleteBootstrapStubs() {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getTelemetryService } = require('../../../src/main/services/telemetry/telemetry-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const { getPairingService } = require('../../../src/main/services/pairing-service')

    const httpClient = getHttpClient()
    const heartbeatService = getHeartbeatService()
    const snapshotManager = getSnapshotManager()
    const playbackEngine = getPlaybackEngine()
    const telemetryService = getTelemetryService()
    const commandProcessor = getCommandProcessor()
    const defaultMediaService = getDefaultMediaService()
    const pairingService = getPairingService()

    sandbox.stub(httpClient, 'get').resolves({})
    if (!pairingService.fetchBackendPairingStatus.restore) {
      sandbox.stub(pairingService, 'fetchBackendPairingStatus').resolves({
        status: 'VALID',
        deviceId: '11111111-1111-4111-8111-111111111111',
        screenId: '11111111-1111-4111-8111-111111111111',
        screenVisible: true,
        screenName: 'Test Screen',
        serverIdentity: {
          environment: 'test',
          deploymentId: 'test-suite',
          serverId: 'darshan-api-test',
        },
        certExpiresAt: null,
        requiresReclaim: false,
        serverTime: new Date().toISOString(),
      })
    }
    sandbox.stub(heartbeatService, 'sendImmediate').resolves()
    sandbox.stub(snapshotManager, 'start').returns(undefined)
    sandbox.stub(snapshotManager, 'refreshSnapshot').callsFake(async (options = {}) => {
      options.onSnapshotFetched?.()
      return { mode: 'normal', items: [], scheduleId: 'sched-1' }
    })
    sandbox.stub(snapshotManager, 'didLastRefreshSucceed').returns(true)
    sandbox.stub(playbackEngine, 'start').resolves()
    sandbox.stub(telemetryService, 'start').resolves()
    sandbox.stub(telemetryService, 'stop').resolves()
    sandbox.stub(commandProcessor, 'start').returns()
    sandbox.stub(commandProcessor, 'stop').returns()
    sandbox.stub(defaultMediaService, 'start').returns()
    sandbox.stub(defaultMediaService, 'stop').returns()

    return {
      httpClient,
      heartbeatService,
      snapshotManager,
      playbackEngine,
      telemetryService,
      commandProcessor,
      defaultMediaService,
      pairingService,
    }
  }

  it('waits for protected site time before authenticated bootstrap and retries without changing identity', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getSiteTimeHealth, SiteTimeHealthService } = require('../../../src/main/services/site-time-health')
    const deviceId = '11111111-1111-4111-8111-111111111111'
    await getDeviceStateStore().update({ deviceId, fingerprint: 'owned-time-fixture' })
    const stubs = createCompleteBootstrapStubs()
    const pairingWrite = sandbox.stub(stubs.httpClient, 'post').rejects(new Error('Unexpected pairing write from a time retry'))
    sandbox.stub(stubs.pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(stubs.pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(stubs.pairingService, 'fetchScreenshotPolicy').resolves(null)
    const config = { schema_version: 1, revision: 'owned-site-1', site_id: 'owned-site', expected_source: '10.0.0.2',
      health_file: path.join(tempDir, 'health.json'), max_offset_ms: 500, max_error_bound_ms: 500, max_sample_age_ms: 90000 }
    let healthy = false
    const time = new SiteTimeHealthService({ mode: () => 'production', configPath: () => path.join(tempDir, 'site.json'),
      bootId: async () => 'owned-boot', uptimeMs: () => 10000, wallNow: () => Date.parse('2026-11-29T00:00:00.000Z') + 10,
      readProtectedJson: async (filename: string) => filename === config.health_file ? {
        schema_version: 1, config_revision: config.revision, expected_source: config.expected_source, actual_source: config.expected_source,
        offset_ms: 10, error_bound_ms: 10, sampled_at_utc: '2026-11-29T00:00:00.000Z', host_boot_id: 'owned-boot',
        sampled_uptime_ms: 9990, status: healthy ? 'healthy' : 'waiting', reason: healthy ? 'SYNCHRONIZED' : 'NO_SAMPLE', utc_accuracy: 'site-relative',
      } : config })
    sandbox.stub(getSiteTimeHealth(), 'refresh').callsFake(() => time.refresh())
    const flow = getPlayerFlow()
    try {
      await flow.start()
      expect(flow.getState()).to.equal('TIME_SYNC_WAITING')
      expect(stubs.pairingService.fetchBackendPairingStatus.called).to.equal(false)
      expect(stubs.snapshotManager.refreshSnapshot.called).to.equal(false)
      expect(getDeviceStateStore().getState()).to.include({ deviceId, fingerprint: 'owned-time-fixture' })
      await flow.performAction('refresh-pairing') // The visible time-wait panel's existing retry button.
      healthy = true
      await flow.recheckSiteTime()
      expect(flow.getState()).to.equal('PAIRED_RUNTIME')
      expect(stubs.pairingService.fetchBackendPairingStatus.calledOnce).to.equal(true)
      expect(stubs.snapshotManager.refreshSnapshot.calledOnce).to.equal(true)
      expect(pairingWrite.called).to.equal(false)
    } finally { flow.stop(); getSiteTimeHealth().stop() }
  })

  it('site time source loss preserves the existing monotonic lease and health recovery cannot extend it', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { getSiteTimeHealth } = require('../../../src/main/services/site-time-health')
    await getDeviceStateStore().update({ deviceId: '11111111-1111-4111-8111-111111111111', fingerprint: 'owned-time-fixture' })
    const stubs = createCompleteBootstrapStubs()
    sandbox.stub(stubs.pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(stubs.pairingService, 'fetchScreenshotPolicy').resolves(null)
    const clock = sandbox.useFakeTimers({ now: Date.parse('2026-11-29T00:00:00Z'), toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const time = sandbox.stub(getSiteTimeHealth(), 'refresh').resolves({ required: true, status: 'unavailable', reason: 'SOURCE_UNAVAILABLE',
      expected_source: '10.0.0.2', actual_source: null, offset_ms: null, error_bound_ms: null, sample_age_ms: null, utc_accuracy: 'unknown' })
    const flow = getPlayerFlow(), guard = getSecurePlaybackGuard()
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    flow.state = 'PAIRED_RUNTIME'
    flow.bindSecurePlaybackGuard()
    const stop = sandbox.spy(stubs.playbackEngine, 'stop')
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    stubs.snapshotManager.refreshSnapshot.callsFake(async () => { await held; return { mode: 'normal', items: [] } })
    let recovery: Promise<void> | undefined
    try {
      guard.markPlaybackAuthoritySuccess('current-signed-authority', 100)
      stop.resetHistory()
      await flow.recheckSiteTime()
      expect(guard.isPlaybackLocked(), 'source loss must not erase a valid accepted lease').to.equal(false)
      expect(stop.called, 'source loss alone must preserve current cached playback').to.equal(false)
      time.resolves({ ...(await time.firstCall.returnValue), status: 'healthy', reason: 'SYNCHRONIZED', actual_source: '10.0.0.2', offset_ms: 0, error_bound_ms: 1, sample_age_ms: 0 })
      recovery = flow.recheckSiteTime()
      await new Promise(resolve => setImmediate(resolve))
      clock.tick(100)
      expect(guard.isPlaybackLocked(), 'health recovery is not a fresh signed authority lease').to.equal(true)
      expect(stop.called).to.equal(true)
    } finally {
      release(); await recovery; flow.stop(); guard.reset(); clock.restore()
    }
  })

  it('backs off unavailable site time retries with bounded jitter without starting authentication', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getSiteTimeHealth } = require('../../../src/main/services/site-time-health')
    const flow = getPlayerFlow()
    const stubs = createCompleteBootstrapStubs()
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    // Other owned services may also use jitter during lifecycle events. Scope
    // controlled randomness to this backoff while exercising its real formula.
    const getDelay = flow.siteTimeBackoff.getDelay.bind(flow.siteTimeBackoff)
    const jitterSamples = [0, 1, 0.5, 0.5, 0.5]
    sandbox.stub(flow.siteTimeBackoff, 'getDelay').callsFake(() => {
      const random = sandbox.stub(Math, 'random').returns(jitterSamples.shift() ?? 0.5)
      try { return getDelay() } finally { random.restore() }
    })
    const read = sandbox.stub(getSiteTimeHealth(), 'refresh').resolves({ required: true, status: 'unavailable', reason: 'SOURCE_UNAVAILABLE',
      expected_source: '10.0.0.2', actual_source: null, offset_ms: null, error_bound_ms: null, sample_age_ms: null, utc_accuracy: 'unknown' })
    // Challenge unrelated jitter between this timer's scheduled attempts. It
    // must not consume the deterministic samples belonging to this backoff.
    sandbox.stub(stubs.snapshotManager, 'refreshRevocations').callsFake(async () => { Math.random(); return false })
    try {
      await flow.start()
      expect(read.callCount).to.equal(1)
      await clock.tickAsync(3999); expect(read.callCount).to.equal(1)
      await clock.tickAsync(1); expect(read.callCount).to.equal(2)
      await clock.tickAsync(11999); expect(read.callCount).to.equal(2)
      await clock.tickAsync(1); expect(read.callCount).to.equal(3)
      await clock.tickAsync(20000); expect(read.callCount).to.equal(4)
      await clock.tickAsync(25000); expect(read.callCount).to.equal(5)
      expect(stubs.pairingService.fetchBackendPairingStatus.called).to.equal(false)
      expect(stubs.httpClient.get.called).to.equal(false)
    } finally { flow.stop(); clock.restore() }
  })

  it('genuine revoked authentication fences playback before replacement identity work waits for site time', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { getContentOwner } = require('../../../src/main/services/playback/content-owner')
    const { getSiteTimeHealth } = require('../../../src/main/services/site-time-health')
    const { DeviceApiError } = require('../../../src/common/types')
    const deviceId = '11111111-1111-4111-8111-111111111111'
    await getDeviceStateStore().update({ deviceId, fingerprint: 'owned-revoked-serial' })
    const stubs = createCompleteBootstrapStubs(), flow = getPlayerFlow(), guard = getSecurePlaybackGuard()
    sandbox.stub(stubs.pairingService, 'fetchPairingStatus').resolves({ device_id: deviceId, screen: null, active_pairing: null })
    const reset = sandbox.spy(stubs.pairingService, 'resetStoredIdentity')
    sandbox.stub(getSiteTimeHealth(), 'refresh').resolves({ required: true, status: 'waiting', reason: 'SOURCE_UNAVAILABLE',
      expected_source: '10.0.0.2', actual_source: null, offset_ms: null, error_bound_ms: null, sample_age_ms: null, utc_accuracy: 'unknown' })
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    flow.state = 'PAIRED_RUNTIME'; flow.bindSecurePlaybackGuard()
    const stop = sandbox.spy(stubs.playbackEngine, 'stop')
    try {
      guard.markPlaybackAuthoritySuccess('owned-current-control', 120000)
      stop.resetHistory()
      await flow.handleRuntimeAuthFailure({ source: 'heartbeat', error: new DeviceApiError({ status: 403, code: 'FORBIDDEN',
        message: 'Owned authenticated certificate revocation', detailsPayload: { reason: 'REVOKED' } }) })
      expect(guard.isPlaybackLocked()).to.equal(true)
      expect(stop.called).to.equal(true)
      expect(getContentOwner().getOwner()).to.equal('blocked')
      expect(flow.getState()).to.equal('TIME_SYNC_WAITING')
      expect(reset.called).to.equal(false)
      expect(getDeviceStateStore().getState()).to.include({ deviceId, fingerprint: 'owned-revoked-serial' })
    } finally { flow.stop(); guard.reset() }
  })

  it('does not send status to a destroyed window during live shutdown', () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const flow = getPlayerFlow()
    const send = sandbox.spy()
    ;(flow as any).mainWindow = { isDestroyed: () => true, webContents: { isDestroyed: () => true, send } }
    expect(() => flow.refreshPresentation()).not.to.throw()
    expect(send.called).to.equal(false)
  })

  it('TD-24 an ordinary status read at the authority deadline stops PlayerFlow before the timer callback', () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getContentOwner } = require('../../../src/main/services/playback/content-owner')
    const clock = sandbox.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z') })
    const flow = getPlayerFlow(), guard = getSecurePlaybackGuard()
    const stop = sandbox.spy(getPlaybackEngine(), 'stop')
    // Exercise the real observer binding and stop/disposal path, rather than
    // proving only that a polling getter eventually returns locked=true.
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    flow.state = 'PAIRED_RUNTIME'
    flow.bindSecurePlaybackGuard()
    try {
      guard.markPlaybackAuthoritySuccess('accepted-control', 100)
      stop.resetHistory()
      clock.tick(100) // Its scheduled expiry callback is at deadline + 1ms.
      expect(guard.getStatus().locked).to.equal(true)
      expect(stop.calledOnce, 'status observation must publish the lock transition').to.equal(true)
      expect(getContentOwner().getOwner()).to.equal('blocked')
      expect(flow.getStatus().securityLock.locked).to.equal(true)
      clock.tick(1)
      expect(stop.calledOnce, 'late timer must not be needed to stop or cause recursive notifications').to.equal(true)
    } finally {
      flow.unbindSecurePlaybackGuard()
      guard.reset()
      clock.restore()
    }
  })

  it('TD-45 security expiry during a hung ordinary disposal retires old pixels despite the superseding blocked epoch', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { getContentOwner } = require('../../../src/main/services/playback/content-owner')
    const { createOrdinaryDisposalHandler, scheduleRendererRestart } = require('../../../src/main/services/playback/renderer-authority-observation')
    const clock = sandbox.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z') })
    const flow = getPlayerFlow(), guard = getSecurePlaybackGuard(), owner = getContentOwner()
    let visible = true, current
    const window = { isDestroyed: () => false, hide: sinon.spy(() => { visible = false }), destroy: sinon.spy(),
      webContents: { id: 91, isDestroyed: () => false, send: sinon.spy(), setAudioMuted: sinon.spy() } }
    current = window; owner.attach(window); owner.advance('ordinary')
    flow.state = 'PAIRED_RUNTIME'
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    flow.bindSecurePlaybackGuard()
    const acknowledge = sinon.spy(), heartbeat = sinon.stub().resolves(), recreate = sinon.spy()
    const recover = sinon.spy(() => scheduleRendererRestart(60000, {
      getWindow: () => current, clearWindow: () => { current = null }, createWindow: recreate, retireImmediately: true,
    }))
    try {
      guard.markPlaybackAuthoritySuccess('accepted-control', 500)
      const waiting = createOrdinaryDisposalHandler({ getWindow: () => current, owner,
        hasCurrentRendererEvidence: () => false, acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat,
        recoverWindow: recover, onError: error => { throw error } })({})
      const disposalEpoch = owner.getEpoch()
      await clock.tickAsync(501)
      await waiting
      expect(owner.getEpoch()).not.to.equal(disposalEpoch)
      expect(owner.getOwner()).to.equal('blocked')
      expect(recover.calledOnce, 'security cancellation is not proof that the renderer cleared').to.equal(true)
      expect(visible).to.equal(false)
      expect(acknowledge.called).to.equal(false)
      expect(heartbeat.called).to.equal(false)
      expect(flow.getStatus().securityLock.locked).to.equal(true)
      const replacement = { ...window, hide: sinon.spy(), destroy: sinon.spy(), webContents: { ...window.webContents, id: 92 } }
      current = replacement; owner.attach(replacement); owner.advance('ordinary')
      await clock.tickAsync(60000)
      expect(replacement.hide.called).to.equal(false)
      expect(replacement.destroy.called).to.equal(false)
      expect(recreate.called).to.equal(false)
    } finally {
      flow.unbindSecurePlaybackGuard(); guard.reset(); clock.restore()
    }
  })

  it('TD-39 secure recovery rejected during purge stays locked and retries fresh authority on its short recovery timer', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { CacheError } = require('../../../src/common/types')
    await getDeviceStateStore().update({ deviceId: '11111111-1111-4111-8111-111111111111', fingerprint: 'fixture-only' })
    const stubs = createCompleteBootstrapStubs()
    const flow = getPlayerFlow(), guard = getSecurePlaybackGuard()
    const clock = sandbox.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z'), toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    stubs.snapshotManager.refreshSnapshot.resetBehavior()
    stubs.snapshotManager.refreshSnapshot.onFirstCall().rejects(new CacheError('Media cache purge is in progress', { reason: 'CACHE_PURGING' }))
    stubs.snapshotManager.refreshSnapshot.onSecondCall().callsFake(async () => {
      guard.markPlaybackAuthoritySuccess('fresh-after-purge', 120000)
      return { mode: 'empty', items: [] }
    })
    try {
      guard.markPlaybackAuthoritySuccess('before-offline', 100)
      await clock.tickAsync(101)
      expect(guard.isPlaybackLocked()).to.equal(true)
      await flow.startSecurePlaybackRecovery()
      expect(stubs.snapshotManager.refreshSnapshot.calledOnce).to.equal(true)
      expect(guard.isPlaybackLocked()).to.equal(true)
      expect(stubs.playbackEngine.start.called).to.equal(false)
      expect(flow.secureRecoveryRetryTimer).not.to.equal(undefined)
      await clock.tickAsync(2500) // Existing 2s backoff, including its bounded jitter.
      await flow.secureRecoveryPromise
      expect(stubs.snapshotManager.refreshSnapshot.calledTwice).to.equal(true)
      expect(stubs.snapshotManager.refreshSnapshot.secondCall.args[0]).to.include({ force: true, allowWhileSecurityLocked: true })
      expect(guard.isPlaybackLocked()).to.equal(false)
      expect(flow.getState()).to.equal('PAIRED_RUNTIME')
    } finally {
      await flow.stop()
      guard.reset()
      clock.restore()
    }
  })

  for (const failBootstrap of [false, true]) it(`serializes bootstrap with recovery requested by its fresh authority response (${failBootstrap ? 'failed bootstrap retains recovery' : 'successful bootstrap and later expiry'})`, async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    await getDeviceStateStore().update({ deviceId: '11111111-1111-4111-8111-111111111111', fingerprint: 'fixture-only' })
    const stubs = createCompleteBootstrapStubs()
    const flow = getPlayerFlow(), guard = getSecurePlaybackGuard()
    sandbox.stub(stubs.pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(stubs.pairingService, 'fetchScreenshotPolicy').resolves(null)
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    sandbox.stub(flow, 'startRuntimeLoops').resolves()
    sandbox.stub(flow, 'startPairingStatusPolling')
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    stubs.snapshotManager.refreshSnapshot.callsFake(async (options: any) => {
      const bootstrapRequest = stubs.snapshotManager.refreshSnapshot.callCount === 1
      options.onSnapshotFetched?.()
      // This is the real guard path used by SnapshotManager.acceptPlaybackControl.
      // An expired restart anchor remains locked until bootstrap completes.
      guard.markPlaybackAuthoritySuccess('playback-control', 120000)
      entered()
      await held
      if (failBootstrap && bootstrapRequest) throw new Error('Snapshot persistence/media completion failed')
      return { mode: 'empty', items: [] }
    })
    guard.requireFreshPlaybackAuthority('cached-authority-restart')
    flow.bindSecurePlaybackGuard()
    const bootstrap = flow.bootstrapAuthenticatedRuntime()
    try {
      await started
      await new Promise(resolve => setImmediate(resolve))
      expect(stubs.snapshotManager.refreshSnapshot.callCount, 'a control response must not start a competing snapshot refresh').to.equal(1)
      release()
      await bootstrap
      expect(flow.getState()).to.equal('PAIRED_RUNTIME')
      expect(guard.isPlaybackLocked()).to.equal(false)
      if (failBootstrap) {
        expect(stubs.snapshotManager.refreshSnapshot.callCount, 'pending recovery must execute after failed bootstrap').to.equal(2)
        expect(flow.startRuntimeLoops.calledOnce, 'recovery must restart loops stopped by bootstrap failure').to.equal(true)
      } else {
        expect(stubs.snapshotManager.refreshSnapshot.callCount).to.equal(1)
        guard.invalidatePlaybackAuthority('later-suspend')
        guard.markBackendReachable('later-heartbeat')
        await flow.secureRecoveryPromise
        expect(stubs.snapshotManager.refreshSnapshot.callCount, 'future independent recovery remains enabled').to.equal(2)
        expect(guard.isPlaybackLocked()).to.equal(false)
      }
    } finally {
      release()
      await bootstrap
      await flow.secureRecoveryPromise
      flow.unbindSecurePlaybackGuard()
      guard.reset()
      await flow.stop()
    }
  })

  it('refreshes a pending OTP without resetting the protected device identity', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getPairingCredentialStore } = require('../../../src/main/services/pairing-credential-store')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const deviceId = '11111111-1111-4111-8111-111111111111'
    getPairingCredentialStore().ensure()
    await getDeviceStateStore().update({
      lifecycleState: 'PAIRING_PENDING', deviceId, pairingCode: '123456',
      pairingExpiresAt: new Date(Date.now() + 600000).toISOString(), pairingGeneration: 1,
    })
    const service = getPairingService()
    const reset = sandbox.spy(service, 'resetStoredIdentity')
    const renew = sandbox.stub(service, 'renewPairingCode').callsFake(async () => {
      await getDeviceStateStore().update({ deviceId, pairingCode: '654321', pairingGeneration: 2 })
      return { device_id: deviceId, pairing_code: '654321' }
    })
    sandbox.stub(service, 'fetchPairingStatus').resolves({
      device_id: deviceId, screen: null,
      active_pairing: { pairing_code: '654321', confirmed: false, mode: 'PAIRING', generation: 2 },
    })
    const flow = getPlayerFlow()
    await flow.performAction('refresh-pairing')
    expect(renew.calledOnce).to.equal(true)
    expect(reset.called).to.equal(false)
    expect(getDeviceStateStore().getState().deviceId).to.equal(deviceId)
    expect(flow.getStatus().pairingCode).to.equal('654321')
    flow.stop()
  })

  it('does not renew a pre-upgrade code before the backend confirms expiry', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const deviceId = '11111111-1111-4111-8111-111111111111'
    await getDeviceStateStore().update({
      lifecycleState: 'PAIRING_PENDING', deviceId, pairingCode: '123456',
      pairingExpiresAt: new Date(Date.now() + 600000).toISOString(),
    })
    const service = getPairingService()
    const status = sandbox.stub(service, 'fetchPairingStatus').resolves({
      device_id: deviceId, screen: null,
      active_pairing: { pairing_code: '123456', confirmed: false, mode: 'PAIRING' },
    })
    const reset = sandbox.spy(service, 'resetStoredIdentity')
    const flow = getPlayerFlow()
    await flow.performAction('refresh-pairing')
    expect(status.calledOnce).to.equal(true)
    expect(reset.called).to.equal(false)
    expect(getDeviceStateStore().getState().deviceId).to.equal(deviceId)
    expect(flow.getStatus().error).to.include('Pre-upgrade code')
    flow.stop()
  })

  it('recovers a lost initial response after restart using the persisted credential', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getPairingCredentialStore } = require('../../../src/main/services/pairing-credential-store')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    getPairingCredentialStore().ensure()
    const service = getPairingService()
    sandbox.stub(service, 'getStoredIdentityHealth').returns({ health: 'missing', issues: [] })
    sandbox.stub(service, 'hasTrustworthyDeviceId').returns(false)
    const reset = sandbox.spy(service, 'resetStoredIdentity')
    const request = sandbox.stub(service, 'requestPairingCode').callsFake(async () => {
      await getDeviceStateStore().update({
        deviceId: '11111111-1111-4111-8111-111111111111', pairingCode: '123456',
        pairingExpiresAt: new Date(Date.now() + 600000).toISOString(),
      })
      return { device_id: '11111111-1111-4111-8111-111111111111', pairing_code: '123456' }
    })
    const flow = getPlayerFlow()
    await flow.start()
    expect(request.calledOnce).to.equal(true)
    expect(reset.called).to.equal(false)
    expect(flow.getState()).to.equal('PAIRING_PENDING')
    flow.stop()
  })

  it('does not discard a pending code because the player clock thinks it expired', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    await getDeviceStateStore().update({
      deviceId: '11111111-1111-4111-8111-111111111111', pairingCode: '123456',
      pairingExpiresAt: '2020-01-01T00:00:00.000Z',
    })
    const service = getPairingService()
    sandbox.stub(service, 'getStoredIdentityHealth').returns({ health: 'missing', issues: [] })
    sandbox.stub(service, 'hasTrustworthyDeviceId').returns(true)
    const reset = sandbox.spy(service, 'resetStoredIdentity')
    sandbox.stub(service, 'fetchPairingStatus').resolves({
      device_id: '11111111-1111-4111-8111-111111111111', screen: null,
      active_pairing: { pairing_code: '123456', confirmed: false, mode: 'PAIRING' },
    })
    const flow = getPlayerFlow()
    await flow.start()
    expect(flow.getState()).to.equal('PAIRING_PENDING')
    expect(reset.called).to.equal(false)
    flow.stop()
  })

  it('preserves the Device ID during backend loss and renews only after REST confirms expiry', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getPairingCredentialStore } = require('../../../src/main/services/pairing-credential-store')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const deviceId = '11111111-1111-4111-8111-111111111111'
    getPairingCredentialStore().ensure()
    await getDeviceStateStore().update({
      deviceId, pairingCode: '123456', pairingGeneration: 1,
      pairingExpiresAt: '2020-01-01T00:00:00.000Z',
    })
    const service = getPairingService()
    sandbox.stub(service, 'getStoredIdentityHealth').returns({ health: 'missing', issues: [] })
    sandbox.stub(service, 'hasTrustworthyDeviceId').returns(true)
    const fetchStatus = sandbox.stub(service, 'fetchPairingStatus')
    fetchStatus.onFirstCall().rejects(new Error('network unavailable'))
    fetchStatus.onSecondCall().resolves({ device_id: deviceId, screen: null, active_pairing: null })
    const renewal = sandbox.stub(service, 'renewPairingCode').callsFake(async () => {
      await getDeviceStateStore().update({ deviceId, pairingCode: '654321', pairingGeneration: 2 })
      return { device_id: deviceId, pairing_code: '654321' }
    })
    const reset = sandbox.spy(service, 'resetStoredIdentity')
    const flow = getPlayerFlow()
    await flow.start()
    flow.stop()
    await flow.pollPairingStatus()
    expect(renewal.called).to.equal(false)
    expect(reset.called).to.equal(false)
    expect(getDeviceStateStore().getState().deviceId).to.equal(deviceId)
    await flow.pollPairingStatus()
    expect(renewal.calledOnce).to.equal(true)
    expect(getDeviceStateStore().getState().deviceId).to.equal(deviceId)
    flow.stop()
  })

  it('requires fresh authority on restart instead of renewing a persisted control from pairing time', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    await getDeviceStateStore().update({ lastPairingValidatedAt: new Date().toISOString(), playbackAuthority: {
      generation: '1', epoch: '33333333-3333-4333-8333-333333333333', revision: '2',
    } })
    sandbox.stub(getPairingService(), 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(getPairingService(), 'hasTrustworthyDeviceId').returns(true)
    const flow = getPlayerFlow()
    sandbox.stub(flow, 'bootstrapAuthenticatedRuntime').resolves()
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    await flow.start()
    expect(getSecurePlaybackGuard().isPlaybackLocked()).to.equal(true)
    await flow.stop()
  })

  for (const future of [true, false]) it(`TD-40 ${future ? 'future' : 'valid past'} persisted pairing anchor ${future ? 'cannot grant' : 'retains'} legacy offline grace`, async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getConfigManager } = require('../../../src/common/config')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { DeviceApiError } = require('../../../src/common/types')
    getConfigManager().updateConfig({ security: { ...getConfigManager().getConfig().security,
      offlinePlaybackPolicy: 'secure', backendRequiredForPlayback: true, playbackLeaseMs: 120000 } })
    const deviceId = '11111111-1111-4111-8111-111111111111'
    await getDeviceStateStore().update({ deviceId, fingerprint: 'fixture-only', lastValidatedDeviceId: deviceId,
      lastPairingValidationStatus: 'VALID', lastPairingValidatedAt: new Date(Date.now() + (future ? 86400000 : -5000)).toISOString() })
    const stubs = createCompleteBootstrapStubs()
    sandbox.stub(getPairingService(), 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(getPairingService(), 'hasTrustworthyDeviceId').returns(true)
    stubs.pairingService.fetchBackendPairingStatus.rejects(new DeviceApiError({ code: 'NETWORK_ERROR', message: 'owned offline fixture', transient: true }))
    sandbox.stub(stubs.snapshotManager, 'getCurrentPlaylist').returns({ mode: 'offline', items: [], scheduleId: 'legacy-cached' })
    const flow = getPlayerFlow()
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    try {
      await flow.start()
      expect(flow.getState()).to.equal(future ? 'LOCAL_IDENTITY_PRESENT' : 'OFFLINE_USING_LAST_VALID_PAIRING')
      expect(getSecurePlaybackGuard().isPlaybackLocked()).to.equal(future)
      expect(flow.getStatus().awaitingManualRecovery).to.equal(future)
    } finally {
      await flow.stop()
      getSecurePlaybackGuard().reset()
    }
  })

  it('should bootstrap to PAIRED_RUNTIME when stored credentials authenticate successfully', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchScreenshotPolicy').resolves({
      enabled: false,
      interval_seconds: null,
    })

    const stubs = createCompleteBootstrapStubs()
    const playerFlow = getPlayerFlow()

    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('PAIRED_RUNTIME')
    expect(playerFlow.getStatus().pairingCode).to.equal(undefined)
    expect(stubs.httpClient.get.calledOnce).to.equal(true)
    expect(stubs.heartbeatService.sendImmediate.calledOnce).to.equal(true)

    await playerFlow.stop()
  })

  it('initializes first-window event bindings after runtime started without a window, without duplicating them on reattach', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    await getDeviceStateStore().update({ deviceId: '11111111-1111-4111-8111-111111111111', fingerprint: 'owned-late-window' })
    sandbox.stub(getPairingService(), 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(getPairingService(), 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(getPairingService(), 'fetchScreenshotPolicy').resolves({ enabled: false, interval_seconds: null })
    const stubs = createCompleteBootstrapStubs(), flow = getPlayerFlow()
    const window = { isDestroyed: () => false, getContentSize: () => [1920, 1080],
      webContents: { id: 991, isDestroyed: () => false, send: sandbox.spy(), setAudioMuted: sandbox.spy() } }
    try {
      await flow.start()
      expect(flow.getState()).to.equal('PAIRED_RUNTIME')
      const itemListeners = stubs.playbackEngine.listenerCount('item-playing')
      const defaultListeners = stubs.defaultMediaService.listenerCount('changed')
      flow.initialize(window)
      flow.initialize(window)
      expect(stubs.playbackEngine.listenerCount('item-playing')).to.equal(itemListeners + 1)
      expect(stubs.defaultMediaService.listenerCount('changed')).to.equal(defaultListeners + 1)
      stubs.playbackEngine.emit('item-playing', { id: 'owned-item', mediaId: 'owned-late-media' })
      expect(flow.getStatus().currentMediaId).to.equal('owned-late-media')
      sandbox.stub(stubs.defaultMediaService, 'getCurrent').returns({ source: 'GLOBAL', media_id: 'owned-blue', version: 'owned-version', media: {} })
      stubs.defaultMediaService.emit('changed', stubs.defaultMediaService.getCurrent())
      expect(flow.getStatus().mode).to.equal('default')
      expect(window.webContents.send.called).to.equal(true)
    } finally { await flow.stop() }
  })

  it('publishes emergency presentation before replaying its item into a recovered renderer', () => {
    const flow = ownedFlow
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    const engine = getPlaybackEngine(), snapshots = getSnapshotManager()
    const emergency = { mode: 'emergency', items: [{ id: 'owned-alert', type: 'message', meta: { message: 'EXIT A' } }] }
    flow.state = 'PAIRED_RUNTIME'; flow.status = { state: 'PAIRED_RUNTIME', mode: 'emergency', online: true }; flow.playbackReady = true
    flow.liveCoordinator = { suspend: () => { flow.updateStatus({ mode: 'live', live: { phase: 'SUSPENDED' } }) }, setContext() {}, isOwningContent: () => false, dispose() {} }
    sandbox.stub(flow, 'initializeLivePlayback')
    sandbox.stub(engine, 'initialize'); sandbox.stub(getScreenshotService(), 'initialize'); sandbox.stub(getDefaultMediaService(), 'initialize')
    sandbox.stub(snapshots, 'getCurrentPlaylist').returns(emergency)
    const sent = []
    const window = { isDestroyed: () => false, webContents: { id: 993, isDestroyed: () => false, setAudioMuted() {}, send: (channel, data) => { if(channel === 'player-presentation') sent.push(data.status.mode) } } }
    const replay = sandbox.stub(engine, 'restoreCurrentItemInRenderer').callsFake(() => {
      expect(sent[sent.length - 1], 'Recovered emergency item cannot be sent under Live SUSPENDED presentation').to.equal('emergency')
      return true
    })
    flow.attachWindow(window)
    expect(replay.calledOnce).to.equal(true)
    flow.liveCoordinator = undefined
  })

  it('keeps a locked player stopped until identity and fresh authority are validated', async () => {
    const configured = JSON.parse(fs.readFileSync(process.env.HEXMON_CONFIG_PATH, 'utf8'))
    configured.security = {
      offlinePlaybackPolicy: 'secure',
      backendRequiredForPlayback: true,
      playbackLeaseMs: 120000,
      purgeCacheAfterOfflineMs: 120000,
    }
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify(configured, null, 2))
    // The graph is already compiled in fixture setup; update its configuration
    // baseline as well as the persisted file before constructing the flow.
    require('../../../src/common/config').getConfigManager().updateConfig({ security: configured.security })

    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchScreenshotPolicy').resolves({ enabled: false, interval_seconds: null })

    const stubs = createCompleteBootstrapStubs()
    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    const guard = getSecurePlaybackGuard()
    expect(guard.getStatus().locked).to.equal(false)
    stubs.pairingService.fetchBackendPairingStatus.resetHistory()
    stubs.snapshotManager.refreshSnapshot.resetHistory()
    const playbackStop = sandbox.spy(stubs.playbackEngine, 'stop')
    const cacheWriteInvalidation = sandbox.spy(getCacheManager(), 'invalidatePendingWrites')
    const cachePurge = sandbox.spy(getCacheManager(), 'clear')

    ;(guard as any).lastBackendSuccessAtMs = Date.now() - 120001
    ;(guard as any).refresh('unit-expiry')
    expect(guard.getStatus().locked).to.equal(true)
    expect(playbackStop.called).to.equal(true)

    const observedPhases: string[] = []
    guard.on('changed', (status: any) => {
      if (status.recoveryPhase) observedPhases.push(status.recoveryPhase)
    })
    guard.markBackendReachable('unit-heartbeat')
    await (playerFlow as any).secureRecoveryPromise

    expect(stubs.pairingService.fetchBackendPairingStatus.calledOnce).to.equal(true)
    expect(stubs.snapshotManager.refreshSnapshot.calledOnceWithMatch({
      force: true,
      allowWhileSecurityLocked: true,
      onSnapshotFetched: sinon.match.func,
    })).to.equal(true)
    expect(
      stubs.pairingService.fetchBackendPairingStatus.calledBefore(stubs.snapshotManager.refreshSnapshot)
    ).to.equal(true)
    expect(observedPhases).to.include.members([
      'REVALIDATING_IDENTITY',
      'FETCHING_CURRENT_SNAPSHOT',
      'SYNCING_CONTENT',
      'APPLYING_AUTHORITY',
      'READY',
    ])
    expect(guard.getStatus().locked).to.equal(false)
    expect(guard.getStatus().recoveryPhase).to.equal('READY')
    expect(cacheWriteInvalidation.called).to.equal(true)
    const firstForcedPurge = cachePurge.getCalls().find((call: sinon.SinonSpyCall) => call.args[0] === true)
    expect(firstForcedPurge).to.exist
    expect(cacheWriteInvalidation.firstCall.calledBefore(firstForcedPurge!)).to.equal(true)

    await playerFlow.stop()
  })

  it('should preserve duplicate identity warnings without blocking warn-mode playback', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchScreenshotPolicy').resolves({
      enabled: false,
      interval_seconds: null,
    })
    sandbox.stub(pairingService, 'fetchBackendPairingStatus').resolves({
      status: 'VALID_NO_CONTENT',
      deviceId: '11111111-1111-4111-8111-111111111111',
      screenId: '11111111-1111-4111-8111-111111111111',
      screenVisible: true,
      screenName: 'Test Screen',
      serverIdentity: {
        environment: 'test',
        deploymentId: 'test-suite',
        serverId: 'darshan-api-test',
      },
      certExpiresAt: null,
      requiresReclaim: false,
      duplicateIdentity: {
        active: true,
        conflictId: 'conflict-1',
        status: 'OPEN',
        severity: 'WARN',
        enforcement: 'warn',
        activeSessionCount: 2,
        leaseMs: 300000,
        restartGraceMs: 120000,
        firstSeenAt: new Date(0).toISOString(),
        lastSeenAt: new Date(1).toISOString(),
        sessions: [],
        recommendedAction: 'VERIFY_PHYSICAL_PLAYERS_AND_REVOKE_STALE_PAIRING',
      },
      serverTime: new Date().toISOString(),
    })

    const stubs = createCompleteBootstrapStubs()
    const playerFlow = getPlayerFlow()

    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('PAIRED_RUNTIME')
    expect(stateStore.getState().duplicateIdentity?.active).to.equal(true)
    expect(stubs.heartbeatService.sendImmediate.calledOnce).to.equal(true)

    await playerFlow.stop()
  })

  it('should remain in HARD_RECOVERY when boot has no trustworthy credentials and fresh pairing request fails', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')

    await getDeviceStateStore().clearIdentity()
    const pairingService = getPairingService()

    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'missing', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(false)
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('backend offline'))

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    await playerFlow.stop()
  })

  it('should move to RECOVERY_REQUIRED when startup finds a partial identity for a trustworthy device id', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')

    await getDeviceStateStore().clearIdentity()
    const pairingService = getPairingService()

    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({
      health: 'partial',
      issues: ['Private key exists but certificate is missing'],
    })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('RECOVERY_REQUIRED')
    expect(playerFlow.getStatus().recoveryReason).to.include('Private key exists but certificate is missing')
    await playerFlow.stop()
  })

  it('should require pairing validation when backend is unreachable and identity was never validated', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(getHttpClient(), 'get').rejects(
      new DeviceApiError({
        code: 'NETWORK_ERROR',
        message: 'connect ETIMEDOUT',
        transient: true,
      })
    )

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('LOCAL_IDENTITY_PRESENT')
    expect(playerFlow.getStatus().awaitingManualRecovery).to.equal(true)
    await playerFlow.stop()
  })

  it('should allow offline playback when backend is unreachable after a recent valid pairing validation', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')

    const deviceId = '11111111-1111-4111-8111-111111111111'
    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId,
      fingerprint: 'fingerprint-1',
      lastPairingValidationStatus: 'VALID',
      lastPairingValidatedAt: new Date().toISOString(),
      lastValidatedDeviceId: deviceId,
      lastValidatedServerIdentity: {
        environment: 'test',
        deploymentId: 'test-suite',
        serverId: 'darshan-api-test',
      },
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(getSnapshotManager(), 'getCurrentPlaylist').returns({
      mode: 'offline',
      items: [],
      scheduleId: 'cached-schedule',
      lastSnapshotAt: new Date().toISOString(),
    })
    sandbox.stub(getHttpClient(), 'get').rejects(
      new DeviceApiError({
        code: 'NETWORK_ERROR',
        message: 'connect ETIMEDOUT',
        transient: true,
      })
    )

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('OFFLINE_USING_LAST_VALID_PAIRING')
    expect(playerFlow.getStatus().mode).to.equal('offline')
    expect(playerFlow.getStatus().backendAvailable).to.equal(false)
    await playerFlow.stop()
  })

  it('should preserve cached playback state during an offline bootstrap retry', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')

    const deviceId = '11111111-1111-4111-8111-111111111111'
    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId,
      fingerprint: 'fingerprint-1',
      lastPairingValidationStatus: 'VALID',
      lastPairingValidatedAt: new Date().toISOString(),
      lastValidatedDeviceId: deviceId,
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(getSnapshotManager(), 'getCurrentPlaylist').returns({
      mode: 'normal',
      items: [{ id: 'cached-scene', type: 'scene' }],
      scheduleId: 'cached-schedule',
      lastSnapshotAt: new Date().toISOString(),
    })
    sandbox.stub(getPlaybackEngine(), 'start').resolves()
    sandbox.stub(getHttpClient(), 'get').rejects(
      new DeviceApiError({
        code: 'NETWORK_ERROR',
        message: 'connect ECONNREFUSED',
        transient: true,
      })
    )

    const playerFlow = getPlayerFlow()
    await playerFlow.start()
    ;(playerFlow as any).stopBootstrapRetryTimer()
    expect(playerFlow.getState()).to.equal('OFFLINE_USING_LAST_VALID_PAIRING')
    expect(playerFlow.getStatus().mode).to.equal('normal')

    const observed: Array<{ state: string; mode: string }> = []
    playerFlow.on('status', (status: any) => observed.push({ state: status.state, mode: status.mode }))
    await (playerFlow as any).bootstrapAuthenticatedRuntime()
    ;(playerFlow as any).stopBootstrapRetryTimer()

    expect(playerFlow.getState()).to.equal('OFFLINE_USING_LAST_VALID_PAIRING')
    expect(playerFlow.getStatus().mode).to.equal('normal')
    expect(observed.some((status) => status.state === 'BOOTSTRAP_AUTH' || status.mode === 'empty')).to.equal(false)
    await playerFlow.stop()
  })

  it('should preserve identity when an old backend is missing the pairing-status endpoint', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const deviceId = '11111111-1111-4111-8111-111111111111'
    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId,
      fingerprint: 'fingerprint-1',
      lastPairingValidationStatus: 'VALID',
      lastPairingValidatedAt: new Date().toISOString(),
      lastValidatedDeviceId: deviceId,
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    const requestPairingCode = sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('should not request'))
    sandbox.stub(getHttpClient(), 'get').rejects(
      new DeviceApiError({
        code: 'NOT_FOUND',
        status: 404,
        message: 'Route GET:/api/v1/device/11111111-1111-4111-8111-111111111111/pairing-status not found',
      })
    )

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('RECOVERY_REQUIRED')
    expect(playerFlow.getStatus().awaitingManualRecovery).to.equal(true)
    expect(stateStore.getState().deviceId).to.equal(deviceId)
    expect(stateStore.getState().fingerprint).to.equal('fingerprint-1')
    expect(requestPairingCode.called).to.equal(false)
    await playerFlow.stop()
  })

  it('should force re-pair on bootstrap credential expiry failure', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('request failed'))
    sandbox.stub(getHttpClient(), 'get').rejects(
      new DeviceApiError({
        code: 'FORBIDDEN',
        status: 403,
        message: 'Device credentials expired',
      })
    )

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    await playerFlow.stop()
  })

  it('should force re-pair on bootstrap invalid credential failure', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('request failed'))
    sandbox.stub(getHttpClient(), 'get').rejects(
      new DeviceApiError({
        code: 'FORBIDDEN',
        status: 403,
        message: 'Invalid device credentials',
      })
    )

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    await playerFlow.stop()
  })

  it('should remain in HARD_RECOVERY when bootstrap reports device not registered and fresh pairing cannot start', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').onFirstCall().returns(true).returns(false)
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('request failed'))
    sandbox.stub(getHttpClient(), 'get').rejects(
      new DeviceApiError({
        code: 'NOT_FOUND',
        status: 404,
        message: 'Device not registered',
      })
    )

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    await playerFlow.stop()
  })

  it('should clear identity-bound cache and re-pair when backend reports deleted screen', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
      lastPairingValidationStatus: 'VALID',
      lastPairingValidatedAt: new Date().toISOString(),
      lastValidatedDeviceId: '11111111-1111-4111-8111-111111111111',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').onFirstCall().returns(true).returns(false)
    sandbox.stub(pairingService, 'fetchBackendPairingStatus').resolves({
      status: 'SCREEN_DELETED',
      code: 'SCREEN_DELETED',
      message: 'This screen pairing was deleted. Pair again.',
      deviceId: '11111111-1111-4111-8111-111111111111',
      screenVisible: false,
      requiresReclaim: false,
    })
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('request failed'))
    const snapshotClear = sandbox.spy(getSnapshotManager(), 'clearIdentityBoundState')
    const defaultClear = sandbox.spy(getDefaultMediaService(), 'clearIdentityBoundState')

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    expect(snapshotClear.called).to.equal(true)
    expect(defaultClear.called).to.equal(true)
    expect(stateStore.getState().deviceId).to.equal(undefined)
    expect(stateStore.getState().lastPairingValidationStatus).to.equal(undefined)
    await playerFlow.stop()
  })

  it('stops playback and requests fresh pairing when REST confirms a deleted runtime screen', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')
    const deviceId = '11111111-1111-4111-8111-111111111111'
    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({ deviceId, fingerprint: 'fingerprint-1' })
    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchPairingStatus').resolves({
      device_id: deviceId, paired: false, confirmed: false, screen: null, active_pairing: null,
    })
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('request failed'))
    createCompleteBootstrapStubs()
    const playbackStop = sandbox.spy(getPlaybackEngine(), 'stop')
    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    getLifecycleEvents().emitRuntimeAuthFailure({
      source: 'desired-state',
      error: new DeviceApiError({ code: 'FORBIDDEN', status: 403, message: 'Invalid device credentials' }),
    })
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(playbackStop.called).to.equal(true)
    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    expect(stateStore.getState().deviceId).to.equal(undefined)
    await playerFlow.stop()
  })

  it('should force re-pair when backend reports environment mismatch', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').onFirstCall().returns(true).returns(false)
    sandbox.stub(pairingService, 'fetchBackendPairingStatus').resolves({
      status: 'ENVIRONMENT_MISMATCH',
      code: 'ENVIRONMENT_MISMATCH',
      message: 'Player is paired to a different backend environment.',
      deviceId: '11111111-1111-4111-8111-111111111111',
      requiresReclaim: true,
    })
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('request failed'))

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    expect(playerFlow.getStatus().recoveryReason).to.equal('request failed')
    expect(stateStore.getState().deviceId).to.equal(undefined)
    await playerFlow.stop()
  })

  it('should complete in-place recovery on the same device id when active_pairing is RECOVERY', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    const fetchStatusStub = sandbox.stub(pairingService, 'fetchPairingStatus').resolves({
      device_id: '11111111-1111-4111-8111-111111111111',
      screen: {
        id: '11111111-1111-4111-8111-111111111111',
        status: 'OFFLINE',
      },
      active_pairing: {
        mode: 'RECOVERY',
        confirmed: true,
        pairing_code: 'REC123',
        expires_at: new Date(Date.now() + 60000).toISOString(),
      },
    })
    const submitPairingStub = sandbox.stub(pairingService, 'submitPairing').resolves({
      success: true,
      device_id: '11111111-1111-4111-8111-111111111111',
      certificate: 'cert',
      ca_certificate: 'ca',
      fingerprint: 'fingerprint-2',
    })

    createCompleteBootstrapStubs()
    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    getLifecycleEvents().emitRuntimeAuthFailure({
      source: 'heartbeat',
      error: new DeviceApiError({
        code: 'FORBIDDEN',
        status: 403,
        message: 'Invalid device credentials',
      }),
    })

    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(fetchStatusStub.called).to.equal(true)
    expect(submitPairingStub.calledOnce).to.equal(true)
    expect(playerFlow.getState()).to.equal('PAIRED_RUNTIME')
    await playerFlow.stop()
  })

  it('should stay in RECOVERY_REQUIRED with a clear reason when confirmed recovery status omits pairing_code', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchPairingStatus').resolves({
      device_id: '11111111-1111-4111-8111-111111111111',
      screen: {
        id: '11111111-1111-4111-8111-111111111111',
        status: 'OFFLINE',
      },
      active_pairing: {
        id: 'pairing-1',
        mode: 'RECOVERY',
        confirmed: true,
        expires_at: new Date(Date.now() + 60000).toISOString(),
      },
    })
    const submitPairingStub = sandbox.stub(pairingService, 'submitPairing').resolves({
      success: true,
      device_id: '11111111-1111-4111-8111-111111111111',
      certificate: 'cert',
      ca_certificate: 'ca',
      fingerprint: 'fingerprint-2',
    })

    createCompleteBootstrapStubs()
    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    getLifecycleEvents().emitRuntimeAuthFailure({
      source: 'heartbeat',
      error: new DeviceApiError({
        code: 'FORBIDDEN',
        status: 403,
        message: 'Invalid device credentials',
      }),
    })

    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(submitPairingStub.called).to.equal(false)
    expect(playerFlow.getState()).to.equal('RECOVERY_REQUIRED')
    expect(playerFlow.getStatus().recoveryReason).to.equal(
      'Recovery confirmed, but backend did not return the recovery code yet.'
    )
    await playerFlow.stop()
  })

  it('should hard recover when runtime recovery polling reports revoked credentials', async () => {
    const { DeviceApiError } = require('../../../src/common/types')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchPairingStatus').rejects(
      new DeviceApiError({
        code: 'FORBIDDEN',
        status: 403,
        message: 'Pairing revoked',
      })
    )
    sandbox.stub(pairingService, 'requestPairingCode').rejects(new Error('request failed'))

    createCompleteBootstrapStubs()
    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    getLifecycleEvents().emitRuntimeAuthFailure({
      source: 'heartbeat',
      error: new DeviceApiError({
        code: 'FORBIDDEN',
        status: 403,
        message: 'Invalid device credentials',
      }),
    })

    for (let attempt = 0; attempt < 100 && playerFlow.getState() !== 'HARD_RECOVERY'; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    expect(playerFlow.getState()).to.equal('HARD_RECOVERY')
    expect(playerFlow.getStatus().recoveryReason).to.equal('request failed')
    expect(stateStore.getState().deviceId).to.equal(undefined)
    await playerFlow.stop()
  })

  it('should complete fresh pairing when active_pairing mode is PAIRING', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'missing', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').callsFake(() => {
      const state = stateStore.getState()
      return Boolean(state.deviceId)
    })
    sandbox.stub(pairingService, 'requestPairingCode').callsFake(async () => {
      await stateStore.update({
        deviceId: '11111111-1111-4111-8111-111111111111',
        pairingCode: 'PAIR12',
        pairingExpiresAt: new Date(Date.now() + 60000).toISOString(),
        activePairingMode: 'PAIRING',
      })
      return {
        id: 'pairing-1',
        device_id: '11111111-1111-4111-8111-111111111111',
        pairing_code: 'PAIR12',
        expires_at: new Date(Date.now() + 60000).toISOString(),
        expires_in: 60,
        connected: true,
      }
    })
    sandbox.stub(pairingService, 'fetchPairingStatus').resolves({
      device_id: '11111111-1111-4111-8111-111111111111',
      screen: null,
      active_pairing: {
        mode: 'PAIRING',
        confirmed: true,
        pairing_code: 'PAIR12',
        expires_at: new Date(Date.now() + 60000).toISOString(),
      },
    })
    const submitPairingStub = sandbox.stub(pairingService, 'submitPairing').resolves({
      success: true,
      device_id: '11111111-1111-4111-8111-111111111111',
      certificate: 'cert',
      ca_certificate: 'ca',
      fingerprint: 'fingerprint-2',
    })

    createCompleteBootstrapStubs()
    const playerFlow = getPlayerFlow()
    await playerFlow.start()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(submitPairingStub.calledOnce).to.equal(true)
    expect(playerFlow.getState()).to.equal('PAIRED_RUNTIME')
    await playerFlow.stop()
  })

  it('should skip scheduled screenshot capture when the screenshot policy is disabled', async () => {
    const clock = sandbox.useFakeTimers()
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchScreenshotPolicy').resolves({
      enabled: false,
      interval_seconds: null,
    })

    createCompleteBootstrapStubs()
    const screenshotService = getScreenshotService()
    const captureStub = sandbox.stub(screenshotService, 'captureAndUpload').resolves('object-key')

    const playerFlow = getPlayerFlow()
    await playerFlow.start()
    await clock.tickAsync(300000)

    expect(playerFlow.getState()).to.equal('PAIRED_RUNTIME')
    expect(captureStub.called).to.equal(false)

    await playerFlow.stop()
  })

  it('should keep runtime active when scheduled screenshot upload fails', async () => {
    const clock = sandbox.useFakeTimers()
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    sandbox.stub(pairingService, 'fetchScreenshotPolicy').resolves({
      enabled: true,
      interval_seconds: 300,
    })

    createCompleteBootstrapStubs()
    const screenshotService = getScreenshotService()
    const captureStub = sandbox.stub(screenshotService, 'captureAndUpload').rejects(new Error('upload failed'))

    const playerFlow = getPlayerFlow()
    await playerFlow.start()
    await clock.tickAsync(300000)

    expect(captureStub.calledOnce).to.equal(true)
    expect(playerFlow.getState()).to.equal('PAIRED_RUNTIME')

    await playerFlow.stop()
  })

  it('should apply fetched screenshot policy before runtime loops start', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')
    const { getConfigManager } = require('../../../src/common/config')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)
    const fetchPolicyStub = sandbox.stub(pairingService, 'fetchScreenshotPolicy').resolves({
      enabled: true,
      interval_seconds: 45,
    })

    createCompleteBootstrapStubs()
    const screenshotService = getScreenshotService()
    const applyPolicyStub = sandbox.spy(screenshotService, 'applyPolicy')

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    expect(fetchPolicyStub.calledOnce).to.equal(true)
    expect(applyPolicyStub.calledOnceWith({ enabled: true, interval_seconds: 45 })).to.equal(true)
    expect(screenshotService.isCaptureEnabled()).to.equal(true)
    expect(getConfigManager().getConfig().intervals.screenshotMs).to.equal(45000)

    await playerFlow.stop()
  })

  it('should stop timeline playback and switch status to default when fallback media is active', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')

    const stateStore = getDeviceStateStore()
    await stateStore.clearIdentity()
    await stateStore.update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })

    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)

    const stubs = createCompleteBootstrapStubs()
    stubs.snapshotManager.refreshSnapshot.resolves({ mode: 'default', items: [], scheduleId: undefined })
    const playbackStopStub = sandbox.stub(stubs.playbackEngine, 'stop').returns()
    sandbox.stub(stubs.defaultMediaService, 'getCurrent').returns({
      source: 'GLOBAL',
      aspect_ratio: null,
      media_id: 'media-default',
      media: {
        id: 'media-default',
        name: 'Lobby Fallback',
        type: 'IMAGE',
        media_url: 'https://cdn.example.com/default.png',
      },
    })

    const playerFlow = getPlayerFlow()
    await playerFlow.start()

    getSnapshotManager().emit('playlist-updated', {
      mode: 'default',
      items: [
        {
          id: 'default-item-1',
          type: 'image',
          displayMs: 10000,
          fit: 'contain',
          muted: true,
          transitionDurationMs: 0,
        },
      ],
      lastSnapshotAt: new Date().toISOString(),
    })

    expect(playerFlow.getStatus().mode).to.equal('default')
    expect(playbackStopStub.called).to.equal(true)
    expect(stubs.playbackEngine.start.called).to.equal(false)

    await playerFlow.stop()
  })

  it('publishes emergency presentation authority before starting its timeline', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')

    await getDeviceStateStore().update({
      deviceId: '11111111-1111-4111-8111-111111111111',
      fingerprint: 'fingerprint-1',
    })
    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairingService, 'hasTrustworthyDeviceId').returns(true)

    const stubs = createCompleteBootstrapStubs()
    stubs.snapshotManager.refreshSnapshot.resolves({ mode: 'default', items: [] })
    const order: string[] = []
    stubs.playbackEngine.start.callsFake(async () => {
      order.push('start')
    })
    const playerFlow = getPlayerFlow()
    playerFlow.on('presentation-status', (presentation: { status?: { mode?: string } }) => {
      if (presentation.status?.mode === 'emergency') order.push('presentation')
    })

    await playerFlow.start()
    getSnapshotManager().emit('playlist-updated', {
      mode: 'emergency',
      items: [{ id: 'emergency-1', type: 'message', displayMs: 10000, fit: 'contain', muted: false }],
      lastSnapshotAt: new Date().toISOString(),
    })

    expect(order).to.deep.equal(['presentation', 'start'])
    expect(playerFlow.getStatus().mode).to.equal('emergency')
    await playerFlow.stop()
  })

  it('switches idle playback into default mode when resolved default media appears', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')

    const snapshotManager = getSnapshotManager()
    const defaultMediaService = getDefaultMediaService()
    const playerFlow = getPlayerFlow()

    sandbox.stub(snapshotManager, 'getCurrentPlaylist').returns({
      mode: 'empty',
      items: [],
      scheduleId: 'sched-default',
    })
    sandbox.stub(defaultMediaService, 'getCurrent').returns({
      source: 'GLOBAL',
      aspect_ratio: null,
      media_id: 'media-default',
      media: {
        id: 'media-default',
        name: 'Lobby Fallback',
        type: 'IMAGE',
        media_url: 'https://cdn.example.com/default.png',
      },
    })

    playerFlow['state'] = 'PAIRED_RUNTIME'
    playerFlow['status'] = {
      ...playerFlow.getStatus(),
      state: 'PAIRED_RUNTIME',
      mode: 'empty',
      online: true,
    }

    playerFlow['refreshPlaybackStatusFromCurrentState']()

    expect(playerFlow.getStatus().mode).to.equal('default')
    expect(playerFlow.getStatus().scheduleId).to.equal('sched-default')
  })

  it('clears fallback mode when resolved default media is removed and no schedule is active', async () => {
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')

    const snapshotManager = getSnapshotManager()
    const defaultMediaService = getDefaultMediaService()
    const playerFlow = getPlayerFlow()

    sandbox.stub(snapshotManager, 'getCurrentPlaylist').returns({
      mode: 'default',
      items: [],
      scheduleId: 'sched-cleared',
    })
    sandbox.stub(defaultMediaService, 'getCurrent').returns({
      source: 'NONE',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })

    playerFlow['state'] = 'PAIRED_RUNTIME'
    playerFlow['status'] = {
      ...playerFlow.getStatus(),
      state: 'PAIRED_RUNTIME',
      mode: 'default',
      online: true,
    }

    playerFlow['refreshPlaybackStatusFromCurrentState']()

    expect(playerFlow.getStatus().mode).to.equal('empty')
    expect(playerFlow.getStatus().currentMediaId).to.equal(undefined)
  })
})

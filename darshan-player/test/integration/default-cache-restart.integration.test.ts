const { expect } = require('chai')
const sinon = require('sinon')
const fs = require('fs')
const path = require('path')
const http = require('http')
const { normalizeModulePath } = require('../helpers/module-paths.cjs')
const { createTempDir, cleanupTempDir, calculateHash } = require('../helpers/test-utils.ts')

describe('Authorized default cache across normal Player restart', () => {
  let folder, saved, sandbox, server, sockets, base, cache, flow, snapshots, guard
  const device = '11111111-1111-4111-8111-111111111111'
  const media = '22222222-2222-4222-8222-222222222222'
  const epoch = '33333333-3333-4333-8333-333333333333'
  const isPlayerEnvironment = key => /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/i.test(key)
  const clearModules = () => {
    for (const key of Object.keys(require.cache)) {
      const normalized = normalizeModulePath(key)
      if (normalized.includes('/src/main/services/') || normalized.includes('/src/common/')) delete require.cache[key]
    }
  }
  const owned = candidate => {
    const relative = path.relative(folder, path.resolve(candidate))
    expect(relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), 'fixture path must stay inside its owned root').to.equal(true)
  }
  const stamp = file => {
    const s = fs.statSync(file)
    return { dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, sha256: calculateHash(fs.readFileSync(file)) }
  }
  const endNativeParentScope = async () => {
    if (process.platform !== 'win32' || !cache) return
    owned(cache.cacheDir)
    // Module eviction is only a simulated restart: the Node parent still
    // exists. Reproduce its native-pipe EOF and join actual helper exit before
    // dropping the old graph; do not purge the warm file to hide a locked FD.
    for (const broker of cache.readGuardBrokers) {
      const child = broker.child
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>(resolve => child.once('exit', resolve))
        child.stdin.end()
        await exited
      }
      await broker.close()
    }
  }

  beforeEach(function () {
    this.timeout(20000)
    sandbox = sinon.createSandbox()
    folder = createTempDir('default-cache-restart-')
    saved = Object.fromEntries(Object.entries(process.env).filter(([key]) => isPlayerEnvironment(key)))
    for (const key of Object.keys(saved)) delete process.env[key]
    process.env.DARSHAN_RUNTIME_ROOT = folder
    process.env.DARSHAN_CONFIG_PATH = process.env.HEXMON_CONFIG_PATH = path.join(folder, 'config.json')
    process.env.DARSHAN_CACHE_PATH = path.join(folder, 'cache')
    process.env.DARSHAN_MTLS_CERT_DIR = folder
    process.env.DARSHAN_MTLS_CERT_PATH = path.join(folder, 'client.crt')
    process.env.DARSHAN_MTLS_KEY_PATH = path.join(folder, 'client.key')
    process.env.DARSHAN_MTLS_CA_PATH = path.join(folder, 'ca.crt')
    fs.writeFileSync(process.env.DARSHAN_CONFIG_PATH, JSON.stringify({
      apiBase: 'http://127.0.0.1:1', wsUrl: 'ws://127.0.0.1:1', deviceId: device,
      environment: { deploymentId: 'default-cache-restart' },
      mtls: { enabled: false, certPath: process.env.DARSHAN_MTLS_CERT_PATH, keyPath: process.env.DARSHAN_MTLS_KEY_PATH, caPath: process.env.DARSHAN_MTLS_CA_PATH },
      cache: { path: process.env.DARSHAN_CACHE_PATH, maxBytes: 10485760, prefetchConcurrency: 2 },
    }))
    clearModules()
    const configManager = require('../../src/common/config').getConfigManager()
    const config = configManager.getConfig()
    const paths = require('../../src/common/platform-paths').resolveRuntimePaths()
    for (const candidate of [paths.runtimeRoot, configManager.getConfigPath(), config.cache.path,
      config.mtls.certPath, config.mtls.keyPath, config.mtls.caPath]) owned(candidate)
    owned(require('../../src/main/services/device-state-store').getDeviceStateStore().statePath)
    cache = require('../../src/main/services/cache/cache-manager').getCacheManager()
    sockets = new Set()
  })

  afterEach(async () => {
    try {
      flow?.stop()
      snapshots?.stop()
      guard?.reset()
      require('../../src/main/services/network/request-queue').getRequestQueue().stopPeriodicFlush()
      await cache?.clear(true)
    } finally {
      for (const socket of sockets) socket.destroy()
      if (server) await new Promise(resolve => server.close(resolve))
      server = undefined
      sandbox.restore()
      clearModules()
      for (const key of Object.keys(process.env)) if (isPlayerEnvironment(key)) delete process.env[key]
      Object.assign(process.env, saved)
    }
    cleanupTempDir(folder)
  })

  it('runs full persisted-authority startup without turning a pairing seed into a cache purge', async () => {
    const bytes = Buffer.from('owned warm file before full PlayerFlow.start'), sha256 = calculateHash(bytes)
    let objectReads = 0
    server = http.createServer((_request, response) => {
      objectReads++; response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': bytes.length }); response.end(bytes)
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}/default.png`
    const key = require('../../src/main/services/cache/cache-manager').buildRevisionedCacheKey(media, sha256)
    await cache.add(key, base, sha256, { expectedSize: bytes.length, contentType: 'image/png' })
    const file = await cache.getVerified(key, sha256, bytes.length, 'image/png'), before = stamp(file)
    const payload = { source: 'GLOBAL', aspect_ratio: null, media_id: media, version: 'full-start-v1',
      media: { id: media, type: 'IMAGE', content_type: 'image/png', media_url: base, sha256, size: bytes.length } }
    fs.writeFileSync(path.join(folder, 'cache', 'default-media.json'), JSON.stringify(payload))
    await require('../../src/main/services/device-state-store').getDeviceStateStore().update({ deviceId: device,
      fingerprint: 'owned-full-start', lastPairingValidatedAt: new Date(Date.now() - 1000).toISOString(),
      playbackAuthority: { generation: '1', epoch, revision: '1' } })
    // Recreate the process-local index and service graph from persisted files.
    clearModules()
    const config = require('../../src/common/config').getConfigManager().getConfig()
    for (const candidate of [config.cache.path, config.mtls.certPath, config.mtls.keyPath, config.mtls.caPath]) owned(candidate)
    cache = require('../../src/main/services/cache/cache-manager').getCacheManager()
    const defaults = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    snapshots = require('../../src/main/services/snapshot-manager').getSnapshotManager()
    guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    const purge = sandbox.spy(); guard.on('purge-requested', purge)
    const pairing = require('../../src/main/services/pairing-service').getPairingService()
    sandbox.stub(pairing, 'isPairedDevice').returns(true)
    sandbox.stub(pairing, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairing, 'hasTrustworthyDeviceId').returns(true)
    const resolved = sandbox.stub(require('../../src/main/services/settings/settings-client').getSettingsClient(), 'getDefaultMedia').resolves(payload)
    sandbox.stub(snapshots, 'refreshSnapshot').callsFake(async () => {
      const now = Date.now()
      snapshots.acceptPlaybackControl({ version: 1, complete: true, device_id: device, deployment_id: 'default-cache-restart',
        generation: '1', epoch, revision: '1', issued_at: new Date(now).toISOString(), valid_until: new Date(now + 120000).toISOString(),
        selection: { kind: 'default', media_id: media, version: 'full-start-v1' }, next_selection: null,
        next_transition_at: null, reported_publication: null, receipt_token: 'a'.repeat(64) }, { elapsedMs: 0 })
      return { mode: 'default', items: [] }
    })
    sandbox.stub(snapshots, 'didLastRefreshSucceed').returns(true)
    sandbox.stub(snapshots, 'getCurrentPlaylist').returns({ mode: 'default', items: [] })
    flow = require('../../src/main/services/player-flow').getPlayerFlow()
    let releaseValidation, enteredValidation
    const held = new Promise(resolve => { releaseValidation = resolve }), entered = new Promise(resolve => { enteredValidation = resolve })
    sandbox.stub(flow, 'validateBackendPairingStatus').callsFake(async () => { enteredValidation(); await held; return { status: 'VALID' } })
    sandbox.stub(flow, 'probeAuthenticatedSnapshot').resolves()
    sandbox.stub(flow, 'applyBootstrapScreenshotPolicy').resolves()
    sandbox.stub(flow, 'startRuntimeLoops').resolves()
    sandbox.stub(require('../../src/main/services/telemetry/heartbeat').getHeartbeatService(), 'sendImmediate').resolves()
    const starting = flow.start()
    await entered
    let beforeFreshAuthority
    try {
      await new Promise(resolve => setImmediate(resolve))
      beforeFreshAuthority = { status: guard.getStatus(), fileExists: fs.existsSync(file), purgeRequested: purge.called,
        currentDefault: defaults.getCurrent().media_id, pins: cache.publishedPins.size }
    } finally { releaseValidation(); await starting }
    expect(beforeFreshAuthority.status.locked, 'persisted pairing validation must not grant strict startup playback').to.equal(true)
    expect(beforeFreshAuthority.status.purgeDue, 'waiting for the first current authority is not expiry of an authenticated lease').to.equal(false)
    expect(beforeFreshAuthority.purgeRequested).to.equal(false)
    expect(beforeFreshAuthority.fileExists, 'the real bound startup purge handler must not delete warm bytes').to.equal(true)
    expect(beforeFreshAuthority.currentDefault).to.equal(null)
    expect(beforeFreshAuthority.pins).to.equal(0)
    expect(flow.getState()).to.equal('PAIRED_RUNTIME')
    expect(guard.isPlaybackLocked()).to.equal(false)
    expect(resolved.calledOnce).to.equal(true)
    expect(objectReads, 'fresh authenticated bootstrap must reuse the reindexed warm file').to.equal(1)
    expect(stamp(file)).to.deep.equal(before)
    flow.stop(); await cache.cleanup()
    expect(stamp(file)).to.deep.equal(before)
  })

  it('preserves permissive default hydration without converting a legacy policy into strict authority', async () => {
    const bytes = Buffer.from('owned permissive default'), sha256 = calculateHash(bytes)
    const key = require('../../src/main/services/cache/cache-manager').buildRevisionedCacheKey(media, sha256)
    sandbox.stub(cache, 'download').resolves(bytes)
    await cache.add(key, 'https://owned.example/default.png', sha256)
    const defaults = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    const locked = sandbox.stub(guard, 'isPlaybackLocked').returns(true)
    // Models a resolved response already in flight under the permissive policy.
    const hydrated = await defaults.hydrateWithCache({ source: 'GLOBAL', aspect_ratio: null, media_id: media, version: 'legacy-default',
      media: { id: media, type: 'IMAGE', media_url: 'https://owned.example/default.png', content_type: 'image/png', sha256, size: bytes.length } })
    expect(defaults.strictMedia).to.equal(false)
    expect(locked.called).to.equal(false)
    expect(calculateHash(fs.readFileSync(hydrated.media.local_path))).to.equal(sha256)
    expect(cache.isPublishedOccurrenceReady(defaults.defaultPin)).to.equal(true)
    await cache.cleanup()
    expect(fs.existsSync(hydrated.media.local_path)).to.equal(true)
  })

  for (const scenario of ['warm', 'cold', 'released', 'tampered-descriptor', 'force-purge', 'selection-changed', 'guard-read-fence', 'owner-replaced']) it(scenario === 'cold'
    ? 'protects a fresh cold default after download so normal quit can reach the next warm startup'
    : scenario === 'force-purge'
      ? 'does not reclaim a default pin after a force purge interrupts verified hydration'
    : scenario === 'selection-changed'
      ? 'does not reclaim a default pin after its current selection changes during final pin verification'
    : scenario === 'guard-read-fence'
      ? 'rechecks selection and generation after a guard read synchronously fences the preparation'
    : scenario === 'owner-replaced'
      ? 'does not let an obsolete preparation release a newer same-owner default pin'
    : scenario === 'released'
    ? 'releases an authorized cached default on a new empty selection so normal cleanup still removes it'
    : scenario === 'tampered-descriptor'
      ? 'uses fresh authenticated metadata instead of pinning a matching-ID/version descriptor from disk'
      : 'revalidates fresh default metadata, preserves the warm file through real cleanup, and requires fresh authority after reopening', async () => {
    const revoke = scenario === 'released', tampered = scenario === 'tampered-descriptor', cold = scenario === 'cold'
    const bytes = Buffer.from('owned immutable cached default across restart')
    const sha256 = calculateHash(bytes)
    const cachedBytes = tampered ? Buffer.from('untrusted disk descriptor has different bytes') : bytes
    const cachedSha = calculateHash(cachedBytes)
    let responseBytes = cachedBytes, objectReads = 0
    server = http.createServer((_request, response) => {
      objectReads++
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': responseBytes.length })
      response.end(responseBytes)
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}/default.png`
    const cacheModule = require('../../src/main/services/cache/cache-manager')
    const cacheKey = cacheModule.buildRevisionedCacheKey(media, sha256)
    const cachedKey = cacheModule.buildRevisionedCacheKey(media, cachedSha)
    if (!cold) await cache.add(cachedKey, base, cachedSha, { expectedSize: cachedBytes.length, contentType: 'image/png' })
    // An unrelated retired Live alias must remain unprotected and removable.
    await cache.add('retired-live-alias', base, cachedSha, { expectedSize: cachedBytes.length, contentType: 'image/png' })
    let file = cold ? undefined : await cache.getVerified(cachedKey, cachedSha, cachedBytes.length, 'image/png')
    const untrustedFile = file
    responseBytes = bytes
    const retired = await cache.get('retired-live-alias')
    let before = file && stamp(file)
    const payload = { source: 'GLOBAL', aspect_ratio: null, media_id: media, version: 'default-v1',
      media: { id: media, type: 'IMAGE', content_type: 'image/png', media_url: base, sha256, size: bytes.length } }
    if (!cold) fs.writeFileSync(path.join(folder, 'cache', 'default-media.json'), JSON.stringify({ ...payload, media: { ...payload.media, sha256: cachedSha, size: cachedBytes.length } }))
    const state = require('../../src/main/services/device-state-store').getDeviceStateStore()
    await state.update({ deviceId: device, fingerprint: 'owned-cache-restart' })
    const defaults = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    await defaults.loadCached()
    if (cold) expect(defaults.getCurrent().media_id).to.equal(null)
    else expect(defaults.getCurrent().media.local_path).to.equal(file)
    expect(cache.publishedPins.size, 'disk metadata and verified bytes alone must not claim a current publication pin').to.equal(0)

    const pairing = require('../../src/main/services/pairing-service').getPairingService()
    sandbox.stub(pairing, 'isPairedDevice').returns(true)
    const resolved = sandbox.stub(require('../../src/main/services/settings/settings-client').getSettingsClient(), 'getDefaultMedia').resolves(payload)
    snapshots = require('../../src/main/services/snapshot-manager').getSnapshotManager()
    guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    guard.requireFreshPlaybackAuthority('owned-restart-test')
    const control = () => {
      const now = Date.now()
      return { version: 1, complete: true, device_id: device, deployment_id: 'default-cache-restart', generation: '1', epoch,
        revision: '1', issued_at: new Date(now).toISOString(), valid_until: new Date(now + 120000).toISOString(),
        selection: { kind: 'default', media_id: media, version: 'default-v1' }, next_selection: null,
        next_transition_at: null, reported_publication: null, receipt_token: 'a'.repeat(64) }
    }
    sandbox.stub(snapshots, 'refreshSnapshot').callsFake(async () => { snapshots.acceptPlaybackControl(control(), { elapsedMs: 0 }); return { mode: 'default', items: [] } })
    sandbox.stub(snapshots, 'didLastRefreshSucceed').returns(true)
    sandbox.stub(snapshots, 'getCurrentPlaylist').returns({ mode: 'default', items: [] })
    flow = require('../../src/main/services/player-flow').getPlayerFlow()
    sandbox.stub(flow, 'validateBackendPairingStatus').resolves({ status: 'VALID' })
    sandbox.stub(flow, 'probeAuthenticatedSnapshot').resolves()
    sandbox.stub(flow, 'applyBootstrapScreenshotPolicy').resolves()
    sandbox.stub(flow, 'startRuntimeLoops').resolves()
    sandbox.stub(require('../../src/main/services/telemetry/heartbeat').getHeartbeatService(), 'sendImmediate').resolves()
    let replacement
    if (scenario === 'force-purge') {
      const getVerified = cache.getVerified.bind(cache)
      sandbox.stub(cache, 'getVerified').callsFake(async (...args) => {
        const verified = await getVerified(...args)
        await cache.clear(true)
        return verified
      })
    }
    if (scenario === 'guard-read-fence') {
      let armed = false
      const getVerified = cache.getVerified.bind(cache), isLocked = guard.isPlaybackLocked.bind(guard)
      sandbox.stub(cache, 'getVerified').callsFake(async (...args) => { const verified = await getVerified(...args); armed = true; return verified })
      sandbox.stub(guard, 'isPlaybackLocked').callsFake(() => {
        const locked = isLocked()
        if (armed) { armed = false; defaults.fenceForPlaybackSelection({ kind: 'empty' }) }
        return locked
      })
    }
    if (scenario === 'selection-changed' || scenario === 'owner-replaced') {
      const pin = cache.pinPublishedOccurrence.bind(cache)
      let claims = 0
      sandbox.stub(cache, 'pinPublishedOccurrence').callsFake(async (owner, assets, options) => {
        const readiness = await pin(owner, assets, options)
        if (++claims === 2) {
          if (scenario === 'selection-changed') defaults.fenceForPlaybackSelection({ kind: 'empty' })
          else {
            replacement = { ...owner }
            defaults.defaultPin = replacement
            await pin(replacement, assets, options)
          }
        }
        return readiness
      })
    }
    await flow.bootstrapAuthenticatedRuntime()
    expect(flow.getState()).to.equal('PAIRED_RUNTIME')
    if (scenario === 'force-purge' || scenario === 'selection-changed' || scenario === 'guard-read-fence' || scenario === 'owner-replaced') {
      expect(defaults.didLastRefreshSucceed()).to.equal(false)
      expect(resolved.calledOnce).to.equal(true)
      if (scenario === 'owner-replaced') {
        expect(defaults.defaultPin).to.equal(replacement)
        expect(cache.isPublishedOccurrenceReady(replacement)).to.equal(true)
        await cache.cleanup()
        expect(fs.existsSync(file)).to.equal(true)
      } else {
        expect(defaults.defaultPin).to.equal(undefined)
        expect(cache.publishedPins.size).to.equal(0)
        await cache.cleanup()
        expect(fs.existsSync(file)).to.equal(false)
      }
      return
    }
    expect(objectReads, 'valid warm bytes need no object download; a changed fresh descriptor requires its own verified bytes').to.equal(tampered ? 3 : 2)
    if (tampered || cold) {
      file = defaults.getCurrent().media.local_path
      expect(file).not.to.equal(untrustedFile)
      expect(calculateHash(fs.readFileSync(file))).to.equal(sha256)
      if (tampered) expect([...cache.publishedPins.values()].flatMap(owner => owner.assets.map(asset => asset.cacheKey)),
        'the disk-only descriptor must not acquire the current default pin').not.to.include(cachedKey)
      before = stamp(file)
    }
    expect(defaults.getCurrent().media.local_path).to.equal(file)
    const pinned = Boolean(defaults.defaultPin && cache.isPublishedOccurrenceReady(defaults.defaultPin))
    expect(stamp(file)).to.deep.equal(before)

    if (revoke) defaults.fenceForPlaybackSelection({ kind: 'empty' })
    flow.stop()
    await cache.cleanup()
    expect(fs.existsSync(retired), 'normal cleanup must still remove a retired unprotected Live alias').to.equal(false)
    if (tampered) expect(fs.existsSync(untrustedFile), 'a disk-only descriptor must not retain its obsolete cache pin').to.equal(false)
    expect(fs.existsSync(file), 'normal cleanup must preserve the authorized warm default, and remove a released default').to.equal(!revoke)
    expect(resolved.calledOnce, 'matching disk default still needs the current authenticated resolved descriptor').to.equal(true)
    expect(pinned, 'the existing verified network-descriptor path must protect the authorized warm file').to.equal(true)
    if (revoke) return
    expect(stamp(file)).to.deep.equal(before)

    snapshots.stop(); guard.reset()
    await state.update({}) // Join the real persisted authority-watermark write before rebuilding the service graph.
    await endNativeParentScope()
    clearModules()
    cache = require('../../src/main/services/cache/cache-manager').getCacheManager()
    guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    guard.requireFreshPlaybackAuthority('owned-new-process')
    const restarted = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    await restarted.loadCached()
    expect(await cache.getVerified(cacheKey, sha256, bytes.length, 'image/png')).to.equal(file)
    expect(stamp(file)).to.deep.equal(before)
    expect(restarted.getCurrent().media_id, 'retained bytes and persisted watermark are not fresh playback authority').to.equal(null)
    expect(restarted.defaultPin).to.equal(undefined)
    expect(cache.publishedPins.size).to.equal(0)
    expect(guard.isPlaybackLocked()).to.equal(true)
    await cache.clear(true)
    expect(fs.existsSync(file), 'explicit forced purge must still delete the retained file').to.equal(false)
  })
})

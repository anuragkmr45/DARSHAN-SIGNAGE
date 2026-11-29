const { normalizeModulePath } = require('../helpers/module-paths.cjs')
const { expect } = require('chai')
const sinon = require('sinon')
const fs = require('fs')
const path = require('path')
const http = require('http')
const { createTempDir, cleanupTempDir, calculateHash } = require('../helpers/test-utils.ts')

describe('Ordinary complete authority integration', () => {
  let folder, sandbox, cache, snapshots, server, base, sockets, handler, saved
  const device = '11111111-1111-4111-8111-111111111111'
  const mediaB = '22222222-2222-4222-8222-222222222222'
  const mediaC = '33333333-3333-4333-8333-333333333333'
  const epoch = '44444444-4444-4444-8444-444444444444'
  const lease = () => { const now = Date.now(); return { issued_at: new Date(now).toISOString(), valid_until: new Date(now + 120000).toISOString() } }
  const control = overrides => ({ version: 1, complete: true, device_id: device, deployment_id: 'authority-test', generation: '1', epoch,
    revision: '1', ...lease(),
    selection: { kind: 'default', media_id: mediaB, version: 'default-B' }, next_selection: null, next_transition_at: null,
    reported_publication: null, receipt_token: 'a'.repeat(64), ...overrides })

  beforeEach(function () {
    this.timeout(20000)
    sandbox = sinon.createSandbox()
    folder = createTempDir('ordinary-authority-integration-')
    saved = Object.fromEntries(['DARSHAN_PLAYER_CONFIG_FILE', 'SIGNHEX_PLAYER_CONFIG_FILE', 'HEXMON_CONFIG_PATH'].map(key => [key, process.env[key]]))
    delete process.env.DARSHAN_PLAYER_CONFIG_FILE; delete process.env.SIGNHEX_PLAYER_CONFIG_FILE
    process.env.HEXMON_CONFIG_PATH = path.join(folder, 'config.json')
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify({ apiBase: 'http://127.0.0.1:1', wsUrl: 'ws://127.0.0.1:1', deviceId: device,
      mtls: { enabled: false, certPath: path.join(folder, 'certs', 'client.crt'), keyPath: path.join(folder, 'certs', 'client.key'), caPath: path.join(folder, 'certs', 'ca.crt') },
      environment: { deploymentId: 'authority-test' }, cache: { path: path.join(folder, 'cache'), maxBytes: 10485760, prefetchConcurrency: 2 } }))
    Object.keys(require.cache).forEach(key => { if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) delete require.cache[key] })
    cache = require('../../src/main/services/cache/cache-manager').getCacheManager()
    snapshots = require('../../src/main/services/snapshot-manager').getSnapshotManager()
    sockets = new Set()
  })
  afterEach(async () => {
    snapshots.clearIdentityBoundState()
    await cache.clear(true)
    require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard().reset()
    require('../../src/main/services/network/request-queue').getRequestQueue().stopPeriodicFlush()
    for (const socket of sockets) socket.destroy()
    if (server) await new Promise(resolve => server.close(resolve))
    server = undefined
    sandbox.restore()
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    cleanupTempDir(folder)
    // Following suites create their own configuration and certificate paths.
    Object.keys(require.cache).forEach(key => { if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) delete require.cache[key] })
  })

  for (const pathKind of ['snapshot', 'deferred emergency', 'default service', 'time-corrected snapshot']) {
    for (const repaired of [true, false]) {
      if (pathKind === 'time-corrected snapshot' && !repaired) continue
      it(`TD-37 ${pathKind} performs one fresh URL read after object403 and ${repaired ? 'installs verified bytes' : 'stops when the fresh URL also expires'}`, async () => {
        const body = Buffer.from('fresh-media')
        if (pathKind === 'time-corrected snapshot') {
          // A corrected site clock and fresh collector measurement do not make
          // a previously signed object URL valid again. Exercise real HTTP,
          // immutable byte verification and the normal bounded descriptor retry.
          const originalNow = Date.now.bind(Date)
          sandbox.stub(Date, 'now').callsFake(() => originalNow() + 600000)
          const os = require('os')
          const sampledUptime = os.uptime() * 1000
          const sampledUTC = new Date(Date.now()).toISOString()
          const timeModule = require('../../src/main/services/site-time-health')
          const policy = { schema_version: 1, revision: 'corrected-site', site_id: 'owned-site', expected_source: '10.0.0.2',
            health_file: path.join(folder, 'owned-time-health.json'), max_offset_ms: 500, max_error_bound_ms: 500, max_sample_age_ms: 90000 }
          const time = new timeModule.SiteTimeHealthService({ mode: () => 'production', configPath: () => path.join(folder, 'owned-site-time.json'),
            uptimeMs: () => os.uptime() * 1000, bootId: async () => 'owned-corrected-boot', wallNow: () => Date.now(),
            readProtectedJson: async filename => filename === policy.health_file ? { schema_version: 1, config_revision: policy.revision,
              expected_source: policy.expected_source, actual_source: policy.expected_source, offset_ms: 0, error_bound_ms: 1,
              sampled_at_utc: sampledUTC, host_boot_id: 'owned-corrected-boot', sampled_uptime_ms: sampledUptime,
              status: 'healthy', reason: 'SYNCHRONIZED', utc_accuracy: 'site-relative' } : policy })
          sandbox.stub(timeModule, 'getSiteTimeHealth').returns(time)
          await time.assertHealthy()
        }
        let reads = 0, downloads = 0
        const reported = { publish_id: mediaC, snapshot_id: epoch }
        snapshots.currentPlaylist = { mode: 'normal', publishId: mediaC, snapshotId: epoch, items: [{ id: 'old-A', type: 'message' }] }
        const frame = () => control({ selection: pathKind === 'deferred emergency' ? { kind: 'emergency', emergency_id: mediaB, version: 'E1' } :
          { kind: 'default', media_id: mediaB, version: 'default-B' }, reported_publication: { ...reported, authorized: false } })
        server = http.createServer((request, response) => {
          if (request.method !== 'GET') { request.resume(); response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"success":true}'); return }
          if (request.url.startsWith('/asset/')) {
            downloads++
            if (request.url === '/asset/1' || !repaired) {
              response.writeHead(403, { 'Content-Type': 'application/xml' })
              response.end(`<Error><Code>${pathKind === 'deferred emergency' ? 'RequestExpired' : 'RequestTimeTooSkewed'}</Code></Error>`)
              return
            }
            response.writeHead(200, { 'Content-Type': 'image/png' }); response.end(body); return
          }
          reads++
          const media = { id: mediaB, type: 'IMAGE', media_url: base + '/asset/' + reads, sha256: calculateHash(body), size: body.length }
          const payload = pathKind === 'default service'
            ? { source: 'SCREEN', media_id: mediaB, default_media_version: 'default-B', media }
            : { playback_control: { ...frame(), reported_publication: request.url.includes('reported_publish_id') ? frame().reported_publication : null },
              content_state: 'default', default_media_version: 'default-B',
              ...(pathKind === 'deferred emergency' ? { emergency: { ...media, active: true, version: 'E1' } } : { default_media: media }) }
          response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(payload))
        })
        server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        base = `http://127.0.0.1:${server.address().port}`
        require('../../src/common/config').getConfigManager().updateConfig({ apiBase: base })
        const httpModule = require('../../src/main/services/network/http-client')
        sandbox.stub(httpModule, 'getHttpClient').returns(new httpModule.HttpClient())
        const authFailure = sandbox.spy(require('../../src/main/services/lifecycle-events').getLifecycleEvents(), 'emitRuntimeAuthFailure')
        if (pathKind === 'default service') {
          snapshots.acceptPlaybackControl(frame(), { elapsedMs: 0, reported })
          const pairing = require('../../src/main/services/pairing-service').getPairingService()
          sandbox.stub(pairing, 'isPairedDevice').returns(true)
          const service = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
          service.fenceForPlaybackSelection(frame().selection)
          const result = await service.refreshNow('url-retry', 'default-B')
          expect(Boolean(result.media?.local_path)).to.equal(repaired)
          expect(service.didLastRefreshSucceed()).to.equal(repaired)
        } else {
          await snapshots.refreshSnapshot()
          for (let step = 0; step < 3 && snapshots.mediaCompletion; step++) await snapshots.mediaCompletion
          const selected = snapshots.getCurrentPlaylist()
          expect(selected.publishId).not.to.equal(mediaC)
          expect(Boolean(selected.items[0]?.localPath)).to.equal(repaired)
        }
        expect(reads).to.equal(2)
        expect(downloads).to.equal(2)
        expect(authFailure.called).to.equal(false)
      })
    }
  }

  it('counts time-health admission work before anchoring a heartbeat authority boundary', async () => {
    const clock = sandbox.useFakeTimers({ now: Date.parse('2026-11-29T00:00:00Z'), toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    const reported = { publish_id: mediaC, snapshot_id: epoch }
    snapshots.currentPlaylist = { mode: 'normal', publishId: mediaC, snapshotId: epoch, items: [{ id: 'A', type: 'message' }] }
    let release
    const held = new Promise(resolve => { release = resolve })
    sandbox.stub(require('../../src/main/services/site-time-health').getSiteTimeHealth(), 'assertHealthy').callsFake(() => held)
    sandbox.stub(require('../../src/main/services/realtime-service').getRealtimeService(), 'reconcileDesiredState').resolves()
    const frame = control({ selection: { kind: 'scheduled', ...reported }, reported_publication: { ...reported, authorized: true },
      next_transition_at: new Date(Date.now() + 500).toISOString() })
    const receiving = require('../../src/main/services/telemetry/heartbeat').getHeartbeatService().consumeAuthorityAndCommands({ playback_control: frame },
      { applied_publish_id: mediaC, applied_snapshot_id: epoch }, 0)
    try {
      clock.tick(400)
      release(); await receiving
      expect(snapshots.getCurrentPlaylist().items[0]?.id).to.equal('A')
      clock.tick(99)
      expect(snapshots.getCurrentPlaylist().items[0]?.id).to.equal('A')
      clock.tick(1)
      expect(snapshots.getCurrentPlaylist().items, 'admission IO must not move the server boundary later').to.deep.equal([])
    } finally { release(); await receiving; snapshots.clearIdentityBoundState(); require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard().reset(); clock.restore() }
  })

  it('journey D fences signed withdrawn A while time waits, preserves its lease budget and requires fresh positive authority for receipts', async () => {
    const crypto = require('crypto'), os = require('os')
    const ca = require('../helpers/test-utils').createTestCertificateAuthority()
    const certificates = require('../../src/main/services/cert-manager').getCertificateManager()
    await certificates.generateCSR({ deviceId: device, hostname: 'owned-journey-D' })
    fs.writeFileSync(certificates.getCertificatePaths().ca, ca.certPem)
    const store = require('../../src/main/services/device-state-store').getDeviceStateStore()
    await store.update({ deviceId: device, fingerprint: 'owned-journey-serial' })
    let healthy = true, revoked = false, replacement = false
    let sampled = os.uptime() * 1000, sampledUTC = new Date().toISOString()
    const timeModule = require('../../src/main/services/site-time-health')
    const policy = { schema_version: 1, revision: 'journey-D', site_id: 'owned-site', expected_source: '10.0.0.2',
      health_file: path.join(folder, 'time.json'), max_offset_ms: 500, max_error_bound_ms: 500, max_sample_age_ms: 90000 }
    const time = new timeModule.SiteTimeHealthService({ mode: () => 'production', configPath: () => path.join(folder, 'site.json'),
      uptimeMs: () => os.uptime() * 1000, bootId: async () => 'owned-D-boot', wallNow: Date.now,
      readProtectedJson: async filename => filename === policy.health_file ? { schema_version: 1, config_revision: policy.revision,
        expected_source: policy.expected_source, actual_source: healthy ? policy.expected_source : null, offset_ms: healthy ? 0 : null,
        error_bound_ms: healthy ? 1 : null, sampled_at_utc: sampledUTC, sampled_uptime_ms: sampled, host_boot_id: 'owned-D-boot',
        status: healthy ? 'healthy' : 'unavailable', reason: healthy ? 'SYNCHRONIZED' : 'SOURCE_UNAVAILABLE', utc_accuracy: 'site-relative' } : policy })
    sandbox.stub(timeModule, 'getSiteTimeHealth').returns(time)
    const pair = { publish_id: mediaB, snapshot_id: mediaC }
    const proof = { version: 1, device_id: device, deployment_id: 'authority-test', generation: '1', epoch, revision: '2',
      ...pair, revoked: true, signature_algorithm: 'RSA-SHA256' }
    const signature = crypto.sign('RSA-SHA256', Buffer.from('darshan/playback-revocation/v1\0' + JSON.stringify([
      1, device, 'authority-test', '1', epoch, '2', mediaB, mediaC, true])), ca.keyPem).toString('base64')
    server = http.createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json')
      if (request.url.includes('/revocations?')) {
        expect(request.headers['x-device-auth-version']).to.equal('v1')
        expect(request.headers['x-device-signature']).to.be.a('string')
        response.end(JSON.stringify({ success: true, playback_revocation: revoked ? { ...proof, signature } : null })); return
      }
      if (request.method !== 'GET') { request.resume(); response.end('{"success":true}'); return }
      const frame = control({ revision: replacement ? '3' : '1', selection: replacement ? { kind: 'empty' } : { kind: 'scheduled', ...pair },
        reported_publication: request.url.includes('reported_publish_id') ? { ...pair, authorized: true } : null })
      response.end(JSON.stringify(replacement ? { playback_control: frame, content_state: 'empty', snapshot: null } : {
        playback_control: frame, content_state: 'scheduled', publish: pair,
        snapshot: { id: mediaC, publish_id: mediaB, items: [{ id: 'A', kind: 'MESSAGE', message: 'A', display_ms: 10000 }] },
      }))
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    require('../../src/common/config').getConfigManager().updateConfig({ apiBase: base })
    const httpModule = require('../../src/main/services/network/http-client')
    sandbox.stub(httpModule, 'getHttpClient').returns(new httpModule.HttpClient())
    const flow = require('../../src/main/services/player-flow').getPlayerFlow()
    const owner = require('../../src/main/services/playback/content-owner').getContentOwner()
    const engine = require('../../src/main/services/playback/playback-engine').getPlaybackEngine()
    const disposal = require('../../src/main/services/playback/renderer-authority-observation')
    const send = sandbox.spy((channel, value) => { if (channel === 'playback-owner:dispose') queueMicrotask(() => owner.acknowledge(501, value)) })
    const window = { isDestroyed: () => false, webContents: { id: 501, isDestroyed: () => false, send, setAudioMuted: sandbox.spy() } }
    owner.attach(window); engine.initialize(window)
    flow.mainWindow = window; flow.bindSnapshotListener(); flow.bindSecurePlaybackGuard()
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    await flow.transitionState('PAIRED_RUNTIME')
    const acknowledge = sandbox.spy((frame, contentEpoch) => snapshots.acknowledgeOrdinaryDisposal(frame, contentEpoch))
    const heartbeat = sandbox.spy(async () => {})
    snapshots.on('authority-fenced', disposal.createOrdinaryDisposalHandler({ getWindow: () => window, owner,
      hasCurrentRendererEvidence: () => false, acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat,
      recoverWindow: () => { throw new Error('Unexpected healthy renderer recovery') }, onError: error => { throw error } }))
    let release, entered
    const held = new Promise(resolve => { release = resolve }), preparing = new Promise(resolve => { entered = resolve })
    let late, restarted
    try {
      await snapshots.refreshSnapshot()
      expect(snapshots.getCurrentPlaylist().items[0].id).to.equal('A')
      const originalPrepare = snapshots.cacheSnapshotMedia.bind(snapshots)
      sandbox.stub(snapshots, 'cacheSnapshotMedia').callsFake(async snapshot => {
        if (snapshot.snapshotId === mediaC) { entered(); await held }
        return await originalPrepare(snapshot)
      })
      late = snapshots.refreshSnapshot()
      await preparing
      const guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
      const deadline = guard.authorityDeadline
      healthy = false; await time.refresh(); await flow.recheckSiteTime()
      expect(snapshots.getCurrentPlaylist().items[0].id, 'source loss alone preserves current permit').to.equal('A')
      revoked = true; await flow.recheckSiteTime()
      await Promise.resolve(); await Promise.resolve()
      expect(snapshots.getCurrentPlaylist().items).to.deep.equal([])
      expect(send.calledWith('playback-owner:dispose')).to.equal(true)
      expect(guard.authorityDeadline, 'negative authority cannot extend or reset the existing lease').to.equal(deadline)
      expect(snapshots.getPlaybackReceipt()).to.equal(undefined)
      expect(acknowledge.called, 'negative disposal is not a positive-control receipt').to.equal(false)
      expect(heartbeat.called).to.equal(false)
      healthy = true; sampled = os.uptime() * 1000; sampledUTC = new Date().toISOString(); await time.refresh()
      expect(guard.authorityDeadline, 'healthy time alone is not fresh playback authority').to.equal(deadline)
      replacement = true; await snapshots.refreshSnapshot()
      release(); await late
      expect(snapshots.getCurrentPlaylist().items).to.deep.equal([])
      expect(snapshots.getPlaybackControl().revision).to.equal('3')
      const frame = snapshots.getPlaybackControl(), contentEpoch = owner.getEpoch()
      const pending = { requestId: 'owned-observation', contentEpoch, senderId: 501, control: frame, key: 'owned' }
      await disposal.createAuthorityObservationHandler({ getWindow: () => window, getPending: () => pending, owner,
        loadSnapshot: async () => snapshots, loadDefault: async () => ({ getCurrent: () => ({ media_id: null, version: null }) }),
        matchesItem: () => true, sendHeartbeat: heartbeat, onError: error => { throw error } })({ sender: window.webContents },
        { requestId: pending.requestId, contentEpoch, selection: { kind: 'empty' }, ready: true })
      expect(snapshots.getPlaybackReceipt().phase).to.equal('RENDERER_APPLIED')
      expect(snapshots.getPlaybackReceipt().control.revision).to.equal('3')
      await store.update({}) // Join negative/positive persistence before simulating restart.
      restarted = new (require('../../src/main/services/snapshot-manager').SnapshotManager)(cache)
      expect(() => restarted.acceptPlaybackControl(control({ revision: '1', selection: { kind: 'scheduled', ...pair } }), { elapsedMs: 0 })).to.throw()
      expect(() => restarted.acceptPlaybackControl(control({ revision: '4', selection: { kind: 'scheduled', ...pair } }), { elapsedMs: 0 })).to.throw('revoked')
    } finally { release(); await late; restarted?.stop(); flow.stop(); engine.stop() }
  })

  for (const leaseExpired of [false, true]) it(`automatically restores the signed default after time returns following negative-only Take Down (${leaseExpired ? 'expired' : 'valid'} lease)`, async () => {
    const clock = leaseExpired ? sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date', 'performance'] }) : undefined
    const crypto = require('crypto')
    const ca = require('../helpers/test-utils').createTestCertificateAuthority()
    const cert = require('../../src/main/services/cert-manager').getCertificateManager()
    await cert.generateCSR({ deviceId: device, hostname: 'owned-default-return' })
    fs.writeFileSync(cert.getCertificatePaths().ca, ca.certPem)
    await require('../../src/main/services/device-state-store').getDeviceStateStore().update({ deviceId: device, fingerprint: 'owned-serial' })
    const pairing = require('../../src/main/services/pairing-service').getPairingService()
    sandbox.stub(pairing, 'isPairedDevice').returns(true)
    sandbox.stub(pairing, 'fetchBackendPairingStatus').resolves({ status: 'VALID', deviceId: device, screenVisible: true, serverTime: new Date().toISOString() })
    sandbox.stub(pairing, 'fetchScreenshotPolicy').resolves(null)
    let healthy = true, withdrawn = false, defaultReads = 0
    sandbox.stub(require('../../src/main/services/site-time-health').getSiteTimeHealth(), 'refresh').callsFake(async () => ({
      required: true, status: healthy ? 'healthy' : 'waiting', reason: healthy ? 'SYNCHRONIZED' : 'SOURCE_UNAVAILABLE', utc_accuracy: 'unknown',
    }))
    const pair = { publish_id: mediaC, snapshot_id: epoch }, bytes = Buffer.from('owned-verified-default'), hash = calculateHash(bytes)
    const proof = { version: 1, device_id: device, deployment_id: 'authority-test', generation: '1', epoch, revision: '2', ...pair, revoked: true, signature_algorithm: 'RSA-SHA256' }
    const signature = crypto.sign('RSA-SHA256', Buffer.from('darshan/playback-revocation/v1\0' + JSON.stringify([1, device, 'authority-test', '1', epoch, '2', mediaC, epoch, true])), ca.keyPem).toString('base64')
    server = http.createServer((request, response) => {
      if (request.url === '/asset/default') { response.end(bytes); return }
      response.setHeader('Content-Type', 'application/json')
      const media = { id: mediaB, media_id: mediaB, type: 'IMAGE', media_url: base + '/asset/default', sha256: hash, size: bytes.length }
      if (request.url.includes('/default-media')) { defaultReads++; response.end(JSON.stringify({ source: 'GLOBAL', media_id: mediaB, media, version: 'default-B' })); return }
      if (request.url.includes('/revocations?')) { response.end(JSON.stringify({ playback_revocation: { ...proof, signature } })); return }
      const frame = control({ revision: withdrawn ? '3' : '1', selection: withdrawn ? { kind: 'default', media_id: mediaB, version: 'default-B' } : { kind: 'scheduled', ...pair } })
      response.end(JSON.stringify({ device_id: device, playback_control: frame, default_media_version: 'default-B',
        content_state: withdrawn ? 'default' : 'scheduled', default_media: media,
        snapshot: withdrawn ? null : { id: epoch, publish_id: mediaC, items: [{ id: 'A', kind: 'MESSAGE', message: 'A', display_ms: 10000 }] } }))
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}`
    require('../../src/common/config').getConfigManager().updateConfig({ apiBase: base })
    const httpModule = require('../../src/main/services/network/http-client'); sandbox.stub(httpModule, 'getHttpClient').returns(new httpModule.HttpClient())
    const defaults = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    const flow = require('../../src/main/services/player-flow').getPlayerFlow()
    flow.bindSnapshotListener(); flow.bindDefaultMediaListener(); flow.runtimeLoopsStarted = true
    sandbox.stub(require('../../src/main/services/telemetry/heartbeat').getHeartbeatService(), 'sendImmediate').resolves()
    sandbox.stub(require('../../src/main/services/playback/playback-engine').getPlaybackEngine(), 'start').resolves()
    try {
      await defaults.refreshNow('owned-initial-default', 'default-B')
      expect(defaults.getCurrent().media_id).to.equal(mediaB)
      await flow.transitionState('PAIRED_RUNTIME'); await snapshots.refreshSnapshot()
      healthy = false; await flow.recheckSiteTime()
      expect(defaults.getCurrent().media_id).to.equal(null)
      expect(snapshots.getCurrentPlaylist().items).to.deep.equal([])
      const guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
      if (clock) { clock.tick(120001); expect(guard.isPlaybackLocked(), 'the original monotonic lease must actually expire').to.equal(true) }
      const readsBeforeReturn = defaultReads
      withdrawn = true; healthy = true
      await flow.recheckSiteTime() // Only normal automatic lifecycle recovery; no manual media/snapshot refresh.
      expect(snapshots.getPlaybackControl().selection.kind).to.equal('default')
      expect(guard.isPlaybackLocked(), 'validated current bootstrap must recover the expired guard').to.equal(false)
      expect(defaultReads).to.be.greaterThan(readsBeforeReturn)
      expect(defaults.getCurrent().media_id).to.equal(mediaB)
      expect(defaults.getCurrent().version).to.equal('default-B')
      expect(fs.readFileSync(defaults.getCurrent().media.local_path)).to.deep.equal(bytes)
      expect(flow.getPresentationSnapshot().status).to.include({ state: 'PAIRED_RUNTIME', mode: 'default' })
    } finally { flow.stop(); clock?.restore() }
  })

  for (const scenario of ['independent emergency', 'newer B']) it(`journey D negative A cannot clear ${scenario}`, async () => {
    const crypto = require('crypto')
    const ca = require('../helpers/test-utils').createTestCertificateAuthority()
    const certificates = require('../../src/main/services/cert-manager').getCertificateManager()
    fs.writeFileSync(certificates.getCertificatePaths().ca, ca.certPem)
    const pair = { publish_id: mediaB, snapshot_id: mediaC }
    const proof = { version: 1, device_id: device, deployment_id: 'authority-test', generation: '1', epoch, revision: '2',
      ...pair, revoked: true, signature_algorithm: 'RSA-SHA256' }
    const signature = crypto.sign('RSA-SHA256', Buffer.from('darshan/playback-revocation/v1\0' + JSON.stringify([
      1, device, 'authority-test', '1', epoch, '2', mediaB, mediaC, true])), ca.keyPem).toString('base64')
    const guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    if (scenario === 'independent emergency') {
      snapshots.currentPlaylist = { mode: 'emergency', publishId: mediaB, snapshotId: mediaC,
        items: [{ id: epoch, type: 'message', meta: { emergency_version: 'E1', expires_at: new Date(Date.now() + 60000).toISOString() } }] }
      snapshots.acceptPlaybackControl(control({ selection: { kind: 'emergency', emergency_id: epoch, version: 'E1' },
        reported_publication: { ...pair, authorized: false } }), { elapsedMs: 0, reported: pair })
      const deadline = guard.authorityDeadline, release = sandbox.spy(snapshots, 'releaseOrdinaryPin'), fenced = sandbox.spy()
      snapshots.on('authority-fenced', fenced)
      expect(snapshots.acceptPlaybackRevocation({ ...proof, signature })).to.equal(true)
      expect(snapshots.getCurrentPlaylist().items[0].id).to.equal(epoch)
      expect(snapshots.getCurrentPlaylist().mode).to.equal('emergency')
      expect(release.called).to.equal(false)
      expect(fenced.called).to.equal(false)
      expect(guard.authorityDeadline).to.equal(deadline)
    } else {
      snapshots.currentPlaylist = { mode: 'normal', publishId: mediaB, snapshotId: mediaC, items: [{ id: 'A', type: 'message' }] }
      snapshots.acceptPlaybackControl(control({ selection: { kind: 'scheduled', ...pair }, reported_publication: { ...pair, authorized: true } }), { elapsedMs: 0, reported: pair })
      let release, enter
      const held = new Promise(resolve => { release = resolve }), entered = new Promise(resolve => { enter = resolve })
      sandbox.stub(require('../../src/main/services/network/http-client').getHttpClient(), 'get').callsFake(async () => { enter(); await held; return { playback_revocation: { ...proof, signature } } })
      const reading = snapshots.refreshRevocations()
      try {
        await entered
        const next = { publish_id: epoch, snapshot_id: mediaB }
        snapshots.acceptPlaybackControl(control({ revision: '3', selection: { kind: 'scheduled', ...next },
          reported_publication: { ...pair, authorized: false } }), { elapsedMs: 0, reported: pair })
        snapshots.currentPlaylist = { mode: 'normal', publishId: epoch, snapshotId: mediaB, items: [{ id: 'B', type: 'message' }] }
        release()
        expect(await reading).to.equal(false)
        expect(snapshots.getCurrentPlaylist().items[0].id).to.equal('B')
        expect(snapshots.getPlaybackControl().revision).to.equal('3')
      } finally { release(); await reading }
    }
  })

  it('TD-25 continues complete removal processing when the authority watermark write is rejected', async () => {
    const reported = { publish_id: mediaB, snapshot_id: mediaC }
    snapshots.currentPlaylist = { mode: 'normal', publishId: mediaB, snapshotId: mediaC, items: [{ id: 'A', type: 'message' }] }
    const store = require('../../src/main/services/device-state-store').getDeviceStateStore()
    sandbox.stub(store, 'update').rejects(Object.assign(new Error('EACCES watermark'), { code: 'EACCES' }))
    sandbox.stub(require('../../src/main/services/network/http-client').getHttpClient(), 'getResponse').resolves({ status: 200,
      data: { playback_control: control({ selection: { kind: 'empty' }, reported_publication: { ...reported, authorized: false } }), content_state: 'empty', snapshot: null } })
    const result = await snapshots.refreshSnapshotWithOutcome()
    await Promise.resolve()
    expect(result.authorityAccepted).to.equal(true)
    expect(result.mediaReady).to.equal(true)
    expect(result.playlist.items).to.deep.equal([])
    expect(snapshots.getPlaybackControl().revision).to.equal('1')
    expect(store.update.called).to.equal(true)
  })

  it('TD-23 first-adoption watermark write failure with a durable v1 snapshot requires fresh authority before offline restart evaluation', async () => {
    const publication = { publish_id: mediaB, snapshot_id: mediaC }
    const store = require('../../src/main/services/device-state-store').getDeviceStateStore()
    await store.update({ deviceId: device, fingerprint: 'fixture-only', lastPairingValidationStatus: 'VALID',
      lastPairingValidatedAt: new Date().toISOString(), lastValidatedDeviceId: device })
    sandbox.stub(store, 'persist').rejects(Object.assign(new Error('EACCES authority marker'), { code: 'EACCES' }))
    sandbox.stub(require('../../src/main/services/telemetry/heartbeat').getHeartbeatService(), 'sendImmediate').resolves()
    sandbox.stub(require('../../src/main/services/network/http-client').getHttpClient(), 'getResponse').resolves({ status: 200,
      data: { playback_control: control({ selection: { kind: 'scheduled', ...publication } }), publish: publication, content_state: 'scheduled',
        snapshot: { id: mediaC, schedule: { items: [{ id: 'B', type: 'message', message: 'Authorized B' }] } } } })
    const accepted = await snapshots.refreshSnapshotWithOutcome()
    expect(accepted.authorityAccepted).to.equal(true)
    expect(accepted.persisted).to.equal(true)
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'device-state.json'), 'utf8')).playbackAuthority).to.equal(undefined)
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'cache', 'last-snapshot.json'), 'utf8')).playback_control.version).to.equal(1)
    snapshots.stop()
    require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard().reset()
    require('../../src/main/services/network/request-queue').getRequestQueue().stopPeriodicFlush()
    sandbox.restore()
    Object.keys(require.cache).forEach(key => { if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) delete require.cache[key] })
    const snapshotModule = require('../../src/main/services/snapshot-manager')
    const evaluate = sandbox.spy(snapshotModule.SnapshotManager.prototype, 'buildPlaylist')
    snapshots = snapshotModule.getSnapshotManager()
    cache = require('../../src/main/services/cache/cache-manager').getCacheManager()
    const guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    expect(guard.isPlaybackLocked(), 'synchronous guard before any cached playlist evaluation').to.equal(true)
    expect(evaluate.called).to.equal(false)
    const pairing = require('../../src/main/services/pairing-service').getPairingService()
    sandbox.stub(pairing, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairing, 'hasTrustworthyDeviceId').returns(true)
    const { DeviceApiError } = require('../../src/common/types')
    sandbox.stub(require('../../src/main/services/network/http-client').getHttpClient(), 'get').rejects(new DeviceApiError({ code: 'NETWORK_ERROR', message: 'offline fixture', transient: true }))
    const flow = require('../../src/main/services/player-flow').getPlayerFlow()
    sandbox.stub(flow, 'onSecurePlaybackPurgeRequested')
    try {
      await flow.start()
      expect(guard.isPlaybackLocked(), 'pairing grace never renews orphan cached v1 authority').to.equal(true)
      expect(snapshots.hasAcceptedPlaybackControl()).to.equal(true)
      expect(snapshots.getCurrentPlaylist()?.publishId).not.to.equal(publication.publish_id)
      expect(evaluate.called).to.equal(false)
      snapshots.clearIdentityBoundState()
      expect(snapshots.hasAcceptedPlaybackControl()).to.equal(false)
    } finally { await flow.stop() }
  })

  for (const legacyControl of ['absent', 'null']) it(`TD-23 genuine legacy cache with ${legacyControl} control retains offline pairing grace`, async () => {
    const store = require('../../src/main/services/device-state-store').getDeviceStateStore()
    await store.update({ deviceId: device, fingerprint: 'fixture-only', lastPairingValidationStatus: 'VALID',
      lastPairingValidatedAt: new Date().toISOString(), lastValidatedDeviceId: device })
    fs.writeFileSync(path.join(folder, 'cache', 'last-snapshot.json'), JSON.stringify({
      ...(legacyControl === 'null' ? { playback_control: null } : {}), content_state: 'scheduled', publish: { publish_id: mediaB, snapshot_id: mediaC },
      snapshot: { id: mediaC, schedule: { items: [{ id: 'legacy', type: 'message', message: 'Legacy cached media' }] } },
    }))
    snapshots.stop()
    require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard().reset()
    require('../../src/main/services/network/request-queue').getRequestQueue().stopPeriodicFlush()
    Object.keys(require.cache).forEach(key => { if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) delete require.cache[key] })
    sandbox.stub(require('../../src/main/services/telemetry/heartbeat').getHeartbeatService(), 'sendImmediate').resolves()
    snapshots = require('../../src/main/services/snapshot-manager').getSnapshotManager()
    cache = require('../../src/main/services/cache/cache-manager').getCacheManager()
    await new Promise(resolve => setImmediate(resolve))
    const guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    expect(guard.isPlaybackLocked()).to.equal(false)
    expect(snapshots.hasAcceptedPlaybackControl()).to.equal(false)
    expect(snapshots.getCurrentPlaylist()?.publishId).to.equal(mediaB)
    const pairing = require('../../src/main/services/pairing-service').getPairingService()
    sandbox.stub(pairing, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    sandbox.stub(pairing, 'hasTrustworthyDeviceId').returns(true)
    const { DeviceApiError } = require('../../src/common/types')
    sandbox.stub(require('../../src/main/services/network/http-client').getHttpClient(), 'get').rejects(new DeviceApiError({ code: 'NETWORK_ERROR', message: 'offline fixture', transient: true }))
    const flow = require('../../src/main/services/player-flow').getPlayerFlow()
    try {
      await flow.start()
      expect(flow.getState()).to.equal('OFFLINE_USING_LAST_VALID_PAIRING')
      expect(guard.isPlaybackLocked()).to.equal(false)
      expect(snapshots.getCurrentPlaylist()?.publishId).to.equal(mediaB)
    } finally { await flow.stop() }
  })

  it('TD-37 a newer empty authority supersedes a default URL repair before its delayed metadata arrives', async () => {
    const body = Buffer.from('superseded-B'), media = () => ({ id: mediaB, type: 'IMAGE', media_url: base + '/asset', sha256: calculateHash(body), size: body.length })
    let reads = 0, downloads = 0, delayed, entered
    const repairEntered = new Promise(resolve => { entered = resolve })
    server = http.createServer((request, response) => {
      if (request.method !== 'GET') { request.resume(); response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"success":true}'); return }
      if (request.url === '/asset') { downloads++; response.writeHead(downloads === 1 ? 403 : 200); response.end(downloads === 1 ? 'expired' : body); return }
      reads++
      if (reads === 2) { delayed = response; entered(); return }
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ source: 'SCREEN', media_id: mediaB, default_media_version: 'default-B', media: media() }))
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    require('../../src/common/config').getConfigManager().updateConfig({ apiBase: base })
    const httpModule = require('../../src/main/services/network/http-client')
    sandbox.stub(httpModule, 'getHttpClient').returns(new httpModule.HttpClient())
    sandbox.stub(require('../../src/main/services/pairing-service').getPairingService(), 'isPairedDevice').returns(true)
    const service = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    snapshots.acceptPlaybackControl(control({}), { elapsedMs: 0 })
    const refreshing = service.refreshNow('url-retry', 'default-B')
    await repairEntered
    snapshots.acceptPlaybackControl(control({ revision: '2', selection: { kind: 'empty' } }), { elapsedMs: 0 })
    delayed.writeHead(200, { 'Content-Type': 'application/json' }); delayed.end(JSON.stringify({ source: 'SCREEN', media_id: mediaB, default_media_version: 'default-B', media: media() }))
    const result = await refreshing
    expect(result.media_id).to.equal(null)
    expect(service.getCurrent().media_id).to.equal(null)
    expect(downloads).to.equal(1)
    expect(reads).to.equal(2)
  })

  it('TD-24 successful HTTP heartbeats with missing invalid and expired control cannot extend the last valid authority deadline', async () => {
    const clock = sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date', 'performance'] })
    let reply = {}, posts = 0
    server = http.createServer((request, response) => {
      request.resume()
      if (request.method === 'POST') { posts++; response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ success: true, ...reply })) }
      else { response.writeHead(500); response.end() }
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    require('../../src/common/config').getConfigManager().updateConfig({ apiBase: base })
    const httpModule = require('../../src/main/services/network/http-client')
    sandbox.stub(httpModule, 'getHttpClient').returns(new httpModule.HttpClient())
    sandbox.stub(require('../../src/main/services/pairing-service').getPairingService(), 'isPairedDevice').returns(true)
    sandbox.stub(require('../../src/main/services/telemetry/system-stats').getSystemStatsCollector(), 'collect').resolves({ memoryTotal: 1, memoryUsage: 0, diskTotal: 1, diskUsage: 0 })
    // All authority repair reads remain unavailable while heartbeats stay HTTP200.
    sandbox.stub(require('../../src/main/services/realtime-service').getRealtimeService(), 'reconcileDesiredState').resolves(null)
    const accepted = control({ selection: { kind: 'empty' } })
    snapshots.acceptPlaybackControl(accepted, { elapsedMs: 0 })
    const guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    const heartbeat = require('../../src/main/services/telemetry/heartbeat').getHeartbeatService()
    for (const invalid of [undefined, { ...accepted, complete: false }, { ...accepted, valid_until: accepted.issued_at }]) {
      clock.tick(30000)
      reply = invalid === undefined ? {} : { playback_control: invalid }
      await heartbeat.sendImmediate()
      expect(guard.isPlaybackLocked()).to.equal(false)
    }
    clock.tick(24999)
    await heartbeat.sendImmediate()
    expect(guard.isPlaybackLocked()).to.equal(false)
    clock.tick(2)
    expect(guard.isPlaybackLocked()).to.equal(true)
    await heartbeat.sendImmediate()
    expect(guard.isPlaybackLocked()).to.equal(true)
    expect(posts).to.equal(5)
  })

  it('TD-35 a delayed heartbeat rejection for A cannot clear already-installed newer B', async () => {
    const publicationA = { publish_id: mediaB, snapshot_id: mediaC }
    const publicationB = { publish_id: mediaC, snapshot_id: epoch }
    snapshots.acceptPlaybackControl(control({ revision: '3', selection: { kind: 'scheduled', ...publicationB } }), { elapsedMs: 0 })
    const playlistB = { mode: 'normal', publishId: mediaC, snapshotId: epoch, items: [{ id: 'B', type: 'message' }] }
    snapshots.currentPlaylist = playlistB
    const reconcile = sandbox.stub(require('../../src/main/services/realtime-service').getRealtimeService(), 'reconcileDesiredState').resolves(null)
    await require('../../src/main/services/telemetry/heartbeat').getHeartbeatService().consumeAuthorityAndCommands({
      playback_control: control({ revision: '2', selection: { kind: 'empty' }, reported_publication: { ...publicationA, authorized: false } }),
    }, { applied_publish_id: publicationA.publish_id, applied_snapshot_id: publicationA.snapshot_id }, 0)
    expect(snapshots.getCurrentPlaylist()).to.equal(playlistB)
    expect(snapshots.getPlaybackControl().revision).to.equal('3')
    expect(reconcile.calledOnceWith('heartbeat-invalid-authority')).to.equal(true)
  })

  it('TD-28 discovers fresh B across an authority gap while its cold transfer never extends A', async () => {
    const a = { publish_id: mediaB, snapshot_id: mediaC }, b = { publish_id: mediaC, snapshot_id: epoch }
    const body = Buffer.from('cold-B-bytes')
    let reads = 0, endsA, startsB, assetResponse, requested
    const coldEntered = new Promise(resolve => { requested = resolve })
    server = http.createServer((request, response) => {
      if (request.method !== 'GET') { request.resume(); response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"success":true}'); return }
      if (request.url === '/asset/B') { assetResponse = response; response.writeHead(200, { 'Content-Type': 'image/png' }); response.write(body.subarray(0, 1)); requested(); return }
      reads++
      if (!endsA) { endsA = new Date(Date.now() + 300).toISOString(); startsB = new Date(Date.now() + 700).toISOString() }
      const selection = reads === 1 ? { kind: 'scheduled', ...a } : reads === 2 ? { kind: 'empty' } : { kind: 'scheduled', ...b }
      const query = new URL(request.url, base).searchParams
      const reported = query.has('reported_publish_id') ? { publish_id: query.get('reported_publish_id'), snapshot_id: query.get('reported_snapshot_id'), authorized: reads === 1 } : null
      const frame = control({ revision: String(reads), selection, reported_publication: reported, next_transition_at: reads === 1 ? endsA : reads === 2 ? startsB : null,
        next_selection: reads < 3 ? { selection: { kind: 'scheduled', ...b }, starts_at: startsB, ends_at: new Date(Date.now() + 60000).toISOString() } : null })
      const selected = reads === 1 ? a : b
      const payload = reads === 2 ? { playback_control: frame, content_state: 'empty', snapshot: null } : {
        playback_control: frame, content_state: 'scheduled', publish: selected,
        snapshot: { id: selected.snapshot_id, schedule: { items: reads === 1 ? [{ id: 'A', type: 'message', message: 'A' }] :
          [{ id: 'B', media_id: mediaB, type: 'IMAGE', media_url: base + '/asset/B', sha256: calculateHash(body), size: body.length }] } } }
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(payload))
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    require('../../src/common/config').getConfigManager().updateConfig({ apiBase: base })
    const httpModule = require('../../src/main/services/network/http-client')
    sandbox.stub(httpModule, 'getHttpClient').returns(new httpModule.HttpClient())
    sandbox.stub(require('../../src/main/services/telemetry/heartbeat').getHeartbeatService(), 'sendImmediate').resolves()
    const gap = new Promise(resolve => snapshots.on('authority-accepted', frame => { if (frame.selection.kind === 'empty') resolve(undefined) }))
    const readyB = new Promise(resolve => snapshots.on('playlist-updated', playlist => { if (playlist.publishId === b.publish_id && playlist.items[0]?.localPath) resolve(playlist) }))
    expect((await snapshots.refreshSnapshot()).publishId).to.equal(a.publish_id)
    await gap
    expect(snapshots.getCurrentPlaylist().publishId).to.equal(undefined)
    await coldEntered
    expect(snapshots.getPlaybackControl().selection).to.deep.equal({ kind: 'scheduled', ...b })
    expect(snapshots.getCurrentPlaylist().publishId).not.to.equal(a.publish_id)
    expect(snapshots.getPlaybackReceipt().phase).to.equal('CONTROL_ACCEPTED')
    assetResponse.end(body.subarray(1))
    const playlist = await readyB
    expect(fs.readFileSync(playlist.items[0].localPath)).to.deep.equal(body)
    expect(reads).to.equal(3)
  })

  it('TD-21 publishes current verified B while future C is blocked, then cancels C on control-only withdrawal and failed snapshot refresh', async () => {
    const current = Buffer.from('current!'), future = Buffer.from('future!!')
    handler = (_request, response) => { response.writeHead(200, { 'Content-Type': 'image/png' }); response.end(current) }
    server = http.createServer((request, response) => handler(request, response))
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    const { buildRevisionedCacheKey } = require('../../src/main/services/cache/cache-manager')
    const keyB = buildRevisionedCacheKey(mediaB, calculateHash(current)), keyC = buildRevisionedCacheKey(mediaC, calculateHash(future))
    await cache.add(keyB, base + '/B', calculateHash(current), { expectedSize: current.length })
    let entered, responseC
    const requested = new Promise(resolve => { entered = resolve })
    handler = (_request, response) => {
      responseC = response; response.writeHead(200, { 'Content-Type': 'image/png' }); response.write(future.subarray(0, 1)); entered()
    }
    const starts = new Date(Date.now() + 30000).toISOString(), ends = new Date(Date.now() + 60000).toISOString()
    const frame = control({ next_selection: { selection: { kind: 'scheduled', publish_id: mediaC, snapshot_id: epoch }, starts_at: starts, ends_at: ends }, next_transition_at: starts })
    const payload = { playback_control: frame, content_state: 'default', default_media_version: 'default-B', publish: { publish_id: mediaC, snapshot_id: epoch }, default_media: { id: mediaB, type: 'image', media_url: base + '/B', sha256: calculateHash(current), size: current.length },
      snapshot: { id: epoch, schedule: { items: [{ id: 'future-window', start_at: starts, end_at: ends,
        presentation: { items: [{ id: 'future-item', media_id: mediaC, duration_seconds: 10, media: { id: mediaC, type: 'IMAGE', sha256: calculateHash(future), size: future.length } }] } }] } },
      media_urls: { [mediaC]: base + '/C' } }
    const client = require('../../src/main/services/network/http-client').getHttpClient()
    const fetch = sandbox.stub(client, 'getResponse').resolves({ status: 200, data: payload })
    const refreshed = snapshots.refreshSnapshotWithOutcome()
    await requested
    const outcome = await refreshed
    expect(outcome.mediaReady).to.equal(true)
    expect(outcome.playlist.mode).to.equal('default')
    expect(outcome.playlist.items[0].mediaId).to.equal(mediaB)
    expect(fs.readFileSync(outcome.playlist.items[0].localPath)).to.deep.equal(current)
    snapshots.acceptPlaybackControl(control({ revision: '2' }), { elapsedMs: 0 })
    fetch.rejects(new Error('Snapshot backend unavailable'))
    await snapshots.refreshSnapshot()
    responseC.end(future.subarray(1))
    expect(await cache.getVerified(keyC, calculateHash(future), future.length)).to.equal(undefined)
    expect(snapshots.getCurrentPlaylist().items[0].mediaId).to.equal(mediaB)
    expect(snapshots.evaluationTimer).to.equal(undefined)
    expect(snapshots.authorityBoundaryTimer).to.equal(undefined)
    const currentFrame = snapshots.getPlaybackControl()
    const currentEpoch = require('../../src/main/services/playback/content-owner').getContentOwner().getEpoch()
    expect(snapshots.acknowledgeRendererSelection(currentFrame, currentEpoch, currentFrame.selection, true)).to.equal(true)
    const heartbeat = require('../../src/main/services/telemetry/heartbeat').getHeartbeatService()
    const send = sandbox.stub(heartbeat, 'sendImmediate').resolves()
    const receiptPayload = { playback_receipt: snapshots.getPlaybackReceipt() }
    await heartbeat.consumeAuthorityAndCommands({ playback_control: currentFrame, playback_receipt_ack: { accepted: false } }, receiptPayload, 0)
    expect(snapshots.getPlaybackReceipt().phase).to.equal('RENDERER_APPLIED')
    expect(send.called).to.equal(false)
    await heartbeat.consumeAuthorityAndCommands({ playback_control: currentFrame, playback_receipt_ack: { accepted: true } }, receiptPayload, 0)
    expect(snapshots.getPlaybackReceipt().phase).to.equal('REPLACEMENT_READY')
    expect(send.calledOnce).to.equal(true)
  })

  it('TD-21 evicts cached far-future bytes to admit the currently required immutable replacement', async () => {
    const current = Buffer.from('current!'), future = Buffer.from('future!!')
    const requested = []
    server = http.createServer((request, response) => { requested.push(request.url); response.writeHead(200, { 'Content-Type': 'image/png' }); response.end(request.url === '/C' ? future : current) })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    const { buildRevisionedCacheKey } = require('../../src/main/services/cache/cache-manager')
    const keyB = buildRevisionedCacheKey(mediaB, calculateHash(current)), keyC = buildRevisionedCacheKey(mediaC, calculateHash(future))
    await cache.add(keyC, base + '/C', calculateHash(future), { expectedSize: future.length })
    cache.maxBytes = current.length
    const starts = new Date(Date.now() + 30000).toISOString(), ends = new Date(Date.now() + 60000).toISOString()
    const frame = control({ next_selection: { selection: { kind: 'scheduled', publish_id: mediaC, snapshot_id: epoch }, starts_at: starts, ends_at: ends }, next_transition_at: starts })
    const payload = { playback_control: frame, content_state: 'default', default_media_version: 'default-B', publish: { publish_id: mediaC, snapshot_id: epoch },
      default_media: { id: mediaB, type: 'image', media_url: base + '/B', sha256: calculateHash(current), size: current.length },
      snapshot: { id: epoch, schedule: { items: [{ id: 'future-window', start_at: starts, end_at: ends,
        presentation: { items: [{ id: 'future-item', media_id: mediaC, media: { type: 'IMAGE', sha256: calculateHash(future), size: future.length } }] } }] } },
      media_urls: { [mediaC]: base + '/C' } }
    sandbox.stub(require('../../src/main/services/network/http-client').getHttpClient(), 'getResponse').resolves({ status: 200, data: payload })
    const outcome = await snapshots.refreshSnapshotWithOutcome()
    expect(outcome.mediaReady).to.equal(true)
    expect(outcome.playlist.items[0].mediaId).to.equal(mediaB)
    expect(await cache.getVerified(keyB, calculateHash(current), current.length)).to.be.a('string')
    expect(await cache.has(keyC)).to.equal(false)
    expect(requested).to.deep.equal(['/C', '/B'])
  })

  it('replayed heartbeat consumes real HTTP control and commands before retirement and retires an old identity before HTTP', async () => {
    let requests = 0
    server = http.createServer((request, response) => {
      requests++
      const chunks = []
      request.on('data', chunk => chunks.push(chunk))
      request.on('end', () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString())
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ success: true, playback_control: control({ selection: { kind: 'empty' },
          reported_publication: { publish_id: payload.applied_publish_id, snapshot_id: payload.applied_snapshot_id, authorized: false } }),
          commands: [{ id: 'network-replay-command', type: 'PING', params: {} }] }))
      })
    })
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    require('../../src/common/config').getConfigManager().updateConfig({ apiBase: base })
    const httpModule = require('../../src/main/services/network/http-client')
    sandbox.stub(httpModule, 'getHttpClient').returns(new httpModule.HttpClient())
    const store = require('../../src/main/services/device-state-store').getDeviceStateStore()
    await store.update({ deviceId: device, fingerprint: 'fixture-proof' })
    const queue = require('../../src/main/services/network/request-queue').getRequestQueue()
    const processor = require('../../src/main/services/command-processor').getCommandProcessor()
    const ingest = sandbox.stub(processor, 'acceptCommands').callsFake(async commands => {
      expect(commands[0].id).to.equal('network-replay-command')
      expect(queue.getSize()).to.equal(1)
      expect(snapshots.getCurrentPlaylist().publishId).to.equal(undefined)
    })
    const reconcile = sandbox.stub(require('../../src/main/services/realtime-service').getRealtimeService(), 'reconcileDesiredState').resolves(null)
    snapshots.currentPlaylist = { mode: 'normal', publishId: mediaB, snapshotId: mediaC, items: [{ id: 'A', type: 'message' }] }
    await queue.enqueue({ method: 'POST', url: '/api/v1/device/heartbeat', data: { device_id: device, applied_publish_id: mediaB, applied_snapshot_id: mediaC }, maxRetries: 3 })
    const persist = queue.persist.bind(queue)
    sandbox.stub(queue, 'persist').callsFake(async () => {
      expect(ingest.calledOnce).to.equal(true)
      expect(snapshots.getCurrentPlaylist().publishId).to.equal(undefined)
      await persist()
    })
    await queue.flush()
    expect(queue.getSize()).to.equal(0)
    expect(requests).to.equal(1)
    expect(reconcile.calledWith('heartbeat-authority-changed')).to.equal(true)
    await queue.enqueue({ method: 'POST', url: '/api/v1/device/heartbeat', data: { device_id: device }, maxRetries: 3 })
    await store.update({ fingerprint: 'rotated-proof' })
    await queue.flush()
    expect(requests).to.equal(1)
    expect(queue.getSize()).to.equal(0)
  })

  it('fences A by the signed monotonic boundary despite client clock drift and failed control-only refresh', async () => {
    const serverIssued = Date.parse('2026-11-28T10:00:00Z')
    const clock = sandbox.useFakeTimers({ now: serverIssued - 2000 })
    snapshots.serverClockOffsetMs = -2000
    const reported = { publish_id: mediaB, snapshot_id: mediaC }
    snapshots.currentPlaylist = { mode: 'normal', publishId: mediaB, snapshotId: mediaC, items: [{ id: 'A', type: 'message' }] }
    snapshots.currentSnapshot = { publishId: mediaB, snapshotId: mediaC, items: [], scheduleWindows: [] }
    const client = require('../../src/main/services/network/http-client').getHttpClient()
    sandbox.stub(client, 'getResponse').rejects(new Error('Unavailable at boundary'))
    snapshots.acceptPlaybackControl(control({ selection: { kind: 'scheduled', ...reported }, issued_at: new Date(serverIssued).toISOString(),
      valid_until: new Date(serverIssued + 120000).toISOString(), next_transition_at: new Date(serverIssued + 10000).toISOString(),
      reported_publication: { ...reported, authorized: true } }), { elapsedMs: 2000, reported })
    await clock.tickAsync(7999)
    expect(snapshots.getCurrentPlaylist().publishId).to.equal(mediaB)
    await clock.tickAsync(1)
    expect(snapshots.getCurrentPlaylist().publishId).to.equal(undefined)
    expect(snapshots.getCurrentPlaylist().items).to.deep.equal([])
  })

  for (const selected of [{ kind: 'empty' }, { kind: 'default', media_id: mediaB, version: 'default-B' },
    { kind: 'emergency', emergency_id: mediaC, version: 'E2' }]) {
    it(`fences obsolete emergency E before snapshot failure when signed control selects ${selected.kind}`, async () => {
      const reported = { publish_id: mediaB, snapshot_id: mediaC }
      const emergency = { id: epoch, type: 'message', meta: { emergency_version: 'E1' } }
      snapshots.currentPlaylist = { mode: 'emergency', ...{ publishId: mediaB, snapshotId: mediaC }, items: [emergency] }
      snapshots.currentSnapshot = { publishId: mediaB, snapshotId: mediaC, contentState: 'scheduled', emergencyItem: emergency,
        items: [{ id: 'underlying-A', type: 'message' }], scheduleWindows: [] }
      const client = require('../../src/main/services/network/http-client').getHttpClient()
      sandbox.stub(client, 'getResponse').rejects(new Error('Snapshot 500'))
      snapshots.acceptPlaybackControl(control({ selection: selected, reported_publication: { ...reported, authorized: false } }), { elapsedMs: 0, reported })
      expect(snapshots.getCurrentPlaylist().items).to.deep.equal([])
      expect(snapshots.currentSnapshot).to.equal(undefined)
      await snapshots.refreshSnapshot()
      expect(snapshots.getCurrentPlaylist().items).to.deep.equal([])
      expect(snapshots.getCurrentPlaylist().publishId).to.equal(undefined)
    })
  }

  it('keeps exact signed emergency E while withdrawing underlying A and failing the snapshot', async () => {
    const reported = { publish_id: mediaB, snapshot_id: mediaC }
    const emergency = { id: epoch, type: 'message', meta: { emergency_version: 'E1' } }
    const playlist = { mode: 'emergency', publishId: mediaB, snapshotId: mediaC, items: [emergency] }
    snapshots.currentPlaylist = playlist
    snapshots.currentSnapshot = { publishId: mediaB, snapshotId: mediaC, emergencyItem: emergency, emergencyActive: true,
      contentState: 'scheduled', fetchedAt: new Date().toISOString(), items: [], scheduleWindows: [] }
    const client = require('../../src/main/services/network/http-client').getHttpClient()
    sandbox.stub(client, 'getResponse').rejects(new Error('Snapshot 500'))
    snapshots.acceptPlaybackControl(control({ selection: { kind: 'emergency', emergency_id: epoch, version: 'E1' },
      reported_publication: { ...reported, authorized: false } }), { elapsedMs: 0, reported })
    expect(snapshots.getCurrentPlaylist()).to.equal(playlist)
    await snapshots.refreshSnapshot()
    expect(snapshots.getCurrentPlaylist().mode).to.equal('emergency')
    expect(snapshots.getCurrentPlaylist().items[0].id).to.equal(epoch)
  })

  it('keeps unchanged E through an unrelated ordinary boundary and fences it only at its own known expiry', async () => {
    const issued = Date.parse('2026-11-28T10:00:00Z')
    const clock = sandbox.useFakeTimers({ now: issued })
    const emergency = { id: epoch, type: 'message', meta: { emergency_version: 'E1' } }
    snapshots.currentPlaylist = { mode: 'emergency', publishId: mediaB, snapshotId: mediaC, items: [emergency] }
    snapshots.currentSnapshot = { publishId: mediaB, snapshotId: mediaC, emergencyItem: emergency, emergencyActive: true,
      emergencyExpiresAt: new Date(issued + 20000).toISOString(), items: [], scheduleWindows: [] }
    const client = require('../../src/main/services/network/http-client').getHttpClient()
    const fetch = sandbox.stub(client, 'getResponse').rejects(new Error('Snapshot unavailable'))
    snapshots.acceptPlaybackControl(control({ selection: { kind: 'emergency', emergency_id: epoch, version: 'E1' },
      next_transition_at: new Date(issued + 5000).toISOString() }), { elapsedMs: 0 })
    snapshots.scheduleLocalEvaluation(snapshots.currentSnapshot, issued + 5000)
    await clock.tickAsync(5001)
    expect(snapshots.getCurrentPlaylist().items[0].id).to.equal(epoch)
    expect(fetch.called).to.equal(false)
    await clock.tickAsync(14999)
    expect(snapshots.getCurrentPlaylist().items).to.deep.equal([])
  })
})

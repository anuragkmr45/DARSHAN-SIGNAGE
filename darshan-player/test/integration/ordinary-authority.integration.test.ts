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
      environment: { deploymentId: 'authority-test' }, cache: { path: path.join(folder, 'cache'), maxBytes: 10485760, prefetchConcurrency: 2 } }))
    Object.keys(require.cache).forEach(key => { if (key.includes('src/main/services') || key.includes('src/common')) delete require.cache[key] })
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
    Object.keys(require.cache).forEach(key => { if (key.includes('src/main/services') || key.includes('src/common')) delete require.cache[key] })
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

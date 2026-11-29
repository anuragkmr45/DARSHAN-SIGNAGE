const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils')
const { LIVE_IDS, liveFixture } = require('../../helpers/live-fixtures')
function clearLiveModules() {
  for (const key of Object.keys(require.cache)) if (normalizeModulePath(key).includes('/src/main/services/') || normalizeModulePath(key).includes('/src/common/')) delete require.cache[key]
}
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

describe('LIVE snapshot preparation authority', () => {
  let tempDir, sandbox, manager, preparation, heartbeat, response
  beforeEach(() => {
    clearLiveModules()
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('live-snapshot-')
    process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify({ deviceId: LIVE_IDS.device,
      apiBase: 'https://backend.example.test', wsUrl: 'wss://backend.example.test/ws',
      cache: { path: path.join(tempDir, 'cache'), maxBytes: 10485760 }, livePlayback: { enabled: true }, mtls: { enabled: false, certPath: path.join(tempDir, 'certs/client.crt'), keyPath: path.join(tempDir, 'certs/client.key'), caPath: path.join(tempDir, 'certs/ca.crt') } }))
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    sandbox.stub(getPairingService(), 'getDeviceId').returns(LIVE_IDS.device)
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    response = sandbox.stub(getHttpClient(), 'getResponse')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')
    sandbox.stub(getCacheManager(), 'prefetch').resolves()
    sandbox.stub(getCacheManager(), 'has').resolves(true)
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    heartbeat = getHeartbeatService()
    sandbox.stub(heartbeat, 'setAppliedSnapshot')
    sandbox.stub(heartbeat, 'clearAppliedSnapshot')
    sandbox.stub(heartbeat, 'sendImmediate').resolves()
    const { SnapshotManager } = require('../../../src/main/services/snapshot-manager')
    manager = new SnapshotManager()
    preparation = deferred()
    sandbox.stub(manager.liveCache, 'prepare').callsFake(() => preparation.promise)
    sandbox.stub(manager.liveCache, 'isReady').returns(true)
    sandbox.stub(manager.liveCache, 'release')
  })
  afterEach(async () => {
    preparation.resolve({ ready: false, items: [] })
    await manager.mediaCompletion
    manager.stop()
    sandbox.restore()
    delete process.env.HEXMON_CONFIG_PATH
    cleanupTempDir(tempDir)
    clearLiveModules()
  })
  it('returns persisted blocking control before download completion and withholds Success ACK', async () => {
    const { raw } = liveFixture()
    response.resolves({ status: 200, data: raw })
    const observed = []
    manager.on('playlist-updated', playlist => observed.push(playlist.mode))
    const playlist = await manager.refreshSnapshot()
    expect(playlist.mode).to.equal('live')
    expect(playlist.items).to.deep.equal([])
    expect(manager.didLastRefreshSucceed()).to.equal(true)
    expect(observed).to.include('live')
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
    const persisted = fs.readFileSync(path.join(tempDir, 'cache', 'last-snapshot.json'), 'utf8')
    expect(persisted).not.to.include('temporary-secret')
    preparation.resolve({ ready: true, items: [{ id: 'fallback-entry', mediaId: LIVE_IDS.media, type: 'image', localPath: '/exact-approved-image', displayMs: 10000 }],
      proof: { preparation_id: LIVE_IDS.preparation, source_fingerprint: 'a'.repeat(64), asset_set_sha256: 'b'.repeat(64), ready: true } })
    await manager.mediaCompletion
    expect(heartbeat.setAppliedSnapshot.calledOnceWithExactly(LIVE_IDS.publish, LIVE_IDS.snapshot)).to.equal(true)
    expect(manager.getCurrentPlaylist().items[0].mediaId).to.equal(LIVE_IDS.media)
  })
  it('upgrades a joined verification-only preparation to the required download before completing readiness', async () => {
    const { readLiveOccurrence } = require('../../../src/common/live-playback')
    const fixture = liveFixture()
    const occurrence = readLiveOccurrence(fixture.item, { publishId: LIVE_IDS.publish, scheduleId: LIVE_IDS.schedule, deviceId: LIVE_IDS.device })
    const ready = { ready: true, items: [{ id: 'fallback-entry', type: 'image', localPath: '/owned-approved-image' }],
      proof: { preparation_id: LIVE_IDS.preparation, source_fingerprint: 'a'.repeat(64), asset_set_sha256: 'b'.repeat(64), ready: true } }
    manager.liveCache.prepare.onFirstCall().returns(preparation.promise)
    manager.liveCache.prepare.onSecondCall().resolves(ready)
    manager.updateDiscoveredLiveOccurrences(occurrence)
    expect(manager.liveCache.prepare.firstCall.args[1].download).to.equal(false)
    const completion = manager.prepareLiveFallback(occurrence)
    preparation.resolve({ ready: false, items: [], reason: 'FALLBACK_NOT_READY' })
    expect((await completion).ready, 'required download must not inherit an early verification-only failure').to.equal(true)
    expect(manager.liveCache.prepare.calledTwice).to.equal(true)
    expect(manager.liveCache.prepare.secondCall.args[1].download).to.equal(true)
    expect(manager.getPreparedLiveFallback(occurrence).ready).to.equal(true)
  })
  it('rejects an upgraded download completion after its occurrence identity was cleared', async () => {
    const { readLiveOccurrence } = require('../../../src/common/live-playback')
    const fixture = liveFixture(), late = deferred()
    const occurrence = readLiveOccurrence(fixture.item, { publishId: LIVE_IDS.publish, scheduleId: LIVE_IDS.schedule, deviceId: LIVE_IDS.device })
    manager.liveCache.prepare.onFirstCall().returns(preparation.promise)
    manager.liveCache.prepare.onSecondCall().returns(late.promise)
    manager.updateDiscoveredLiveOccurrences(occurrence)
    const completion = manager.prepareLiveFallback(occurrence)
    try {
      preparation.resolve({ ready: false, items: [] })
      await new Promise(resolve => setImmediate(resolve))
      expect(manager.liveCache.prepare.calledTwice).to.equal(true)
      manager.clearIdentityBoundState()
    } finally { late.resolve({ ready: true, items: [{ id: 'obsolete', type: 'image' }] }) }
    expect((await completion).ready).to.equal(false)
    expect(manager.getPreparedLiveFallback(occurrence).ready).to.equal(false)
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
  })
  it('starts required downloading when it joins after a verification miss was published but before cleanup settled', async () => {
    const { readLiveOccurrence } = require('../../../src/common/live-playback')
    const fixture = liveFixture()
    const occurrence = readLiveOccurrence(fixture.item, { publishId: LIVE_IDS.publish, scheduleId: LIVE_IDS.schedule, deviceId: LIVE_IDS.device })
    const ready = { ready: true, items: [{ id: 'fallback-entry', type: 'image', localPath: '/owned-approved-image' }],
      proof: { preparation_id: LIVE_IDS.preparation, source_fingerprint: 'a'.repeat(64), asset_set_sha256: 'b'.repeat(64), ready: true } }
    manager.liveCache.prepare.onFirstCall().returns(preparation.promise)
    manager.liveCache.prepare.onSecondCall().resolves(ready)
    manager.updateDiscoveredLiveOccurrences(occurrence)
    preparation.resolve({ ready: false, items: [], reason: 'FALLBACK_NOT_READY' })
    await Promise.resolve()
    expect(manager.livePreparing.has(manager.liveKey(occurrence)), 'the old operation still owns its unsettled cleanup').to.equal(true)
    const completed = await manager.prepareLiveFallback(occurrence)
    expect(completed.ready, 'a late required downloader must not inherit the already published miss').to.equal(true)
    expect(manager.liveCache.prepare.calledTwice).to.equal(true)
    expect(manager.liveCache.prepare.secondCall.args[1].download).to.equal(true)
  })
  it('does not release a newer far-future preparation pin when the published old verification finally settles', async () => {
    const { readLiveOccurrence } = require('../../../src/common/live-playback')
    const now = Date.now(), fixture = liveFixture(now), download = deferred()
    const occurrences = [0, 1, 2].map(index => {
      const raw = JSON.parse(JSON.stringify(fixture.item))
      raw.id = `55555555-5555-4555-8555-55555555555${index}`
      raw.live_policy.schedule_item_id = raw.id
      raw.start_at = raw.live_policy.start_at = new Date(now + (index === 0 ? -1000 : index * 60000)).toISOString()
      raw.end_at = raw.live_policy.end_at = new Date(now + (index + 1) * 60000).toISOString()
      return readLiveOccurrence(raw, { publishId: LIVE_IDS.publish, scheduleId: LIVE_IDS.schedule, deviceId: LIVE_IDS.device })
    })
    const target = occurrences[2]
    manager.liveCache.prepare.callsFake((occurrence, options) => occurrence.itemId !== target.itemId
      ? Promise.resolve({ ready: false, items: [] }) : options.download === false ? preparation.promise : download.promise)
    manager.reconcileLiveOwners({ scheduleWindows: occurrences.map(live => ({ live })) })
    expect(manager.liveRetained.has(manager.liveKey(target))).to.equal(false)
    const old = manager.prepareLiveFallback(target, { download: false })
    preparation.resolve({ ready: false, items: [] })
    await Promise.resolve()
    const fresh = manager.prepareLiveFallback(target)
    try {
      await old
      expect(manager.liveCache.prepare.getCalls().some(call => call.args[0].itemId === target.itemId && call.args[1].download !== false)).to.equal(true)
      expect(manager.liveCache.release.getCalls().some(call => call.args[0].itemId === target.itemId), 'obsolete finally cannot release a pin while a newer preparation still owns it').to.equal(false)
    } finally { download.resolve({ ready: false, items: [] }); await fresh }
    expect(manager.liveCache.release.getCalls().filter(call => call.args[0].itemId === target.itemId).length).to.equal(1)
  })
  it('shows fresh emergency before deferred fallback download, then preserves emergency selection', async () => {
    const { raw } = liveFixture()
    raw.emergency = { id: 'urgent', active: true, kind: 'MESSAGE', message: 'Evacuate now', expires_at: new Date(Date.now() + 30000).toISOString() }
    response.resolves({ status: 200, data: raw })
    const playlist = await manager.refreshSnapshot()
    expect(playlist.mode).to.equal('emergency')
    expect(playlist.items[0].meta.emergency_message).to.equal('Evacuate now')
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
    preparation.resolve({ ready: false, items: [] })
    await manager.mediaCompletion
    expect(manager.getCurrentPlaylist().mode).to.equal('emergency')
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
  })
  it('keeps unavailable emergency blocking while its exact expiry is locally reevaluated', async () => {
    const { raw } = liveFixture()
    raw.emergency = { active: true, expires_at: new Date(Date.now() + 5000).toISOString() }
    response.resolves({ status: 200, data: raw })
    const playlist = await manager.refreshSnapshot()
    expect(playlist.mode).to.equal('emergency')
    expect(playlist.items).to.deep.equal([])
    expect(playlist.unavailableReason).to.equal('EMERGENCY_CONTENT_UNAVAILABLE')
    expect(manager.evaluationTimer).to.exist
  })
  it('does not let an old completion restore playback or ACK after identity deletion', async () => {
    response.resolves({ status: 200, data: liveFixture().raw })
    await manager.refreshSnapshot()
    const completion = manager.mediaCompletion
    manager.clearIdentityBoundState()
    preparation.resolve({ ready: true, items: [{ id: 'stale', mediaId: LIVE_IDS.media, type: 'image' }] })
    await completion
    expect(manager.getCurrentPlaylist().mode).to.equal('empty')
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
    expect(fs.existsSync(path.join(tempDir, 'cache', 'last-snapshot.json'))).to.equal(false)
  })
  it('fences an in-flight cached reevaluation after identity deletion', async () => {
    response.resolves({ status: 200, data: liveFixture().raw })
    await manager.refreshSnapshot()
    const evaluated = deferred()
    sandbox.stub(manager, 'buildPlaylist').returns(evaluated.promise)
    const pending = manager.rebuildFromCachedSnapshot()
    manager.clearIdentityBoundState()
    evaluated.resolve({ mode: 'live', items: [{ id: 'old-fallback' }] })
    await pending
    expect(manager.getCurrentPlaylist()).to.deep.equal({ mode: 'empty', items: [] })
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
  })
  it('uses server time before selecting active LIVE even when host clock differs', async () => {
    response.resolves({ status: 200, data: liveFixture(Date.now() + 3600000).raw })
    expect((await manager.refreshSnapshot()).mode).to.equal('live')
  })
  it('returns cached 304 control without waiting on unfinished immutable preparation', async () => {
    response.onFirstCall().resolves({ status: 200, data: liveFixture().raw })
    response.onSecondCall().resolves({ status: 304 })
    await manager.refreshSnapshot()
    expect((await manager.refreshSnapshot()).mode).to.equal('live')
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
  })
  it('never substitutes an ordinary default for invalid LIVE policy', async () => {
    const { raw, policy } = liveFixture()
    policy.presenter_user_id = 'invalid'
    response.resolves({ status: 200, data: raw })
    const playlist = await manager.refreshSnapshot()
    expect(playlist.mode).to.equal('live')
    expect(playlist.items).to.deep.equal([])
    await manager.mediaCompletion
    expect(heartbeat.setAppliedSnapshot.called).to.equal(false)
  })
})

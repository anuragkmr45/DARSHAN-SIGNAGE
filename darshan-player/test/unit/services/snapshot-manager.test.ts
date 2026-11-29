const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
/**
 * Unit tests for snapshot manager offline fallback
 */

const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')
function freshLease() {
  const now = Date.now()
  return { issued_at: new Date(now).toISOString(), valid_until: new Date(now + 120000).toISOString() }
}

function clearRuntimeModuleCache() {
  Object.keys(require.cache).forEach((key) => {
    if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
      delete require.cache[key]
    }
  })
}

describe('Snapshot Manager', () => {
  let tempDir: string
  let cacheDir: string
  let sandbox: sinon.SinonSandbox
  let clock: sinon.SinonFakeTimers | undefined

  beforeEach(function () {
    this.timeout(20000)
    clearRuntimeModuleCache()
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('snapshot-test-')
    cacheDir = path.join(tempDir, 'cache')
    fs.mkdirSync(cacheDir, { recursive: true })

    process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
    const testConfig = {
      apiBase: 'https://api-test.darshan.com',
      wsUrl: 'wss://api-test.darshan.com/ws',
      deviceId: 'device-123',
      cache: {
        path: cacheDir,
        maxBytes: 10485760,
      },
      intervals: {
        heartbeatMs: 30000,
        commandPollMs: 30000,
        schedulePollMs: 60000,
        healthCheckMs: 60000,
        screenshotMs: 300000,
      },
      mtls: {
        enabled: false,
        certPath: path.join(tempDir, 'client.crt'),
        keyPath: path.join(tempDir, 'client.key'),
        caPath: path.join(tempDir, 'ca.crt'),
      },
    }
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify(testConfig, null, 2))
    // Authority/media cases inject trusted health; protected policy IO and
    // unhealthy admission are exercised in the site-time/composed suites.
    sandbox.stub(require('../../../src/main/services/site-time-health').getSiteTimeHealth(), 'refresh').resolves({
      required: true, status: 'healthy', reason: 'SYNCHRONIZED', utc_accuracy: 'site-relative',
    })
    require('../../../src/main/services/snapshot-manager')
  })

  afterEach(async () => {
    require('../../../src/main/services/snapshot-manager').getSnapshotManager().clearIdentityBoundState()
    await require('../../../src/main/services/cache/cache-manager').getCacheManager().clear(true)
    require('../../../src/main/services/secure-playback-guard').getSecurePlaybackGuard().reset()
    require('../../../src/main/services/network/request-queue').getRequestQueue().stopPeriodicFlush()
    clock?.restore()
    clock = undefined
    sandbox.restore()
    cleanupTempDir(tempDir)
    delete process.env.HEXMON_CONFIG_PATH

    clearRuntimeModuleCache()
  })

  for (const diskCode of ['ENOSPC', 'EACCES', 'EPERM']) it(`TD-23 accepts removal before persistence and cannot restore A after ${diskCode}`, async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    sandbox.stub(getHttpClient(), 'getResponse').resolves({ status: 200, data: { content_state: 'empty', publish: null, snapshot: null } })
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const manager = getSnapshotManager()
    manager.currentSnapshot = { contentState: 'scheduled', snapshotId: 'A', publishId: 'A', items: [{ id: 'A', type: 'message' }], scheduleWindows: [] }
    manager.currentPlaylist = { mode: 'normal', publishId: 'A', items: [{ id: 'A', type: 'message' }] }
    sandbox.stub(manager, 'persistSnapshot').callsFake(async () => {
      expect(manager.getCurrentPlaylist().publishId).not.to.equal('A')
      throw Object.assign(new Error(diskCode), { code: diskCode })
    })
    const outcome = await manager.refreshSnapshotWithOutcome()
    const playlist = outcome.playlist
    expect(outcome.authorityAccepted).to.equal(true)
    expect(outcome.persisted).to.equal(false)
    expect(playlist.publishId).not.to.equal('A')
    expect(manager.currentSnapshot.publishId).not.to.equal('A')
  })

  it('discards a late snapshot response after credentials change for the same device', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    await getDeviceStateStore().update({ fingerprint: 'old-credential' })
    let release
    sandbox.stub(getHttpClient(), 'getResponse').returns(new Promise(resolve => { release = resolve }))
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const manager = getSnapshotManager()
    const persist = sandbox.spy(manager, 'persistSnapshot')
    const pending = manager.refreshSnapshotWithOutcome()
    await getDeviceStateStore().update({ fingerprint: 'new-credential' })
    release({ status: 200, data: { content_state: 'empty', snapshot: null } })
    const result = await pending
    expect(result.authorityAccepted).to.equal(false)
    expect(persist.called).to.equal(false)
    expect(manager.currentSnapshot).to.equal(undefined)
  })

  it('renews a matching complete-control 304 and forces a full body for an invalid header', async () => {
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const control = { version: 1, complete: true, device_id: getPairingService().getDeviceId(),
      deployment_id: require('../../../src/common/config').getConfigManager().getConfig().environment?.deploymentId || 'site', generation: '1',
      epoch: '33333333-3333-4333-8333-333333333333', revision: '2', ...freshLease(),
      selection: { kind: 'empty' }, next_selection: null, next_transition_at: null, reported_publication: null }
    const body = { playback_control: control, content_state: 'empty', snapshot: null }
    const get = sandbox.stub(getHttpClient(), 'getResponse')
    get.onCall(0).resolves({ status: 200, headers: { etag: 'accepted-B' }, data: body })
    get.onCall(1).resolves({ status: 304, headers: { 'x-darshan-playback-control': Buffer.from(JSON.stringify(control)).toString('base64url') } })
    get.onCall(2).resolves({ status: 304, headers: { 'x-darshan-playback-control': Buffer.from(JSON.stringify({ ...control, device_id: 'foreign-device' })).toString('base64url') } })
    get.onCall(3).resolves({ status: 200, headers: { etag: 'accepted-B-full' }, data: body })
    const manager = getSnapshotManager()
    await manager.refreshSnapshot()
    const renewed = await manager.refreshSnapshotWithOutcome()
    expect(renewed.authorityAccepted).to.equal(true)
    expect(renewed.persisted).to.equal(true)
    expect(renewed.mediaReady).to.equal(true)
    expect(get.secondCall.args[1].headers['If-None-Match']).to.equal('accepted-B')
    const full = await manager.refreshSnapshotWithOutcome()
    expect(full.authorityAccepted).to.equal(true)
    expect(get.callCount).to.equal(4)
    expect(get.getCall(3).args[1].headers).to.equal(undefined)
    expect(manager.representationEtag).to.equal('accepted-B-full')
  })

  it('reports selected current asset readiness truthfully on a paired 304 after bytes become unavailable', async () => {
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')
    const mediaId = '11111111-1111-4111-8111-111111111111'
    const frame = { version: 1, complete: true, device_id: getPairingService().getDeviceId(),
      deployment_id: require('../../../src/common/config').getConfigManager().getConfig().environment?.deploymentId || 'site', generation: '1',
      epoch: '33333333-3333-4333-8333-333333333333', revision: '2', ...freshLease(),
      selection: { kind: 'default', media_id: mediaId, version: 'default-B' }, next_selection: null, next_transition_at: null, reported_publication: null }
    const cache = getCacheManager()
    sandbox.stub(cache, 'prefetch').resolves()
    const verified = sandbox.stub(cache, 'getVerified').resolves('/verified/current.png')
    const get = sandbox.stub(getHttpClient(), 'getResponse')
    get.onCall(0).resolves({ status: 200, headers: { etag: 'B' }, data: { playback_control: frame, content_state: 'default', snapshot: null,
      default_media_version: 'default-B', default_media: { id: mediaId, type: 'image', media_url: 'https://cdn.example.com/B.png', sha256: 'a'.repeat(64), size: 8 } } })
    get.onCall(1).resolves({ status: 304, headers: { 'x-darshan-playback-control': Buffer.from(JSON.stringify(frame)).toString('base64url') } })
    get.onCall(2).resolves({ status: 304, headers: { 'x-darshan-playback-control': Buffer.from(JSON.stringify(frame)).toString('base64url') } })
    const manager = getSnapshotManager()
    expect((await manager.refreshSnapshotWithOutcome()).mediaReady).to.equal(true)
    verified.resetHistory()
    expect((await manager.refreshSnapshotWithOutcome()).mediaReady).to.equal(true)
    expect(verified.called).to.equal(true)
    verified.resolves(undefined); verified.resetHistory()
    const absent = await manager.refreshSnapshotWithOutcome()
    expect(absent.authorityAccepted).to.equal(true)
    expect(absent.mediaReady).to.equal(false)
    expect(verified.called).to.equal(true)
    expect(absent.playlist.items).to.deep.equal([])
  })

  for (const installed of [
    { kind: 'empty' },
    { kind: 'default', media_id: '11111111-1111-4111-8111-111111111111', version: 'actual-B' },
    { kind: 'scheduled', publish_id: '11111111-1111-4111-8111-111111111111', snapshot_id: '22222222-2222-4222-8222-222222222222' },
  ]) it(`acknowledges already-installed ${installed.kind} before advancing a separate readiness receipt`, () => {
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getContentOwner } = require('../../../src/main/services/playback/content-owner')
    sandbox.stub(getDeviceStateStore(), 'update').resolves({})
    const control = { version: 1, complete: true, device_id: getPairingService().getDeviceId(),
      deployment_id: require('../../../src/common/config').getConfigManager().getConfig().environment?.deploymentId || 'site', generation: '1',
      epoch: '33333333-3333-4333-8333-333333333333', revision: '2', ...freshLease(),
      selection: installed, next_selection: null, next_transition_at: null, reported_publication: null, receipt_token: 'a'.repeat(64) }
    const manager = getSnapshotManager()
    manager.acceptPlaybackControl(control, { elapsedMs: 0 })
    const epoch = getContentOwner().getEpoch()
    expect(manager.acknowledgeRendererSelection(control, 'stale-epoch', installed, true)).to.equal(false)
    expect(manager.acknowledgeRendererSelection(control, epoch, installed, true)).to.equal(true)
    const renderer = manager.getPlaybackReceipt()
    expect(renderer.phase).to.equal('RENDERER_APPLIED')
    expect(manager.acknowledgeRendererReceipt({ ...renderer, phase: 'CONTROL_ACCEPTED' })).to.equal(false)
    expect(manager.acknowledgeRendererReceipt(renderer)).to.equal(true)
    expect(manager.getPlaybackReceipt().phase).to.equal('REPLACEMENT_READY')
    manager.acceptPlaybackControl({ ...control, revision: '3' }, { elapsedMs: 0 })
    expect(manager.acknowledgeRendererReceipt(renderer)).to.equal(false)
    expect(manager.getPlaybackReceipt().phase).to.equal('CONTROL_ACCEPTED')
  })

  it('TD-26 pairs an accepted ETag with B while persistence is paused and a 304 overlaps', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const get = sandbox.stub(getHttpClient(), 'getResponse')
    get.onFirstCall().resolves({ status: 200, headers: { etag: 'B' }, data: { content_state: 'empty', publish: null, snapshot: null } })
    get.onSecondCall().resolves({ status: 304 })
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const manager = getSnapshotManager()
    manager.currentSnapshot = { contentState: 'scheduled', snapshotId: 'A', publishId: 'A', items: [{ id: 'A', type: 'message' }], scheduleWindows: [] }
    manager.currentPlaylist = { mode: 'normal', publishId: 'A', items: [{ id: 'A', type: 'message' }] }
    let release
    const barrier = new Promise(resolve => { release = resolve })
    let entered!: () => void
    const persistenceEntered = new Promise<void>(resolve => { entered = resolve })
    sandbox.stub(manager, 'persistSnapshot').callsFake(() => { entered(); return barrier })
    const first = manager.refreshSnapshot()
    try {
      await Promise.race([persistenceEntered, first.then(() => { throw new Error('Refresh completed before the persistence barrier') })])
      const acceptedGeneration = manager.refreshGeneration
      const second = await manager.refreshSnapshot()
      expect(second.publishId).not.to.equal('A')
      expect(manager.refreshGeneration).to.equal(acceptedGeneration)
    } finally { release(); await first }
    expect(manager.getCurrentPlaylist().publishId).not.to.equal('A')
  })

  it('TD-24 complete database control clears A even when the replacement snapshot endpoint fails', async () => {
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    sandbox.stub(getDeviceStateStore(), 'update').resolves({})
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    sandbox.stub(getHttpClient(), 'getResponse').rejects(new Error('MinIO unavailable'))
    const manager = getSnapshotManager()
    const reported = { publish_id: '11111111-1111-4111-8111-111111111111', snapshot_id: '22222222-2222-4222-8222-222222222222' }
    manager.currentPlaylist = { mode: 'normal', publishId: reported.publish_id, snapshotId: reported.snapshot_id, items: [{ id: 'A', type: 'message' }] }
    manager.currentSnapshot = { contentState: 'scheduled', publishId: reported.publish_id, snapshotId: reported.snapshot_id, items: [], scheduleWindows: [] }
    const control = { version: 1, complete: true, device_id: getPairingService().getDeviceId(),
      deployment_id: require('../../../src/common/config').getConfigManager().getConfig().environment?.deploymentId || 'site', generation: '1',
      epoch: '33333333-3333-4333-8333-333333333333', revision: '2', ...freshLease(),
      selection: { kind: 'empty' }, next_selection: null, next_transition_at: null, reported_publication: { ...reported, authorized: false }, receipt_token: 'a'.repeat(64) }
    manager.acceptPlaybackControl(control, { elapsedMs: 0, reported })
    expect(manager.getPlaybackReceipt().phase).to.equal('CONTROL_ACCEPTED')
    expect(manager.acknowledgeOrdinaryDisposal(control, 'foreign-epoch')).to.equal(false)
    const { getContentOwner } = require('../../../src/main/services/playback/content-owner')
    expect(manager.acknowledgeOrdinaryDisposal(control, getContentOwner().getEpoch())).to.equal(true)
    expect(manager.getPlaybackReceipt().phase).to.equal('RENDERER_APPLIED')
    expect(manager.getPlaybackReceipt().selection).to.deep.equal({ kind: 'empty' })
    expect(manager.getCurrentPlaylist().publishId).to.equal(undefined)
    await manager.refreshSnapshot()
    expect(manager.getCurrentPlaylist().publishId).to.equal(undefined)
    expect(() => manager.acceptPlaybackControl({ ...control, revision: '1' }, { elapsedMs: 0, reported })).to.throw('Stale')
    expect(manager.getCurrentPlaylist().publishId).to.equal(undefined)
    manager.acceptPlaybackControl({ ...control, revision: '3', reported_publication: null }, { elapsedMs: 0 })
    expect(manager.acknowledgeOrdinaryDisposal(control, getContentOwner().getEpoch())).to.equal(false)
    expect(manager.getPlaybackReceipt().phase).to.equal('CONTROL_ACCEPTED')
  })

  it('TD-24 ordinary withdrawal does not dispose an independently active emergency', () => {
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    sandbox.stub(getDeviceStateStore(), 'update').resolves({})
    const manager = getSnapshotManager()
    const reported = { publish_id: '11111111-1111-4111-8111-111111111111', snapshot_id: '22222222-2222-4222-8222-222222222222' }
    const emergencyId = '44444444-4444-4444-8444-444444444444'
    const emergency = { mode: 'emergency', publishId: reported.publish_id, snapshotId: reported.snapshot_id, items: [{ id: emergencyId, type: 'message', meta: { emergency_version: 'E-v1' } }] }
    manager.currentPlaylist = emergency
    manager.acceptPlaybackControl({ version: 1, complete: true, device_id: getPairingService().getDeviceId(),
      deployment_id: require('../../../src/common/config').getConfigManager().getConfig().environment?.deploymentId || 'site', generation: '1',
      epoch: '33333333-3333-4333-8333-333333333333', revision: '2', ...freshLease(),
      selection: { kind: 'emergency', emergency_id: emergencyId, version: 'E-v1' }, next_selection: null, next_transition_at: null, reported_publication: { ...reported, authorized: false } }, { elapsedMs: 0, reported })
    expect(manager.getCurrentPlaylist()).to.equal(emergency)
  })

  it('TD-25 ignores cached A when the persisted authority watermark has already advanced', () => {
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    sandbox.stub(getDeviceStateStore(), 'getState').returns({ playbackAuthority: {
      generation: '1', epoch: '33333333-3333-4333-8333-333333333333', revision: '2',
    } })
    fs.writeFileSync(path.join(cacheDir, 'last-snapshot.json'), JSON.stringify({ content_state: 'empty', snapshot: null,
      playback_control: { generation: '1', epoch: '33333333-3333-4333-8333-333333333333', revision: '1' } }))
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const manager = getSnapshotManager()
    expect(manager.currentSnapshot).to.equal(undefined)
    expect(manager.getCurrentPlaylist()).to.equal(undefined)
  })

  it('reports an exact publish as applied after persistence when required media is ready', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    sandbox.stub(getHttpClient(), 'getResponse').resolves({
      status: 200,
      data: {
        publish: {
          publish_id: '11111111-1111-4111-8111-111111111111',
          snapshot_id: '22222222-2222-4222-8222-222222222222',
        },
        content_state: 'scheduled',
        snapshot: {
          id: '22222222-2222-4222-8222-222222222222',
          schedule: {
            id: '33333333-3333-4333-8333-333333333333',
            items: [{ id: 'message-1', type: 'message', message: 'Ready' }],
          },
        },
      },
    })
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const heartbeat = getHeartbeatService()
    const applied = sandbox.stub(heartbeat, 'setAppliedSnapshot')
    const immediate = sandbox.stub(heartbeat, 'sendImmediate').resolves()

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const playlist = await getSnapshotManager().refreshSnapshot()

    expect(playlist?.publishId).to.equal('11111111-1111-4111-8111-111111111111')
    expect(applied.calledOnceWithExactly(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222'
    )).to.equal(true)
    expect(immediate.calledOnce).to.equal(true)
    const persisted = JSON.parse(fs.readFileSync(path.join(cacheDir, 'last-snapshot.json'), 'utf8'))
    expect(persisted.publish.publish_id).to.equal('11111111-1111-4111-8111-111111111111')
  })

  it('does not confirm a publish when required media could not be cached', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    sandbox.stub(getHttpClient(), 'getResponse').resolves({
      status: 200,
      data: {
        publish: {
          publish_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          snapshot_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        },
        content_state: 'scheduled',
        snapshot: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          schedule: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', items: [] },
          items: [{ id: 'image-1', media_id: 'media-1', type: 'image', media_url: 'https://invalid.example/image.jpg' }],
        },
      },
    })
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')
    sandbox.stub(getCacheManager(), 'prefetch').resolves()
    sandbox.stub(getCacheManager(), 'has').resolves(false)
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const heartbeat = getHeartbeatService()
    const applied = sandbox.stub(heartbeat, 'setAppliedSnapshot')
    const immediate = sandbox.stub(heartbeat, 'sendImmediate').resolves()

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    await getSnapshotManager().refreshSnapshot()

    expect(applied.called).to.equal(false)
    expect(immediate.called).to.equal(false)
  })

  it('does not fetch a retired webpage URL or its old preview while applying a snapshot', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    sandbox.stub(getHttpClient(), 'getResponse').resolves({
      status: 200,
      data: {
        publish: { publish_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', snapshot_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
        content_state: 'scheduled',
        snapshot: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          schedule: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', items: [] },
          items: [{ id: 'old-page', media_id: 'old-page', type: 'url', url: 'https://legacy.example.test/live', fallback_url: 'https://cdn.example.test/preview.png' }],
        },
      },
    })
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')
    const prefetch = sandbox.stub(getCacheManager(), 'prefetch').resolves()
    const has = sandbox.stub(getCacheManager(), 'has')

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const playlist = await getSnapshotManager().refreshSnapshot()

    expect(prefetch.calledOnceWithExactly([])).to.equal(true)
    expect(has.called).to.equal(false)
    expect(playlist?.items[0]?.type).to.equal('url')
    expect(playlist?.items[0]?.remoteUrl).to.equal(undefined)
    expect(playlist?.items[0]?.localUrl).to.equal(undefined)
  })

  it('does not use generic cached or remote bytes when a legacy snapshot supplies an explicit immutable descriptor', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')
    const cache = getCacheManager()
    sandbox.stub(getHttpClient(), 'getResponse').resolves({ status: 200, data: { snapshot: { items: [{ id: 'B', media_id: 'B', type: 'image',
      media_url: 'https://cdn.example.test/B.png', sha256: 'a'.repeat(64), size: 8 }] } } })
    sandbox.stub(cache, 'prefetch').resolves()
    sandbox.stub(cache, 'has').resolves(true)
    sandbox.stub(cache, 'get').resolves('/unverified/old-B.png')
    const exact = sandbox.stub(cache, 'getVerified').resolves(undefined)
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const result = await getSnapshotManager().refreshSnapshotWithOutcome()
    expect(result.mediaReady).to.equal(false)
    expect(result.playlist.items).to.deep.equal([])
    expect(exact.called).to.equal(true)
  })

  it('should treat a 404 snapshot response as intentional no-content instead of offline fallback', async () => {
    const mediaDir = path.join(cacheDir, 'media')
    fs.mkdirSync(mediaDir, { recursive: true })

    const snapshotFile = path.join(cacheDir, 'last-snapshot.json')
    fs.writeFileSync(
      snapshotFile,
      JSON.stringify({
        id: 'snap-1',
        schedule: {
          id: 'sched-1',
          items: [
            {
              id: 'item-1',
              media_id: 'media-1',
              display_ms: 10000,
              type: 'image',
              media_url: 'https://cdn.example.com/media-1.jpg',
            },
          ],
        },
        media_urls: {
          'media-1': 'https://cdn.example.com/media-1.jpg',
        },
      })
    )

    fs.writeFileSync(path.join(mediaDir, 'media-1.jpg'), Buffer.from('cached'))

    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const httpClient = getHttpClient()
    sandbox.stub(httpClient, 'getResponse').rejects({ response: { status: 404 } })

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()

    const playlist = await snapshotManager.refreshSnapshot()

    expect(playlist?.mode).to.equal('empty')
    expect(playlist?.items).to.deep.equal([])
  })

  it('should treat a successful empty snapshot as a valid empty playback state', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const httpClient = getHttpClient()
    sandbox.stub(httpClient, 'getResponse').resolves({
      status: 200,
      data: {
        device_id: 'device-123',
        publish: null,
        snapshot: null,
        media_urls: undefined,
        emergency: null,
        default_media: null,
        default_media_resolution: {
          source: 'NONE',
          aspect_ratio: '16:9',
        },
      },
    })

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()

    const playlist = await snapshotManager.refreshSnapshot()

    expect(playlist?.mode).to.equal('empty')
    expect(playlist?.items).to.deep.equal([])
    expect(snapshotManager.getLastError()).to.equal(undefined)
  })

  it('blocks normal snapshot refreshes while locked and permits only an explicit secure-recovery refresh', async () => {
    const configured = JSON.parse(fs.readFileSync(process.env.HEXMON_CONFIG_PATH, 'utf8'))
    configured.security = {
      offlinePlaybackPolicy: 'secure',
      backendRequiredForPlayback: true,
      playbackLeaseMs: 120000,
    }
    fs.writeFileSync(process.env.HEXMON_CONFIG_PATH, JSON.stringify(configured, null, 2))
    const configManager = require('../../../src/common/config').getConfigManager()
    configManager.updateConfig({ security: { ...configManager.getConfig().security, ...configured.security } })

    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const httpClient = getHttpClient()
    const getResponse = sandbox.stub(httpClient, 'getResponse').resolves({
      status: 200,
      data: {
        device_id: 'device-123',
        content_state: 'empty',
        snapshot: null,
        emergency: null,
        default_media: null,
      },
    })

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()

    expect(await snapshotManager.refreshSnapshot()).to.equal(null)
    expect(getResponse.called).to.equal(false)

    const recovered = await snapshotManager.refreshSnapshot({
      force: true,
      allowWhileSecurityLocked: true,
    })
    expect(recovered?.mode).to.equal('empty')
    expect(getResponse.calledOnce).to.equal(true)
  })

  it('should expire a message emergency locally while offline', async () => {
    const baseTime = new Date('2026-09-07T10:00:00.000Z')
    clock = sandbox.useFakeTimers({ now: baseTime, shouldAdvanceTime: false })

    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const httpClient = getHttpClient()
    sandbox.stub(httpClient, 'getResponse').resolves({
      status: 200,
      headers: { etag: 'W/"message-emergency-v1"' },
      data: {
        server_time: baseTime.toISOString(),
        content_state: 'empty',
        snapshot: null,
        emergency: {
          id: 'emergency-message-1',
          active: true,
          kind: 'MESSAGE',
          message: 'Evacuate now.',
          severity: 'CRITICAL',
          version: 'emergency-message-1:1',
          expires_at: '2026-09-07T10:00:01.000Z',
        },
      },
    })

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()
    const initial = await snapshotManager.refreshSnapshot()
    expect(initial?.mode).to.equal('emergency')
    expect(initial?.items[0]?.type).to.equal('message')

    await clock.tickAsync(1000)
    expect(snapshotManager.getCurrentPlaylist()?.mode).to.equal('empty')
    expect(snapshotManager.getCurrentPlaylist()?.items).to.deep.equal([])
  })

  it('should store the response ETag separately and force transition refreshes unconditionally', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const httpClient = getHttpClient()
    const getResponse = sandbox.stub(httpClient, 'getResponse')
    getResponse.onFirstCall().resolves({
      status: 200,
      headers: { etag: 'W/"representation-a"' },
      data: {
        server_time: new Date().toISOString(),
        content_state: 'empty',
        snapshot: null,
        emergency: null,
        default_media: null,
      },
    })
    getResponse.onSecondCall().resolves({ status: 304, headers: {}, data: null })
    getResponse.onThirdCall().resolves({
      status: 200,
      headers: { etag: 'W/"representation-b"' },
      data: {
        server_time: new Date().toISOString(),
        content_state: 'empty',
        snapshot: null,
        emergency: null,
        default_media: null,
      },
    })

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()
    await snapshotManager.refreshSnapshot()
    await snapshotManager.refreshSnapshot()
    await snapshotManager.refreshSnapshot({ force: true })

    expect(getResponse.secondCall.args[1]?.headers).to.deep.equal({
      'If-None-Match': 'W/"representation-a"',
    })
    expect(getResponse.thirdCall.args[1]?.headers).to.equal(undefined)
  })

  it('should schedule an immediate forced refresh for an already-expired persisted signed URL', () => {
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()
    const issuedAt = new Date(Date.now() - 20 * 60 * 1000)
    const signatureDate = issuedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
    const expiredUrl = `https://cdn.example.test/object.png?X-Amz-Date=${signatureDate}&X-Amz-Expires=600`
    const refreshAt = (snapshotManager as any).findSignedUrlRefreshAt({
      items: [{ remoteUrl: expiredUrl }],
      scheduleWindows: [],
    })

    expect(refreshAt).to.be.a('number')
    expect(refreshAt).to.be.lessThanOrEqual(Date.now())
  })

  it('should locally switch from default fallback to an active schedule window when the boundary is reached', async () => {
    const baseTime = new Date('2026-03-14T09:00:00.000Z')
    clock = sandbox.useFakeTimers({ now: baseTime, shouldAdvanceTime: false })

    const mediaDir = path.join(cacheDir, 'media')
    fs.mkdirSync(mediaDir, { recursive: true })

    const snapshotFile = path.join(cacheDir, 'last-snapshot.json')
    fs.writeFileSync(
      snapshotFile,
      JSON.stringify({
        publish_id: 'publish-local-window',
        snapshot_id: 'snap-local-window',
        schedule: {
          id: 'sched-window',
          timezone: 'UTC',
          items: [
            {
              id: 'window-1',
              start_at: '2026-03-14T09:00:01.000Z',
              end_at: '2026-03-14T09:10:00.000Z',
              priority: 10,
              presentation: {
                id: 'presentation-1',
                name: 'Morning Takeover',
                items: [
                  {
                    id: 'presentation-item-1',
                    media_id: 'media-1',
                    order: 0,
                    duration_seconds: 15,
                    media: {
                      id: 'media-1',
                      name: 'Morning Asset',
                      type: 'VIDEO',
                    },
                  },
                ],
              },
            },
          ],
        },
        default_media: {
          id: 'media-default',
          type: 'image',
          display_ms: 12000,
          media_url: 'https://cdn.example.com/default.jpg',
        },
        media_urls: {
          'media-1': 'https://cdn.example.com/morning.mp4',
          'media-default': 'https://cdn.example.com/default.jpg',
        },
      })
    )

    fs.writeFileSync(path.join(mediaDir, 'media-1.mp4'), Buffer.from('scheduled'))
    fs.writeFileSync(path.join(mediaDir, 'media-default.jpg'), Buffer.from('default'))

    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const heartbeat = getHeartbeatService()
    const clearApplied = sandbox.spy(heartbeat, 'clearAppliedSnapshot')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()

    await clock.tickAsync(0)

    const initialPlaylist = snapshotManager.getCurrentPlaylist()
    expect(initialPlaylist?.mode).to.equal('default')
    expect((heartbeat as any).appliedPublishId).to.equal('publish-local-window')
    expect(initialPlaylist?.items.map((item: any) => item.mediaId)).to.deep.equal(['media-default'])

    await clock.tickAsync(1000)

    const transitionedPlaylist = snapshotManager.getCurrentPlaylist()
    expect(transitionedPlaylist?.mode).to.equal('normal')
    expect(transitionedPlaylist?.items[0]?.type).to.equal('video')
    expect(transitionedPlaylist?.items.map((item: any) => item.mediaId)).to.deep.equal(['media-1'])
    expect((heartbeat as any).appliedPublishId).to.equal('publish-local-window')

    await clock.tickAsync(9 * 60 * 1000 + 59 * 1000)

    const postWindowPlaylist = snapshotManager.getCurrentPlaylist()
    expect(postWindowPlaylist?.mode).to.equal('default')
    expect(postWindowPlaylist?.items.map((item: any) => item.mediaId)).to.deep.equal(['media-default'])
    expect((heartbeat as any).appliedPublishId).to.equal('publish-local-window')
    expect(clearApplied.called).to.equal(false)
  })

  it('should synthesize a layout scene for slot-based active schedule windows', async () => {
    const baseTime = new Date('2026-03-14T09:00:05.000Z')
    clock = sandbox.useFakeTimers({ now: baseTime, shouldAdvanceTime: false })

    const mediaDir = path.join(cacheDir, 'media')
    fs.mkdirSync(mediaDir, { recursive: true })

    const snapshotFile = path.join(cacheDir, 'last-snapshot.json')
    fs.writeFileSync(
      snapshotFile,
      JSON.stringify({
        snapshot_id: 'snap-layout-scene',
        schedule: {
          id: 'sched-layout-scene',
          items: [
            {
              id: 'window-layout-1',
              start_at: '2026-03-14T09:00:00.000Z',
              end_at: '2026-03-14T09:00:05.100Z',
              priority: 20,
              presentation: {
                id: 'presentation-layout-1',
                name: 'Lobby Wall',
                layout: {
                  id: 'layout-1',
                  name: 'Two Up',
                  aspect_ratio: '16:9',
                  spec: {
                    slots: [
                      { id: 'left', x: 0, y: 0, w: 0.5, h: 1 },
                      { id: 'right', x: 0.5, y: 0, w: 0.5, h: 1 },
                    ],
                  },
                },
                slots: [
                  {
                    id: 'slot-item-left',
                    slot_id: 'left',
                    media_id: 'media-left',
                    order: 0,
                    duration_seconds: 10,
                    fit_mode: 'contain',
                    audio_enabled: false,
                    media: {
                      id: 'media-left',
                      name: 'Left Promo',
                      type: 'IMAGE',
                    },
                  },
                  {
                    id: 'slot-item-right',
                    slot_id: 'right',
                    media_id: 'media-right',
                    order: 0,
                    duration_seconds: 12,
                    fit_mode: 'cover',
                    audio_enabled: true,
                    loop_enabled: true,
                    media: {
                      id: 'media-right',
                      name: 'Right Video',
                      type: 'VIDEO',
                    },
                  },
                ],
              },
            },
          ],
        },
        media_urls: {
          'media-left': 'https://cdn.example.com/left.jpg',
          'media-right': 'https://cdn.example.com/right.mp4',
        },
      })
    )

    fs.writeFileSync(path.join(mediaDir, 'media-left.jpg'), Buffer.from('left'))
    fs.writeFileSync(path.join(mediaDir, 'media-right.mp4'), Buffer.from('right'))

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()

    await clock.tickAsync(0)

    const playlist = snapshotManager.getCurrentPlaylist()
    expect(playlist?.mode).to.equal('normal')
    expect(playlist?.items).to.have.length(1)
    expect(playlist?.items[0]?.type).to.equal('scene')
    expect(playlist?.items[0]?.mediaId).to.equal(undefined)
    expect(playlist?.items[0]?.displayMs).to.equal(100)
    const scene = (playlist?.items[0]?.meta as any)?.scene
    expect(scene?.slots).to.have.length(2)
    expect(scene?.slots.find((slot: any) => slot.id === 'right')?.items[0]?.loop).to.equal(true)
  })

  it('should keep scheduled items playable from remote URLs when cache is cold', async () => {
    const baseTime = new Date('2026-03-14T09:00:05.000Z')
    clock = sandbox.useFakeTimers({ now: baseTime, shouldAdvanceTime: false })

    const snapshotFile = path.join(cacheDir, 'last-snapshot.json')
    fs.writeFileSync(
      snapshotFile,
      JSON.stringify({
        snapshot_id: 'snap-remote-only',
        schedule: {
          id: 'sched-remote-only',
          items: [
            {
              id: 'window-remote-1',
              start_at: '2026-03-14T09:00:00.000Z',
              end_at: '2026-03-14T09:30:00.000Z',
              priority: 20,
              presentation: {
                id: 'presentation-remote-1',
                name: 'Remote Schedule',
                items: [
                  {
                    id: 'presentation-item-remote-1',
                    media_id: 'media-remote-1',
                    order: 0,
                    duration_seconds: 15,
                    media: {
                      id: 'media-remote-1',
                      name: 'Remote Asset',
                      type: 'IMAGE',
                    },
                  },
                ],
              },
            },
          ],
        },
        media_urls: {
          'media-remote-1': 'https://cdn.example.com/remote-asset.jpg',
        },
      })
    )

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()

    await clock.tickAsync(0)

    const playlist = snapshotManager.getCurrentPlaylist()
    expect(playlist?.mode).to.equal('normal')
    expect(playlist?.items).to.have.length(1)
    expect(playlist?.items[0]?.mediaId).to.equal('media-remote-1')
    expect(playlist?.items[0]?.remoteUrl).to.equal('https://cdn.example.com/remote-asset.jpg')
    expect(playlist?.items[0]?.localUrl).to.equal(undefined)
  })

  it('should restore a selected PDF page from the cached offline snapshot', async () => {
    const baseTime = new Date('2026-03-14T09:00:05.000Z')
    clock = sandbox.useFakeTimers({ now: baseTime, shouldAdvanceTime: false })
    const snapshotFile = path.join(cacheDir, 'last-snapshot.json')
    fs.writeFileSync(
      snapshotFile,
      JSON.stringify({
        snapshot_id: 'snap-pdf-page',
        schedule: {
          id: 'sched-pdf-page',
          items: [{
            id: 'window-pdf-page',
            start_at: '2026-03-14T09:00:00.000Z',
            end_at: '2026-03-14T09:30:00.000Z',
            presentation: {
              id: 'presentation-pdf-page',
              items: [{
                id: 'presentation-item-pdf-page',
                media_id: 'document-1',
                order: 0,
                duration_seconds: 15,
                page_number: 4,
                media: {
                  id: 'document-1',
                  name: 'Runbook.pdf',
                  type: 'DOCUMENT',
                  content_type: 'application/pdf',
                },
              }],
            },
          }],
        },
        media_urls: { 'document-1': 'https://cdn.example.com/runbook.pdf' },
      })
    )

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()
    await clock.tickAsync(0)

    const playlist = snapshotManager.getCurrentPlaylist()
    expect(playlist?.items[0]?.type).to.equal('pdf')
    expect(playlist?.items[0]?.pageNumber).to.equal(4)
  })

  it('should clear identity-bound cached snapshot state during hard reset', async () => {
    const snapshotFile = path.join(cacheDir, 'last-snapshot.json')
    fs.writeFileSync(
      snapshotFile,
      JSON.stringify({
        snapshot_id: 'snap-clear',
        schedule: {
          id: 'sched-clear',
          items: [],
        },
      })
    )

    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const snapshotManager = getSnapshotManager()

    expect(fs.existsSync(snapshotFile)).to.equal(true)

    snapshotManager.clearIdentityBoundState()

    expect(fs.existsSync(snapshotFile)).to.equal(false)
    expect(snapshotManager.getCurrentPlaylist()?.mode).to.equal('empty')
  })
})

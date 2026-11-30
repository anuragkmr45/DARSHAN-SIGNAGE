const { expect } = require('chai')
const sinon = require('sinon')
const { LIVE_IDS, liveFixture } = require('../../helpers/live-fixtures')
const { readLiveOccurrence } = require('../../../src/common/live-playback')
const { LivePlaybackCoordinator } = require('../../../src/main/services/live-playback-coordinator')
const { LiveAuthorityError } = require('../../../src/main/services/live-authority-client')
const RUN = '01234567-1234-4234-8234-123456789abc'
const ADMISSION = '11234567-1234-4234-8234-123456789abc'
function waitingValue() { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

describe('Normal player LIVE coordinator ownership and deadlines', () => {
  let clock, fixture, occurrence, client, cache, view, output, coordinator, callbacks, wall, enabled, state
  beforeEach(() => {
    wall = Date.now()
    clock = sinon.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    fixture = liveFixture(wall)
    occurrence = readLiveOccurrence(fixture.item, { publishId: LIVE_IDS.publish, scheduleId: LIVE_IDS.schedule, deviceId: LIVE_IDS.device })
    state = { occurrence_id: LIVE_IDS.source, availability: 'READY', enabled: true, policy_status: 'VALID', run: { id: RUN, generation: 1, state: 'RUNNING' } }
    const identity = { occurrence_id: LIVE_IDS.source, publish_id: LIVE_IDS.publish, schedule_item_id: LIVE_IDS.item,
      run_id: RUN, generation: 1, admission_id: ADMISSION, role: 'receiver', presenter_participant_id: `presenter_${RUN}` }
    client = { resetEpoch: sinon.spy(), discover: sinon.stub().callsFake(async () => ({ server_now: new Date(wall + clock.now).toISOString(),
      authority_epoch: LIVE_IDS.device, live_version: null, current: { occurrence: { ...occurrence }, state: { ...state } }, next: null, blockedWindows: [] })),
      create: sinon.stub().callsFake(async () => ({ ...identity, run_id: state.run.id, generation: state.run.generation, status: 'READY', retry_after_ms: 500 })),
      grant: sinon.stub().callsFake(async (_action, _occ, admission) => ({ ...admission, status: 'AUTHORIZED', lease_ms: 10000, window_remaining_ms: 60000 - clock.now,
        renew_after_ms: 3000, signaling: { url: 'wss://media.example.test', ticket: 'ephemeral-ticket' } })), observe: sinon.stub().resolves() }
    const proof = { preparation_id: LIVE_IDS.preparation, source_fingerprint: 'a'.repeat(64), asset_set_sha256: 'b'.repeat(64), ready: true }
    const items = [{ id: LIVE_IDS.entry, mediaId: LIVE_IDS.media, type: 'image', localPath: '/approved-file' }]
    cache = { updateDiscoveredLiveOccurrences: sinon.spy(), prepareLiveFallback: sinon.stub().resolves({ ready: true, items, proof }),
      getPreparedLiveFallback: sinon.stub(),
      getLiveFallbackPlaylist: sinon.stub().callsFake(occ => ({ mode: 'live', live: occ, publishId: occ.publishId, scheduleId: occ.scheduleId, items })),
      getScheduleNowMs: () => wall + clock.now }
    cache.getPreparedLiveFallback.returns({ ready: true, items, proof })
    callbacks = []
    view = { connect: sinon.spy((_grant, authorized, observe) => callbacks.push({ authorized, observe })), activate: sinon.stub().returns(true), destroy: sinon.stub() }
    output = { fallback: sinon.spy(), status: sinon.spy(), disposeOrdinary: sinon.stub().resolves(true), released: sinon.spy(), identityFailure: sinon.spy(), invalidated: sinon.spy() }
    enabled = true
    coordinator = new LivePlaybackCoordinator({ enabled: () => enabled, createAuthority: () => client, cache, view, output, now: () => clock.now })
  })
  afterEach(() => { coordinator.dispose(); clock.restore() })
  function begin() { coordinator.setContext(true, { mode: 'live', live: occurrence, items: [] }) }
  async function connected() {
    begin()
    await clock.tickAsync(1000)
    expect(view.connect.calledOnce).to.equal(true)
    return callbacks[0]
  }
  it('keeps an ordinary emergency presentation authoritative during display suspension', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    coordinator.setContext(true, { mode: 'emergency', items: [{ id: 'alert', type: 'message' }] })
    expect(coordinator.isOwningContent()).to.equal(false)
    output.status.resetHistory()
    view.destroy.resetHistory()
    coordinator.suspend('DISPLAY_CHANGED')
    expect(view.destroy.calledOnce, 'Pending transport must still be fenced').to.equal(true)
    expect(output.status.called, 'Non-owner LIVE status cannot clear ordinary emergency content').to.equal(false)
    expect(receiver.authorized()).to.equal(false)
  })
  it('still publishes suspension while LIVE owns the renderer', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    output.status.resetHistory()
    coordinator.suspend('DISPLAY_CHANGED')
    expect(output.status.lastCall.args[0].phase).to.equal('SUSPENDED')
    expect(receiver.authorized()).to.equal(false)
  })
  for (const [leaseMs, grantLatency] of [[6000, 0], [5000, 800]]) it(`renews a shortened ${leaseMs}ms lease before actual media cleanup with ${grantLatency}ms grant latency`, async () => {
    const url = require('url').pathToFileURL(require('path').resolve(__dirname, '../../../../darshan-media/src/controller.js')).href
    const { AdmissionController } = await new Function('url', 'return import(url)')(url)
    const removed = sinon.spy()
    const media = new AdmissionController({ now: () => clock.now, signalUrl: 'ws://127.0.0.1',
      adapter: { removeParticipant: async () => removed() }, isolate: async () => {} })
    client.grant.callsFake(async (action, _occ, admission) => {
      const timing = { generation: 1, lease_ms: leaseMs, window_remaining_ms: 60000 - clock.now }
      const result = action === 'ticket' ? media.create({ ...timing, id: ADMISSION, run_id: RUN,
        participant_id: 'owned-receiver', role: 'receiver', audio: { microphone: false, screen_share_audio: false } })
        : media.renew(ADMISSION, timing)
      await new Promise(resolve => setTimeout(resolve, grantLatency))
      const current = media.admissionView(ADMISSION)
      return { ...admission, status: 'AUTHORIZED', lease_ms: current.lease_ms, window_remaining_ms: current.window_remaining_ms,
        renew_after_ms: 3000, signaling: { url: 'wss://media.example.test', ticket: 'fixture-ticket' } }
    })
    begin(); await clock.tickAsync(2000)
    expect(view.connect.calledOnce).to.equal(true)
    const receiver = callbacks[0]
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    const discover = client.discover.getCall(0).returnValue
    client.discover.callsFake(async () => {
      await new Promise(resolve => setTimeout(resolve, 1200))
      return { ...(await discover), server_now: new Date(wall + clock.now).toISOString() }
    })
    for (let i = 0; i < 24; i++) {
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      receiver.observe({ kind: 'media-healthy', view_epoch: 'view' })
      await clock.tickAsync(500)
    }
    expect(removed.called, 'actual controller must not enter its 3000ms cleanup reserve between successful renewals').to.equal(false)
    expect(view.connect.callCount).to.equal(1)
    expect(coordinator.getStatus().phase).to.equal('LIVE')
  })
  for (const takeover of ['emergency', 'fallback', 'identity']) it(`fences a late priority renewal after ${takeover} takeover`, async () => {
    const receiver = await connected(), held = waitingValue()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    const grant = await client.grant('renew', occurrence, coordinator.admission)
    client.grant.returns(held.promise)
    coordinator.wake(); await clock.tickAsync(0)
    expect(client.grant.lastCall.args[0]).to.equal('renew')
    if (takeover === 'emergency') coordinator.setContext(true, { mode: 'emergency', items: [] })
    else if (takeover === 'identity') coordinator.resetIdentity()
    else { cache.getPreparedLiveFallback.returns({ ready: false, items: [] }); coordinator.invalidateFallback() }
    const deadline = coordinator.authorityDeadline
    held.resolve(grant); await clock.tickAsync(0)
    expect(coordinator.authorityDeadline).to.equal(deadline)
    expect(receiver.authorized()).to.equal(false)
    expect(view.connect.callCount).to.equal(1)
    expect(view.destroy.called).to.equal(true)
  })
  it('resumes discovery after renewed headroom recovers and fences a changed run', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    const grant = await client.grant('renew', occurrence, coordinator.admission)
    let short = true
    client.grant.callsFake(async () => ({ ...grant, lease_ms: short ? 5000 : 10000 }))
    client.discover.resetHistory()
    coordinator.wake(); await clock.tickAsync(0)
    expect(client.discover.called).to.equal(false)
    expect(receiver.authorized()).to.equal(true)
    short = false
    state.run = { id: LIVE_IDS.presenter, generation: 2, state: 'RUNNING' }
    coordinator.wake(); await clock.tickAsync(0)
    expect(client.discover.calledOnce).to.equal(true)
    expect(receiver.authorized()).to.equal(false)
    expect(view.destroy.called).to.equal(true)
  })
  it('keeps emergency takeover fenced while post-renewal discovery is pending', async () => {
    const receiver = await connected(), discovery = waitingValue()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    const old = await client.discover()
    client.discover.returns(discovery.promise)
    coordinator.wake(); await clock.tickAsync(0)
    expect(client.grant.lastCall.args[0]).to.equal('renew')
    coordinator.setContext(true, { mode: 'emergency', items: [] })
    discovery.resolve(old); await clock.tickAsync(0)
    expect(receiver.authorized()).to.equal(false)
    expect(coordinator.authorityDeadline).to.equal(0)
    expect(view.connect.callCount).to.equal(1)
  })
  it('immediately fences a revoked priority renewal without waiting for discovery', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    client.discover.resetHistory()
    client.grant.rejects(new LiveAuthorityError('LIVE_REVOKED', 410))
    coordinator.wake(); await clock.tickAsync(0)
    expect(client.discover.called).to.equal(false)
    expect(receiver.authorized()).to.equal(false)
    expect(view.destroy.called).to.equal(true)
    expect(coordinator.authorityDeadline).to.equal(0)
    expect(output.identityFailure.called).to.equal(false)
  })
  it('reports the existing main media-health cutoff without altering disposal or its deadline', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    output.invalidated.resetHistory()
    for (let i = 0; i < 4; i++) {
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      await clock.tickAsync(1000)
    }
    expect(output.invalidated.called).to.equal(false)
    receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
    await clock.tickAsync(1200)
    expect(output.invalidated.calledWithExactly('LIVE_MEDIA_UNAVAILABLE')).to.equal(true)
    expect(coordinator.getStatus().phase).not.to.equal('LIVE')
    expect(view.destroy.called).to.equal(true)
  })
  it('retires a never-ticketed admission after bounded 503s and automatically requests a fresh identity in the same run', async () => {
    const replacement = '21234567-1234-4234-8234-123456789abc'
    const initial = await client.create(occurrence, state.run)
    client.create.resetHistory()
    client.create.callsFake(async () => ({ ...initial, admission_id: client.create.callCount === 1 ? ADMISSION : replacement }))
    client.grant.callsFake(async (_action, _occ, admission) => {
      if (admission.admission_id === ADMISSION) throw new LiveAuthorityError('LIVE_MEDIA_UNAVAILABLE', 503)
      return { ...admission, status: 'AUTHORIZED', lease_ms: 10000, window_remaining_ms: 60000 - clock.now,
        renew_after_ms: 3000, signaling: { url: 'wss://media.example.test', ticket: 'fresh-ticket' } }
    })
    begin(); await clock.tickAsync(1000)
    expect(client.create.callCount).to.equal(1)
    expect(client.grant.called).to.equal(true)
    expect(view.connect.called).to.equal(false)
    await clock.tickAsync(13000)
    expect(client.create.callCount, 'a503 with no granted lease cannot retain a local admission forever').to.be.greaterThan(1)
    expect(view.connect.calledOnce).to.equal(true)
    expect(view.connect.firstCall.args[0]).to.include({ admission_id: replacement, run_id: RUN, generation: 1 })
    expect(output.identityFailure.called).to.equal(false)
  })
  it('fences a late first ticket after its pending admission deadline while the replacement connects', async () => {
    const replacement = '21234567-1234-4234-8234-123456789abc', held = waitingValue()
    const initial = await client.create(occurrence, state.run)
    client.create.resetHistory()
    client.create.callsFake(async () => ({ ...initial, admission_id: client.create.callCount === 1 ? ADMISSION : replacement }))
    client.grant.callsFake(async (_action, _occ, admission) => {
      const grant = { ...admission, status: 'AUTHORIZED', lease_ms: 10000, window_remaining_ms: 60000 - clock.now,
        renew_after_ms: 3000, signaling: { url: 'wss://media.example.test', ticket: 'fixture-ticket' } }
      if (admission.admission_id === ADMISSION) { await held.promise; return grant }
      return grant
    })
    try {
      begin(); await clock.tickAsync(14000)
      expect(view.connect.calledOnce, 'pending network work must not prevent bounded receiver recovery').to.equal(true)
      expect(view.connect.firstCall.args[0].admission_id).to.equal(replacement)
      held.resolve(); await clock.tickAsync(0)
      expect(view.connect.callCount, 'an obsolete first ticket cannot attach a second renderer').to.equal(1)
      expect(coordinator.getStatus().admissionId).to.equal(replacement)
      expect(output.identityFailure.called).to.equal(false)
    } finally { held.resolve(); await clock.tickAsync(0) }
  })
  it('does not mistake a responsive renderer heartbeat for ongoing healthy video', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    for (let second = 0; second < 5; second++) {
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      await clock.tickAsync(1000)
    }
    expect(receiver.authorized()).to.equal(false)
    expect(view.destroy.called).to.equal(true)
    expect(coordinator.getStatus().phase).not.to.equal('LIVE')
  })
  it('keeps one decoded static frame active while independent media health remains good', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    for (let second = 0; second < 30; second++) {
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      receiver.observe({ kind: 'media-healthy', view_epoch: 'view' })
      await clock.tickAsync(1000)
    }
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    expect(view.connect.calledOnce).to.equal(true)
  })
  it('invalidates active fallback proof and destroys the receiver before cache re-preparation', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    const held = waitingValue()
    cache.prepareLiveFallback.returns(held.promise)
    cache.getPreparedLiveFallback.returns({ ready: false, items: [] })
    coordinator.invalidateFallback()
    expect(receiver.authorized()).to.equal(false)
    expect(coordinator.getStatus().fallbackReady).to.equal(false)
    expect(output.fallback.lastCall.args[0].items).to.deep.equal([])
    held.resolve({ ready: false, items: [] })
    await clock.tickAsync(0)
  })
  it('backs idle discovery off without delaying an explicit realtime wakeup', async () => {
    client.discover.callsFake(async () => ({ server_now: new Date(wall + clock.now).toISOString(), current: null, next: null, blockedWindows: [] }))
    coordinator.setContext(true, { mode: 'default', items: [] })
    await clock.tickAsync(60000)
    expect(client.discover.callCount).to.be.at.most(6)
    const count = client.discover.callCount
    coordinator.wake()
    await clock.tickAsync(0)
    expect(client.discover.callCount).to.equal(count + 1)
  })
  it('caps idle backoff at the known next window and takes fallback ownership at its boundary', async () => {
    const startsAt = new Date(wall + 8000).toISOString()
    const next = { ...occurrence, startAt: startsAt, policy: { ...occurrence.policy, start_at: startsAt } }
    client.discover.callsFake(async () => ({ server_now: new Date(wall + clock.now).toISOString(),
      current: clock.now >= 8000 ? { occurrence: next, state } : null,
      next: clock.now < 8000 ? { occurrence: next, state } : null, blockedWindows: [] }))
    coordinator.setContext(true, { mode: 'default', items: [] })
    await clock.tickAsync(7999)
    expect(coordinator.isOwningContent()).to.equal(false)
    await clock.tickAsync(201)
    expect(coordinator.isOwningContent()).to.equal(true)
    expect(output.fallback.lastCall.args[0].mode).to.equal('live')
    expect(client.discover.callCount).to.be.at.most(5)
  })
  it('releases confirmed ordinary content before disabling LIVE instead of retaining the withdrawn owner', async () => {
    const receiver = await connected()
    enabled = false
    coordinator.setContext(true, { mode: 'default', items: [] })
    expect(receiver.authorized()).to.equal(false)
    expect(coordinator.isOwningContent()).to.equal(false)
    expect(output.released.calledOnce).to.equal(true)
  })
  it('keeps fallback until an authorized decoded frame and exact ordinary-renderer disposal ACK', async () => {
    const receiver = await connected()
    expect(view.activate.called).to.equal(false)
    const disposal = waitingValue()
    output.disposeOrdinary.returns(disposal.promise)
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    expect(output.disposeOrdinary.calledOnce).to.equal(true)
    expect(view.activate.called).to.equal(false)
    disposal.resolve(true)
    await clock.tickAsync(0)
    expect(view.activate.calledOnce).to.equal(true)
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    expect(JSON.stringify(coordinator.getStatus())).not.to.include('ephemeral-ticket')
  })
  it('refreshes server-received frame evidence while the authorized receiver stays live', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'connected', view_epoch: 'view' })
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    const initial = client.observe.callCount
    for (let second = 1; second <= 5; second++) {
      await clock.tickAsync(1000)
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      receiver.observe({ kind: 'media-healthy', view_epoch: 'view' })
      if (second < 5) expect(client.observe.callCount).to.equal(initial)
    }
    expect(client.observe.callCount).to.equal(initial + 1)
    expect(client.observe.lastCall.args[1]).to.include({ connection: 'CONNECTED', subscription: 'SUBSCRIBED', frame: 'READY' })
  })
  it('does not shorten a previously selected window by slow discovery processing', async () => {
    client.discover.callsFake(async () => {
      await new Promise(resolve => setTimeout(resolve, 3000))
      return { server_now: new Date(wall + clock.now).toISOString(), authority_epoch: LIVE_IDS.device, live_version: null,
        current: { occurrence: { ...occurrence }, state: { ...state } }, next: null, blockedWindows: [] }
    })
    begin()
    const originalBoundary = coordinator.boundary
    await clock.tickAsync(3000)
    expect(coordinator.boundary).to.equal(originalBoundary)
  })
  it('waits for a fresh discovery clock before admitting a newly discovered window', async () => {
    client.discover.callsFake(async () => {
      await new Promise(resolve => setTimeout(resolve, 3000))
      return { server_now: new Date(wall + clock.now).toISOString(), authority_epoch: LIVE_IDS.device, live_version: null,
        current: { occurrence: { ...occurrence }, state: { ...state } }, next: null, blockedWindows: [] }
    })
    coordinator.setContext(true)
    await clock.tickAsync(3000)
    expect(client.create.called).to.equal(false)
    expect(coordinator.getStatus().reason).to.equal('LIVE_TIMING_UNCERTAIN')
  })
  it('keeps the verified window through a slow renewal whose server remaining time is stamped at response', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'connected', view_epoch: 'view' })
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    for (let second = 0; second < 53; second++) {
      await clock.tickAsync(1000)
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      receiver.observe({ kind: 'media-healthy', view_epoch: 'view' })
    }
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    client.grant.callsFake(async (_action, _occ, admission) => {
      await new Promise(resolve => setTimeout(resolve, 2000))
      return { ...admission, status: 'AUTHORIZED', lease_ms: 10000, window_remaining_ms: 60000 - clock.now,
        renew_after_ms: 3000, signaling: { url: 'wss://media.example.test', ticket: 'ephemeral-ticket' } }
    })
    for (let second = 0; second < 6; second++) {
      await clock.tickAsync(second === 5 ? 500 : 1000)
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      receiver.observe({ kind: 'media-healthy', view_epoch: 'view' })
    }
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    expect(coordinator.boundary).to.equal(60000)
  })
  it('does not create an admission while exact fallback hashing is unfinished', async () => {
    const hashing = waitingValue()
    cache.prepareLiveFallback.returns(hashing.promise)
    begin()
    await clock.tickAsync(4000)
    expect(client.create.called).to.equal(false)
    expect(output.fallback.lastCall.args[0].items).to.deep.equal([])
    hashing.resolve({ ready: false, items: [], reason: 'FALLBACK_NOT_READY' })
    await clock.tickAsync(0)
    expect(coordinator.getStatus().fallbackReady).to.equal(false)
  })
  it('preempts from REST emergency discovery before a pending hash can complete and never reveals that fallback', async () => {
    const hashing = waitingValue(), refresh = waitingValue()
    cache.prepareLiveFallback.returns(hashing.promise)
    coordinator.options.refreshControl = sinon.stub().returns(refresh.promise)
    state.availability = 'EMERGENCY'
    begin(); await clock.tickAsync(1)
    expect(coordinator.getStatus().phase).to.equal('UNAVAILABLE')
    expect(coordinator.getStatus().reason).to.equal('EMERGENCY_ACTIVE')
    expect(output.fallback.lastCall.args[0].items).to.deep.equal([])
    expect(coordinator.options.refreshControl.calledOnce).to.equal(true)
    hashing.resolve({ ready: true, items: [{ id: 'old-fallback' }], proof: { ready: true } })
    await clock.tickAsync(0)
    expect(coordinator.getStatus().fallbackReady).to.equal(false)
    expect(client.create.called).to.equal(false)
    refresh.resolve({ fresh: false, playlist: { mode: 'normal', items: [] } })
  })
  it('keeps an unresolved emergency unavailable beyond the LIVE window and releases only on fresh control', async () => {
    occurrence.endAt = new Date(wall + 1000).toISOString()
    state.availability = 'EMERGENCY'
    const first = waitingValue(), second = waitingValue()
    const refresh = sinon.stub().onFirstCall().returns(first.promise).onSecondCall().returns(second.promise)
    coordinator.options.refreshControl = refresh
    client.discover.callsFake(async () => ({ server_now: new Date(wall + clock.now).toISOString(),
      current: clock.now < 1000 ? { occurrence, state } : null, next: null, blockedWindows: [] }))
    begin(); await clock.tickAsync(1200)
    expect(coordinator.isOwningContent()).to.equal(true)
    expect(output.released.called).to.equal(false)
    first.resolve({ fresh: false, playlist: { mode: 'normal', items: [] } })
    await clock.tickAsync(0)
    coordinator.wake(); await clock.tickAsync(0)
    expect(refresh.calledTwice).to.equal(true)
    second.resolve({ fresh: true, playlist: { mode: 'normal', items: [] } })
    await clock.tickAsync(0)
    expect(coordinator.isOwningContent()).to.equal(false)
    expect(output.released.calledOnce).to.equal(true)
  })
  it('does not clear a newer confirmed emergency with an older delayed normal-control response', async () => {
    const refresh = waitingValue()
    coordinator.options.refreshControl = sinon.stub().returns(refresh.promise)
    state.availability = 'EMERGENCY'
    begin(); await clock.tickAsync(600)
    const hashes = cache.prepareLiveFallback.callCount
    output.fallback.resetHistory()
    refresh.resolve({ fresh: true, playlist: { mode: 'normal', items: [] } })
    await clock.tickAsync(0)
    expect(cache.prepareLiveFallback.callCount).to.equal(hashes)
    expect(output.fallback.getCalls().every(call => call.args[0].items.length === 0)).to.equal(true)
    expect(coordinator.getStatus().reason).to.equal('EMERGENCY_ACTIVE')
    expect(coordinator.getStatus().fallbackReady).to.equal(false)
    expect(output.released.called).to.equal(false)
  })
  it('destroys LIVE on lease expiry before waiting for a large rehash and shows unavailable for post-ready corruption', async () => {
    const receiver = await connected()
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(0)
    const hashing = waitingValue(), order = []
    cache.prepareLiveFallback.callsFake(async (_occ, options) => { if (options.force) { order.push('rehash'); return await hashing.promise } return { ready: false, items: [] } })
    view.destroy.callsFake(() => order.push('destroy'))
    client.discover.rejects(new LiveAuthorityError('LIVE_AUTHORITY_UNAVAILABLE'))
    client.grant.rejects(new LiveAuthorityError('LIVE_AUTHORITY_UNAVAILABLE'))
    const pulse = setInterval(() => {
      receiver.observe({ kind: 'heartbeat', view_epoch: 'view' })
      receiver.observe({ kind: 'media-healthy', view_epoch: 'view' })
    }, 1000)
    await clock.tickAsync(9000)
    expect(receiver.authorized()).to.equal(true)
    await clock.tickAsync(1000)
    clearInterval(pulse)
    expect(order[0]).to.equal('destroy')
    expect(order).to.include('rehash')
    expect(output.fallback.lastCall.args[0].items).to.deep.equal([])
    expect(coordinator.getStatus().phase).not.to.equal('LIVE')
    hashing.resolve({ ready: false, items: [], reason: 'FALLBACK_NOT_READY' })
    await clock.tickAsync(0)
    expect(coordinator.getStatus().fallbackReady).to.equal(false)
  })
  it('rejects first-frame callbacks and late admission responses after emergency takeover', async () => {
    const late = waitingValue()
    client.create.returns(late.promise)
    begin(); await clock.tickAsync(1)
    coordinator.setContext(true, { mode: 'emergency', items: [], unavailableReason: 'EMERGENCY_CONTENT_UNAVAILABLE' })
    late.resolve({ admission_id: ADMISSION })
    await clock.tickAsync(1000)
    expect(view.connect.called).to.equal(false)
    expect(coordinator.isOwningContent()).to.equal(false)
    expect(client.grant.called).to.equal(false)
  })
  it('does not activate after a valid first frame if the window ends while disposal is pending', async () => {
    occurrence.endAt = new Date(wall + 2000).toISOString()
    const receiver = await connected()
    const disposal = waitingValue()
    output.disposeOrdinary.returns(disposal.promise)
    receiver.observe({ kind: 'first-frame', view_epoch: 'view' })
    await clock.tickAsync(1400)
    disposal.resolve(true); await clock.tickAsync(0)
    expect(view.activate.called).to.equal(false)
    expect(receiver.authorized()).to.equal(false)
    expect(output.released.called).to.equal(true)
  })
  it('fences a replaced run and never accepts the old view callback', async () => {
    const receiver = await connected()
    state.run = { id: LIVE_IDS.presenter, generation: 2, state: 'RUNNING' }
    await clock.tickAsync(3500)
    receiver.observe({ kind: 'first-frame', view_epoch: 'old' })
    await clock.tickAsync(0)
    expect(receiver.authorized()).to.equal(false)
    expect(view.activate.called).to.equal(false)
    expect(client.create.callCount).to.be.greaterThan(1)
  })
  it('treats ended-run 410 as fallback, never as deleted device or fresh pairing', async () => {
    await connected()
    client.discover.rejects(new LiveAuthorityError('LIVE_ENDED', 410))
    await clock.tickAsync(3500)
    expect(output.identityFailure.called).to.equal(false)
    expect(coordinator.getStatus().phase).not.to.equal('LIVE')
  })
  it('forwards genuine identity denial only after synchronously destroying the live view', async () => {
    await connected()
    client.discover.rejects(new LiveAuthorityError('UNAUTHORIZED', 401))
    await clock.tickAsync(3500)
    expect(output.identityFailure.called).to.equal(true)
    expect(view.destroy.calledBefore(output.identityFailure)).to.equal(true)
  })
  it('keeps all conflicting windows blocking until their separate monotonic boundaries pass', async () => {
    const first = { ...occurrence, endAt: new Date(wall + 1000).toISOString() }, second = { ...occurrence, itemId: LIVE_IDS.entry, endAt: new Date(wall + 2500).toISOString() }
    client.discover.callsFake(async () => ({ server_now: new Date(wall + clock.now).toISOString(), current: null, next: null,
      blockedWindows: [first, second].filter(item => Date.parse(item.endAt) > wall + clock.now) }))
    coordinator.setContext(true, { mode: 'normal', items: [] })
    await clock.tickAsync(1500)
    expect(coordinator.isOwningContent()).to.equal(true)
    expect(output.released.called).to.equal(false)
    await clock.tickAsync(1200)
    expect(coordinator.isOwningContent()).to.equal(false)
  })
  it('blocks LIVE without any network request when the feature gate is off', async () => {
    enabled = false
    begin(); await clock.tickAsync(5000)
    expect(client.discover.called).to.equal(false)
    expect(output.fallback.lastCall.args[0].items).to.deep.equal([])
    expect(coordinator.getStatus().reason).to.equal('LIVE_PLAYBACK_DISABLED')
  })
  it('releases a disabled LIVE owner at its boundary so later ordinary content can resume', async () => {
    enabled = false
    occurrence.endAt = new Date(wall + 1000).toISOString()
    begin(); await clock.tickAsync(1200)
    coordinator.setContext(true, { mode: 'normal', items: [] })
    expect(coordinator.isOwningContent()).to.equal(false)
    expect(output.released.calledOnce).to.equal(true)
    expect(client.discover.called).to.equal(false)
  })
  it('releases a malformed window placeholder when fresh control removes it, even with LIVE disabled', () => {
    enabled = false
    coordinator.setContext(true, { mode: 'live', items: [], unavailableReason: 'INVALID_LIVE_WINDOW' })
    expect(coordinator.isOwningContent()).to.equal(true)
    coordinator.setContext(true, { mode: 'normal', items: [] })
    expect(coordinator.isOwningContent()).to.equal(false)
    expect(client.discover.called).to.equal(false)
  })
  it('recreates identity-bound authority after fresh pairing and fences old in-flight admission callbacks', async () => {
    const create = sinon.spy(() => client)
    coordinator.dispose()
    coordinator = new LivePlaybackCoordinator({ enabled: () => true, createAuthority: create, cache, view, output, now: () => clock.now })
    const late = waitingValue()
    client.create.onFirstCall().returns(late.promise)
    begin(); await clock.tickAsync(1)
    expect(create.calledOnce).to.equal(true)
    coordinator.resetIdentity()
    begin(); await clock.tickAsync(1000)
    late.resolve({ admission_id: 'old-admission' }); await clock.tickAsync(0)
    expect(create.calledTwice).to.equal(true)
    expect(coordinator.getStatus().admissionId).not.to.equal('old-admission')
    expect(output.identityFailure.called).to.equal(false)
  })
  it('destroys the active view immediately when feature disablement occurs', async () => {
    const receiver = await connected()
    enabled = false
    coordinator.setContext(true, { mode: 'live', live: occurrence, items: [] })
    expect(receiver.authorized()).to.equal(false)
    expect(coordinator.getStatus().fallbackReady).to.equal(false)
    expect(view.destroy.callCount).to.be.greaterThan(1)
  })
  it('never auto-starts a stopped or disabled run', async () => {
    state.availability = 'ENDED'; state.run.state = 'STOPPED'
    begin(); await clock.tickAsync(5000)
    expect(client.create.called).to.equal(false)
    expect(client.grant.called).to.equal(false)
  })
})

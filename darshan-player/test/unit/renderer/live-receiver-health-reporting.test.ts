const { expect } = require('chai')
const sinon = require('sinon')
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')
const { EventEmitter } = require('events')
const { LIVE_IDS, liveFixture } = require('../../helpers/live-fixtures')
const { readLiveOccurrence } = require('../../../src/common/live-playback')
const { LivePlaybackCoordinator } = require('../../../src/main/services/live-playback-coordinator')
const { LiveReceiverLeaseClock } = require('../../../src/renderer/live-receiver-lease')
const { isLiveVideoHealthy } = require('../../../src/renderer/live-video-health')

// Execute the complete production receiver, not a copied health/timeout loop.
// Only browser/SDK boundaries are faked; observations reach the real coordinator.
const receiverCode = ts.transpileModule(fs.readFileSync(path.resolve(__dirname,
  '../../../src/renderer/live-receiver.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
class BrowserEvents {
  listeners = new Map()
  addEventListener(kind, fn, options) {
    const entries = this.listeners.get(kind) ?? []
    entries.push({ fn, once: options?.once === true }); this.listeners.set(kind, entries)
  }
  removeEventListener(kind, fn) {
    this.listeners.set(kind, (this.listeners.get(kind) ?? []).filter(entry => entry.fn !== fn))
  }
  emit(kind) {
    for (const entry of [...this.listeners.get(kind) ?? []]) {
      if (entry.once) this.removeEventListener(kind, entry.fn)
      entry.fn({ type: kind })
    }
  }
}
function renderer(grant, authorized, observe, remaining, options = {}) {
  const video = Object.assign(new BrowserEvents(), { readyState: 2, videoWidth: 1920, videoHeight: 1080,
    paused: false, ended: false, error: null, style: {}, srcObject: null,
    play: async () => undefined, pause() { this.paused = true }, requestVideoFrameCallback() { return 1 } })
  const window = Object.assign(new BrowserEvents(), { liveReceiver: undefined })
  const observations = [], rooms = [], stages = [], boundaryEvents = [], preparationPeers = []
  let subscribedTrack
  let activate
  window.liveReceiver = {
    grant: async () => {
      boundaryEvents.push({ kind: 'grant', at: performance.now() })
      return Object.prototype.hasOwnProperty.call(options, 'grantResult') ? options.grantResult :
        { ...grant, view_epoch: 'view', lease_remaining_ms: remaining() }
    },
    lease: async () => authorized() ? { view_epoch: 'view', lease_ms: remaining() } : null,
    onActivate: fn => { activate = fn; return () => { activate = undefined } },
    report: value => { observations.push({ at: performance.now(), kind: value.kind }); observe(value) },
  }
  class NativePreparationPeer {
    constructor(configuration) {
      this.configuration = configuration; preparationPeers.push(this)
      boundaryEvents.push({ kind: 'native-create', at: performance.now(), configuration })
      options.onNativeConstructor?.(this, window)
    }
    addTransceiver(kind, configuration) {
      boundaryEvents.push({ kind: 'native-add', at: performance.now(), media: kind, configuration })
      options.onNativeTransceiver?.(kind, this, window)
      return {}
    }
    close() { boundaryEvents.push({ kind: 'native-close', at: performance.now() }); this.closed = true }
  }
  class Room extends EventEmitter {
    remoteParticipants = new Map()
    constructor() { super(); rooms.push(this); boundaryEvents.push({ kind: 'room-create', at: performance.now() }) }
    async connect() {}
    async disconnect() {
      if (subscribedTrack) this.emit('TrackUnsubscribed', subscribedTrack)
    }
  }
  const modules = {
    'livekit-client': { Room, RoomEvent: new Proxy({}, { get: (_target, key) => key }),
      Track: { Source: { ScreenShare: 'screen', Microphone: 'microphone', ScreenShareAudio: 'audio' }, Kind: { Video: 'video', Audio: 'audio' } },
      LogLevel: { silent: 'silent' }, setLogLevel() {} },
    './live-receiver-lease': { LiveReceiverLeaseClock }, './live-video-health': { isLiveVideoHealthy },
  }
  vm.runInNewContext(receiverCode, { exports: {}, require: name => {
    if (!modules[name]) throw Error('Unexpected receiver dependency: ' + name)
    return modules[name]
  }, RTCPeerConnection: NativePreparationPeer, window, document: { getElementById: id => id === 'live-video' ? video : { style: {} },
    body: { appendChild() {} } }, HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
  performance, setTimeout, clearTimeout, setInterval, clearInterval,
  console: { info(value) { stages.push({ at: performance.now(), code: value.replace('DARSHAN_LIVE_RX_STAGE:', '') }) } } })
  function subscribe() {
    const native = Object.assign(new BrowserEvents(), { readyState: 'live', muted: false, enabled: true })
    const remote = { kind: 'video', mediaStreamTrack: native,
      attach(element) { element.srcObject = { getVideoTracks: () => [native] }; return element }, detach() {}, stop() {} }
    subscribedTrack = remote
    rooms[0].emit('TrackSubscribed', remote, { source: 'screen', setSubscribed() {} }, { identity: grant.presenter_participant_id })
    return native
  }
  return { video, window, observations, stages, boundaryEvents, preparationPeers, rooms, subscribe,
    unsubscribe: () => rooms[0].emit('TrackUnsubscribed', subscribedTrack),
    activate: () => activate?.(), cleanup: () => window.emit('beforeunload') }
}

describe('Production LIVE receiver media-health reporting', () => {
  let clock, coordinator, runtimes, view, client
  beforeEach(() => {
    clock = sinon.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] })
    const wall = 1700000000000, fixture = liveFixture(wall)
    const occurrence = readLiveOccurrence(fixture.item, { publishId: LIVE_IDS.publish, scheduleId: LIVE_IDS.schedule, deviceId: LIVE_IDS.device })
    const run = { id: '01234567-1234-4234-8234-123456789abc', generation: 1, state: 'RUNNING' }
    const identity = { occurrence_id: LIVE_IDS.source, publish_id: LIVE_IDS.publish, schedule_item_id: LIVE_IDS.item,
      run_id: run.id, generation: run.generation, admission_id: '11234567-1234-4234-8234-123456789abc',
      role: 'receiver', participant_id: 'receiver-owned', presenter_participant_id: 'presenter-owned' }
    client = { resetEpoch() {}, discover: async () => ({ server_now: new Date(wall + clock.now).toISOString(),
      authority_epoch: LIVE_IDS.device, live_version: null, current: { occurrence, state: { occurrence_id: LIVE_IDS.source,
        availability: 'READY', enabled: true, policy_status: 'VALID', run } }, next: null, blockedWindows: [] }),
    create: async () => ({ ...identity, status: 'READY', retry_after_ms: 500 }),
    grant: async (_action, _occurrence, admission) => ({ ...admission, status: 'AUTHORIZED', lease_ms: 10000,
      window_remaining_ms: 60000 - clock.now, renew_after_ms: 3000, signaling: { url: 'wss://fixture.invalid', ticket: 'fixture-ticket' } }),
    observe: async () => undefined }
    const proof = { preparation_id: LIVE_IDS.preparation, source_fingerprint: 'a'.repeat(64), asset_set_sha256: 'b'.repeat(64), ready: true }
    const items = [{ id: LIVE_IDS.entry, mediaId: LIVE_IDS.media, type: 'image', localPath: '/approved-fixture' }]
    const prepared = { ready: true, items, proof }
    const cache = { updateDiscoveredLiveOccurrences() {}, prepareLiveFallback: async () => prepared,
      getPreparedLiveFallback: () => prepared, getLiveFallbackPlaylist: () => ({ mode: 'live', items }), getScheduleNowMs: () => wall + clock.now }
    runtimes = []
    view = { connect: sinon.spy((...args) => runtimes.push(renderer(...args))),
      activate: () => { runtimes.at(-1).activate(); return true }, destroy: () => runtimes.at(-1)?.cleanup() }
    const output = { fallback: sinon.spy(), status: sinon.spy(), disposeOrdinary: async () => true, released() {}, identityFailure: sinon.spy() }
    coordinator = new LivePlaybackCoordinator({ enabled: () => true, createAuthority: () => client, cache, view, output, now: () => clock.now })
    coordinator.setContext(true, { mode: 'live', live: occurrence, items: [] })
  })
  afterEach(() => { coordinator.dispose(); for (const runtime of runtimes) runtime.cleanup(); clock.restore() })
  async function live() {
    await clock.tickAsync(1000)
    expect(runtimes.length).to.equal(1)
    const runtime = runtimes[0], track = runtime.subscribe()
    runtime.video.emit('loadeddata'); await clock.tickAsync(0)
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    return { runtime, track }
  }
  function unmute(track) { track.muted = false; track.emit('unmute') }
  it('distinguishes lease-null cleanup unsubscribe from an unexpected SDK unsubscribe', async () => {
    const { runtime } = await live()
    runtime.window.liveReceiver.lease = async () => null
    await clock.tickAsync(1000)
    const codes = runtime.stages.map(value => value.code)
    expect(codes).to.include('LEASE_PULSE_NULL')
    expect(codes).to.include('TRACK_UNSUBSCRIBED_AFTER_DISPOSAL')
    expect(codes).not.to.include('TRACK_UNSUBSCRIBED')
    expect(codes.indexOf('LEASE_PULSE_NULL')).to.be.lessThan(codes.indexOf('TRACK_UNSUBSCRIBED_AFTER_DISPOSAL'))
    expect(runtime.observations.filter(value => value.kind === 'failed')).to.have.length(1)
  })
  it('records an unexpected video unsubscribe before its cleanup fallout', async () => {
    const { runtime } = await live()
    runtime.unsubscribe()
    const codes = runtime.stages.map(value => value.code)
    expect(codes).to.include('VIDEO_UNSUBSCRIBED')
    expect(codes.indexOf('TRACK_UNSUBSCRIBED')).to.be.lessThan(codes.indexOf('VIDEO_UNSUBSCRIBED'))
    expect(codes.indexOf('VIDEO_UNSUBSCRIBED')).to.be.lessThan(codes.indexOf('TRACK_UNSUBSCRIBED_AFTER_DISPOSAL'))
    expect(runtime.observations.filter(value => value.kind === 'disconnected')).to.have.length(1)
  })
  it('keeps real coordinator LIVE when healthy low-rate unmute pulses fall between polling instants', async () => {
    const { runtime, track } = await live()
    track.muted = true
    // Native track healthy for100ms every2s;1s polls never see those periods.
    for (let i = 0; i < 4; i++) {
      await clock.tickAsync(i === 0 ? 500 : 1900)
      unmute(track); await clock.tickAsync(100); track.muted = true
    }
    expect(coordinator.getStatus().phase, 'genuine native healthy events must keep the actual coordinator LIVE').to.equal('LIVE')
    expect(runtime.observations.filter(value => value.kind === 'media-healthy').length,
      'production reporting must not lose every genuine native healthy event').to.be.greaterThan(0)
    expect(coordinator.getStatus().phase).to.equal('LIVE')
    expect(view.connect.callCount).to.equal(1)
  })
  it('retains the five-second dead-media cutoff despite responsive renderer heartbeats', async () => {
    const { track } = await live()
    track.muted = true
    await clock.tickAsync(5200)
    expect(coordinator.getStatus().phase).not.to.equal('LIVE')
  })
  it('does not report an unmute as healthy before a decoded frame or with paused/ended/error media', async () => {
    await clock.tickAsync(1000)
    const runtime = runtimes[0], track = runtime.subscribe()
    unmute(track)
    expect(runtime.observations.some(value => value.kind === 'media-healthy')).to.equal(false)
    runtime.video.emit('loadeddata'); await clock.tickAsync(0)
    for (const condition of [{ paused: true }, { ended: true }, { error: {} }, { readyState: 1 }, { videoWidth: 0 }]) {
      Object.assign(runtime.video, { paused: false, ended: false, error: null, readyState: 2, videoWidth: 1920 }, condition)
      const count = runtime.observations.length
      unmute(track)
      expect(runtime.observations.length).to.equal(count)
    }
  })
  it('removes native/element listeners on cleanup and ignores late captured events', async () => {
    const { runtime, track } = await live()
    const captured = [...track.listeners.get('unmute') ?? []].map(entry => entry.fn)
    expect(captured.length, 'native unmute listener is required').to.equal(1)
    runtime.cleanup()
    expect((track.listeners.get('unmute') ?? []).length).to.equal(0)
    expect((runtime.video.listeners.get('playing') ?? []).some(entry => captured.includes(entry.fn))).to.equal(false)
    const count = runtime.observations.length
    for (const callback of captured) callback()
    unmute(track); runtime.video.emit('playing')
    expect(runtime.observations.length).to.equal(count)
  })
  it('fences a replaced native track even if an old listener is already queued', async () => {
    const { runtime, track } = await live()
    const captured = [...track.listeners.get('unmute') ?? []].map(entry => entry.fn)
    const replacement = runtime.subscribe(), count = runtime.observations.length
    for (const callback of captured) callback()
    expect(runtime.observations.length).to.equal(count)
    expect((track.listeners.get('unmute') ?? []).length).to.equal(0)
    unmute(replacement)
    expect(runtime.observations.length, 'replacement must decode before media health').to.equal(count)
    runtime.video.emit('loadeddata')
    unmute(replacement)
    expect(runtime.observations.at(-1).kind).to.equal('media-healthy')
  })
  it('cannot extend an expired authority lease with otherwise healthy native events', async () => {
    const { runtime, track } = await live()
    const captured = [...track.listeners.get('unmute') ?? []].map(entry => entry.fn)
    client.grant = async () => { throw Error('Controlled authority transport loss') }
    for (let i = 0; i < 11; i++) { unmute(track); await clock.tickAsync(1000) }
    expect(coordinator.getStatus().phase).not.to.equal('LIVE')
    const count = runtime.observations.length
    for (const callback of captured) callback()
    expect(runtime.observations.length).to.equal(count)
  })
  it('does not let native health events revive revoked coordinator authority', async () => {
    const { runtime, track } = await live()
    const captured = [...track.listeners.get('unmute') ?? []].map(entry => entry.fn)
    coordinator.setContext(false, null)
    const count = runtime.observations.length
    for (const callback of captured) callback()
    unmute(track)
    expect(runtime.observations.length).to.equal(count)
    expect(coordinator.getStatus().phase).not.to.equal('LIVE')
  })
})


describe('Production LIVE receiver native preparation before authority delivery', () => {
  let clock, runtime
  const grant = { presenter_participant_id: 'presenter-owned', signaling: { url: 'wss://fixture.invalid', ticket: 'fixture-ticket' } }
  beforeEach(() => { clock = sinon.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] }) })
  afterEach(() => { runtime?.cleanup(); runtime = undefined; clock.restore() })
  it('closes credential-free recvonly preparation before requesting a fresh grant and measuring its lease', async () => {
    runtime = renderer(grant, () => true, () => {}, () => 4000, {
      onNativeTransceiver(kind) { if (kind === 'video') clock.tick(6000) },
    })
    await clock.tickAsync(0)
    const events = runtime.boundaryEvents
    expect(events.map(v => v.kind)).to.deep.equal(['native-create', 'native-add', 'native-add', 'native-close', 'grant', 'room-create'])
    expect(events[0].configuration).to.deep.equal({ iceServers: [] })
    expect(events.filter(v => v.kind === 'native-add').map(v => [v.media, v.configuration])).to.deep.equal([
      ['audio', { direction: 'recvonly' }], ['video', { direction: 'recvonly' }],
    ])
    expect(events.find(v => v.kind === 'native-close').at).to.equal(6000)
    expect(events.find(v => v.kind === 'grant').at).to.equal(6000)
    expect(runtime.preparationPeers[0].closed).to.equal(true)
    expect(runtime.rooms).to.have.length(1)
    expect(runtime.observations.some(v => v.kind === 'failed')).to.equal(false)
    expect(runtime.stages.map(v => v.code)).not.to.include('LEASE_PULSE_LATE')
  })
  it('closes a partially prepared peer after a native error without requesting authority or connecting a room', async () => {
    runtime = renderer(grant, () => true, () => {}, () => 10000, {
      onNativeTransceiver() { throw Error('controlled native initialization failure') },
    })
    await clock.tickAsync(0)
    expect(runtime.preparationPeers[0].closed).to.equal(true)
    expect(runtime.boundaryEvents.map(v => v.kind)).to.deep.equal(['native-create', 'native-add', 'native-close'])
    expect(runtime.rooms).to.have.length(0)
    expect(runtime.stages.map(v => v.code)).to.include('CONNECT_FAILED')
  })
  it('closes preparation and never requests a grant if the receiver unloads during native work', async () => {
    runtime = renderer(grant, () => true, () => {}, () => 10000, {
      onNativeTransceiver(_kind, _peer, window) { window.emit('beforeunload') },
    })
    await clock.tickAsync(0)
    expect(runtime.preparationPeers[0].closed).to.equal(true)
    expect(runtime.boundaryEvents.some(v => v.kind === 'grant')).to.equal(false)
    expect(runtime.rooms).to.have.length(0)
    expect(runtime.stages.map(v => v.code)).to.include('DISPOSE_BEFORE_UNLOAD')
  })
  it('fails closed if the current main-process grant is unavailable after preparation', async () => {
    runtime = renderer(grant, () => false, () => {}, () => 0, { grantResult: null })
    await clock.tickAsync(0)
    expect(runtime.preparationPeers[0].closed).to.equal(true)
    expect(runtime.boundaryEvents.filter(v => v.kind === 'grant')).to.have.length(1)
    expect(runtime.rooms).to.have.length(0)
    expect(runtime.stages.map(v => v.code)).to.include('GRANT_UNAVAILABLE')
    expect(runtime.observations).to.have.length(0)
  })
})

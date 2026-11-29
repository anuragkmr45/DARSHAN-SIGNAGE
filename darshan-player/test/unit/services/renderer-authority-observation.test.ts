const { expect } = require('chai')
const sinon = require('sinon')
const { EventEmitter } = require('events')
const { ContentOwner } = require('../../../src/main/services/playback/content-owner')
const { createAuthorityObservationHandler, createOrdinaryDisposalHandler, fenceLostRenderer, registerRendererWindowLifecycle, restoreOrCreateMainWindow, scheduleRendererRestart } = require('../../../src/main/services/playback/renderer-authority-observation')

describe('Retained process close and second-launch recovery', () => {
  for (const destroyed of [false, true]) it(`recreates a ${destroyed ? 'destroyed' : 'missing'} window only after initial startup completes`, () => {
    let startupFinished = false
    let current = destroyed ? { isDestroyed: () => true } : null
    const replacement = { isDestroyed: () => false, isMinimized: () => false, focus: sinon.spy() }
    const create = sinon.spy(() => { current = replacement })
    const deps = { getWindow: () => current, canCreate: () => startupFinished, createWindow: create }
    restoreOrCreateMainWindow(deps)
    expect(create.called).to.equal(false)
    startupFinished = true
    restoreOrCreateMainWindow(deps)
    expect(create.calledOnce).to.equal(true)
    restoreOrCreateMainWindow(deps)
    expect(create.calledOnce, 'a repeated second launch reuses the synchronous factory result').to.equal(true)
    expect(replacement.focus.calledOnce).to.equal(true)
  })
  it('preserves restore and focus for the existing window', () => {
    const current = { isDestroyed: () => false, isMinimized: () => true, restore: sinon.spy(), focus: sinon.spy() }
    const create = sinon.spy()
    restoreOrCreateMainWindow({ getWindow: () => current, canCreate: () => false, createWindow: create })
    expect(current.restore.calledOnce).to.equal(true)
    expect(current.focus.calledOnce).to.equal(true)
    expect(create.called).to.equal(false)
  })
  it('rechecks the current window after restore closes the captured window', () => {
    let current
    const old = { isDestroyed: () => false, isMinimized: () => true, restore: () => { current = null }, focus: sinon.spy() }
    current = old
    const create = sinon.spy()
    restoreOrCreateMainWindow({ getWindow: () => current, canCreate: () => true, createWindow: create })
    expect(old.focus.called).to.equal(false)
    expect(create.calledOnce).to.equal(true)
  })
})

describe('Renderer authority IPC window lifecycle', () => {
  let owner, window, current, pending, observation, deps, handler, ipc
  beforeEach(() => {
    owner = new ContentOwner()
    window = { isDestroyed: () => false, webContents: { id: 9, isDestroyed: () => false } }
    current = window
    owner.attach(window)
    const contentEpoch = owner.advance('ordinary')
    pending = { requestId: 'request', contentEpoch, senderId: 9, control: {}, key: 'key' }
    observation = { requestId: 'request', contentEpoch, selection: { kind: 'empty' }, ready: false }
    deps = { getWindow: () => current, getPending: () => pending, owner,
      loadSnapshot: async () => ({ acknowledgeRendererSelection: deps.ack }),
      loadDefault: async () => ({ getCurrent: () => ({ media_id: '11111111-1111-4111-8111-111111111111', version: 'v1' }) }),
      matchesItem: () => true, ack: sinon.stub().returns(true), sendHeartbeat: sinon.stub().resolves(), onError: sinon.spy() }
    handler = createAuthorityObservationHandler(deps)
    ipc = new EventEmitter()
    ipc.on('playback-control:observed', handler)
  })
  it('accepts current IPC evidence once and rejects duplicate, foreign sender and stale request', async () => {
    await handler({ sender: { id: 9 } }, observation)
    await handler({ sender: window.webContents }, { ...observation, requestId: 'old' })
    expect(deps.ack.called).to.equal(false)
    // Exercise the same EventEmitter registration shape used by ipcMain.
    ipc.emit('playback-control:observed', { sender: window.webContents }, observation)
    await new Promise(resolve => setImmediate(resolve))
    await handler({ sender: window.webContents }, observation)
    expect(deps.ack.calledOnce).to.equal(true)
    expect(deps.sendHeartbeat.calledOnce).to.equal(true)
  })
  for (const loss of ['closed', 'replaced', 'webContents destroyed']) {
    it(`rejects a late observation after ${loss} during snapshot service loading`, async () => {
      let release
      deps.loadSnapshot = () => new Promise(resolve => { release = resolve })
      const waiting = createAuthorityObservationHandler(deps)({ sender: window.webContents }, observation)
      if (loss === 'closed') { fenceLostRenderer(window, current, owner, () => { pending = undefined }); current = null }
      if (loss === 'replaced') current = { ...window, webContents: { ...window.webContents, id: 10 } }
      if (loss === 'webContents destroyed') window.webContents.isDestroyed = () => true
      release({ acknowledgeRendererSelection: deps.ack })
      await waiting
      expect(deps.ack.called).to.equal(false)
      expect(deps.sendHeartbeat.called).to.equal(false)
    })
  }
  it('rechecks window loss during default loading and blocks ordinary epochs synchronously', async () => {
    let release
    deps.loadDefault = () => new Promise(resolve => { release = resolve })
    const oldEpoch = owner.getEpoch()
    const waiting = createAuthorityObservationHandler(deps)({ sender: window.webContents }, { ...observation, selection: { kind: 'default', media_id: '11111111-1111-4111-8111-111111111111', version: 'v1' } })
    await Promise.resolve()
    expect(fenceLostRenderer(window, current, owner, () => { pending = undefined })).to.equal(true)
    expect(owner.accepts(9, oldEpoch)).to.equal(false)
    release({ getCurrent: () => ({ media_id: '11111111-1111-4111-8111-111111111111', version: 'v1' }) })
    await waiting
    expect(deps.ack.called).to.equal(false)
  })
  it('ignores stale window-loss callbacks and contains heartbeat failures', async () => {
    expect(fenceLostRenderer({ ...window }, current, owner, () => { pending = undefined })).to.equal(false)
    expect(owner.accepts(9, observation.contentEpoch)).to.equal(true)
    deps.sendHeartbeat.rejects(new Error('offline'))
    await handler({ sender: window.webContents }, observation)
    expect(deps.ack.calledOnce).to.equal(true)
    expect(deps.onError.calledOnce).to.equal(true)
  })
  it('TD-45 a hung ordinary renderer gets bounded current-window recovery without a false disposal receipt', async () => {
    const clock = sinon.useFakeTimers()
    let observed
    const acknowledge = sinon.stub().returns(true), heartbeat = sinon.stub().resolves()
    window.webContents.setAudioMuted = sinon.spy()
    window.webContents.send = sinon.spy()
    window.destroy = sinon.spy()
    const replacement = { ...window, webContents: { ...window.webContents, id: 10 } }
    const recreate = sinon.spy(() => { current = replacement; owner.attach(replacement) })
    const recover = sinon.spy(() => scheduleRendererRestart(1000, {
      getWindow: () => current, clearWindow: () => { current = null }, createWindow: recreate,
    }))
    ipc.on('authority-fenced', createOrdinaryDisposalHandler({ getWindow: () => current, owner,
      hasCurrentRendererEvidence: () => false, acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat,
      recoverWindow: recover, onError: error => { observed = error } }))
    try {
      ipc.emit('authority-fenced', {})
      expect(window.webContents.setAudioMuted.calledOnceWithExactly(true)).to.equal(true)
      const request = window.webContents.send.lastCall.args[1]
      await clock.tickAsync(1499)
      expect(recover.called).to.equal(false)
      await clock.tickAsync(1)
      expect(recover.calledOnceWithExactly(window)).to.equal(true)
      expect(owner.getOwner()).to.equal('blocked')
      expect(acknowledge.called).to.equal(false)
      expect(heartbeat.called).to.equal(false)
      expect(owner.acknowledge(9, request)).to.equal(false)
      await clock.tickAsync(1000)
      expect(window.destroy.calledOnce).to.equal(true)
      expect(recreate.calledOnce).to.equal(true)
      expect(current).to.equal(replacement)
      expect(observed).to.equal(undefined)
    } finally { clock.restore() }
  })
  it('TD-45 high recovery backoff cannot leave withdrawn ordinary pixels visible after disposal timeout', async () => {
    const { ExponentialBackoff } = require('../../../src/common/utils')
    const clock = sinon.useFakeTimers()
    const backoff = new ExponentialBackoff(1000, 60000, 10)
    for (let attempt = 0; attempt < 10; attempt++) backoff.getDelay()
    let visible = true
    window.hide = sinon.spy(() => { visible = false })
    window.destroy = sinon.spy()
    window.webContents.setAudioMuted = sinon.spy(); window.webContents.send = sinon.spy()
    const acknowledge = sinon.spy(), heartbeat = sinon.stub().resolves(), recreate = sinon.spy()
    const waiting = createOrdinaryDisposalHandler({ getWindow: () => current, owner, hasCurrentRendererEvidence: () => false,
      acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat, onError: error => { throw error },
      recoverWindow: () => scheduleRendererRestart(backoff.getDelay(), {
        getWindow: () => current, clearWindow: () => { current = null }, createWindow: recreate, retireImmediately: true,
      }) })({})
    try {
      await clock.tickAsync(1500)
      await waiting
      expect(visible, 'old pixels must retire before the exhausted 60-second restart delay').to.equal(false)
      expect(window.hide.calledOnce).to.equal(true)
      expect(window.destroy.called).to.equal(false)
      expect(recreate.called).to.equal(false)
      expect(acknowledge.called).to.equal(false)
      expect(heartbeat.called).to.equal(false)
      // A healthy replacement arriving during the delay is never retired by
      // this old window's pending restart callback.
      const replacement = { ...window, hide: sinon.spy(), destroy: sinon.spy(), webContents: { ...window.webContents, id: 10 } }
      current = replacement; owner.attach(replacement); owner.advance('ordinary')
      await clock.tickAsync(60000)
      expect(replacement.hide.called).to.equal(false)
      expect(replacement.destroy.called).to.equal(false)
      expect(recreate.called).to.equal(false)
    } finally { clock.restore() }
  })
  it('TD-45 an obsolete ordinary disposal cannot restart or block a healthy replacement window', async () => {
    const clock = sinon.useFakeTimers()
    window.webContents.setAudioMuted = sinon.spy(); window.webContents.send = sinon.spy()
    const recover = sinon.spy(), acknowledge = sinon.spy(), heartbeat = sinon.stub().resolves()
    const waiting = createOrdinaryDisposalHandler({ getWindow: () => current, owner, hasCurrentRendererEvidence: () => false,
      acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat, recoverWindow: recover, onError: error => { throw error } })({})
    try {
      const replacement = { ...window, webContents: { ...window.webContents, id: 10 } }
      current = replacement; owner.attach(replacement)
      const replacementEpoch = owner.advance('ordinary')
      await clock.tickAsync(2500)
      await waiting
      expect(recover.called).to.equal(false)
      expect(acknowledge.called).to.equal(false)
      expect(heartbeat.called).to.equal(false)
      expect(owner.accepts(10, replacementEpoch)).to.equal(true)
    } finally { clock.restore() }
  })
  it('TD-45 canceled disposal A cannot retire same-window ordinary B while B awaits its own ACK', async () => {
    const clock = sinon.useFakeTimers()
    window.webContents.setAudioMuted = sinon.spy(); window.webContents.send = sinon.spy()
    const recover = sinon.spy(), acknowledge = sinon.stub().returns(true), heartbeat = sinon.stub().resolves()
    const dispose = createOrdinaryDisposalHandler({ getWindow: () => current, owner, hasCurrentRendererEvidence: () => false,
      acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat, recoverWindow: recover, onError: error => { throw error } })
    const a = { revision: 'A' }, b = { revision: 'B' }
    const first = dispose(a)
    let second
    try {
      await clock.tickAsync(500)
      second = dispose(b)
      const requestB = window.webContents.send.lastCall.args[1]
      await first
      expect(recover.called, 'A must leave the newer ordinary disposal responsible for its own timeout').to.equal(false)
      expect(owner.getEpoch()).to.equal(requestB.contentEpoch)
      expect(owner.getOwner()).to.equal('ordinary')
      expect(owner.acknowledge(9, requestB)).to.equal(true)
      await second
      expect(acknowledge.calledOnceWithExactly(b, requestB.contentEpoch)).to.equal(true)
      expect(heartbeat.calledOnce).to.equal(true)
      expect(recover.called).to.equal(false)
    } finally {
      owner.advance('blocked')
      await Promise.all([first, second])
      clock.restore()
    }
  })
  it('TD-45 current disposal ACK reports actual clearance and unmutes without recovery', async () => {
    window.webContents.setAudioMuted = sinon.spy(); window.webContents.send = sinon.spy()
    const recover = sinon.spy(), acknowledge = sinon.stub().returns(true), heartbeat = sinon.stub().resolves(), control = {}
    const waiting = createOrdinaryDisposalHandler({ getWindow: () => current, owner, hasCurrentRendererEvidence: () => false,
      acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat, recoverWindow: recover, onError: error => { throw error } })(control)
    const request = window.webContents.send.lastCall.args[1]
    expect(owner.acknowledge(9, request)).to.equal(true)
    await waiting
    expect(acknowledge.calledOnceWithExactly(control, request.contentEpoch)).to.equal(true)
    expect(heartbeat.calledOnce).to.equal(true)
    expect(window.webContents.setAudioMuted.lastCall.args).to.deep.equal([false])
    expect(recover.called).to.equal(false)
  })
  it('TD-45 current installed renderer evidence suppresses an obsolete missing-ACK recovery', async () => {
    const clock = sinon.useFakeTimers()
    window.webContents.setAudioMuted = sinon.spy(); window.webContents.send = sinon.spy()
    const recover = sinon.spy(), acknowledge = sinon.spy(), heartbeat = sinon.stub().resolves()
    const waiting = createOrdinaryDisposalHandler({ getWindow: () => current, owner, hasCurrentRendererEvidence: epoch => epoch === owner.getEpoch(),
      acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat, recoverWindow: recover, onError: error => { throw error } })({})
    try {
      const epoch = owner.advance('ordinary') // Healthy newer ordinary selection in this same window.
      await clock.tickAsync(1500)
      await waiting
      expect(recover.called).to.equal(false)
      expect(owner.getEpoch()).to.equal(epoch)
      expect(acknowledge.called).to.equal(false)
      expect(heartbeat.called).to.equal(false)
    } finally { clock.restore() }
  })
  it('TD-45 ordinary disposal cancellation cannot retire a superseding LIVE fallback owner', async () => {
    const clock = sinon.useFakeTimers()
    window.webContents.setAudioMuted = sinon.spy(); window.webContents.send = sinon.spy()
    const recover = sinon.spy(), acknowledge = sinon.spy(), heartbeat = sinon.stub().resolves()
    const waiting = createOrdinaryDisposalHandler({ getWindow: () => current, owner, hasCurrentRendererEvidence: () => false,
      acknowledgeDisposal: acknowledge, sendHeartbeat: heartbeat, recoverWindow: recover, onError: error => { throw error } })({})
    try {
      owner.advance('live-fallback')
      await waiting
      expect(recover.called).to.equal(false)
      expect(owner.getOwner()).to.equal('live-fallback')
      expect(acknowledge.called).to.equal(false)
    } finally { clock.restore() }
  })
  it('TD-45 registered crash hook fences ordinary reports before bounded destroy and renderer recreation', () => {
    const clock = sinon.useFakeTimers()
    try {
      const original = Object.assign(new EventEmitter(), window)
      original.webContents = Object.assign(new EventEmitter(), window.webContents)
      original.destroy = sinon.spy(() => original.emit('closed'))
      current = original
      const epoch = owner.getEpoch(), clear = sinon.spy(() => { pending = undefined })
      const replacement = { ...window, webContents: { ...window.webContents, id: 10 } }
      const recreate = sinon.spy(() => { current = replacement; owner.attach(replacement) })
      registerRendererWindowLifecycle(original, { getWindow: () => current, owner, clearPending: clear,
        onClosed: () => { current = null },
        onCrash: () => scheduleRendererRestart(1000, { getWindow: () => current, clearWindow: () => { current = null }, createWindow: recreate }) })
      original.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      expect(owner.accepts(9, epoch)).to.equal(false)
      expect(pending).to.equal(undefined)
      clock.tick(999)
      expect(recreate.called).to.equal(false)
      clock.tick(1)
      expect(original.destroy.calledOnce).to.equal(true)
      expect(recreate.calledOnce).to.equal(true)
      expect(current).to.equal(replacement)
      const replacementEpoch = owner.advance('ordinary')
      original.emit('closed')
      original.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      clock.tick(1000)
      expect(recreate.calledOnce).to.equal(true)
      expect(owner.accepts(10, replacementEpoch)).to.equal(true)
      expect(owner.acknowledge(9, { contentEpoch: epoch, requestId: 'request' })).to.equal(false)
    } finally { clock.restore() }
  })
  it('TD-45 an obsolete duplicate crash timer cannot destroy the healthy window created by an earlier recovery', () => {
    const clock = sinon.useFakeTimers()
    try {
      const first = { destroy: sinon.spy() }, healthy = { destroy: sinon.spy() }
      let active = first
      const create = sinon.spy(() => { active = healthy })
      const recovery = { getWindow: () => active, clearWindow: () => { active = null }, createWindow: create }
      scheduleRendererRestart(1000, recovery)
      scheduleRendererRestart(2000, recovery)
      clock.tick(1000)
      expect(first.destroy.calledOnce).to.equal(true)
      expect(active).to.equal(healthy)
      clock.tick(1000)
      expect(healthy.destroy.called).to.equal(false)
      expect(create.calledOnce).to.equal(true)
      expect(active).to.equal(healthy)
    } finally { clock.restore() }
  })
})

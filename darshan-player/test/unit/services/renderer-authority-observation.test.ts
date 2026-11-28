const { expect } = require('chai')
const sinon = require('sinon')
const { EventEmitter } = require('events')
const { ContentOwner } = require('../../../src/main/services/playback/content-owner')
const { createAuthorityObservationHandler, fenceLostRenderer, registerRendererWindowLifecycle, scheduleRendererRestart } = require('../../../src/main/services/playback/renderer-authority-observation')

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

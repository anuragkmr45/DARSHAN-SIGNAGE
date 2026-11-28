const { expect } = require('chai')
const sinon = require('sinon')
const { EventEmitter } = require('events')
const { ContentOwner } = require('../../../src/main/services/playback/content-owner')
const { createAuthorityObservationHandler, fenceLostRenderer } = require('../../../src/main/services/playback/renderer-authority-observation')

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
})

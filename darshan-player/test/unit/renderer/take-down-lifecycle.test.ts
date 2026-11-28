const { expect } = require('chai')
const sinon = require('sinon')

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('Take Down renderer lifecycle', () => {
  it('acknowledges disposal IPC only after scheduled cleanup, DOM removal, and fallback hiding', () => {
    const { Player } = require('../../../src/renderer/player')
    const player = Object.create(Player.prototype), previousWindow = global.window
    let receive
    const cleanup = sinon.spy(), hide = sinon.spy()
    const media = { firstChild: undefined, classList: { toggle() {} } }
    const node = { tagName: 'VIDEO', pause: sinon.spy(), load: sinon.spy(), removeAttribute() {},
      remove: () => { media.firstChild = undefined }, querySelectorAll: () => [] }
    media.firstChild = node
    const request = { contentEpoch: 'new-epoch', requestId: 'request' }
    const acknowledge = sinon.spy(value => {
      expect(value).to.equal(request)
      expect(cleanup.calledOnce).to.equal(true)
      expect(node.pause.called).to.equal(true)
      expect(media.firstChild).to.equal(undefined)
      expect(hide.calledOnce).to.equal(true)
      expect(player.activeContentEpoch).to.equal(undefined)
    })
    Object.assign(player, { mediaContainer: media, playbackSession: 1, activeContentEpoch: 'old-epoch',
      activeSlotPlaybacks: new Map(), deferredPlayback: { clear() {} }, currentCleanup: cleanup,
      defaultMediaPlayer: { hide }, reportActivePlayback() {}, log() {} })
    global.window = { darshan: { onContentDisposal: listener => { receive = listener }, acknowledgeContentDisposal: acknowledge } }
    try {
      player.setupIPC()
      receive(request)
      expect(acknowledge.calledOnce).to.equal(true)
      expect(player.playbackSession).to.equal(2)
    } finally { global.window = previousWindow }
  })

  for (const mediaType of ['image', 'video']) it(`TD-42 ignores a late ${mediaType} failure after a newer playback session replaced it`, async () => {
    const { Player } = require('../../../src/renderer/player')
    const player = Object.create(Player.prototype)
    const image = deferred(), replacement = {}, cleanup = sinon.spy()
    Object.assign(player, { latestStatus: { contentEpoch: 'epoch' }, playbackSession: 0,
      activeSlotPlaybacks: new Map(), log: sinon.spy(), clearTopLevelRecoveryTimer() {}, abortTopLevelRender() {},
      reportActivePlayback() {}, getItemCompatibility: () => ({ status: 'PLAYABLE_NOW' }),
      resolveSingleItemResumeDecision: async () => ({}), buildPlaybackProgressContext: () => ({}), renderImage: () => image.promise, renderVideo: () => image.promise,
      getSceneDefinition: () => ({}), renderScene: () => ({ element: replacement, cleanup }), showElement: sinon.spy() })
    const pending = player.playMedia({ id: 'A', type: mediaType }, { contentEpoch: 'epoch' })
    await Promise.resolve()
    await player.playMedia({ id: 'B', type: 'scene' }, { contentEpoch: 'epoch' })
    image.reject(new Error('old image failed'))
    await pending
    expect(player.currentElement).to.equal(replacement)
    expect(player.showElement.calledOnceWith(replacement, cleanup, undefined)).to.equal(true)
    expect(cleanup.called).to.equal(false)
  })

  it('TD-43 applies a newer default presentation immediately during schedule activation', () => {
    const { Player } = require('../../../src/renderer/player')
    const player = Object.create(Player.prototype)
    Object.assign(player, { ignoreFallbackStatusUntil: Date.now() + 2000,
      showContentUnavailable() {}, log() {}, clearScheduledPlayback: sinon.spy(), setActiveSource: sinon.spy() })
    player.updateContentSource({ state: 'PAIRED_RUNTIME', mode: 'default', online: true })
    expect(player.setActiveSource.calledWith('default')).to.equal(true)
    expect(player.clearScheduledPlayback.calledOnce).to.equal(true)
  })

  it('TD-43 clear-active reapplies the latest accepted presentation', () => {
    const { Player } = require('../../../src/renderer/player')
    const player = Object.create(Player.prototype), previousWindow = global.window
    let playback
    const latest = { state: 'PAIRED_RUNTIME', mode: 'default', contentEpoch: 'epoch', online: true }
    Object.assign(player, { latestStatus: latest, deferredPlayback: { clear() {} }, log() {},
      clearScheduledPlayback: sinon.spy(), updateContentSource: sinon.spy() })
    global.window = { darshan: { onPlaybackUpdate: listener => { playback = listener } } }
    try {
      player.setupIPC()
      playback({ type: 'clear-active', contentEpoch: 'epoch' })
      expect(player.updateContentSource.calledOnceWith(latest)).to.equal(true)
      playback({ type: 'clear-active', contentEpoch: 'obsolete' })
      expect(player.updateContentSource.calledOnce).to.equal(true)
    } finally { global.window = previousWindow }
  })

  it('TD-44 does not acquire a loading task after disposal during local file read', async () => {
    const { PdfPlaybackController } = require('../../../src/renderer/pdf-playback')
    const previousWindow = global.window
    const read = deferred(), getDocument = sinon.spy()
    global.window = { darshan: { readPdfData: () => read.promise } }
    try {
      const controller = new PdfPlaybackController({}, 'file:///owned/a.pdf', {}, 1, {}, async () => ({ getDocument }))
      const loading = controller.loadDocument().catch(() => undefined)
      await Promise.resolve()
      controller.dispose()
      read.resolve(new ArrayBuffer(4))
      await loading
      expect(getDocument.called).to.equal(false)
    } finally { global.window = previousWindow }
  })

  it('TD-44 cleans a page arriving after disposal without rendering or reserving raster memory', async () => {
    const { PdfPlaybackController } = require('../../../src/renderer/pdf-playback')
    const page = deferred(), cleanup = sinon.spy(), render = sinon.spy()
    const controller = new PdfPlaybackController({}, 'owned.pdf', {}, 1, {})
    controller.documentProxy = { numPages: 1, getPage: () => page.promise }
    const pending = controller.render()
    await Promise.resolve()
    controller.dispose()
    page.resolve({ cleanup, render, getViewport: () => ({ width: 10, height: 10 }) })
    await pending
    expect(render.called).to.equal(false)
    expect(cleanup.calledOnce).to.equal(true)
    expect(controller.reservedPixels).to.equal(0)
  })

  it('TD-44 destroys a document acquired after its loading task was disposed', async () => {
    const { PdfPlaybackController } = require('../../../src/renderer/pdf-playback')
    const document = deferred(), destroyDocument = sinon.stub().resolves(), destroyTask = sinon.stub().resolves()
    const controller = new PdfPlaybackController({}, 'owned.pdf', {}, 1, {}, async () => ({
      getDocument: () => ({ promise: document.promise, destroy: destroyTask }),
    }))
    const pending = controller.loadDocument().catch(() => undefined)
    await Promise.resolve()
    await Promise.resolve()
    controller.dispose()
    document.resolve({ numPages: 1, destroy: destroyDocument })
    await pending
    expect(destroyTask.calledOnce).to.equal(true)
    expect(destroyDocument.calledOnce).to.equal(true)
    expect(controller.documentProxy).to.equal(undefined)
  })

  it('TD-44 same-size resize preserves an in-flight frame commit and contains cleanup errors', async () => {
    const { PdfPlaybackController } = require('../../../src/renderer/pdf-playback')
    const previousWindow = global.window, previousDocument = global.document
    const rendered = deferred(), drawImage = sinon.spy()
    const context = { setTransform() {}, clearRect() {}, drawImage }
    const canvas = { style: {}, getContext: () => context }
    const page = { getViewport: () => ({ width: 10, height: 10 }),
      render: () => ({ promise: rendered.promise }), cleanup() { throw new Error('cleanup failed') } }
    const container = { getBoundingClientRect: () => ({ width: 10, height: 10 }), setAttribute() {}, dispatchEvent() {} }
    global.window = { devicePixelRatio: 1 }
    global.document = { createElement: () => ({ getContext: () => context }) }
    try {
      const controller = new PdfPlaybackController(container, 'owned.pdf', canvas, 1, {})
      controller.documentProxy = { numPages: 1, getPage: async () => page }
      const first = controller.render()
      await Promise.resolve(); await Promise.resolve()
      await controller.render()
      rendered.resolve()
      await first
      expect(drawImage.calledOnce).to.equal(true)
      controller.dispose()
      expect(controller.reservedPixels).to.equal(0)
    } finally { global.window = previousWindow; global.document = previousDocument }
  })
})

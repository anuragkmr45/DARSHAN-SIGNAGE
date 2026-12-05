const { expect } = require('chai')
const sinon = require('sinon')

class PdfReadinessNode extends EventTarget {
  style = {}
  dataset = {}
  attributes = {}
  children = []
  parentElement
  tagName
  classList = { toggle() {} }
  constructor(tag = 'div') { super(); this.tagName = tag.toUpperCase() }
  get firstChild() { return this.children[0] }
  setAttribute(k, v) { this.attributes[k] = v }
  getAttribute(k) { return this.attributes[k] ?? null }
  appendChild(n) { n.parentElement = this; this.children.push(n); return n }
  removeChild(n) { this.children = this.children.filter(x => x !== n); n.parentElement = undefined }
  remove() { this.parentElement?.removeChild(this) }
  querySelectorAll() { return [] }
  getBoundingClientRect() { return { width: 1080, height: 1920 } }
}

describe('Scheduled PDF first-frame ownership', () => {
  let previousWindow, previousDocument, previousResizeObserver
  const selection = { kind: 'scheduled', publish_id: 'publish-A', snapshot_id: 'snapshot-A' }
  const pdfItem = { id: 'pdf-A', mediaId: 'media-A', type: 'pdf', pageNumber: 2, displayMs: 30000, fit: 'contain', meta: {} }
  const drain = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
  beforeEach(() => {
    previousWindow = global.window; previousDocument = global.document; previousResizeObserver = global.ResizeObserver
    global.document = undefined // Import must not bootstrap a real UI.
    require('../../../src/renderer/player')
    global.document = { createElement: tag => new PdfReadinessNode(tag) }
    global.window = { setTimeout: () => 1, clearTimeout() {}, innerWidth: 1080, innerHeight: 1920,
      darshan: { reportMediaStarted: sinon.stub().resolves({ accepted: true }), reportAuthorityObservation: sinon.spy() } }
    global.ResizeObserver = class { observe() {} disconnect() {} }
  })
  afterEach(() => { global.window = previousWindow; global.document = previousDocument; global.ResizeObserver = previousResizeObserver; sinon.restore() })
  function playerFor(pdf) {
    const { Player } = require('../../../src/renderer/player'), player = Object.create(Player.prototype)
    Object.assign(player, { latestStatus: { contentEpoch: 'epoch-A' }, activeContentEpoch: 'epoch-A', playbackSession: 0,
      activeSource: 'schedule', authorityRequest: { contentEpoch: 'epoch-A', requestId: 'observation' },
      mediaContainer: new PdfReadinessNode(), activeSlotPlaybacks: new Map(), log() {}, reportActivePlayback() {},
      clearTopLevelRecoveryTimer() {}, abortTopLevelRender() {}, deferStyleCommit: fn => fn(), applyFitMode() {},
      resolveSingleItemResumeDecision: async () => ({}), buildPlaybackProgressContext: () => ({}),
      getItemCompatibility: () => ({ status: 'PLAYABLE_NOW' }), renderPDF: async () => pdf })
    return player
  }
  function frame(pdf) { pdf.setAttribute('data-pdf-rendered', 'true'); pdf.dispatchEvent(new Event('darshan-pdf-rendered')) }
  function failure(pdf) { pdf.setAttribute('data-pdf-rendered', 'false'); pdf.dispatchEvent(new Event('darshan-pdf-error')) }

  it('waits for the exact selected PDF frame before confirmation and reports it only once across resize frames', async () => {
    const pdf = new PdfReadinessNode(), player = playerFor(pdf)
    await player.playMedia(pdfItem, { contentEpoch: 'epoch-A', renderToken: 'token-A', selection })
    expect(window.darshan.reportMediaStarted.called).to.equal(false)
    expect(window.darshan.reportAuthorityObservation.lastCall.args[0].ready).to.equal(false)
    frame(pdf); await drain(); frame(pdf); await drain()
    expect(window.darshan.reportMediaStarted.calledOnceWithExactly({ contentEpoch: 'epoch-A', itemId: 'pdf-A', mediaId: 'media-A', renderToken: 'token-A', pageNumber: 2 })).to.equal(true)
    expect(window.darshan.reportAuthorityObservation.lastCall.args[0].ready).to.equal(true)
    failure(pdf)
    expect(window.darshan.reportAuthorityObservation.lastCall.args[0].ready).to.equal(false)
    frame(pdf)
    expect(window.darshan.reportAuthorityObservation.lastCall.args[0].ready).to.equal(false)
    expect(window.darshan.reportMediaStarted.calledOnce).to.equal(true)
  })

  it('does not confirm a failed or obsolete PDF after a newer selected element wins', async () => {
    const a = new PdfReadinessNode(), b = new PdfReadinessNode(), player = playerFor(a)
    await player.playMedia(pdfItem, { contentEpoch: 'epoch-A', renderToken: 'token-A', selection })
    failure(a)
    frame(a); await drain()
    expect(window.darshan.reportMediaStarted.called).to.equal(false)
    player.renderPDF = async () => b
    await player.playMedia({ ...pdfItem, id: 'pdf-B', pageNumber: 3 }, { contentEpoch: 'epoch-A', renderToken: 'token-B', selection })
    frame(a); await drain()
    expect(window.darshan.reportMediaStarted.called).to.equal(false)
    frame(b); await drain()
    expect(window.darshan.reportMediaStarted.calledOnce).to.equal(true)
    expect(window.darshan.reportMediaStarted.firstCall.args[0]).to.include({ itemId: 'pdf-B', pageNumber: 3, renderToken: 'token-B' })
  })

  it('requires the committed PDF frame flag and recognizes a frame completed before observer binding', async () => {
    const pdf = new PdfReadinessNode(), player = playerFor(pdf)
    await player.playMedia(pdfItem, { contentEpoch: 'epoch-A', renderToken: 'token-A', selection })
    pdf.dispatchEvent(new Event('darshan-pdf-rendered'))
    await drain()
    expect(window.darshan.reportMediaStarted.called).to.equal(false)
    const ready = new PdfReadinessNode()
    ready.setAttribute('data-pdf-rendered', 'true')
    player.renderPDF = async () => ready
    await player.playMedia({ ...pdfItem, id: 'pdf-B' }, { contentEpoch: 'epoch-A', renderToken: 'token-B', selection })
    await drain()
    expect(window.darshan.reportMediaStarted.calledOnce).to.equal(true)
    expect(window.darshan.reportMediaStarted.firstCall.args[0].renderToken).to.equal('token-B')
  })

  it('fences a pending PDF frame after content epoch change and disposes wrapped emergency PDFs', async () => {
    const pdf = new PdfReadinessNode(), cleanup = sinon.spy(); pdf.__darshanCleanup = cleanup
    const player = playerFor(pdf)
    await player.playMedia({ ...pdfItem, meta: { emergency_message: 'EXIT A' } }, { contentEpoch: 'epoch-A', renderToken: 'token-A', selection })
    player.latestStatus = { contentEpoch: 'epoch-B' }
    frame(pdf); await drain()
    expect(window.darshan.reportMediaStarted.called).to.equal(false)
    player.clearScheduledPlayback('content-owner-disposal')
    expect(cleanup.calledOnce).to.equal(true)
    frame(pdf); await drain()
    expect(window.darshan.reportMediaStarted.called).to.equal(false)
  })

  it('keeps a healthy image sibling active while PDF waits or fails, without replacing its playback instance on resize', async () => {
    const pdf = new PdfReadinessNode(), player = playerFor(pdf), image = new PdfReadinessNode('img')
    player.getPersistedPlaybackProgress = async () => null
    player.renderImage = async () => image
    const slot = (id, item) => ({ id, bounds: { x: 0, y: 0, w: 1, h: 1 }, items: [item] })
    const imageItem = { ...pdfItem, id: 'image-A', type: 'image', mediaId: 'image-media', pageNumber: undefined }
    const scene = { slots: [slot('pdf-slot', pdfItem), slot('image-slot', imageItem)] }
    await player.playMedia({ id: 'scene-A', type: 'scene', meta: { scene } }, { contentEpoch: 'epoch-A', selection })
    await drain()
    expect([...player.activeSlotPlaybacks.keys()]).to.deep.equal(['image-slot'])
    const sibling = player.activeSlotPlaybacks.get('image-slot')
    expect([...player.activeSlotPlaybacks.keys()]).to.deep.equal(['image-slot'])
    expect(player.activeSlotPlaybacks.get('image-slot')).to.equal(sibling)
    frame(pdf)
    const first = player.activeSlotPlaybacks.get('pdf-slot')
    frame(pdf)
    expect(player.activeSlotPlaybacks.get('pdf-slot')).to.equal(first)
    expect(first).to.include({ item_id: 'pdf-A', media_id: 'media-A', page_number: 2 })
    failure(pdf)
    expect([...player.activeSlotPlaybacks.keys()]).to.deep.equal(['image-slot'])
    player.clearScheduledPlayback('take-down')
    frame(pdf)
    expect(player.activeSlotPlaybacks.size).to.equal(0)
  })
})

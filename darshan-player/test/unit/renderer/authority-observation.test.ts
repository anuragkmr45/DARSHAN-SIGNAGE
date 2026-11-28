const { expect } = require('chai')
const sinon = require('sinon')

class MediaNode extends EventTarget {
  style = {}
  children = []
  tagName
  parentElement
  play = sinon.stub().resolves()
  pause = sinon.spy()
  load = sinon.spy()
  constructor(tag) { super(); this.tagName = tag.toUpperCase() }
  get firstChild() { return this.children[0] }
  appendChild(node) { this.children.push(node); node.parentElement = this; return node }
  append(...nodes) { nodes.forEach(node => this.appendChild(node)) }
  removeChild(node) { this.children = this.children.filter(child => child !== node); node.parentElement = undefined }
  remove() { this.parentElement?.removeChild(this) }
  removeAttribute() {}
  querySelectorAll() { return [] }
}

describe('Renderer authority observations', () => {
  let previousWindow, previousDocument
  beforeEach(() => {
    previousWindow = global.window; previousDocument = global.document
    global.window = { setTimeout, clearTimeout, darshan: {} }
    global.document = { createElement: tag => new MediaNode(tag) }
  })
  afterEach(() => { global.window = previousWindow; global.document = previousDocument; sinon.restore() })

  const payload = (id, version, type = 'IMAGE') => ({ source: 'SCREEN', aspect_ratio: null, media_id: id, version,
    media: { id, name: id, type, media_url: `file:///${id}`, source_content_type: type === 'DOCUMENT' ? 'application/pdf' : undefined } })

  it('observes the actual loaded default image version and ignores late obsolete image success', () => {
    const { DefaultMediaPlayer } = require('../../../src/renderer/default-media-player')
    const player = new DefaultMediaPlayer(new MediaNode('div'))
    player.setMedia(payload('A', 'version-A')); player.show()
    const a = player.content.firstChild
    expect(player.getInstalledPlayback().ready).to.equal(false)
    player.setMedia(payload('B', 'version-B'))
    const b = player.content.firstChild
    a.onload()
    expect(player.getInstalledPlayback().ready).to.equal(false)
    b.onload()
    expect(player.getInstalledPlayback()).to.deep.equal({ selection: { kind: 'default', media_id: 'B', version: 'version-B' }, ready: true })
    player.hide()
    b.onload()
    expect(player.getInstalledPlayback().selection).to.deep.equal({ kind: 'empty' })
  })

  it('waits for successful default video startup and rejects a late play promise after disposal', async () => {
    const { DefaultMediaPlayer } = require('../../../src/renderer/default-media-player')
    const player = new DefaultMediaPlayer(new MediaNode('div'))
    player.setMedia(payload('A', 'version-A', 'VIDEO')); player.show()
    const a = player.content.firstChild
    let release
    a.play.returns(new Promise(resolve => { release = resolve }))
    const healthy = sinon.spy(player, 'markHealthy')
    a.onloadeddata()
    expect(player.getInstalledPlayback().ready).to.equal(false)
    player.hide(); release(); await Promise.resolve(); await Promise.resolve()
    expect(healthy.called).to.equal(false)
    player.show()
    const b = player.content.firstChild
    b.onloadeddata(); await Promise.resolve(); await Promise.resolve()
    expect(player.getInstalledPlayback().ready).to.equal(true)
    player.hide()
  })

  it('waits for the current PDF first frame and ignores the obsolete document event', () => {
    const pdf = require('../../../src/renderer/pdf-playback')
    sinon.stub(pdf, 'createPdfPlaybackElement').callsFake(() => new MediaNode('div'))
    const { DefaultMediaPlayer } = require('../../../src/renderer/default-media-player')
    const player = new DefaultMediaPlayer(new MediaNode('div'))
    player.setMedia(payload('A', 'version-A', 'DOCUMENT')); player.show()
    const a = player.content.firstChild
    player.setMedia(payload('B', 'version-B', 'DOCUMENT'))
    const b = player.content.firstChild
    a.dispatchEvent(new Event('darshan-pdf-rendered'))
    expect(player.getInstalledPlayback().ready).to.equal(false)
    b.dispatchEvent(new Event('darshan-pdf-rendered'))
    expect(player.getInstalledPlayback().selection).to.deep.equal({ kind: 'default', media_id: 'B', version: 'version-B' })
    player.hide()
  })

  it('does not report a scheduled image as installed before acquisition or after a newer session wins', async () => {
    // Import before exposing a document, so this fixture does not bootstrap a UI.
    const document = global.document; global.document = undefined
    const { Player } = require('../../../src/renderer/player')
    global.document = document
    const reports = []
    global.window.darshan.reportAuthorityObservation = value => reports.push(value)
    const player = Object.create(Player.prototype)
    const media = new MediaNode('div')
    const promises = {}, releases = {}
    for (const id of ['A', 'B']) promises[id] = new Promise(resolve => { releases[id] = resolve })
    Object.assign(player, { latestStatus: { contentEpoch: 'epoch' }, authorityRequest: { contentEpoch: 'epoch', requestId: 'request' },
      activeSource: 'schedule', playbackSession: 0, activeSlotPlaybacks: new Map(), mediaContainer: media,
      log() {}, clearTopLevelRecoveryTimer() {}, abortTopLevelRender() {}, reportActivePlayback() {},
      getItemCompatibility: () => ({ status: 'PLAYABLE_NOW' }), resolveSingleItemResumeDecision: async () => ({}),
      buildPlaybackProgressContext: () => ({}), renderImage: item => promises[item.id], applyFitMode() {},
      showElement: node => { media.children = []; media.appendChild(node) } })
    const selectionA = { kind: 'scheduled', publish_id: 'publish-A', snapshot_id: 'snapshot-A' }
    const selectionB = { kind: 'scheduled', publish_id: 'publish-B', snapshot_id: 'snapshot-B' }
    const a = player.playMedia({ id: 'A', type: 'image' }, { contentEpoch: 'epoch', selection: selectionA, renderToken: 'token-A' })
    await Promise.resolve()
    const b = player.playMedia({ id: 'B', type: 'image' }, { contentEpoch: 'epoch', selection: selectionB, renderToken: 'token-B' })
    await Promise.resolve()
    expect(reports).to.deep.equal([])
    releases.B(new MediaNode('img')); await b
    releases.A(new MediaNode('img')); await a
    expect(reports).to.have.length(1)
    expect(reports[0]).to.include({ ready: true, itemId: 'B', renderToken: 'token-B' })
    expect(reports[0].selection).to.deep.equal(selectionB)
  })
})

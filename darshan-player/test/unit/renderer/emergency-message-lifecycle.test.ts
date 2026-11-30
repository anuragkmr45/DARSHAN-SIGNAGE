const { expect } = require('chai')
const sinon = require('sinon')
function element(tagName: string) {
  return { tagName: tagName.toUpperCase(), children: [], style: {}, className: '', textContent: '', clientHeight: 600,
    classList: { toggle() {} }, setAttribute() {}, append(...nodes) { this.children.push(...nodes) }, appendChild(node) { this.children.push(node) },
    querySelectorAll: () => [], remove() {}, get firstChild() { return this.children[0] } }
}
describe('Emergency message registered IPC rendering', () => {
  it('renders configured emergency text without waiting for ordinary resume-state IPC', async () => {
    const { Player } = require('../../../src/renderer/player')
    const { DeferredPlaybackGate } = require('../../../src/renderer/deferred-playback-gate')
    const previousWindow = global.window, previousDocument = global.document
    const player = Object.create(Player.prototype)
    let mediaChange, presentation
    const getPlaybackResumeState = sinon.stub().returns(new Promise(() => {}))
    Object.assign(player, { latestPresentationRevision: 0, latestStatus: { state: 'PAIRED_RUNTIME', mode: 'live', contentEpoch: 'owned' },
      playbackSession: 0, activeSlotPlaybacks: new Map(), deferredPlayback: new DeferredPlaybackGate(),
      mediaContainer: element('div'), defaultMediaPlayer: { hide() {} },
      log() {}, reportActivePlayback() {}, reportAuthorityObservation() {}, updateStatusOverlay() {}, showContentUnavailable() {},
      clearTopLevelRecoveryTimer() {}, abortTopLevelRender() {}, deferStyleCommit: fn => fn(), applyFitMode() {},
      showElement(node) { this.mediaContainer.appendChild(node) } })
    global.window = { darshan: { onMediaChange: fn => { mediaChange = fn }, onPlayerPresentation: fn => { presentation = fn },
      getPlaybackResumeState, reportMediaStarted: async () => ({ accepted: true }) } }
    global.document = { createElement: element }
    try {
      player.setupIPC()
      presentation({ revision: 1, status: { state: 'PAIRED_RUNTIME', mode: 'emergency', contentEpoch: 'owned' } })
      mediaChange({ contentEpoch: 'obsolete', item: { id: 'stale-emergency', type: 'message', meta: { message: 'STALE' } } })
      expect(player.mediaContainer.children.length, 'Obsolete emergency cannot bypass content-epoch fencing').to.equal(0)
      expect(getPlaybackResumeState.called).to.equal(false)
      mediaChange({ contentEpoch: 'owned', item: { id: 'emergency-owned', type: 'message', fit: 'contain',
        meta: { message: 'EVACUATE USING EXIT A', emergency_message: 'EVACUATE USING EXIT A', severity: 'HIGH' } } })
      for (let i = 0; i < 6; i++) await Promise.resolve()
      expect(player.mediaContainer.children.length, 'MESSAGE must not wait for unrelated persisted progress').to.equal(1)
      const alert = player.mediaContainer.children[0]
      expect(alert.className).to.equal('player-emergency player-emergency--high')
      expect(alert.children[1].textContent).to.equal('EVACUATE USING EXIT A')
      expect(getPlaybackResumeState.called, 'Emergency starts fresh without ordinary resume lookup').to.equal(false)
    } finally { global.window = previousWindow; global.document = previousDocument }
  })
})

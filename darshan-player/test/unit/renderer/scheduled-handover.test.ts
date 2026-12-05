const { expect } = require('chai')
const sinon = require('sinon')

function node() {
  return { style: { opacity: '', transition: '', zIndex: '' }, parentElement: undefined,
    querySelectorAll: () => [], pause: sinon.spy(), load: sinon.spy(), removeAttribute: sinon.spy() }
}

function harness() {
  const { Player } = require('../../../src/renderer/player')
  const player = Object.create(Player.prototype)
  const children = [], commits = []
  const container = {
    appendChild(element) { children.push(element); element.parentElement = container },
    removeChild(element) { children.splice(children.indexOf(element), 1); element.parentElement = undefined },
    get firstChild() { return children[0] },
  }
  Object.assign(player, { mediaContainer: container, deferStyleCommit: commit => commits.push(commit) })
  return { player, container, children, commits }
}

describe('Scheduled handover presentation', () => {
  it('installs the first scheduled frame fully opaque without an unrequested fade', () => {
    const { player, children, commits } = harness(), scene = node()
    player.showElement(scene)
    expect(children).to.deep.equal([scene])
    expect(scene.style.opacity).to.equal('1')
    expect(scene.style.transition).to.equal('')
    expect(commits, 'No deferred opacity ramp after default is hidden').to.have.length(0)
  })

  it('removes and cleans the previous owner before an unconfigured replacement', () => {
    const { player, container, children, commits } = harness(), old = node(), next = node()
    const cleanup = sinon.spy(), nextCleanup = sinon.spy()
    container.appendChild(old)
    Object.assign(player, { currentElement: old, currentCleanup: cleanup })
    player.showElement(next, nextCleanup)
    expect(cleanup.calledOnce).to.equal(true)
    expect(old.pause.calledOnce).to.equal(true)
    expect(old.load.calledOnce).to.equal(true)
    expect(children).to.deep.equal([next])
    expect(next.style.opacity).to.equal('1')
    expect(player.currentCleanup).to.equal(nextCleanup)
    expect(commits).to.have.length(0)
  })

  it('preserves an explicitly configured fade duration', () => {
    const { player, commits } = harness(), scene = node()
    player.showElement(scene, undefined, 450)
    expect(scene.style.transition).to.equal('opacity 450ms ease-in-out')
    expect(scene.style.opacity).to.equal('0')
    expect(commits).to.have.length(1)
    commits[0]()
    expect(scene.style.opacity).to.equal('1')
  })

  it('keeps zero-duration safety takeover immediate and disposes managed media', () => {
    const { player, container, children, commits } = harness(), old = node(), emergency = node()
    const managedCleanup = sinon.spy()
    old.__darshanCleanup = managedCleanup
    container.appendChild(old)
    player.currentElement = old
    player.showElement(emergency, undefined, 0)
    expect(managedCleanup.calledOnce).to.equal(true)
    expect(old.pause.calledOnce).to.equal(true)
    expect(children).to.deep.equal([emergency])
    expect(emergency.style.opacity).to.equal('1')
    expect(commits).to.have.length(0)
  })
})

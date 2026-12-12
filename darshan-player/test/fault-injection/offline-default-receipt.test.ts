const { expect } = require('chai')
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const { offlineDefaultFixture } = require('../helpers/offline-default-fixture.ts')

describe('Default-only restart persistence and fencing faults', function () {
  this.timeout(20000)
  let f
  beforeEach(async () => { f = await offlineDefaultFixture() })
  afterEach(async () => { if (f) await f.cleanup(); f = undefined })

  it('does not grant a durable default after its actual atomic state rename fails', async () => {
    const rename = fs.renameSync.bind(fs)
    let failed = false
    f.sandbox.stub(fs, 'renameSync').callsFake((from, to) => {
      if (!failed && path.resolve(to) === path.join(f.directory, 'device-state.json') && f.store.getState().offlineDefaultReceipt) {
        failed = true; throw Object.assign(new Error('Owned receipt persistence fault'), { code: 'EIO' })
      }
      return rename(from, to)
    })
    await f.accept(false)
    expect(failed).to.equal(true)
    await f.store.update({})
    expect(JSON.parse(fs.readFileSync(path.join(f.directory, 'device-state.json'))).offlineDefaultReceipt).to.equal(undefined)
    await f.restart()
    await f.startOffline()
    expect(f.defaults.getOfflineDefaultAsset()).to.equal(undefined)
    expect(f.guard.isPlaybackLocked()).to.equal(true)
  })

  it('does not publish a late verified default after a new empty fence', async () => {
    await f.accept()
    let release, entered
    const hold = new Promise(resolve => { release = resolve }), ready = new Promise(resolve => { entered = resolve })
    await f.restart(cache => {
      const verify = cache.getVerified.bind(cache)
      f.sandbox.stub(cache, 'getVerified').callsFake(async (...args) => { entered(); await hold; return await verify(...args) })
    })
    await ready
    const changed = f.sandbox.spy(), send = f.sandbox.spy()
    f.defaults.on('changed', changed)
    f.defaults.initialize({ isDestroyed: () => false, webContents: { send } })
    f.defaults.fenceForPlaybackSelection({ kind: 'empty' })
    release(); await f.defaults.startupCacheLoad
    expect(f.defaults.getCurrent().media_id).to.equal(null)
    expect(changed.called).to.equal(false)
    expect(send.called).to.equal(false)
    expect(f.cache.publishedPins.size).to.equal(0)
    expect(f.store.getState().offlineDefaultReceipt).to.equal(undefined)
  })

  it('retires the independent witness before a newer empty fence even when every state rename fails', async () => {
    const file = await f.accept(), stateFile = path.join(f.directory, 'device-state.json')
    const before = fs.readFileSync(stateFile), rename = fs.renameSync.bind(fs)
    let failures = 0
    f.sandbox.stub(fs, 'renameSync').callsFake((from, to) => {
      if (path.resolve(to) === stateFile) { failures++; throw Object.assign(new Error('Owned floor persistence fault'), { code: 'EIO' }) }
      return rename(from, to)
    })
    f.snapshots.acceptPlaybackControl(f.control({ kind: 'empty' }, '2'), { elapsedMs: 0 })
    await f.store.persistenceTail.catch(() => undefined)
    expect(failures).to.be.greaterThan(0)
    expect(fs.readFileSync(stateFile)).to.deep.equal(before)
    const witness = path.join(f.directory, 'cache', require('../../src/common/offline-default-receipt').OFFLINE_DEFAULT_RECEIPT_FILE)
    expect(fs.existsSync(witness)).to.equal(false)
    await f.restart(undefined, () => {
      // Challenge authorization independently of file presence. This is owned
      // fixture data only; no receipt, identity or floor is fabricated.
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, f.bytes)
    })
    await f.startOffline()
    expect(f.store.getState().playbackAuthority.revision).to.equal('1')
    expect(f.store.getState().offlineDefaultReceipt).to.be.an('object')
    expect(f.defaults.getOfflineDefaultAsset()).to.equal(undefined)
    expect(f.defaults.getCurrent().media_id).to.equal(null)
    expect(f.guard.isPlaybackLocked()).to.equal(true)
  })

  it('does not let a queued same-control issuance undo a later known default invalidation', async () => {
    await f.accept()
    f.snapshots.acceptPlaybackControl(f.control(), { elapsedMs: 0 })
    f.defaults.invalidateOfflineDefault()
    await new Promise(resolve => setImmediate(resolve))
    await f.store.persistenceTail.catch(() => undefined)
    const witness = path.join(f.directory, 'cache', require('../../src/common/offline-default-receipt').OFFLINE_DEFAULT_RECEIPT_FILE)
    expect(fs.existsSync(witness)).to.equal(false)
    expect(f.store.getState().offlineDefaultReceipt).to.equal(undefined)
    expect(f.defaults.acceptedDefaultAuthority).to.equal(undefined)
  })

  it('keeps a genuine signed negative watermark across restart and never revives its older receipt', async () => {
    await f.accept()
    const proof = { version: 1, device_id: f.device, deployment_id: 'owned-offline-default', generation: '1', epoch: f.epoch,
      revision: '2', publish_id: '44444444-4444-4444-8444-444444444444', snapshot_id: '55555555-5555-4555-8555-555555555555', revoked: true }
    const raw = require('../../src/main/services/playback-revocation').playbackRevocationBytes(proof)
    const signed = { ...proof, signature_algorithm: 'RSA-SHA256', signature: crypto.sign('RSA-SHA256', raw, f.cert.keyPem).toString('base64') }
    await f.store.update({ playbackAuthority: { generation: '1', epoch: f.epoch, revision: '2' }, playbackRevocation: signed })
    await f.restart()
    expect(f.snapshots.revocationFence.signature).to.equal(signed.signature)
    await f.startOffline()
    expect(f.defaults.getOfflineDefaultAsset()).to.equal(undefined)
    expect(f.store.getState().playbackRevocation.signature).to.equal(signed.signature)
    expect(f.store.getState().playbackAuthority.revision).to.equal('2')
    expect(f.guard.isPlaybackLocked()).to.equal(true)
    expect(f.snapshots.getPlaybackControl()).to.equal(undefined)
  })
})

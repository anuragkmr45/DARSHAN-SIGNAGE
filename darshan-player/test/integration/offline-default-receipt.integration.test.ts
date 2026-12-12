const { expect } = require('chai')
const fs = require('fs'), path = require('path')
const { offlineDefaultFixture } = require('../helpers/offline-default-fixture.ts')

describe('Durable default-only offline restart', function () {
  this.timeout(20000)
  let f
  beforeEach(async () => { f = await offlineDefaultFixture() })
  afterEach(async () => { if (f) await f.cleanup(); f = undefined })

  it('rehydrates verified assigned default in a new graph while ordinary and Live authority stay locked', async () => {
    const file = await f.accept(), reads = f.reads
    const persisted = JSON.parse(fs.readFileSync(path.join(f.directory, 'device-state.json'))).offlineDefaultReceipt
    expect(persisted.identitySha256).to.match(/^[a-f0-9]{64}$/)
    await f.restart()
    const flow = await f.startOffline()
    expect(flow.getState()).to.equal('OFFLINE_USING_LAST_VALID_PAIRING')
    expect(f.guard.isPlaybackLocked()).to.equal(true)
    expect(f.snapshots.getPlaybackControl()).to.equal(undefined)
    expect(require('../../src/main/services/playback/content-owner').getContentOwner().getOwner()).to.equal('blocked')
    expect(flow.getStatus().offlineDefaultAllowed).to.equal(true)
    expect(require('../../src/common/player-content-source').resolvePlayerContentSource(flow.getStatus())).to.equal('default')
    expect(f.defaults.getCurrent().media_id).to.equal(f.media)
    expect(f.defaults.getCurrent().media.local_path).to.equal(file)
    expect(fs.readFileSync(file)).to.deep.equal(f.bytes)
    expect(f.reads, 'offline restoration must not fetch media').to.equal(reads)
  })

  for (const fault of ['no-receipt', 'missing-witness', 'changed-witness', 'missing-floor', 'malformed-floor', 'identity', 'key', 'ca', 'serial', 'server', 'endpoint', 'definition', 'bytes', 'new-floor', 'empty']) it(`does not revive a default after ${fault}`, async () => {
    const file = await f.accept()
    if (fault === 'empty') f.snapshots.acceptPlaybackControl(f.control({ kind: 'empty' }, '2'), { elapsedMs: 0 })
    if (fault === 'endpoint') {
      const config = path.join(f.directory, 'config.json'), value = JSON.parse(fs.readFileSync(config))
      value.apiBase = 'http://127.0.0.1:1'; fs.writeFileSync(config, JSON.stringify(value))
    }
    await f.restart(async (_cache, store) => {
      if (fault === 'no-receipt') await store.update({ offlineDefaultReceipt: undefined })
      const witness = path.join(f.directory, 'cache', require('../../src/common/offline-default-receipt').OFFLINE_DEFAULT_RECEIPT_FILE)
      if (fault === 'missing-witness') fs.renameSync(witness, witness + '.owned-retired-fixture')
      if (fault === 'changed-witness') fs.appendFileSync(witness, '\n')
      if (fault === 'identity') fs.writeFileSync(path.join(f.directory, 'pairing-credential'), 'c'.repeat(64))
      if (fault === 'key') fs.writeFileSync(path.join(f.directory, 'client.key'), require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }))
      if (fault === 'ca') fs.writeFileSync(path.join(f.directory, 'ca.crt'), require('../helpers/test-utils.ts').createTestCertificateAuthority('Changed owned CA').certPem)
      if (fault === 'serial') await store.update({ fingerprint: 'changed-serial' })
      if (fault === 'server') await store.update({ lastValidatedServerIdentity: { environment: 'development', deploymentId: 'changed-backend', serverId: 'owned-api' } })
      if (fault === 'definition') {
        const target = path.join(f.directory, 'cache', 'default-media.json'), value = JSON.parse(fs.readFileSync(target))
        value.version = 'unaccepted-version'; fs.writeFileSync(target, JSON.stringify(value))
      }
      if (fault === 'bytes') fs.writeFileSync(file, Buffer.alloc(f.bytes.length, 120))
      if (fault === 'new-floor') await store.update({ playbackAuthority: { generation: '1', epoch: f.epoch, revision: '2' } })
    }, () => {
      if (fault === 'missing-floor' || fault === 'malformed-floor') {
        const target = path.join(f.directory, 'device-state.json'), value = JSON.parse(fs.readFileSync(target))
        if (fault === 'missing-floor') delete value.playbackAuthority
        else value.playbackAuthority = { generation: 1, epoch: f.epoch, revision: '1' }
        fs.writeFileSync(target, JSON.stringify(value))
      }
    })
    const flow = await f.startOffline()
    expect(f.guard.isPlaybackLocked()).to.equal(true)
    expect(f.defaults.getOfflineDefaultAsset()).to.equal(undefined)
    expect(flow.getStatus().offlineDefaultAllowed).not.to.equal(true)
    expect(f.snapshots.getPlaybackControl()).to.equal(undefined)
  })

  it('retires a restored default immediately when the durable authority advances', async () => {
    await f.accept(); await f.restart()
    const flow = await f.startOffline()
    expect(flow.getStatus().offlineDefaultAllowed).to.equal(true)
    await f.store.update({ playbackAuthority: { generation: '1', epoch: f.epoch, revision: '2' } })
    expect(f.defaults.getCurrent().media_id).to.equal(null)
    expect(f.defaults.getOfflineDefaultAsset()).to.equal(undefined)
    expect(flow.getStatus().offlineDefaultAllowed).to.equal(false)
    expect(f.store.getState().offlineDefaultReceipt).to.equal(undefined)
    expect(f.guard.isPlaybackLocked()).to.equal(true)
  })

  for (const selector of ['wsUrl', 'realtime.wsUrl']) it(`retires a live restored default before a ${selector} authority switch`, async () => {
    await f.accept(); await f.restart()
    const flow = await f.startOffline()
    f.sandbox.stub(flow, 'retryRecovery').resolves()
    const current = require('../../src/common/config').getConfigManager().getConfig()
    const next = selector === 'wsUrl' ? { ...current, wsUrl: 'ws://127.0.0.1:1/changed' }
      : { ...current, realtime: { ...current.realtime, wsUrl: 'ws://127.0.0.1:1/changed' } }
    flow.reconfigureLive(current, next)
    expect(f.defaults.getCurrent().media_id).to.equal(null)
    expect(flow.getStatus().offlineDefaultAllowed).to.equal(false)
    expect(f.store.getState().offlineDefaultReceipt).to.equal(undefined)
    expect(f.guard.isPlaybackLocked()).to.equal(true)
  })
})

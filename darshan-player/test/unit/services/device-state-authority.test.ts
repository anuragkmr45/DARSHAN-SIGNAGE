const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

describe('Device authority persistence', () => {
  it('cannot roll the watermark back when an older atomic write is delayed', async () => {
    const folder = createTempDir('authority-state-')
    const target = path.join(folder, 'device-state.json')
    const utils = require('../../../src/common/utils')
    const { DeviceStateStore } = require('../../../src/main/services/device-state-store')
    const write = utils.atomicWrite
    let release
    let entered
    const barrier = new Promise(resolve => { entered = resolve })
    let calls = 0
    const stub = sinon.stub(utils, 'atomicWrite').callsFake(async (file, data) => {
      if (++calls === 1) {
        entered()
        await new Promise(resolve => { release = resolve })
      }
      return write(file, data)
    })
    try {
      const store = new DeviceStateStore(target)
      const first = store.update({ playbackAuthority: { generation: '1', epoch: 'epoch', revision: '1' } })
      await barrier
      const second = store.update({ playbackAuthority: { generation: '1', epoch: 'epoch', revision: '2' } })
      await Promise.resolve()
      release()
      await Promise.all([first, second])
      expect(JSON.parse(fs.readFileSync(target, 'utf8')).playbackAuthority.revision).to.equal('2')
      expect(new DeviceStateStore(target).getState().playbackAuthority.revision).to.equal('2')
    } finally { stub.restore(); cleanupTempDir(folder) }
  })
})

const { expect } = require('chai')

describe('offline heartbeat presentation', () => {
  const { offlineHeartbeatLabel } = require('../../../src/common/offline-heartbeat')
  const stamp = '2026-12-10T06:00:00.000Z'
  const format = (date: Date) => date.toISOString()

  it('uses the acknowledged heartbeat and keeps it unchanged across offline modes', () => {
    for (const state of ['PAIRED_RUNTIME', 'OFFLINE_USING_LAST_VALID_PAIRING', 'SOFT_RECOVERY']) {
      for (const mode of ['normal', 'default', 'empty', 'offline', 'emergency', 'live']) {
        expect(offlineHeartbeatLabel({ state, mode, online: false, lastHeartbeatAt: stamp }, format))
          .to.equal(`Last heartbeat: ${stamp}`)
      }
    }
  })

  it('does not invent a heartbeat from a snapshot, backend-success time or current clock', () => {
    for (const lastHeartbeatAt of [undefined, '', 'invalid']) {
      expect(offlineHeartbeatLabel({ state: 'PAIRED_RUNTIME', online: false, lastHeartbeatAt,
        lastSnapshotAt: stamp, securityLock: { lastBackendSuccessAt: stamp } }, format))
        .to.equal('Last heartbeat: unavailable')
    }
  })

  it('hides itself online and during pairing/recovery without changing content authority', () => {
    expect(offlineHeartbeatLabel({ state: 'PAIRED_RUNTIME', online: true, lastHeartbeatAt: stamp }, format)).to.equal(undefined)
    for (const state of ['BOOT', 'TIME_SYNC_WAITING', 'HARD_RECOVERY', 'PAIRING_PENDING', 'PAIRING_COMPLETING']) {
      expect(offlineHeartbeatLabel({ state, online: false, lastHeartbeatAt: stamp }, format)).to.equal(undefined)
    }
    expect(offlineHeartbeatLabel({ state: 'PAIRED_RUNTIME', online: true, backendAvailable: false, lastHeartbeatAt: stamp }, format))
      .to.equal(`Last heartbeat: ${stamp}`)
  })
})

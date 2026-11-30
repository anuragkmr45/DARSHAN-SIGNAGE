const { expect } = require('chai')
const sinon = require('sinon')
const { LiveReceiverLeaseClock } = require('../../src/renderer/live-receiver-lease')

describe('LIVE renderer IPC short-budget recovery faults', () => {
  it('observes a timely main renewal after a delayed short pulse, then enforces main revocation', async () => {
    const clock = sinon.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout'] })
    let mainDeadline = 1200, revoked = false
    const expired = sinon.spy()
    const request = sinon.spy(async () => {
      const sampled = clock.now
      const remaining = mainDeadline - sampled
      await new Promise(resolve => setTimeout(resolve, 40))
      return revoked || remaining <= 0 ? null : { view_epoch: 'owned', lease_ms: remaining }
    })
    const receiver = new LiveReceiverLeaseClock({ viewEpoch: 'owned', request, expired, now: () => clock.now })
    try {
      receiver.start(0, 10000)
      setTimeout(() => { mainDeadline = 7000 }, 1100)
      await clock.tickAsync(1600)
      expect(receiver.isAuthorized()).to.equal(true)
      expect(expired.called).to.equal(false)
      revoked = true
      await clock.tickAsync(1100)
      expect(expired.calledOnceWithExactly('LEASE_PULSE_NULL')).to.equal(true)
      expect(receiver.isAuthorized()).to.equal(false)
    } finally { receiver.stop(); clock.restore() }
  })
})

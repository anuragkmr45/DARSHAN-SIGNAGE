const { expect } = require('chai')
const { isLiveVideoHealthy } = require('../../../src/renderer/live-video-health')

describe('LIVE ongoing media health', () => {
  const video = { readyState: 2, videoWidth: 1920, videoHeight: 1080, paused: false, ended: false, error: null }
  const track = { readyState: 'live', muted: false }
  it('keeps a decoded static slide or low-frame-rate share healthy without frame-counter progress', () => {
    expect(isLiveVideoHealthy(video, track)).to.equal(true)
  })
  it('does not substitute a live JavaScript heartbeat for missing or stopped media', () => {
    for (const change of [{ paused: true }, { ended: true }, { error: {} }, { readyState: 1 }, { videoWidth: 0 }]) {
      expect(isLiveVideoHealthy({ ...video, ...change }, track)).to.equal(false)
    }
    expect(isLiveVideoHealthy(video, { ...track, readyState: 'ended' })).to.equal(false)
    expect(isLiveVideoHealthy(video, { ...track, muted: true })).to.equal(false)
    expect(isLiveVideoHealthy(video, undefined)).to.equal(false)
  })
})

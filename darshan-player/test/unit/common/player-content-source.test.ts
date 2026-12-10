const { expect } = require('chai')

describe('player content source policy', () => {
  it('keeps cached fallback and schedules hidden while site time is required before bootstrap', () => {
    const { resolvePlayerContentSource } = require('../../../src/common/player-content-source')
    for (const mode of ['empty', 'default', 'offline', 'normal']) {
      expect(resolvePlayerContentSource({ state: 'TIME_SYNC_WAITING', mode, online: false })).to.equal('none')
    }
  })
  it('never reveals ordinary default underneath a LIVE window or behind its receiver', () => {
    const { resolvePlayerContentSource } = require('../../../src/common/player-content-source')
    for (const phase of ['UNAVAILABLE', 'PREPARING_FALLBACK', 'LIVE', 'SUSPENDED']) {
      expect(resolvePlayerContentSource({ state: 'PAIRED_RUNTIME', mode: 'live', online: true, live: { phase, fallbackReady: false } })).to.equal('none')
    }
    for (const phase of ['FALLBACK', 'CONNECTING']) {
      expect(resolvePlayerContentSource({ state: 'PAIRED_RUNTIME', mode: 'live', online: true, live: { phase, fallbackReady: true } })).to.equal('schedule')
    }
  })
  it('switches to default content when player status mode is default', () => {
    const { resolvePlayerContentSource } = require('../../../src/common/player-content-source')

    const source = resolvePlayerContentSource({
      state: 'PAIRED_RUNTIME',
      mode: 'default',
      online: true,
    })

    expect(source).to.equal('default')
  })

  it('keeps schedule content active during normal scheduled playback', () => {
    const { resolvePlayerContentSource } = require('../../../src/common/player-content-source')

    const source = resolvePlayerContentSource({
      state: 'PAIRED_RUNTIME',
      mode: 'normal',
      online: true,
    })

    expect(source).to.equal('schedule')
  })

  it('hides schedule and default content while secure playback lock is active', () => {
    const {
      resolvePlayerContentSource,
      shouldDisplaySecurityLock,
    } = require('../../../src/common/player-content-source')

    const status = {
      state: 'PAIRED_RUNTIME',
      mode: 'default',
      online: false,
      securityLock: {
        enabled: true,
        locked: true,
        inGrace: false,
        reason: 'Backend validation required',
      },
    }
    const source = resolvePlayerContentSource(status)

    expect(shouldDisplaySecurityLock(status)).to.equal(true)
    expect(source).to.equal('none')
  })

  it('does not cover OTP/recovery states with the security lock overlay', () => {
    const {
      resolvePlayerContentSource,
      shouldDisplaySecurityLock,
    } = require('../../../src/common/player-content-source')
    const status = {
      state: 'HARD_RECOVERY',
      mode: 'empty',
      online: false,
      securityLock: {
        enabled: true,
        locked: true,
        inGrace: false,
        reason: 'Backend validation required',
      },
    }

    expect(shouldDisplaySecurityLock(status)).to.equal(false)
    expect(resolvePlayerContentSource(status)).to.equal('none')
  })

  it('allows only explicitly approved default standby after offline expiry, never the expired schedule or Live surface', () => {
    const { resolvePlayerContentSource } = require('../../../src/common/player-content-source')
    for (const mode of ['normal', 'live', 'default', 'empty', 'offline']) {
      const status = { state: 'OFFLINE_USING_LAST_VALID_PAIRING', mode, online: false,
        securityLock: { locked: true }, offlineDefaultAllowed: true }
      expect(resolvePlayerContentSource(status)).to.equal('default')
      expect(resolvePlayerContentSource({ ...status, offlineDefaultAllowed: false })).to.equal('none')
      expect(resolvePlayerContentSource({ ...status, state: 'HARD_RECOVERY' })).to.equal('none')
    }
  })
})

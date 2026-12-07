const { expect } = require('chai')
const sinon = require('sinon')

function makeConfig(security) {
  return {
    security: {
      csp: '',
      allowedDomains: [],
      disableEval: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...security,
    },
  }
}

describe('secure playback guard', () => {
  let clock

  afterEach(() => {
    if (clock) {
      clock.restore()
      clock = undefined
    }
  })

  for (const ageMs of [1000, 240000]) it(`keeps required-fresh startup locked without purging from a ${ageMs}ms-old pairing seed`, () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-12-07T19:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'standard', playbackLeaseMs: 120000 }) })
    const purge = sinon.spy(); guard.on('purge-requested', purge)
    try {
      guard.requireFreshPlaybackAuthority('persisted-authority-restart')
      guard.seedBackendSuccess(Date.now() - ageMs)
      const status = guard.getStatus()
      expect(status.locked).to.equal(true)
      expect(status.purgeDue).to.equal(false)
      expect(status.lastBackendSuccessAt).to.equal(undefined)
      expect(purge.called).to.equal(false)
    } finally { guard.reset() }
  })

  it('does not let a pairing seed extend a finite authenticated backend deadline under accepted authority', () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-12-07T19:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'standard', playbackLeaseMs: 1000 }) })
    const purge = sinon.spy(); guard.on('purge-requested', purge)
    try {
      guard.markBackendSuccess('authenticated-bootstrap')
      guard.markPlaybackAuthoritySuccess('accepted-current-control', 5000)
      clock.tick(500)
      guard.seedBackendSuccess(Date.now())
      clock.tick(501)
      expect(guard.getStatus().locked).to.equal(true)
      expect(guard.getStatus().purgeDue).to.equal(true)
      expect(purge.calledOnce).to.equal(true)
      guard.seedBackendSuccess(Date.now())
      expect(guard.getStatus().locked).to.equal(true)
      expect(purge.calledOnce).to.equal(true)
    } finally { guard.reset() }
  })

  for (const ageMs of [100, 2000]) it(`preserves legacy secure pairing-seed behavior at age ${ageMs}ms`, () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-12-07T19:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'secure', playbackLeaseMs: 1000 }) })
    try {
      guard.seedBackendSuccess(Date.now() - ageMs)
      expect(guard.getStatus().locked).to.equal(ageMs > 1000)
      expect(guard.getStatus().purgeDue).to.equal(ageMs > 1000)
    } finally { guard.reset() }
  })

  it('retains immediate purge for genuine suspended authority and refuses a pairing seed recovery', () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-12-07T19:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'standard', playbackLeaseMs: 120000 }) })
    const purge = sinon.spy(); guard.on('purge-requested', purge)
    try {
      guard.markBackendSuccess('authenticated-bootstrap')
      guard.markPlaybackAuthoritySuccess('accepted-current-control', 120000)
      guard.invalidatePlaybackAuthority('suspend')
      guard.seedBackendSuccess(Date.now())
      expect(guard.getStatus().locked).to.equal(true)
      expect(guard.getStatus().purgeDue).to.equal(true)
      expect(purge.calledOnce).to.equal(true)
    } finally { guard.reset() }
  })

  it('TD-24 accepted authority deadline cannot be renewed by bare connectivity or wall-clock rollback', () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z'), shouldAdvanceTime: false })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ now: () => Date.now(), configProvider: () => makeConfig({
      offlinePlaybackPolicy: 'secure', playbackLeaseMs: 120000,
    }) })
    guard.markBackendSuccess('validated-bootstrap')
    guard.markPlaybackAuthoritySuccess('control', 500)
    clock.tick(250)
    guard.markBackendSuccess('bare-connectivity')
    clock.setSystemTime(Date.now() - 60000)
    clock.tick(251)
    expect(guard.getStatus().locked).to.equal(true)
  })

  it('TD-40 legacy authenticated success expires by monotonic elapsed time after a wall-clock rollback', () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'secure', playbackLeaseMs: 120000 }) })
    const locked = sinon.spy(status => status.locked)
    guard.on('changed', locked)
    guard.markBackendSuccess('legacy-authenticated-response')
    clock.tick(60000)
    clock.setSystemTime(Date.now() - 3600000)
    clock.tick(59999)
    expect(guard.isPlaybackLocked()).to.equal(false)
    clock.tick(1)
    expect(guard.getStatus().locked).to.equal(true)
    expect(locked.getCalls().some(call => call.args[0].locked)).to.equal(true)
    guard.reset()
  })

  it('TD-40 legacy secure suspend requires revalidation while permissive offline policy stays permissive', () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const strict = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'secure', playbackLeaseMs: 120000 }) })
    const permissive = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'standard', backendRequiredForPlayback: false }) })
    strict.markBackendSuccess('legacy-secure'); permissive.markBackendSuccess('legacy-permissive')
    strict.invalidatePlaybackAuthority('suspend'); permissive.invalidatePlaybackAuthority('suspend')
    expect(strict.isPlaybackLocked()).to.equal(true)
    expect(permissive.getStatus().enabled).to.equal(false)
    expect(permissive.isPlaybackLocked()).to.equal(false)
    strict.reset(); permissive.reset()
  })

  for (const strict of [false, true]) it(`TD-40 ${strict ? 'strict control' : 'legacy success'} overdue monotonic age remains stable after rollback and purges once at the existing lock boundary`, () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'secure',
      playbackLeaseMs: 120000, purgeCacheAfterOfflineMs: 600000 }) })
    const purge = sinon.spy()
    guard.on('purge-requested', purge)
    try {
      if (strict) { guard.markBackendSuccess('validated-identity'); guard.markPlaybackAuthoritySuccess('strict', 120000) }
      else guard.markBackendSuccess('legacy')
      clock.tick(60000)
      clock.setSystemTime(Date.now() - 3600000)
      clock.tick(60001)
      const expired = guard.getStatus()
      expect(expired.locked).to.equal(true)
      // Current policy purges with the lock; the legacy delay field is not a
      // second lease and must not silently change that accepted policy.
      expect(expired.purgeDue).to.equal(true)
      expect(purge.calledOnce).to.equal(true)
      clock.tick(5000)
      const later = guard.getStatus()
      expect(later.lockedAt, 'overdue age cannot be capped away on each read').to.equal(expired.lockedAt)
      expect(later.purgeDueAt).to.equal(expired.purgeDueAt)
      expect(purge.calledOnce).to.equal(true)
    } finally { guard.reset() }
  })

  it('does not lock playback when secure mode is disabled', () => {
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({
      now: () => Date.parse('2026-06-19T10:00:00.000Z'),
      configProvider: () => makeConfig({ offlinePlaybackPolicy: 'standard' }),
    })

    guard.markBackendFailure('unit')

    expect(guard.getStatus().enabled).to.equal(false)
    expect(guard.getStatus().locked).to.equal(false)
  })

  it('enforces an accepted control deadline even for a legacy standard offline profile', () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ configProvider: () => makeConfig({ offlinePlaybackPolicy: 'standard' }) })
    guard.markPlaybackAuthoritySuccess('control', 100)
    expect(guard.isPlaybackLocked()).to.equal(false)
    clock.tick(101)
    expect(guard.isPlaybackLocked()).to.equal(true)
  })

  it('requires fresh authority after suspend even when the monotonic clock did not advance', () => {
    clock = sinon.useFakeTimers({ now: Date.parse('2026-11-28T10:00:00Z') })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({ now: () => Date.now(), configProvider: () => makeConfig({
      offlinePlaybackPolicy: 'secure', playbackLeaseMs: 120000,
    }) })
    guard.markBackendSuccess('bootstrap')
    guard.markPlaybackAuthoritySuccess('control', 110000)
    expect(guard.isPlaybackLocked()).to.equal(false)
    guard.invalidatePlaybackAuthority()
    expect(guard.isPlaybackLocked()).to.equal(true)
    guard.markBackendSuccess('bare-heartbeat')
    expect(guard.isPlaybackLocked()).to.equal(true)
    guard.markPlaybackAuthoritySuccess('fresh-control', 110000)
    guard.markBackendSuccess('ordered-recovery-complete')
    expect(guard.isPlaybackLocked()).to.equal(false)
  })

  it('locks when the authenticated lease expires and unlocks on backend success', () => {
    const start = Date.parse('2026-06-19T10:00:00.000Z')
    clock = sinon.useFakeTimers({ now: start, shouldAdvanceTime: false })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({
      now: () => Date.now(),
      configProvider: () =>
        makeConfig({
          offlinePlaybackPolicy: 'secure',
          playbackLeaseMs: 1000,
          lockAfterOfflineMs: 2000,
          networkSwitchGraceMs: 1000,
        }),
    })
    const changes = []
    guard.on('changed', (status) => changes.push(status))

    guard.markBackendSuccess('unit-success')
    expect(guard.getStatus().locked).to.equal(false)

    clock.tick(1001)
    expect(guard.getStatus().locked).to.equal(true)
    expect(changes.some((status) => status.locked === true)).to.equal(true)

    guard.markBackendSuccess('unit-reconnect')
    expect(guard.getStatus().locked).to.equal(false)
  })

  it('emits purge-requested at the security lock deadline', () => {
    const start = Date.parse('2026-06-19T10:00:00.000Z')
    clock = sinon.useFakeTimers({ now: start, shouldAdvanceTime: false })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({
      now: () => Date.now(),
      configProvider: () =>
        makeConfig({
          offlinePlaybackPolicy: 'high_security',
          playbackLeaseMs: 1000,
          networkSwitchGraceMs: 500,
          lockAfterOfflineMs: 1000,
          purgeCacheAfterOfflineMs: 3000,
        }),
    })
    const purgeEvents = []
    guard.on('purge-requested', (status) => purgeEvents.push(status))

    guard.markBackendSuccess('unit-success')
    guard.markBackendFailure('unit-failure')
    clock.tick(1001)

    expect(guard.getStatus().locked).to.equal(true)
    expect(guard.getStatus().purgeDue).to.equal(true)
    expect(purgeEvents.length).to.equal(1)
  })

  it('reports locked backend reachability without unlocking and emits one recovery request', () => {
    const start = Date.parse('2026-06-19T10:00:00.000Z')
    clock = sinon.useFakeTimers({ now: start, shouldAdvanceTime: false })
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({
      now: () => Date.now(),
      configProvider: () =>
        makeConfig({
          offlinePlaybackPolicy: 'secure',
          backendRequiredForPlayback: true,
          playbackLeaseMs: 1000,
        }),
    })
    const recoveryRequests = []
    guard.on('recovery-requested', (status) => recoveryRequests.push(status))

    guard.markBackendSuccess('unit-success')
    clock.tick(1001)
    guard.markBackendReachable('heartbeat')
    guard.markBackendReachable('heartbeat-duplicate')

    expect(guard.getStatus().locked).to.equal(true)
    expect(guard.getStatus().recoveryPhase).to.equal('REVALIDATING_IDENTITY')
    expect(recoveryRequests).to.have.length(1)

    guard.setRecoveryPhase('FETCHING_CURRENT_SNAPSHOT')
    expect(guard.getStatus().locked).to.equal(true)
    guard.markBackendSuccess('validated-fresh-authority')
    expect(guard.getStatus().locked).to.equal(false)
    expect(guard.getStatus().recoveryPhase).to.equal('READY')
  })

  it('can seed backend success from persisted validation time', () => {
    const start = Date.parse('2026-06-19T10:00:00.000Z')
    const { SecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const guard = new SecurePlaybackGuard({
      now: () => start,
      configProvider: () =>
        makeConfig({
          backendRequiredForPlayback: true,
          playbackLeaseMs: 60000,
          lockAfterOfflineMs: 60000,
        }),
    })

    expect(guard.getStatus().locked).to.equal(true)
    guard.seedBackendSuccess(start - 10000)
    expect(guard.getStatus().locked).to.equal(false)
  })
})

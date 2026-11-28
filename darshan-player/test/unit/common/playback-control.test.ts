const { expect } = require('chai')
const { validatePlaybackControl } = require('../../../src/common/playback-control')
describe('Ordinary playback control validation', () => {
  const epoch = '11111111-1111-4111-8111-111111111111'
  const now = Date.parse('2026-11-28T10:00:00.000Z')
  const context = { deviceId: 'device', deploymentId: 'site', nowMs: now, requestElapsedMs: 200 }
  const envelope = () => ({ version: 1, complete: true, device_id: 'device', deployment_id: 'site',
    generation: '1', epoch, revision: '9007199254740993', issued_at: new Date(now - 200).toISOString(),
    valid_until: new Date(now + 119800).toISOString(), selection: { kind: 'empty' },
    next_selection: null, next_transition_at: null, reported_publication: null })
  it('subtracts travel and skew without rounding bigint authority revisions', () => {
    const result = validatePlaybackControl(envelope(), context)
    expect(result.leaseRemainingMs).to.equal(114800)
    expect(result.control.revision).to.equal('9007199254740993')
  })
  it('rejects older revision, epoch disagreement and numeric revisions', () => {
    const previous = { generation: '1', epoch, revision: '9007199254740994' }
    expect(() => validatePlaybackControl(envelope(), { ...context, previous })).to.throw('Stale')
    expect(() => validatePlaybackControl({ ...envelope(), epoch: '22222222-2222-4222-8222-222222222222' },
      { ...context, previous: { ...previous, revision: '1' } })).to.throw('Stale')
    expect(() => validatePlaybackControl({ ...envelope(), revision: 5 }, context)).to.throw('Invalid')
  })
  it('allows a complete newer trusted generation to reset revision high water', () => {
    expect(validatePlaybackControl({ ...envelope(), generation: '2', revision: '1' }, {
      ...context, previous: { generation: '1', epoch, revision: '99999999999999' },
    }).control.revision).to.equal('1')
  })
  it('rejects incomplete, foreign, unsupported, delayed and oversized authority', () => {
    for (const change of [{ complete: false }, { device_id: 'foreign' }, { version: 2 },
      { issued_at: new Date(now - 60000).toISOString() }, { selection: { kind: 'unknown' } }, { padding: 'x'.repeat(32768) }]) {
      expect(() => validatePlaybackControl({ ...envelope(), ...change }, context)).to.throw()
    }
    expect(() => validatePlaybackControl(envelope(), { ...context, requestElapsedMs: 10001 })).to.throw('Expired')
  })
  it('binds reported publication validity to the exact requested pair', () => {
    const reported = { publish_id: epoch, snapshot_id: '22222222-2222-4222-8222-222222222222' }
    expect(() => validatePlaybackControl(envelope(), { ...context, reported })).to.throw('mismatch')
    expect(validatePlaybackControl({ ...envelope(), reported_publication: { ...reported, authorized: false } },
      { ...context, reported }).control.reported_publication.authorized).to.equal(false)
  })
})

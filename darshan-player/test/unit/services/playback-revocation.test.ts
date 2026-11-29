const { expect } = require('chai')
const crypto = require('crypto')
const { createTestCertificateAuthority } = require('../../helpers/test-utils')
const { validatePlaybackRevocation, playbackRevocationBytes } = require('../../../src/main/services/playback-revocation')

describe('Negative-only playback revocation proof', () => {
  let ca: any
  const device = '11111111-1111-4111-8111-111111111111', publish = '22222222-2222-4222-8222-222222222222'
  const snapshot = '33333333-3333-4333-8333-333333333333', epoch = '44444444-4444-4444-8444-444444444444'
  const context = () => ({ deviceId: device, deploymentId: 'owned-site', publishId: publish, snapshotId: snapshot,
    watermark: { generation: '1', epoch, revision: '1' }, caCertificate: ca.certPem })
  const proof = (overrides = {}) => {
    const value = { version: 1, device_id: device, deployment_id: 'owned-site', generation: '1', epoch, revision: '2',
      publish_id: publish, snapshot_id: snapshot, revoked: true, signature_algorithm: 'RSA-SHA256', ...overrides }
    return { ...value, signature: crypto.sign('RSA-SHA256', playbackRevocationBytes(value), ca.keyPem).toString('base64') }
  }
  before(() => { ca = createTestCertificateAuthority() })
  it('verifies the pinned CA proof under a wrong wall clock without creating any lease', () => {
    const now = Date.now
    try {
      Date.now = () => now() + 86400000 * 1000
      const value = validatePlaybackRevocation(proof(), context())
      expect(value.revoked).to.equal(true)
      expect(value).not.to.have.property('valid_until')
      expect(value).not.to.have.property('selection')
    } finally { Date.now = now }
  })
  for (const overrides of [{ device_id: publish }, { deployment_id: 'wrong-site' }, { publish_id: device },
    { epoch: device }, { generation: '2' }, { revision: '0' }, { revoked: false }, { selection: { kind: 'empty' } }]) {
    it(`rejects a correctly signed but ineligible scope ${JSON.stringify(overrides)}`, () => {
      expect(() => validatePlaybackRevocation(proof(overrides), context())).to.throw()
    })
  }
  it('rejects a tampered signature', () => {
    const value = proof()
    value.signature = Buffer.alloc(256, 0).toString('base64')
    expect(() => validatePlaybackRevocation(value, context())).to.throw('signature')
  })
})

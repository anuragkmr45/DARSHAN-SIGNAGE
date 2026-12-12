const { expect } = require('chai')
const { makeOfflineDefaultReceipt, matchesOfflineDefaultReceipt } = require('../../../src/common/offline-default-receipt')

describe('Offline default-only receipt', () => {
  const authority = { generation: '1', epoch: '11111111-1111-4111-8111-111111111111', revision: '2' }
  const identity = 'a'.repeat(64)
  const payload = { source: 'SCREEN', aspect_ratio: '16:9', media_id: '22222222-2222-4222-8222-222222222222', version: 'accepted-v1',
    media: { id: '22222222-2222-4222-8222-222222222222', type: 'IMAGE', content_type: 'image/png', sha256: 'b'.repeat(64), size: 123 } }
  it('binds the immutable accepted definition without trusting URLs or physical paths', () => {
    const receipt = makeOfflineDefaultReceipt(identity, authority, payload)
    expect(matchesOfflineDefaultReceipt(receipt, identity, authority, { ...payload, media: { ...payload.media,
      media_url: 'https://expired.invalid/old', local_path: '/untrusted/path', local_url: 'file:///untrusted/path' } })).to.equal(true)
  })
  for (const change of ['identity', 'watermark', 'media', 'version', 'hash', 'size', 'type', 'source', 'schema', 'extra']) it(`refuses changed ${change}`, () => {
    let receipt = makeOfflineDefaultReceipt(identity, authority, payload), id = identity, floor = authority
    let value = { ...payload, media: { ...payload.media } }
    if (change === 'identity') id = 'c'.repeat(64)
    if (change === 'watermark') floor = { ...authority, revision: '3' }
    if (change === 'media') value.media_id = '33333333-3333-4333-8333-333333333333'
    if (change === 'version') value.version = 'v2'
    if (change === 'hash') value.media.sha256 = 'c'.repeat(64)
    if (change === 'size') value.media.size++
    if (change === 'type') value.media.type = 'VIDEO'
    if (change === 'source') value.source = 'GLOBAL'
    if (change === 'schema') receipt = { ...receipt, schemaVersion: true }
    if (change === 'extra') receipt = { ...receipt, freshLease: true }
    expect(matchesOfflineDefaultReceipt(receipt, id, floor, value)).to.equal(false)
  })
  it('does not issue a receipt for malformed authority, missing descriptor or WEBPAGE', () => {
    expect(makeOfflineDefaultReceipt(identity, { ...authority, generation: 1 }, payload)).to.equal(undefined)
    expect(makeOfflineDefaultReceipt(identity, authority, { ...payload, media: { ...payload.media, sha256: undefined } })).to.equal(undefined)
    expect(makeOfflineDefaultReceipt(identity, authority, { ...payload, media: { ...payload.media, type: 'WEBPAGE' } })).to.equal(undefined)
  })
  it('stores only the watermark from a full fresh control, never its receipt token or lease', () => {
    const receipt = makeOfflineDefaultReceipt(identity, { ...authority, receipt_token: 'secret', valid_until: 'future' }, payload)
    expect(Object.keys(receipt.authority).sort()).to.deep.equal(['epoch', 'generation', 'revision'])
    expect(matchesOfflineDefaultReceipt(receipt, identity, authority, payload)).to.equal(true)
  })
})

import { describe, expect, it } from 'vitest';
import { snapshotMayStillReference } from './media-authority-references';

describe('Frozen publication reference expiry', () => {
  const id = 'abb2662f-073a-4294-bfee-dd9a2c9a9133';
  const now = new Date('2026-12-05T04:00:00Z');
  const payload = (end_at: unknown) => ({ schedule: { items: [{ end_at, presentation: { items: [{ media_id: id }] } }] } });
  it('protects explicit future references and accepts equal instants in other offsets', () => {
    expect(snapshotMayStillReference(payload('2026-12-05T04:00:01Z'), id, now)).toBe(true);
    expect(snapshotMayStillReference(payload('2026-12-05T09:30:00+05:30'), id, now)).toBe(false);
  });
  it('keeps ambiguous, malformed and unrecognized structures protected', () => {
    for (const end of [null, undefined, 'not-a-date', '2026-12-04T00:00:00']) {
      expect(snapshotMayStillReference(payload(end), id, now)).toBe(true);
    }
    expect(snapshotMayStillReference({ media_id: id }, id, now)).toBe(true);
    expect(snapshotMayStillReference({ schedule: { items: [] }, media_id: id }, id, now)).toBe(true);
  });
  it('does not let an expired item hide a matching future item', () => {
    const old = payload('2026-12-04T00:00:00Z');
    old.schedule.items.push(payload('2026-12-06T00:00:00Z').schedule.items[0]);
    expect(snapshotMayStillReference(old, id, now)).toBe(true);
  });
});

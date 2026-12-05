import { describe, expect, it } from 'vitest';
import { ownsMediaObjectKey } from './media-permanent-delete';
describe('purge object namespace ownership', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  it('accepts exact source and derived namespaces, not UUID substring matches', () => {
    expect(ownsMediaObjectKey(id, `uploads/2026/12/04/${id}_photo.png`)).toBe(true);
    expect(ownsMediaObjectKey(id, `${id}/hls/segment_000.ts`)).toBe(true);
    expect(ownsMediaObjectKey(id, `live-fallbacks/v1/sha256/${id}`)).toBe(false);
    expect(ownsMediaObjectKey(id, `uploads/2026/12/04/${id}2_photo.png`)).toBe(false);
    expect(ownsMediaObjectKey(id, `someone/${id}/photo.png`)).toBe(false);
    expect(ownsMediaObjectKey(id, 'shared/photo.png')).toBe(false);
  });
});

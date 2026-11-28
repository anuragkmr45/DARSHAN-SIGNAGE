import { describe, expect, it } from 'vitest';
import {
  attachResolvedMediaToScheduleSnapshot,
  buildResolvedMediaAssets,
  collectFrozenReadyOverrides,
} from '@/utils/resolved-media';
import { serializeMediaRecord } from './media';

describe('resolved media assets', () => {
  it('collects one consistent frozen ordinary object across items/slots, normalizes UUID case and marks absent references unknown', () => {
    const media = '11111111-1111-4111-8111-111111111111',
      object = 'abcdef12-1111-4111-8111-111111111111';
    const map = collectFrozenReadyOverrides({
      schedule: {
        items: [
          {
            presentation: {
              items: [{ media_id: media, media: { ready_object_id: object, type: 'IMAGE' } }],
              slots: [
                { media_id: media, media: { ready_object_id: object.toUpperCase() } },
                { media_id: 'legacy', media: { type: 'IMAGE' } },
              ],
            },
          },
        ],
      },
    });
    expect(map.get(media)).toMatchObject({ objectId: object, mediaType: 'IMAGE' });
    expect(map.get('legacy')?.objectId).toBeNull();
  });
  it('fails closed on conflicting or malformed frozen references and does not reinterpret LIVE graphs', () => {
    const entry = (id: string) => ({ media_id: 'same', media: { ready_object_id: id } });
    expect(() =>
      collectFrozenReadyOverrides({
        schedule: {
          items: [
            {
              presentation: {
                items: [entry('11111111-1111-4111-8111-111111111111')],
                slots: [entry('22222222-2222-4222-8222-222222222222')],
              },
            },
          ],
        },
      })
    ).toThrow(expect.objectContaining({ code: 'SNAPSHOT_READY_REFERENCE_CONFLICT' }));
    expect(() =>
      collectFrozenReadyOverrides({
        schedule: { items: [{ presentation: { items: [entry('invalid')] } }] },
      })
    ).toThrow(expect.objectContaining({ code: 'SNAPSHOT_READY_REFERENCE_INVALID' }));
    expect(
      collectFrozenReadyOverrides({
        schedule: { items: [{ source_kind: 'LIVE', presentation: { items: [entry('invalid')] } }] },
      }).size
    ).toBe(0);
  });
  it('requires matching immutable descriptors in every occurrence and rejects conflicting hashes or sizes', () => {
    const object = '11111111-1111-4111-8111-111111111111';
    const entry = (sha256 = 'A'.repeat(64), size = 314) => ({
      media_id: 'same',
      media: { ready_object_id: object, sha256, size },
    });
    const snapshot = (items: any[], slots: any[] = []) => ({
      schedule: { items: [{ presentation: { items, slots } }] },
    });
    expect(collectFrozenReadyOverrides(snapshot([entry()], [entry()])).get('same')).toMatchObject({
      expected: { sha256: 'a'.repeat(64), size: 314 },
      legacyUnknown: false,
    });
    for (const other of [entry('b'.repeat(64)), entry('a'.repeat(64), 315)]) {
      expect(() => collectFrozenReadyOverrides(snapshot([entry()], [other]))).toThrow(
        expect.objectContaining({ code: 'SNAPSHOT_READY_DESCRIPTOR_CONFLICT' })
      );
    }
    const partial = { media_id: 'same', media: { ready_object_id: object } };
    expect(
      collectFrozenReadyOverrides(snapshot([entry()], [partial])).get('same')?.legacyUnknown
    ).toBe(true);
    for (const invalid of [
      entry('bad'),
      entry('a'.repeat(64), 0),
      entry('a'.repeat(64), Number.MAX_SAFE_INTEGER + 1),
    ]) {
      expect(collectFrozenReadyOverrides(snapshot([invalid])).get('same')?.legacyUnknown).toBe(
        true
      );
    }
  });
  it('preserves the exact converted READY object digest and bytes through every ordinary representation', () => {
    const hash = 'ab'.repeat(32),
      object = '11111111-1111-4111-8111-111111111111';
    const media = serializeMediaRecord(
      {
        id: 'converted',
        name: 'source.docx',
        type: 'DOCUMENT',
        status: 'READY',
        source_size: 9999,
        source_content_type:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ready_object_id: object,
      },
      'https://fixture.test/ready.pdf',
      {
        ready_object_id: object,
        ready_object_sha256: hash.toUpperCase(),
        ready_object_created_at: new Date('2026-01-01T00:00:00Z'),
        size: 314,
        content_type: 'application/pdf',
      }
    );
    expect(media).toMatchObject({
      sha256: hash,
      size: 314,
      ready_object_id: object,
      ready_object_sha256: hash,
      ready_object_created_at: '2026-01-01T00:00:00.000Z',
    });
    const map = new Map([['converted', media]]);
    expect(buildResolvedMediaAssets(map).converted).toMatchObject({
      sha256: hash,
      size: 314,
      ready_object_id: object,
      content_type: 'application/pdf',
    });
    const snapshot = attachResolvedMediaToScheduleSnapshot(
      {
        schedule: {
          items: [
            {
              presentation: {
                items: [{ media_id: 'converted' }],
                slots: [{ media_id: 'converted' }],
              },
            },
          ],
        },
      },
      map
    );
    expect(snapshot.schedule.items[0].presentation.items[0].media).toMatchObject({
      sha256: hash,
      size: 314,
    });
    expect(snapshot.schedule.items[0].presentation.slots[0].media).toMatchObject({
      sha256: hash,
      size: 314,
    });
  });
  it('does not invent a trusted hash or positive size from absent/invalid descriptors', () => {
    for (const size of [0, -1, Number.MAX_SAFE_INTEGER + 1, NaN]) {
      const media = serializeMediaRecord({ id: 'legacy', name: 'legacy', type: 'IMAGE' }, null, {
        ready_object_sha256: 'not-a-content-checksum',
        size,
      });
      expect(media.sha256).toBeUndefined();
      expect(media.size).toBeUndefined();
    }
  });
  it('exposes a converted Office document as a playable PDF', () => {
    const map = new Map([
      [
        'document-1',
        {
          id: 'document-1',
          name: 'Quarterly report.docx',
          type: 'DOCUMENT',
          status: 'READY',
          media_url: 'https://cms.example.test/media-ready/document-1/ready.pdf',
          content_type: 'application/pdf',
          source_content_type:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        } as any,
      ],
    ]);

    expect(buildResolvedMediaAssets(map)['document-1']).toMatchObject({
      type: 'DOCUMENT',
      status: 'READY',
      playback_url: 'https://cms.example.test/media-ready/document-1/ready.pdf',
      content_type: 'application/pdf',
      source_content_type:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  });

  it('does not expose retired webpage URLs to a player', () => {
    const map = new Map([
      [
        'web-1',
        {
          id: 'web-1',
          name: 'Operations board',
          filename: 'Operations board',
          type: 'WEBPAGE',
          status: 'READY',
          source_url: 'https://dashboard.example.test/live',
          media_url: 'https://storage.example.test/fallback.png',
          fallback_media_url: 'https://storage.example.test/fallback.png',
          content_type: 'image/png',
          source_content_type: 'text/html',
        } as any,
      ],
    ]);
    const assets = buildResolvedMediaAssets(map);

    expect(assets['web-1']).toMatchObject({
      name: 'Operations board',
      type: 'WEBPAGE',
      playback_url: null,
      preview_url: null,
    });
    expect(assets['web-1']).not.toHaveProperty('source_url');
    expect(buildResolvedMediaAssets(map, { includeSourceUrl: true })['web-1']).toMatchObject({
      source_url: null,
    });
  });
});

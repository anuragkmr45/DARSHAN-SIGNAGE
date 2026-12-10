import { eq, inArray } from 'drizzle-orm';
import { getDatabase, schema } from '@/db';
import { resolveMediaAccess } from '@/utils/media-access';
import { serializeMediaRecord } from '@/utils/media';
import type { S3UrlAudience } from '@/s3';
import { AppError } from '@/utils/app-error';

export type FrozenReadyOverride = {
  objectId: string | null;
  mediaType?: typeof schema.media.$inferSelect.type;
  expected?: { sha256: string; size: number };
  legacyUnknown: boolean;
};
const frozenUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Read only the ordinary frozen presentation graph selected for this device. */
export function collectFrozenReadyOverrides(snapshot: any): Map<string, FrozenReadyOverride> {
  const result = new Map<string, FrozenReadyOverride>();
  for (const item of Array.isArray(snapshot?.schedule?.items) ? snapshot.schedule.items : []) {
    if (item?.source_kind === 'LIVE' || item?.live_policy || item?.live_session_id) continue;
    for (const entry of [
      ...(Array.isArray(item?.presentation?.items) ? item.presentation.items : []),
      ...(Array.isArray(item?.presentation?.slots) ? item.presentation.slots : []),
    ]) {
      if (typeof entry?.media_id !== 'string') continue;
      const id = entry.media_id.toLowerCase(),
        raw = entry.media?.ready_object_id;
      if (raw !== undefined && raw !== null && (typeof raw !== 'string' || !frozenUuid.test(raw)))
        throw new AppError({
          statusCode: 503,
          code: 'SNAPSHOT_READY_REFERENCE_INVALID',
          message: 'Published snapshot contains an invalid frozen READY reference.',
        });
      const objectId = typeof raw === 'string' ? raw.toLowerCase() : null,
        prior = result.get(id);
      if (prior?.objectId && objectId && prior.objectId !== objectId)
        throw new AppError({
          statusCode: 503,
          code: 'SNAPSHOT_READY_REFERENCE_CONFLICT',
          message: 'Published snapshot contains conflicting frozen READY references.',
        });
      const rawHash = entry.media?.sha256 ?? entry.media?.ready_object_sha256,
        rawSize = entry.media?.size;
      const expected =
        objectId &&
        typeof rawHash === 'string' &&
        /^[0-9a-f]{64}$/i.test(rawHash) &&
        Number.isSafeInteger(rawSize) &&
        rawSize > 0
          ? { sha256: rawHash.toLowerCase(), size: rawSize }
          : undefined;
      if (
        prior?.expected &&
        expected &&
        (prior.expected.sha256 !== expected.sha256 || prior.expected.size !== expected.size)
      )
        throw new AppError({
          statusCode: 503,
          code: 'SNAPSHOT_READY_DESCRIPTOR_CONFLICT',
          message: 'Published snapshot contains conflicting frozen READY descriptors.',
        });
      const mediaType = ['IMAGE', 'VIDEO', 'DOCUMENT', 'WEBPAGE'].includes(entry.media?.type)
        ? entry.media.type
        : undefined;
      result.set(id, {
        objectId: prior?.objectId ?? objectId,
        mediaType: prior?.mediaType ?? mediaType,
        expected: prior?.expected ?? expected,
        legacyUnknown: prior?.legacyUnknown === true || !expected,
      });
    }
  }
  return result;
}

export type ResolvedMediaAsset = {
  id: string;
  name: string;
  type: string;
  playback_url: string | null;
  preview_url: string | null;
  content_type: string | null;
  source_content_type: string | null;
  status: string | null;
  page_count: number | null;
  sha256?: string | null;
  size?: number | null;
  ready_object_id?: string | null;
  ready_object_sha256?: string | null;
  ready_object_created_at?: string | null;
  ready_reference_status?: 'FROZEN' | 'FROZEN_UNAVAILABLE' | 'LEGACY_UNKNOWN';
  fallback_revision?: string | null;
  fallback_sha256?: string | null;
  fallback_captured_at?: string | null;
  source_url?: string | null;
};

export function buildResolvedMediaRepresentation(
  media: ReturnType<typeof serializeMediaRecord>,
  options: { includeSourceUrl?: boolean } = {}
): ResolvedMediaAsset {
  const isWebpage = media.type === 'WEBPAGE';
  return {
    id: media.id,
    name: media.name || media.filename || 'Untitled media',
    type: media.type ?? 'UNKNOWN',
    playback_url: isWebpage ? null : (media.media_url ?? null),
    preview_url: isWebpage ? null : (media.media_url ?? null),
    content_type: media.content_type ?? null,
    source_content_type: media.source_content_type ?? null,
    status: media.status ?? null,
    page_count: media.page_count ?? null,
    sha256: isWebpage ? null : (media.sha256 ?? null),
    size: media.size ?? null,
    ready_object_id: media.ready_object_id ?? null,
    ready_object_sha256: isWebpage ? null : (media.ready_object_sha256 ?? null),
    ready_object_created_at: media.ready_object_created_at ?? null,
    ready_reference_status: media.ready_reference_status,
    fallback_revision: null,
    fallback_sha256: null,
    fallback_captured_at: null,
    ...(options.includeSourceUrl
      ? { source_url: isWebpage ? null : (media.source_url ?? null) }
      : {}),
  };
}

export function buildResolvedMediaAssets(
  mediaMap: Map<string, ReturnType<typeof serializeMediaRecord>>,
  options: { includeSourceUrl?: boolean } = {}
): Record<string, ResolvedMediaAsset> {
  const assets: Record<string, ResolvedMediaAsset> = {};
  for (const [id, media] of mediaMap.entries()) {
    assets[id] = buildResolvedMediaRepresentation(media, options);
  }
  return assets;
}

export async function buildResolvedMediaMap(
  mediaIds: string[],
  db = getDatabase(),
  audience: S3UrlAudience = 'cms',
  options: { frozenReadyOverrides?: ReadonlyMap<string, FrozenReadyOverride> } = {}
): Promise<Map<string, ReturnType<typeof serializeMediaRecord>>> {
  const uniqueIds = Array.from(new Set(mediaIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const currentMediaRows = await db
    .select()
    .from(schema.media)
    .where(inArray(schema.media.id, uniqueIds as any));
  // The caller selects immutable snapshot references independently of the URL
  // recipient. An authorized CMS inspection of a device snapshot must sign the
  // same frozen object, rather than silently selecting the current media asset.
  const frozen = options.frozenReadyOverrides;
  const mediaRows = currentMediaRows.map((media) => {
    const reference = frozen?.get(media.id);
    return reference?.objectId
      ? {
          ...media,
          ready_object_id: reference.objectId,
          type: reference.mediaType ?? media.type,
          status: 'READY' as const,
          source_bucket: null,
          source_object_key: null,
          source_size: null,
          source_content_type: null,
        }
      : media;
  });
  const readyObjectIds = Array.from(
    new Set(
      mediaRows.map((media) => media.ready_object_id).filter((id): id is string => Boolean(id))
    )
  );
  const readyObjects = readyObjectIds.length
    ? await db
        .select()
        .from(schema.storageObjects)
        .where(inArray(schema.storageObjects.id, readyObjectIds as any))
    : [];
  const readyObjectMap = new Map(
    readyObjects.map((storageObject) => [storageObject.id, storageObject])
  );
  const resolvedEntries = await Promise.all(
    mediaRows.map(async (media) => {
      const reference = frozen?.get(media.id),
        legacy = frozen !== undefined && (!reference?.expected || reference.legacyUnknown);
      const stored = reference?.objectId ? readyObjectMap.get(reference.objectId) : undefined;
      if (
        frozen !== undefined &&
        !legacy &&
        reference?.expected &&
        (!stored ||
          stored.sha256?.toLowerCase() !== reference.expected.sha256 ||
          stored.size !== reference.expected.size)
      ) {
        const unavailable = serializeMediaRecord(media, null, {
          ready_reference_status: 'FROZEN_UNAVAILABLE',
        });
        return [
          media.id,
          {
            ...unavailable,
            size: undefined,
            sha256: undefined,
            ready_object_sha256: undefined,
            ready_object_created_at: undefined,
          },
        ] as const;
      }
      const access = await resolveMediaAccess(media, db, { audience, readyObjectMap });
      const trustedDescriptor =
        media.type !== 'WEBPAGE' &&
        /^[0-9a-f]{64}$/i.test(access.ready_object_sha256 ?? '') &&
        Number.isSafeInteger(access.size) &&
        Number(access.size) > 0;
      const serialized = serializeMediaRecord(media, access.media_url, {
        content_type: access.content_type,
        source_content_type: access.source_content_type,
        size: access.size,
        ready_object_id: access.ready_object_id,
        ready_object_sha256: access.ready_object_sha256,
        ready_object_created_at: access.ready_object_created_at,
        ready_reference_status:
          frozen === undefined
            ? undefined
            : legacy
              ? 'LEGACY_UNKNOWN'
              : trustedDescriptor && !access.is_object_missing
                ? 'FROZEN'
                : 'FROZEN_UNAVAILABLE',
      });
      return [
        media.id,
        legacy || (frozen !== undefined && access.is_object_missing)
          ? {
              ...serialized,
              sha256: undefined,
              size: undefined,
              ready_object_id: legacy ? undefined : serialized.ready_object_id,
              ready_object_sha256: undefined,
              ready_object_created_at: undefined,
            }
          : serialized,
      ] as const;
    })
  );

  return new Map(resolvedEntries);
}

function hydratePresentationEntry(
  entry: any,
  mediaMap: Map<string, ReturnType<typeof serializeMediaRecord>>
) {
  if (!entry || typeof entry !== 'object') {
    return entry;
  }

  const mediaId = typeof entry.media_id === 'string' ? entry.media_id : undefined;
  const resolvedMedia = mediaId ? mediaMap.get(mediaId.toLowerCase()) : undefined;

  if (!resolvedMedia) {
    return entry;
  }

  return {
    ...entry,
    media: {
      ...(entry.media && typeof entry.media === 'object' ? entry.media : {}),
      ...resolvedMedia,
      url: resolvedMedia.type === 'WEBPAGE' ? null : (resolvedMedia.media_url ?? null),
      fallback_url:
        resolvedMedia.type === 'WEBPAGE' ? null : (resolvedMedia.fallback_media_url ?? null),
      media_type: resolvedMedia.type,
    },
  };
}

export function attachResolvedMediaToScheduleSnapshot(
  snapshot: any,
  mediaMap: Map<string, ReturnType<typeof serializeMediaRecord>>
) {
  if (!snapshot || typeof snapshot !== 'object') {
    return snapshot;
  }

  const schedule = snapshot.schedule;
  if (!schedule || typeof schedule !== 'object' || !Array.isArray(schedule.items)) {
    return snapshot;
  }

  return {
    ...snapshot,
    schedule: {
      ...schedule,
      items: schedule.items.map((item: any) => {
        if (
          !item ||
          typeof item !== 'object' ||
          !item.presentation ||
          typeof item.presentation !== 'object'
        ) {
          return item;
        }

        return {
          ...item,
          presentation: {
            ...item.presentation,
            items: Array.isArray(item.presentation.items)
              ? item.presentation.items.map((entry: any) =>
                  hydratePresentationEntry(entry, mediaMap)
                )
              : item.presentation.items,
            slots: Array.isArray(item.presentation.slots)
              ? item.presentation.slots.map((entry: any) =>
                  hydratePresentationEntry(entry, mediaMap)
                )
              : item.presentation.slots,
          },
        };
      }),
    },
  };
}

export async function buildResolvedMediaUrls(
  mediaIds: string[],
  db = getDatabase(),
  audience: S3UrlAudience = 'cms'
): Promise<Record<string, string>> {
  const mediaMap = await buildResolvedMediaMap(mediaIds, db, audience);
  const result: Record<string, string> = {};

  for (const [mediaId, media] of mediaMap.entries()) {
    const url = media.type === 'WEBPAGE' ? null : media.media_url;
    if (typeof url === 'string' && url.length > 0) {
      result[mediaId] = url;
    }
  }

  return result;
}

export async function buildResolvedMediaRecord(
  mediaId?: string | null,
  db = getDatabase(),
  audience: S3UrlAudience = 'cms'
) {
  if (!mediaId) return null;
  const [media] = await db.select().from(schema.media).where(eq(schema.media.id, mediaId)).limit(1);
  if (!media) return null;

  const access = await resolveMediaAccess(media, db, { audience });
  const serialized = serializeMediaRecord(media, access.media_url, {
    content_type: access.content_type,
    source_content_type: access.source_content_type,
    size: access.size,
    ready_object_id: access.ready_object_id,
    ready_object_sha256: access.ready_object_sha256,
    ready_object_created_at: access.ready_object_created_at,
  });
  const representation = buildResolvedMediaRepresentation(serialized, {
    includeSourceUrl: audience === 'cms',
  });
  return {
    ...serialized,
    ...representation,
    url: representation.playback_url,
    fallback_url: representation.preview_url,
    media_type: serialized.type,
  };
}

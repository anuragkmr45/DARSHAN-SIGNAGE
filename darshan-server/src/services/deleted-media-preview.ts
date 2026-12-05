import { inArray } from 'drizzle-orm';
import { getDatabase, schema, type DbExecutor } from '@/db';
import { getPresignedUrl, headObject } from '@/s3';
import { MEDIA_PURGED, MEDIA_PURGE_PENDING } from './media-permanent-delete';

/** Only call after the deleted-media administrator permission check. Normal
 * playback/media lookups retain their deleted-record denial. */
export async function deletedMediaPreview(media: typeof schema.media.$inferSelect, executor: DbExecutor = getDatabase()) {
  const base = { preview_url: null as string | null, thumbnail_url: null as string | null,
    content_type: null as string | null, source_content_type: media.source_content_type,
    preview_unavailable_reason: null as string | null,
    permanent_delete_state: media.status_reason === MEDIA_PURGE_PENDING ? 'pending' as const : 'none' as const };
  if ([MEDIA_PURGE_PENDING, MEDIA_PURGED].includes(media.status_reason ?? '')) {
    return { ...base, preview_unavailable_reason: 'PERMANENT_DELETE_REQUESTED' };
  }
  if (media.type === 'WEBPAGE') return { ...base, preview_unavailable_reason: 'WEBPAGE_RETIRED' };
  const ids = [media.ready_object_id, media.thumbnail_object_id, media.source_object_id].filter(Boolean) as string[];
  const objects = ids.length ? await executor.select().from(schema.storageObjects).where(inArray(schema.storageObjects.id, ids)) : [];
  const ready = objects.find(row => row.id === media.ready_object_id);
  const source = objects.find(row => row.id === media.source_object_id);
  const original = media.source_bucket && media.source_object_key ? {
    bucket: media.source_bucket, object_key: media.source_object_key, content_type: media.source_content_type,
  } : source;
  // HLS manifests cannot be played directly by every CMS browser; a safe
  // original MP4 remains previewable without changing normal playback URLs.
  const supported = (object: { content_type: string | null } | undefined) =>
    !!object && /^(image\/(jpeg|png|webp)|video\/(mp4|quicktime)|application\/pdf)$/i.test(object.content_type ?? '');
  const preview = supported(ready) ? ready : supported(original) ? original : undefined;
  const thumbnail = objects.find(row => row.id === media.thumbnail_object_id);
  const sign = async (object: { bucket: string; object_key: string; content_type: string | null } | undefined) => {
    if (!object) return null;
    await headObject(object.bucket, object.object_key);
    return getPresignedUrl(object.bucket, object.object_key, { expiresIn: 300, audience: 'cms',
      responseContentType: object.content_type ?? undefined });
  };
  if (thumbnail?.content_type?.startsWith('image/')) {
    try { base.thumbnail_url = await sign(thumbnail); } catch { /* A missing preview must not hide Restore. */ }
  }
  if (preview) {
    try { base.preview_url = await sign(preview); base.content_type = preview.content_type; } catch { /* Explicit unavailable state below. */ }
  }
  if (!base.preview_url && !base.thumbnail_url) base.preview_unavailable_reason = 'PREVIEW_UNAVAILABLE';
  return base;
}

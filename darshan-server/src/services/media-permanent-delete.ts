import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { getDatabase, schema, type DbExecutor } from '@/db';
import { createMediaRepository } from '@/db/repositories/media';
import { createAuditLogRepository } from '@/db/repositories/audit-log';
import { deleteObject, listObjectKeys } from '@/s3';
import { config } from '@/config';
import { AppError } from '@/utils/app-error';
import { createLogger } from '@/utils/logger';

export const MEDIA_PURGE_PENDING = 'MEDIA_PURGE_PENDING';
export const MEDIA_PURGED = 'MEDIA_PURGED';
const logger = createLogger('media-permanent-delete');
type Media = typeof schema.media.$inferSelect;
type Location = { bucket: string; object_key: string };

export function ownsMediaObjectKey(mediaId: string, key: string) {
  return key.startsWith(`${mediaId}/`) || new RegExp(`^uploads/\\d{4}/\\d{2}/\\d{2}/${mediaId}[_\\.]`).test(key);
}

async function assertNoReferences(media: Media, tx: DbExecutor) {
  const usage = await createMediaRepository().getUsageSummary(media.id, tx);
  // Published snapshots freeze media descriptors even after editable content
  // changes. Retain those bytes rather than invalidating old authority/history.
  const frozen = await tx.select({ id: schema.scheduleSnapshots.id }).from(schema.scheduleSnapshots)
    .where(sql`${schema.scheduleSnapshots.payload}::text LIKE ${`%${media.id}%`}`).limit(1);
  if (usage.inUse || frozen.length) throw new AppError({ statusCode: 409, code: 'MEDIA_IN_USE',
    message: 'This media is still referenced and cannot be permanently deleted.',
    details: { references: [...usage.references, ...(frozen.length ? ['published_snapshots'] : [])] } });
  const uploads = await tx.select({ state: schema.mediaUploadSessions.state }).from(schema.mediaUploadSessions)
    .where(and(eq(schema.mediaUploadSessions.media_id, media.id), inArray(schema.mediaUploadSessions.state, ['INITIALIZING', 'ACTIVE', 'FINALIZING']))).limit(1);
  if (uploads.length) throw new AppError({ statusCode: 409, code: 'MEDIA_UPLOAD_ACTIVE', message: 'Wait for the upload to finish or cancel before permanent deletion.' });
  const jobTable = sql.raw(`"${config.PG_BOSS_SCHEMA.replace(/"/g, '""')}".job`);
  const jobs = await tx.execute(sql`SELECT 1 FROM ${jobTable} j WHERE j.name IN ('ffmpeg:transcode','ffmpeg:thumbnail','document:convert')
    AND j.data->>'mediaId'=${media.id} AND j.state IN ('created','retry','active') LIMIT 1`);
  if (jobs.rows.length) throw new AppError({ statusCode: 409, code: 'MEDIA_PROCESSING_ACTIVE', message: 'Wait for media processing to finish before permanent deletion.' });
}

async function trackedLocations(media: Media, tx: DbExecutor) {
  const ids = [media.source_object_id, media.ready_object_id, media.thumbnail_object_id].filter(Boolean) as string[];
  const objects = ids.length ? await tx.select().from(schema.storageObjects).where(inArray(schema.storageObjects.id, ids)).orderBy(schema.storageObjects.id).for('update') : [];
  const locations = objects.map(row => ({ bucket: row.bucket, object_key: row.object_key }));
  if (media.source_bucket && media.source_object_key) locations.push({ bucket: media.source_bucket, object_key: media.source_object_key });
  for (const location of locations) if (!ownsMediaObjectKey(media.id, location.object_key)) {
    throw new AppError({ statusCode: 409, code: 'MEDIA_OBJECT_OWNERSHIP_UNKNOWN', message: 'This legacy storage key cannot be safely purged automatically.' });
  }
  return { objects, locations };
}

async function assertPrivateLocations(media: Media, locations: Location[], tx: DbExecutor) {
  if (!locations.length) return;
  const byBucket = new Map<string, string[]>();
  for (const location of locations) byBucket.set(location.bucket, [...(byBucket.get(location.bucket) ?? []), location.object_key]);
  for (const [bucket, keys] of byBucket) {
    // Include every tracked row at each physical location, not merely the three
    // media pointers. The bucket/key uniqueness constraint makes this exact.
    const result = await tx.execute(sql`SELECT so.id FROM storage_objects so WHERE so.bucket=${bucket} AND so.object_key IN (${sql.join(keys.map(key => sql`${key}`), sql`, `)}) AND (
      EXISTS(SELECT 1 FROM media m WHERE m.id<>${media.id} AND (m.source_object_id=so.id OR m.ready_object_id=so.id OR m.thumbnail_object_id=so.id OR (m.source_bucket=so.bucket AND m.source_object_key=so.object_key)))
      OR EXISTS(SELECT 1 FROM live_fallback_preparation_assets x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM live_occurrence_assets x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM schedule_snapshots x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM heartbeats x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM proof_of_play x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM screenshots x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM request_attachments x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM audit_logs x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM system_logs x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM login_attempts x WHERE x.storage_object_id=so.id)
      OR EXISTS(SELECT 1 FROM log_archives x WHERE x.storage_object_id=so.id)) LIMIT 1`);
    const sharedRaw = await tx.select({ id: schema.media.id }).from(schema.media).where(and(ne(schema.media.id, media.id), eq(schema.media.source_bucket, bucket), inArray(schema.media.source_object_key, keys))).limit(1);
    if (result.rows.length || sharedRaw.length) throw new AppError({ statusCode: 409, code: 'MEDIA_STORAGE_SHARED', message: 'A retained record shares this storage object. Permanent deletion is blocked.' });
  }
}

/** Validate while the authorized caller holds the media row lock. */
export async function preparePermanentMediaDelete(media: Media, tx: DbExecutor) {
  await assertNoReferences(media, tx);
  const { locations } = await trackedLocations(media, tx);
  await assertPrivateLocations(media, locations, tx);
}

/** Durable intent is committed before any destructive object operation. A
 * failure rolls back only this cleanup attempt: the prior tombstone remains
 * nonrestorable, with its exact object pointers available for safe retry. */
export async function finishPermanentMediaDelete(mediaId: string) {
  try {
    return await getDatabase().transaction(async tx => {
      const [media] = await tx.select().from(schema.media).where(eq(schema.media.id, mediaId)).for('update');
      if (!media || media.status_reason === MEDIA_PURGED) return true;
      if (!media.deleted_at || media.status_reason !== MEDIA_PURGE_PENDING) return false;
      await assertNoReferences(media, tx);
      const { locations } = await trackedLocations(media, tx);
      // Legacy direct PUT grants last an hour. Do not call bytes permanently
      // removed while a previously issued grant could recreate the object.
      const [session] = await tx.select({ id: schema.mediaUploadSessions.id }).from(schema.mediaUploadSessions).where(eq(schema.mediaUploadSessions.media_id, media.id)).limit(1);
      if (!session) {
        // created_at is canonical UTC in a timestamp-without-time-zone column.
        // Compare in PostgreSQL rather than interpreting it through Node's TZ.
        const [age] = await tx.select({ expired: sql<boolean>`${schema.media.created_at} <= ((now() AT TIME ZONE 'UTC') - interval '1 hour')` })
          .from(schema.media).where(eq(schema.media.id, media.id));
        if (!age?.expired) return false;
      }
      // Derived HLS segments may not have individual storage rows. Enumerate
      // only this exact UUID prefix in the two application-derived buckets.
      for (const bucket of ['media-ready', 'media-thumbnails']) {
        for (const key of await listObjectKeys(bucket, `${media.id}/`)) locations.push({ bucket, object_key: key });
      }
      await assertPrivateLocations(media, locations, tx);
      const unique = new Map(locations.map(location => [`${location.bucket}/${location.object_key}`, location]));
      for (const location of unique.values()) await deleteObject(location.bucket, location.object_key);
      await tx.update(schema.media).set({ status_reason: MEDIA_PURGED, source_object_id: null, ready_object_id: null,
        thumbnail_object_id: null, source_bucket: null, source_object_key: null, source_url: null, updated_at: new Date() }).where(eq(schema.media.id, media.id));
      // Retain the harmless storage metadata until ordinary orphan GC. This
      // additionally rechecks blob deletion after old GET/PUT capability expiry.
      await createAuditLogRepository().create({ user_id: media.deleted_by ?? media.created_by, action: 'MEDIA_PERMANENT_DELETE_COMPLETE', resource_type: 'Media', resource_id: media.id }, tx);
      return true;
    });
  } catch (error) {
    logger.warn({ mediaId, category: error instanceof AppError ? error.code : 'STORAGE_CLEANUP_RETRY' }, 'Permanent media deletion remains pending');
    return false;
  }
}

/** Bounded recovery uses the existing hourly cleanup worker, not request replay. */
export async function retryPendingMediaDeletes(limit = 20) {
  const rows = await getDatabase().select({ id: schema.media.id }).from(schema.media)
    .where(and(isNotNull(schema.media.deleted_at), eq(schema.media.status_reason, MEDIA_PURGE_PENDING)))
    .orderBy(schema.media.updated_at).limit(Math.min(100, Math.max(1, limit)));
  let completed = 0;
  for (const row of rows) if (await finishPermanentMediaDelete(row.id)) completed++;
  return { attempted: rows.length, completed };
}

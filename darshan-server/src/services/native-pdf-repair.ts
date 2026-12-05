import { createHash } from 'node:crypto';
import { and, eq, isNull, sql, type SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase, schema, type DbExecutor } from '@/db';
import { getObject, headObject, deleteObject } from '@/s3';
import { config } from '@/config';
import { AppError } from '@/utils/app-error';
import { inspectPdfPageCount } from '@/utils/pdf-metadata';
import { createAuditLogRepository } from '@/db/repositories/audit-log';
import { materializeDocumentReadyPdf } from './document-ready-object';

const uuid = z.string().uuid();
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const fail = (code: string, message: string): never => { throw new AppError({ statusCode: 409, code, message }); };

async function requireOperator(id: string | undefined, db: DbExecutor, lock = false) {
  if (!id) throw AppError.forbidden('Apply requires an existing active SUPER_ADMIN operator UUID.');
  uuid.parse(id);
  const query = db.select({ id: schema.users.id, active: schema.users.is_active, deleted: schema.users.deleted_at,
    role: schema.roles.name }).from(schema.users).innerJoin(schema.roles, eq(schema.roles.id, schema.users.role_id))
    .where(eq(schema.users.id, id));
  const [actor] = lock ? await query.for('share') : await query;
  if (!actor?.active || actor.deleted || actor.role !== 'SUPER_ADMIN') throw AppError.forbidden('An active SUPER_ADMIN operator is required.');
  return id;
}

/** Local operator CLI only: one exact UUID, read-only unless apply=true.
 * Access comes from normal protected runtime/DB credentials; the supplied
 * operator UUID is validated audit attribution, not HTTP authentication.
 * Data/source validation occurs outside a transaction. A unique delivered key
 * plus exact short CAS prevents one repair from damaging a concurrent winner.
 * Existing immutable snapshots and the original source are never modified. */
export async function repairNativePdf(options: { mediaId: string; apply?: boolean; operatorUserId?: string }) {
  uuid.parse(options.mediaId);
  const db = getDatabase();
  if (options.apply) await requireOperator(options.operatorUserId, db);
  const [selected] = await db.select({ media: schema.media, version: sql<string>`${schema.media.updated_at}::text` })
    .from(schema.media).where(eq(schema.media.id, options.mediaId));
  if (!selected) throw AppError.notFound('Media not found.');
  const media = selected.media;
  if (media.deleted_at || media.type !== 'DOCUMENT' || media.status !== 'READY') {
    fail('NATIVE_PDF_REPAIR_NOT_ELIGIBLE', 'Repair requires a nondeleted READY native PDF.');
  }
  if (media.ready_object_id) return { status: 'ALREADY_BOUND', media_id: media.id, dry_run: !options.apply,
    changed: false, ready_object_id: media.ready_object_id, snapshots_modified: false };
  const [source] = media.source_object_id ? await db.select().from(schema.storageObjects)
    .where(eq(schema.storageObjects.id, media.source_object_id)) : [];
  const bucket = media.source_bucket ?? source?.bucket, key = media.source_object_key ?? source?.object_key;
  if (!bucket || !key) fail('NATIVE_PDF_SOURCE_MISSING', 'The native PDF source location is missing.');
  if (source && ((media.source_bucket && media.source_bucket !== source.bucket) ||
      (media.source_object_key && media.source_object_key !== source.object_key))) {
    fail('NATIVE_PDF_SOURCE_MISMATCH', 'The recorded source descriptors disagree.');
  }
  const contentType = (media.source_content_type ?? source?.content_type ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/pdf') fail('NATIVE_PDF_REQUIRED', 'Only native application/pdf source media can be repaired.');
  const head = await headObject(bucket!, key!);
  const size = Number(head.ContentLength);
  if (!Number.isSafeInteger(size) || size < 1 || size > config.MAX_UPLOAD_MB * 1024 * 1024 ||
      (media.source_size != null && media.source_size !== size) || (source?.size != null && source.size !== size)) {
    fail('NATIVE_PDF_SOURCE_SIZE_MISMATCH', 'Source byte length does not match the recorded bounded upload.');
  }
  const bytes = await getObject(bucket!, key!);
  const sha256 = hash(bytes);
  if (bytes.length !== size || (source?.sha256 != null && source.sha256.toLowerCase() !== sha256)) {
    fail('NATIVE_PDF_SOURCE_HASH_MISMATCH', 'Source bytes do not match their recorded identity.');
  }
  const pageCount = await inspectPdfPageCount(bytes);
  const plan = { media_id: media.id, source_sha256: sha256, source_size: size, page_count: pageCount,
    snapshots_modified: false, requires_normal_republication: true };
  if (!options.apply) return { ...plan, status: 'PLAN', changed: false, dry_run: true };

  const candidate = await materializeDocumentReadyPdf(media.id, bytes);
  let cleanupProvenSafe = true; // Only pre-transaction validation can fail so far.
  try {
    // Detect source replacement while materializing; never modify source bytes.
    if (hash(await getObject(bucket!, key!)) !== sha256) fail('NATIVE_PDF_SOURCE_CHANGED', 'Source bytes changed during repair.');
    const same = (column: SQLWrapper, value: unknown) => sql`${column} IS NOT DISTINCT FROM ${value}`;
    // From this point any exception has an uncertain transaction outcome.
    // Even a successful MVCC read can see the old row while COMMIT is pending.
    // Retain the candidate on every transaction exception; never compensate
    // based on a read that merely appears unbound.
    cleanupProvenSafe = false;
    const updated = await db.transaction(async tx => {
      const actorId = await requireOperator(options.operatorUserId, tx, true);
      const [row] = await tx.update(schema.media).set({ ready_object_id: candidate.object.id,
        page_count: candidate.pageCount, status_reason: null, updated_at: new Date() })
        .where(and(eq(schema.media.id, media.id), eq(schema.media.type, 'DOCUMENT'), eq(schema.media.status, 'READY'),
          isNull(schema.media.deleted_at), isNull(schema.media.ready_object_id),
          sql`${schema.media.updated_at}=${selected.version}::timestamp`,
          same(schema.media.source_object_id, media.source_object_id), same(schema.media.source_bucket, media.source_bucket),
          same(schema.media.source_object_key, media.source_object_key), same(schema.media.source_content_type, media.source_content_type),
          same(schema.media.source_size, media.source_size)))
        .returning({ id: schema.media.id });
      if (row) await createAuditLogRepository().create({ user_id: actorId, action: 'MEDIA_NATIVE_PDF_REPAIR',
        resource_type: 'Media', resource_id: media.id }, tx);
      return Boolean(row);
    });
    cleanupProvenSafe = !updated; // A resolved false CAS proves no binding.
    if (!updated) return { ...plan, status: 'STALE', dry_run: false, changed: false };
    return { ...plan, status: 'REPAIRED', dry_run: false, changed: true, ready_object_id: candidate.object.id,
      ready_object_sha256: candidate.object.sha256, size: candidate.object.size };
  } finally {
    if (cleanupProvenSafe) {
      // Unique operation key, never a winner's key. A storage failure leaves
      // an unreferenced row/object for the existing durable orphan cleaner.
      await deleteObject(candidate.bucket, candidate.key);
      await db.delete(schema.storageObjects).where(eq(schema.storageObjects.id, candidate.object.id));
    }
  }
}

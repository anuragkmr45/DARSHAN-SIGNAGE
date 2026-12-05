import { randomUUID } from 'node:crypto';
import { getDatabase, schema } from '@/db';
import { putObject, deleteObject } from '@/s3';
import { inspectPdfPageCount } from '@/utils/pdf-metadata';

/** Each operation owns a distinct immutable delivered representation. No DB
 * connection or transaction is held while parsing/uploading bytes. A losing
 * CAS may delete only its own key, never a concurrent operation's winner. */
export async function materializeDocumentReadyPdf(mediaId: string, bytes: Buffer) {
  const pageCount = await inspectPdfPageCount(bytes);
  const bucket = 'media-ready';
  const key = `${mediaId}/${randomUUID()}/ready.pdf`;
  const uploaded = await putObject(bucket, key, bytes, 'application/pdf');
  try {
    const [object] = await getDatabase().insert(schema.storageObjects).values({
      bucket, object_key: key, content_type: 'application/pdf', size: bytes.length, sha256: uploaded.sha256,
    }).returning();
    return { object, pageCount, bucket, key };
  } catch (error) {
    // This unique key has not been returned to any authority/CAS caller.
    await deleteObject(bucket, key).catch(() => undefined);
    throw error;
  }
}

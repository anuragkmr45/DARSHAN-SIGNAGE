import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { createTestServer, closeTestServer, testRoles } from '@/test/helpers';
import { getDatabase, schema } from '@/db';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import * as storage from '@/s3';

/** Opt-in through the real-storage runner: only UUID-owned fixture objects and
 * a dedicated *_test database. No site media are selected or deleted. */
const realStorageSuite = process.env.DARSHAN_REAL_STORAGE_TESTS === '1' ? describe : describe.skip;
realStorageSuite('Deleted media with real verified-TLS PostgreSQL and MinIO', () => {
  let app: FastifyInstance;
  let token: string;
  let userId: string;
  const keys: string[] = [];
  const bucket = 'media-source';
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L1sAAAAASUVORK5CYII=', 'base64');

  beforeAll(async () => {
    if (process.env.MINIO_USE_SSL !== 'true' || !process.env.NODE_EXTRA_CA_CERTS) {
      throw Error('Real-storage fixture requires verified TLS and the protected existing CA');
    }
    app = await createTestServer();
    storage.initializeS3();
    await storage.createBucketIfNotExists(bucket);
    userId = randomUUID();
    await getDatabase().insert(schema.users).values({ id: userId, email: `${userId}@example.invalid`,
      first_name: 'Deleted media', last_name: 'Fixture', password_hash: 'fixture-no-password-login',
      role_id: testRoles.SUPER_ADMIN.id, is_active: true });
    const auth = await generateAccessToken(userId, `${userId}@example.invalid`, testRoles.SUPER_ADMIN.id, 'SUPER_ADMIN');
    await createSessionRepository().create({ user_id: userId, access_jti: auth.jti, expires_at: auth.expiresAt });
    token = auth.token;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    // Cleanup is scoped to keys minted by THIS fixture, even on failed assertions.
    for (const key of keys) await storage.deleteObject(bucket, key);
    if (app) await closeTestServer(app);
  });

  async function fixture(ownerId = userId) {
    const id = randomUUID();
    const key = `uploads/2026/12/04/${id}_deleted-media-fixture.png`;
    keys.push(key);
    const uploaded = await storage.putObject(bucket, key, bytes, 'image/png');
    const old = new Date(Date.now() - 2 * 3600_000);
    const [object] = await getDatabase().insert(schema.storageObjects).values({ bucket, object_key: key,
      content_type: 'image/png', size: bytes.length, sha256: uploaded.sha256, created_at: old }).returning();
    const [media] = await getDatabase().insert(schema.media).values({ id, name: `Fixture ${id}`, type: 'IMAGE',
      status: 'READY', source_object_id: object.id, ready_object_id: object.id, source_bucket: bucket,
      source_object_key: key, source_content_type: 'image/png', source_size: bytes.length,
      created_by: ownerId, owner_scope: 'ORGANIZATION', deleted_at: new Date(), deleted_by: userId,
      created_at: old }).returning();
    return { media, object, key };
  }
  const erase = (id: string, name: string) => app.inject({ method: 'DELETE', url: `/api/v1/media/${id}/permanent`,
    headers: { authorization: `Bearer ${token}` }, payload: { confirm_name: name } });

  it('previews retained bytes, requires exact confirmation, erases bytes and cannot restore or reappear', async () => {
    const { media, key } = await fixture();
    const list = await app.inject({ url: '/api/v1/media/deleted', headers: { authorization: `Bearer ${token}` } });
    expect(list.statusCode, list.body).toBe(200);
    const entry = list.json().items.find((item: { id: string }) => item.id === media.id);
    expect(entry.preview_url).toMatch(/^https:\/\//);
    // Do not persist the signed URL. Compare only returned content to fixture bytes.
    const preview = await fetch(entry.preview_url);
    expect(preview.status).toBe(200);
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(bytes);
    expect((await erase(media.id, 'wrong name')).statusCode).toBe(400);
    expect(await storage.getObject(bucket, key)).toEqual(bytes);
    const result = await erase(media.id, media.name);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ id: media.id, permanently_deleted: true, cleanup_status: 'complete' });
    await expect(storage.headObject(bucket, key)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    expect((await app.inject({ method: 'POST', url: `/api/v1/media/${media.id}/restore`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(410);
    expect((await erase(media.id, media.name)).json()).toMatchObject({ permanently_deleted: true });
    const after = await app.inject({ url: '/api/v1/media/deleted', headers: { authorization: `Bearer ${token}` } });
    expect(after.json().items.some((item: { id: string }) => item.id === media.id)).toBe(false);
    const [tombstone] = await getDatabase().select().from(schema.media).where(eq(schema.media.id, media.id));
    expect(tombstone).toBeTruthy();
    expect(tombstone.status_reason).toBe('MEDIA_PURGED');
  }, 20_000);

  it('retains a shared physical object instead of deleting another media record bytes', async () => {
    const { media, object, key } = await fixture();
    await getDatabase().insert(schema.media).values({ id: randomUUID(), name: 'Other fixture alias', type: 'IMAGE',
      status: 'READY', source_object_id: object.id, ready_object_id: object.id,
      source_bucket: bucket, source_object_key: key, created_by: userId, owner_scope: 'ORGANIZATION' });
    const result = await erase(media.id, media.name);
    expect(result.statusCode, result.body).toBe(409);
    expect(await storage.getObject(bucket, key)).toEqual(bytes);
    const [retained] = await getDatabase().select().from(schema.media).where(eq(schema.media.id, media.id));
    expect(retained.status_reason).not.toBe('MEDIA_PURGED');
  }, 20_000);

  it('enforces conditional manager scope for preview, restore and permanent deletion', async () => {
    const db = getDatabase();
    const roleId = randomUUID(), actorId = randomUUID();
    await db.insert(schema.roles).values({ id: roleId, name: `MEDIA_QA_${roleId}`, is_system: false,
      permissions: { grants: [{ action: 'manage', subject: 'Media', conditions: { created_by: '$user.id' } }] } });
    await db.insert(schema.users).values({ id: actorId, email: `${actorId}@example.invalid`,
      password_hash: 'fixture-no-password-login', role_id: roleId, is_active: true });
    const auth = await generateAccessToken(actorId, `${actorId}@example.invalid`, roleId, `MEDIA_QA_${roleId}`);
    await createSessionRepository().create({ user_id: actorId, access_jti: auth.jti, expires_at: auth.expiresAt });
    const foreign = await fixture();
    const own = await fixture(actorId);
    const headers = { authorization: `Bearer ${auth.token}` };
    const listed = await app.inject({ url: '/api/v1/media/deleted', headers });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().items.some((item: { id: string }) => item.id === foreign.media.id)).toBe(false);
    expect(listed.json().items.some((item: { id: string }) => item.id === own.media.id)).toBe(true);
    const denied = await app.inject({ method: 'DELETE', url: `/api/v1/media/${foreign.media.id}/permanent`,
      headers, payload: { confirm_name: foreign.media.name } });
    expect(denied.statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/v1/media/${foreign.media.id}/restore`, headers })).statusCode).toBe(403);
    expect(await storage.getObject(bucket, foreign.key)).toEqual(bytes);
    const allowed = await app.inject({ method: 'DELETE', url: `/api/v1/media/${own.media.id}/permanent`,
      headers, payload: { confirm_name: own.media.name } });
    expect(allowed.statusCode, allowed.body).toBe(200);
  }, 20_000);

  it('commits a non-restorable pending marker before storage I/O and retries cleanup without rollback fiction', async () => {
    const { media, key } = await fixture();
    let sawDurablePending = false;
    const failure = vi.spyOn(storage, 'deleteObject').mockImplementationOnce(async () => {
      const [row] = await getDatabase().select().from(schema.media).where(eq(schema.media.id, media.id));
      sawDurablePending = row.status_reason === 'MEDIA_PURGE_PENDING';
      throw Error('injected fixture object-store outage');
    });
    const pending = await erase(media.id, media.name);
    failure.mockRestore();
    expect(pending.statusCode, pending.body).toBe(202);
    expect(pending.json()).toMatchObject({ permanently_deleted: false, cleanup_status: 'pending' });
    expect(sawDurablePending).toBe(true);
    expect(await storage.getObject(bucket, key)).toEqual(bytes);
    expect((await app.inject({ method: 'POST', url: `/api/v1/media/${media.id}/restore`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(410);
    expect((await erase(media.id, media.name)).statusCode).toBe(200);
    await expect(storage.headObject(bucket, key)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
  }, 20_000);
});

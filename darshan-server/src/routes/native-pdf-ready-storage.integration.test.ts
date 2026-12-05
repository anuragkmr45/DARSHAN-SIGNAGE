import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, getDatabasePool, schema } from '@/db';
import { createServer } from '@/server';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import { initializeJobs, stopJobs, processDocumentConversionJob } from '@/jobs';
import * as storage from '@/s3';
import { repairNativePdf } from '@/services/native-pdf-repair';

// Explicit opt-in. No global worker registration, fixture reseeding or bucket
// creation. Only newly minted UUID-owned objects are uploaded/removed.
const suite = process.env.DARSHAN_NATIVE_PDF_STORAGE_TESTS === '1' ? describe : describe.skip;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const fixturePdf = (encrypted = false): Buffer => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 320] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 320] >>'];
  // PDF 1.4 Standard security revision2: a real password-protected document,
  // not a mocked PasswordException. Empty pages need no encrypted streams.
  const id = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  if (encrypted) {
    const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
    const pad = (s: string) => Buffer.concat([Buffer.from(s), padding]).subarray(0, 32);
    const md5 = (b: Buffer) => createHash('md5').update(b).digest();
    const rc4 = (key: Buffer, input: Buffer) => {
      const s = Array.from({ length: 256 }, (_, i) => i); let j = 0;
      for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) % 256; [s[i], s[j]] = [s[j], s[i]]; }
      let i = 0; j = 0;
      return Buffer.from(input.map(b => { i = (i + 1) % 256; j = (j + s[i]) % 256; [s[i], s[j]] = [s[j], s[i]]; return b ^ s[(s[i] + s[j]) % 256]; }));
    };
    const owner = rc4(md5(pad('owned-fixture-owner')).subarray(0, 5), pad('owned-fixture-password'));
    const permissions = Buffer.alloc(4); permissions.writeInt32LE(-4);
    const key = md5(Buffer.concat([pad('owned-fixture-password'), owner, permissions, id])).subarray(0, 5);
    const user = rc4(key, padding);
    objects.push(`<< /Filter /Standard /V 1 /R 2 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> /P -4 >>`);
  }
  let body = '%PDF-1.4\n'; const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(body)); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encrypted ? ` /Encrypt 5 0 R /ID [<${id.toString('hex')}><${id.toString('hex')}>]` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body);
};

suite('Native PDF actual ready-object provenance', () => {
  let app: FastifyInstance, token: string, userId: string;
  const objects: Array<{ bucket: string; key: string }> = [];
  const receipt: Array<Record<string, unknown>> = [];
  let afterReadyWrite: ((bucket: string, key: string) => Promise<void>) | undefined;

  beforeAll(async () => {
    if (process.env.MINIO_USE_SSL !== 'true' || !process.env.NODE_EXTRA_CA_CERTS ||
        !/^pgboss_pdf_ready_[0-9a-f]+$/.test(process.env.PG_BOSS_SCHEMA ?? '')) throw Error('Dedicated verified-TLS fixture configuration required');
    await initializeDatabase();
    storage.initializeS3();
    for (const Bucket of ['media-source', 'media-ready']) await storage.getS3Client().send(new HeadBucketCommand({ Bucket }));
    await initializeJobs(); // Own namespace/client only; no job handlers.
    app = await createServer({ startOutboxDispatcher: false, startAvailabilityMonitor: false, startAuthorityReconciliation: false });
    const [role] = await getDatabase().select().from(schema.roles).where(eq(schema.roles.name, 'SUPER_ADMIN'));
    if (!role) throw Error('Existing test system role missing; do not seed/change it');
    const id = randomUUID(), email = `${id}@example.invalid`; userId = id;
    await getDatabase().insert(schema.users).values({ id, email, password_hash: 'fixture-disabled-password-login', role_id: role.id, is_active: true });
    const auth = await generateAccessToken(id, email, role.id, 'SUPER_ADMIN');
    await createSessionRepository().create({ user_id: id, access_jti: auth.jti, expires_at: auth.expiresAt });
    token = auth.token;
    const original = storage.putObject;
    vi.spyOn(storage, 'putObject').mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0] === 'media-ready') {
        objects.push({ bucket: args[0], key: args[1] });
        const callback = afterReadyWrite; afterReadyWrite = undefined;
        await callback?.(args[0], args[1]);
      }
      return result;
    });
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    for (const object of objects) await storage.deleteObject(object.bucket, object.key);
    await stopJobs();
    if (app) await app.close();
    if (/^pgboss_pdf_ready_[0-9a-f]+$/.test(process.env.PG_BOSS_SCHEMA ?? '')) {
      await getDatabasePool()?.query(`DROP SCHEMA IF EXISTS "${process.env.PG_BOSS_SCHEMA}" CASCADE`);
    }
    if (process.env.DARSHAN_NATIVE_PDF_RECEIPT) writeFileSync(process.env.DARSHAN_NATIVE_PDF_RECEIPT, JSON.stringify({
      status: receipt.length === Number(process.env.DARSHAN_NATIVE_PDF_EXPECTED_CASES ?? 14) ? 'PASS' : 'INCOMPLETE',
      executed_case_count: receipt.length,
      scope: 'real verified-TLS PostgreSQL/MinIO, current upload routes, explicit single owned job and legacy repair; not actual Windows playback',
      cases: receipt,
    }, null, 2), { mode: 0o600 });
    await closeDatabase();
  }, 60_000);

  async function upload(bytes: Buffer) {
    const headers = { authorization: `Bearer ${token}` };
    const presign = await app.inject({ method: 'POST', url: '/api/v1/media/presign-upload', headers,
      payload: { filename: `native-${randomUUID()}.pdf`, content_type: 'application/pdf', size: bytes.length } });
    expect(presign.statusCode, presign.body).toBe(200);
    const signed = presign.json();
    objects.push({ bucket: signed.bucket, key: signed.object_key });
    const put = await fetch(signed.upload_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: bytes });
    expect(put.status).toBe(200);
    const completed = await app.inject({ method: 'POST', url: `/api/v1/media/${signed.media_id}/complete`, headers,
      payload: { size: bytes.length, content_type: 'application/pdf' } });
    expect(completed.statusCode, completed.body).toBe(200);
    const [media] = await getDatabase().select().from(schema.media).where(eq(schema.media.id, signed.media_id));
    expect(media.status).toBe('PROCESSING');
    return { media, headers };
  }

  it('delivers exact validated native bytes with immutable ready id/hash/size and unchanged source', async () => {
    const bytes = fixturePdf(); const { media, headers } = await upload(bytes);
    const job = { mediaId: media.id, sourceObjectId: media.source_object_id! };
    await processDocumentConversionJob(job);
    const result = await app.inject({ url: `/api/v1/media/${media.id}`, headers });
    expect(result.statusCode, result.body).toBe(200);
    const body = result.json();
    expect(body).toMatchObject({ status: 'READY', type: 'DOCUMENT', content_type: 'application/pdf', page_count: 2,
      size: bytes.length, sha256: digest(bytes), ready_object_sha256: digest(bytes) });
    expect(body.ready_object_id).toMatch(/^[0-9a-f-]{36}$/);
    const [ready] = await getDatabase().select().from(schema.storageObjects).where(eq(schema.storageObjects.id, body.ready_object_id));
    expect(ready).toMatchObject({ bucket: 'media-ready', sha256: digest(bytes), size: bytes.length });
    expect(ready.object_key).toMatch(new RegExp(`^${media.id}/[0-9a-f-]{36}/ready\\.pdf$`));
    const delivered = await fetch(body.media_url); expect(delivered.status).toBe(200);
    expect(Buffer.from(await delivered.arrayBuffer())).toEqual(bytes);
    expect(await storage.getObject(media.source_bucket!, media.source_object_key!)).toEqual(bytes);
    await processDocumentConversionJob(job); // Duplicate queue delivery cannot erase the winner.
    expect(await storage.getObject(ready.bucket, ready.object_key)).toEqual(bytes);
    const [after] = await getDatabase().select().from(schema.media).where(eq(schema.media.id, media.id));
    expect(after.source_object_id).toBe(media.source_object_id);
    receipt.push({ case: 'native-ready-provenance-and-duplicate', status: 'PASS', id: media.id, ready_object_id: ready.id,
      content_type: body.content_type, page_count: body.page_count, size: body.size, sha256: body.sha256, source_unchanged: true });
  }, 30_000);

  for (const [name, bytes, reason] of [
    ['invalid', Buffer.from('not a PDF document'), 'DOCUMENT_PDF_INVALID'],
    ['encrypted', fixturePdf(true), 'DOCUMENT_PDF_ENCRYPTED'],
  ] as const) it(`rejects ${name} PDF without manufacturing a ready descriptor`, async () => {
    const { media, headers } = await upload(bytes);
    await processDocumentConversionJob({ mediaId: media.id, sourceObjectId: media.source_object_id! });
    const result = await app.inject({ url: `/api/v1/media/${media.id}`, headers });
    // The authorized CMS detail endpoint may retain a source-download URL;
    // FAILED is never a playable READY descriptor and has no ready hash/id.
    expect({ status: result.json().status, status_reason: result.json().status_reason })
      .toEqual({ status: 'FAILED', status_reason: reason });
    expect(result.json().ready_object_id).toBeUndefined(); expect(result.json().sha256).toBeUndefined();
    expect(await storage.getObject(media.source_bucket!, media.source_object_key!)).toEqual(bytes);
    expect(objects.some(object => object.bucket === 'media-ready' && object.key.startsWith(`${media.id}/`))).toBe(false);
    receipt.push({ case: `${name}-rejection`, status: 'PASS', reason });
  }, 30_000);

  it('compensates an owned ready write when deletion wins before the READY compare-and-set', async () => {
    const bytes = fixturePdf(); const { media } = await upload(bytes);
    afterReadyWrite = async () => {
      await getDatabase().update(schema.media).set({ deleted_at: new Date() }).where(eq(schema.media.id, media.id));
    };
    await processDocumentConversionJob({ mediaId: media.id, sourceObjectId: media.source_object_id! });
    const [after] = await getDatabase().select().from(schema.media).where(eq(schema.media.id, media.id));
    expect(after.deleted_at).not.toBeNull(); expect(after.status).not.toBe('READY');
    const candidate = objects.find(object => object.bucket === 'media-ready' && object.key.startsWith(`${media.id}/`))!;
    await expect(storage.headObject(candidate.bucket, candidate.key)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    expect(await storage.getObject(media.source_bucket!, media.source_object_key!)).toEqual(bytes);
    receipt.push({ case: 'deletion-wins-cas-compensation', status: 'PASS', source_unchanged: true });
  }, 30_000);

  async function legacy(bytes = fixturePdf()) {
    const f = await upload(bytes);
    await getDatabase().update(schema.media).set({ status: 'READY', ready_object_id: null, page_count: null }).where(eq(schema.media.id, f.media.id));
    return { ...f, bytes };
  }
  it('plans one legacy PDF without mutation, repairs once, preserves snapshots/source and is idempotent', async () => {
    const { media, bytes, headers } = await legacy();
    const db = getDatabase(), snapshotId = randomUUID();
    const payload = { schedule: { items: [{ presentation: { items: [{ media_id: media.id, media: { ready_object_id: null } }] } }] } };
    await db.insert(schema.scheduleSnapshots).values({ id: snapshotId, schedule_id: randomUUID(), payload });
    const beforeKeys = objects.length;
    const cli = async (args: string[]) => {
      const { stdout } = await promisify(execFile)(process.execPath,
        ['node_modules/tsx/dist/cli.mjs', 'scripts/repair-native-pdf.ts', '--media-id', media.id, ...args],
        { env: { ...process.env, DARSHAN_PROCESS_ROLE: 'worker' }, timeout: 30_000 });
      return JSON.parse(stdout);
    };
    const plan = await cli([]); // Actual normal CLI defaults to read-only.
    expect(plan).toMatchObject({ status: 'PLAN', dry_run: true, changed: false, source_sha256: digest(bytes), source_size: bytes.length });
    expect(objects).toHaveLength(beforeKeys);
    expect((await db.select().from(schema.media).where(eq(schema.media.id, media.id)))[0].ready_object_id).toBeNull();
    const repaired = await cli(['--apply', '--operator-user-id', userId]);
    expect(repaired).toMatchObject({ status: 'REPAIRED', changed: true, snapshots_modified: false, requires_normal_republication: true });
    const result = (await app.inject({ url: `/api/v1/media/${media.id}`, headers })).json();
    expect(result).toMatchObject({ status: 'READY', sha256: digest(bytes), ready_object_sha256: digest(bytes), size: bytes.length, page_count: 2 });
    expect(await storage.getObject(media.source_bucket!, media.source_object_key!)).toEqual(bytes);
    expect((await db.select().from(schema.scheduleSnapshots).where(eq(schema.scheduleSnapshots.id, snapshotId)))[0].payload).toEqual(payload);
    const count = objects.length;
    expect(await repairNativePdf({ mediaId: media.id, apply: true, operatorUserId: userId })).toMatchObject({ status: 'ALREADY_BOUND', changed: false });
    expect(objects).toHaveLength(count);
    expect(await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.entity_id, media.id), eq(schema.auditLogs.action, 'MEDIA_NATIVE_PDF_REPAIR')))).toHaveLength(1);
    receipt.push({ case: 'legacy-plan-repair-idempotency', status: 'PASS', id: media.id, ready_object_id: result.ready_object_id,
      size: result.size, sha256: result.sha256, source_unchanged: true, snapshots_unchanged: true });
  }, 30_000);

  it('a concurrent repair winner survives the losing operation cleanup', async () => {
    const { media, bytes } = await legacy();
    let winning: Awaited<ReturnType<typeof repairNativePdf>> | undefined;
    let loserKey: string | undefined;
    afterReadyWrite = async (_bucket, key) => {
      loserKey = key;
      winning = await repairNativePdf({ mediaId: media.id, apply: true, operatorUserId: userId });
    };
    const losing = await repairNativePdf({ mediaId: media.id, apply: true, operatorUserId: userId });
    expect(losing.status).toBe('STALE'); expect(winning!.status).toBe('REPAIRED');
    const [current] = await getDatabase().select().from(schema.media).where(eq(schema.media.id, media.id));
    const [ready] = await getDatabase().select().from(schema.storageObjects).where(eq(schema.storageObjects.id, current.ready_object_id!));
    expect(ready.object_key).not.toBe(loserKey);
    expect(await storage.getObject(ready.bucket, ready.object_key)).toEqual(bytes);
    await expect(storage.headObject('media-ready', loserKey!)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    receipt.push({ case: 'legacy-concurrent-winner-preserved', status: 'PASS' });
  }, 30_000);

  it('a version change wins over repair and only the losing operation object is erased', async () => {
    const { media, bytes } = await legacy(); let key: string | undefined;
    afterReadyWrite = async (_bucket, candidate) => {
      key = candidate;
      await getDatabase().update(schema.media).set({ updated_at: new Date(Date.now() + 1000) }).where(eq(schema.media.id, media.id));
    };
    expect(await repairNativePdf({ mediaId: media.id, apply: true, operatorUserId: userId })).toMatchObject({ status: 'STALE', changed: false });
    expect((await getDatabase().select().from(schema.media).where(eq(schema.media.id, media.id)))[0].ready_object_id).toBeNull();
    await expect(storage.headObject('media-ready', key!)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    expect(await storage.getObject(media.source_bucket!, media.source_object_key!)).toEqual(bytes);
    receipt.push({ case: 'legacy-version-cas-cleanup', status: 'PASS' });
  }, 30_000);

  it('commit response loss retains bytes before and after the actual commit, preserving the original error', async () => {
    const { media, bytes } = await legacy(); const db = getDatabase();
    const originalTransaction = db.transaction.bind(db);
    const fault = Error('owned simulated COMMIT response loss');
    let continueCommit!: () => void, bodyWritten!: () => void;
    const commitGate = new Promise<void>(resolve => { continueCommit = resolve; });
    const bodyGate = new Promise<void>(resolve => { bodyWritten = resolve; });
    let pending: Promise<unknown> | undefined;
    const intercepted = vi.spyOn(db, 'transaction').mockImplementationOnce(async callback => {
      pending = originalTransaction(async tx => {
        const result = await callback(tx);
        bodyWritten(); await commitGate;
        return result;
      });
      await bodyGate;
      throw fault; // Client lost its response while server outcome is pending.
    });
    try {
      await expect(repairNativePdf({ mediaId: media.id, apply: true, operatorUserId: userId })).rejects.toBe(fault);
      const candidate = objects.find(object => object.bucket === 'media-ready' && object.key.startsWith(`${media.id}/`))!;
      // A plain read still sees old null READY binding here. Bytes must survive.
      expect((await db.select().from(schema.media).where(eq(schema.media.id, media.id)))[0].ready_object_id).toBeNull();
      expect(await storage.getObject(candidate.bucket, candidate.key)).toEqual(bytes);
      continueCommit(); await pending;
      const [bound] = await db.select().from(schema.media).where(eq(schema.media.id, media.id));
      const [ready] = await db.select().from(schema.storageObjects).where(eq(schema.storageObjects.id, bound.ready_object_id!));
      expect(ready.object_key).toBe(candidate.key);
      expect(await storage.getObject(ready.bucket, ready.object_key)).toEqual(bytes);
      expect(await storage.getObject(media.source_bucket!, media.source_object_key!)).toEqual(bytes);
    } finally {
      continueCommit(); await pending?.catch(() => undefined); intercepted.mockRestore();
    }
    receipt.push({ case: 'legacy-pending-commit-response-loss-retains-bound-bytes', status: 'PASS', original_error_preserved: true });
  }, 30_000);

  it('rollback error retains the candidate and preserves the original transaction exception', async () => {
    const { media, bytes } = await legacy(); const db = getDatabase();
    const originalTransaction = db.transaction.bind(db);
    const bodyFault = Error('owned simulated transaction failure');
    const rollbackFault = Error('owned simulated rollback reporting failure');
    const intercepted = vi.spyOn(db, 'transaction').mockImplementationOnce(async callback => {
      try {
        await originalTransaction(async tx => { await callback(tx); throw bodyFault; });
      } catch (error) {
        expect(error).toBe(bodyFault); // The real transaction has rolled back.
        throw rollbackFault;
      }
      throw Error('Fixture failed to abort its transaction');
    });
    try {
      await expect(repairNativePdf({ mediaId: media.id, apply: true, operatorUserId: userId })).rejects.toBe(rollbackFault);
      const candidate = objects.find(object => object.bucket === 'media-ready' && object.key.startsWith(`${media.id}/`))!;
      expect((await db.select().from(schema.media).where(eq(schema.media.id, media.id)))[0].ready_object_id).toBeNull();
      expect(await storage.getObject(candidate.bucket, candidate.key)).toEqual(bytes);
      expect(await storage.getObject(media.source_bucket!, media.source_object_key!)).toEqual(bytes);
    } finally { intercepted.mockRestore(); }
    receipt.push({ case: 'legacy-rollback-error-retains-candidate', status: 'PASS', original_error_preserved: true });
  }, 30_000);

  for (const [name, bytes, reason] of [
    ['invalid', Buffer.from('not a PDF document'), 'DOCUMENT_PDF_INVALID'],
    ['encrypted', fixturePdf(true), 'DOCUMENT_PDF_ENCRYPTED'],
    ['non-native', fixturePdf(), 'NATIVE_PDF_REQUIRED'],
    ['wrong-hash', fixturePdf(), 'NATIVE_PDF_SOURCE_HASH_MISMATCH'],
  ] as const) it(`does not repair ${name} source data or alter its bytes`, async () => {
    const f = await legacy(bytes); const db = getDatabase();
    if (name === 'non-native') await db.update(schema.media).set({ source_content_type: 'application/msword' }).where(eq(schema.media.id, f.media.id));
    if (name === 'wrong-hash') await db.update(schema.storageObjects).set({ sha256: 'f'.repeat(64) }).where(eq(schema.storageObjects.id, f.media.source_object_id!));
    const before = objects.length;
    await expect(repairNativePdf({ mediaId: f.media.id, apply: true, operatorUserId: userId })).rejects.toMatchObject({ code: reason });
    expect(objects).toHaveLength(before);
    expect((await db.select().from(schema.media).where(eq(schema.media.id, f.media.id)))[0].ready_object_id).toBeNull();
    expect(await storage.getObject(f.media.source_bucket!, f.media.source_object_key!)).toEqual(bytes);
    receipt.push({ case: `legacy-${name}-rejection`, status: 'PASS', reason });
  }, 30_000);

  it('rejects ineligible operator attribution and deleted legacy media without writing objects', async () => {
    const f = await legacy(); const before = objects.length;
    await expect(repairNativePdf({ mediaId: f.media.id, apply: true })).rejects.toMatchObject({ statusCode: 403 });
    await expect(repairNativePdf({ mediaId: f.media.id, apply: true, operatorUserId: randomUUID() })).rejects.toMatchObject({ statusCode: 403 });
    await getDatabase().update(schema.media).set({ deleted_at: new Date() }).where(eq(schema.media.id, f.media.id));
    await expect(repairNativePdf({ mediaId: f.media.id, apply: true, operatorUserId: userId })).rejects.toMatchObject({ code: 'NATIVE_PDF_REPAIR_NOT_ELIGIBLE' });
    expect(objects).toHaveLength(before);
    receipt.push({ case: 'legacy-operator-attribution-and-deleted-rejection', status: 'PASS' });
  }, 30_000);
});

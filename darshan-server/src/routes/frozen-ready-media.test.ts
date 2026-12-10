import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDatabase, schema } from '@/db';
import { createTestServer, closeTestServer, generateTestToken, testUser } from '@/test/helpers';
import * as s3 from '@/s3';
import { buildDeviceRequestSignaturePayload } from '@/utils/device-request-auth';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';

describe.runIf(process.env.TAKE_DOWN_FROZEN_READY_TEST === '1')(
  'device hydration retains frozen READY object identity',
  () => {
    let server: Awaited<ReturnType<typeof createTestServer>>, token: string;
    beforeAll(async () => {
      server = await createTestServer();
      token = await generateTestToken(testUser.id);
    });
    afterAll(async () => {
      await closeTestServer(server);
    });
    async function fixture() {
      const db = getDatabase(),
        screen = randomUUID(),
        schedule = randomUUID(),
        snapshot = randomUUID(),
        publication = randomUUID(),
        media = randomUUID(),
        old = randomUUID(),
        current = randomUUID();
      await db.insert(schema.screens).values({ id: screen, name: 'frozen READY fixture' });
      await db.insert(schema.storageObjects).values([
        {
          id: old,
          bucket: 'ready',
          object_key: `${old}.png`,
          sha256: 'a'.repeat(64),
          size: 101,
          content_type: 'image/png',
        },
        {
          id: current,
          bucket: 'ready',
          object_key: `${current}.png`,
          sha256: 'b'.repeat(64),
          size: 202,
          content_type: 'image/png',
        },
      ]);
      await db.insert(schema.media).values({
        id: media,
        name: 'current media',
        type: 'IMAGE',
        status: 'READY',
        ready_object_id: current,
        source_size: 999,
        created_by: testUser.id,
      });
      await db.insert(schema.schedules).values({
        id: schedule,
        name: 'frozen READY schedule',
        start_at: new Date(Date.now() - 1000),
        end_at: new Date(Date.now() + 3600_000),
        created_by: testUser.id,
      });
      const payload = {
        schedule: {
          id: schedule,
          items: [
            {
              id: randomUUID(),
              start_at: new Date(Date.now() - 1000).toISOString(),
              end_at: new Date(Date.now() + 3600_000).toISOString(),
              screen_ids: [screen],
              presentation: {
                items: [
                  {
                    id: randomUUID(),
                    media_id: media,
                    media: {
                      id: media,
                      type: 'IMAGE',
                      name: 'frozen media',
                      ready_object_id: old,
                      sha256: 'a'.repeat(64),
                      size: 101,
                    },
                  },
                ],
                slots: [],
              },
            },
          ],
        },
      };
      await db
        .insert(schema.scheduleSnapshots)
        .values({ id: snapshot, schedule_id: schedule, payload });
      await db.insert(schema.publishes).values({
        id: publication,
        schedule_id: schedule,
        snapshot_id: snapshot,
        published_by: testUser.id,
      });
      await db.insert(schema.publishTargets).values({ publish_id: publication, screen_id: screen });
      return { db, screen, snapshot, publication, media, old, current, payload };
    }
    async function get(
      f: Awaited<ReturnType<typeof fixture>>,
      inspector = false,
      missing = false,
      options: { headers?: Record<string, string>; query?: string; audiences?: Array<s3.S3UrlAudience | undefined> } = {}
    ) {
      const head = vi.spyOn(s3, 'headObject').mockImplementation(async () => {
        if (missing)
          throw Object.assign(new Error('missing'), {
            name: 'NotFound',
            $metadata: { httpStatusCode: 404 },
          });
        return { ContentType: 'image/png' } as any;
      });
      const sign = vi
        .spyOn(s3, 'getPresignedUrl')
        .mockImplementation(async (_bucket, key, input) => {
          options.audiences?.push(typeof input === 'object' ? input.audience : undefined);
          return `https://fixture.test/${key}`;
        });
      try {
        return await server.inject({
          method: 'GET',
          url: inspector
            ? `/api/v1/screens/${f.screen}/snapshot?include_urls=true`
            : `/api/v1/device/${f.screen}/snapshot?include_urls=true${options.query ?? ''}`,
          headers: options.headers ?? { authorization: `Bearer ${token}` },
        });
      } finally {
        head.mockRestore();
        sign.mockRestore();
      }
    }
    it('signs the same immutable published PDF for the authenticated CMS or device audience only', async () => {
      const f = await fixture();
      await f.db.update(schema.storageObjects).set({ content_type: 'application/pdf', object_key: `${f.old}.pdf` })
        .where(eq(schema.storageObjects.id, f.old));
      await f.db.update(schema.media).set({ type: 'DOCUMENT', source_content_type: 'application/pdf' })
        .where(eq(schema.media.id, f.media));
      f.payload.schedule.items[0].presentation.items[0].media.type = 'DOCUMENT';
      await f.db.update(schema.scheduleSnapshots).set({ payload: f.payload }).where(eq(schema.scheduleSnapshots.id, f.snapshot));

      const cmsAudiences: Array<s3.S3UrlAudience | undefined> = [];
      const cms = await get(f, false, false, { query: '&audience=device', audiences: cmsAudiences });
      expect(cms.statusCode).toBe(200);
      expect(cmsAudiences.length).toBeGreaterThan(0);
      expect(cmsAudiences.every(value => value === 'cms')).toBe(true);
      expect(cms.json().media_assets[f.media]).toMatchObject({
        ready_object_id: f.old, sha256: 'a'.repeat(64), size: 101,
        content_type: 'application/pdf', playback_url: `https://fixture.test/${f.old}.pdf`,
      });
      expect(cms.body).not.toContain(`https://fixture.test/${f.current}.png`);

      const keys = generateKeyPairSync('rsa', { modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
      const serial = `frozen-pdf-${randomUUID()}`;
      await f.db.insert(schema.deviceCertificates).values({ screen_id: f.screen, serial,
        certificate_pem: 'synthetic-signature-fixture', public_key_pem: keys.publicKey, expires_at: new Date(Date.now() + 60_000) });
      const query = '&audience=cms', url = `/api/v1/device/${f.screen}/snapshot?include_urls=true${query}`;
      const timestamp = Date.now().toString(), signer = createSign('RSA-SHA256');
      signer.update(buildDeviceRequestSignaturePayload({ method: 'GET', url, deviceId: f.screen, timestamp }));
      signer.end();
      const deviceAudiences: Array<s3.S3UrlAudience | undefined> = [];
      const device = await get(f, false, false, { query, audiences: deviceAudiences, headers: {
        'x-device-serial': serial, 'x-device-auth-version': 'v1', 'x-device-timestamp': timestamp,
        'x-device-signature': signer.sign(keys.privateKey, 'base64'),
      } });
      expect(device.statusCode).toBe(200);
      expect(deviceAudiences.length).toBeGreaterThan(0);
      expect(deviceAudiences.every(value => value === 'device')).toBe(true);
      expect(device.json().media_assets[f.media]).toEqual(cms.json().media_assets[f.media]);
      const [unchanged] = await f.db.select().from(schema.scheduleSnapshots).where(eq(schema.scheduleSnapshots.id, f.snapshot));
      expect(unchanged.payload).toEqual(f.payload);
    });
    it('does not sign snapshot media for an unauthenticated CMS request', async () => {
      const f = await fixture(), audiences: Array<s3.S3UrlAudience | undefined> = [];
      const response = await get(f, false, false, { headers: {}, audiences, query: '&audience=cms' });
      expect(response.statusCode).toBe(401);
      expect(audiences).toEqual([]);
    });
    it('does not sign snapshot media for an authenticated user without screen read permission', async () => {
      const f = await fixture(), roleId = randomUUID(), userId = randomUUID();
      await f.db.insert(schema.roles).values({ id: roleId, name: `snapshot-denied-${roleId}`, permissions: { grants: [] } });
      await f.db.insert(schema.users).values({ id: userId, email: `${userId}@example.invalid`,
        password_hash: 'synthetic-unused-password-hash', role_id: roleId, is_active: true });
      const access = await generateAccessToken(userId, `${userId}@example.invalid`, roleId, `snapshot-denied-${roleId}`);
      await createSessionRepository().create({ user_id: userId, access_jti: access.jti, expires_at: access.expiresAt });
      const audiences: Array<s3.S3UrlAudience | undefined> = [];
      const response = await get(f, false, false, { headers: { authorization: `Bearer ${access.token}` }, audiences, query: '&audience=cms' });
      expect(response.statusCode).toBe(403);
      expect(audiences).toEqual([]);
    });
    it('hydrates a published frozen object1 after current media points at object2', async () => {
      const f = await fixture(),
        response = await get(f);
      expect(response.statusCode).toBe(200);
      const body = response.json(),
        expected = {
          ready_object_id: f.old,
          sha256: 'a'.repeat(64),
          size: 101,
          playback_url: `https://fixture.test/${f.old}.png`,
        };
      expect(body.media_assets[f.media]).toMatchObject(expected);
      expect(body.snapshot.schedule.items[0].presentation.items[0].media).toMatchObject({
        ready_object_id: f.old,
        sha256: 'a'.repeat(64),
        size: 101,
        media_url: expected.playback_url,
      });
      expect(body.publish).toMatchObject({ publish_id: f.publication, snapshot_id: f.snapshot });
    });
    it('does not substitute current object2 when frozen object1 is missing', async () => {
      const f = await fixture();
      await f.db.delete(schema.storageObjects).where(eq(schema.storageObjects.id, f.old));
      const response = await get(f);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        ready_object_id: f.old,
        sha256: null,
        size: null,
        playback_url: null,
      });
      expect(response.body).not.toContain(`https://fixture.test/${f.current}.png`);
    });
    it('rejects conflicting frozen objects for the same ordinary media identity', async () => {
      const f = await fixture();
      f.payload.schedule.items[0].presentation.slots.push({
        id: randomUUID(),
        media_id: f.media,
        media: { id: f.media, type: 'IMAGE', name: 'conflicting', ready_object_id: f.current },
      } as never);
      await f.db
        .update(schema.scheduleSnapshots)
        .set({ payload: f.payload })
        .where(eq(schema.scheduleSnapshots.id, f.snapshot));
      const response = await get(f);
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe('SNAPSHOT_READY_REFERENCE_CONFLICT');
    });
    it('keeps the CMS current inspector separate from DEVICE frozen hydration', async () => {
      const f = await fixture();
      expect((await get(f)).json().media_assets[f.media]).toMatchObject({
        ready_object_id: f.old,
        sha256: 'a'.repeat(64),
      });
      const inspector = await get(f, true);
      expect(inspector.statusCode).toBe(200);
      expect(inspector.json().media_assets[f.media]).toMatchObject({
        ready_object_id: f.current,
        sha256: 'b'.repeat(64),
        size: 202,
      });
    });
    it('marks descriptor-less legacy snapshot delivery explicitly unknown instead of trusting a new current checksum', async () => {
      const f = await fixture();
      delete (f.payload.schedule.items[0].presentation.items[0].media as any).ready_object_id;
      await f.db
        .update(schema.scheduleSnapshots)
        .set({ payload: f.payload })
        .where(eq(schema.scheduleSnapshots.id, f.snapshot));
      const response = await get(f);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        ready_reference_status: 'LEGACY_UNKNOWN',
        ready_object_id: null,
        sha256: null,
        size: null,
      });
      expect(
        response.json().snapshot.schedule.items[0].presentation.items[0].media
          .ready_reference_status
      ).toBe('LEGACY_UNKNOWN');
    });
    it('retains the frozen media kind/status when the current media catalog changes', async () => {
      const f = await fixture();
      await f.db
        .update(schema.media)
        .set({ type: 'VIDEO', status: 'FAILED' })
        .where(eq(schema.media.id, f.media));
      const response = await get(f);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        type: 'IMAGE',
        status: 'READY',
        ready_object_id: f.old,
        sha256: 'a'.repeat(64),
      });
    });
    it('does not reintroduce DOCX source bytes when the frozen converted PDF disappears', async () => {
      const f = await fixture();
      await f.db
        .update(schema.storageObjects)
        .set({ content_type: 'application/pdf', size: 314 })
        .where(eq(schema.storageObjects.id, f.old));
      await f.db
        .update(schema.media)
        .set({
          type: 'DOCUMENT',
          source_size: 9999,
          source_content_type:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        })
        .where(eq(schema.media.id, f.media));
      f.payload.schedule.items[0].presentation.items[0].media.type = 'DOCUMENT';
      f.payload.schedule.items[0].presentation.items[0].media.size = 314;
      await f.db
        .update(schema.scheduleSnapshots)
        .set({ payload: f.payload })
        .where(eq(schema.scheduleSnapshots.id, f.snapshot));
      expect((await get(f)).json().media_assets[f.media]).toMatchObject({
        size: 314,
        content_type: 'application/pdf',
        ready_object_id: f.old,
      });
      await f.db.delete(schema.storageObjects).where(eq(schema.storageObjects.id, f.old));
      const response = await get(f);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        ready_object_id: f.old,
        ready_reference_status: 'FROZEN_UNAVAILABLE',
        sha256: null,
        size: null,
        playback_url: null,
      });
    });
    it('preserves the explicit soft-deleted media stop despite a retained frozen object', async () => {
      const f = await fixture();
      await f.db
        .update(schema.media)
        .set({ deleted_at: new Date() })
        .where(eq(schema.media.id, f.media));
      const response = await get(f);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        ready_reference_status: 'FROZEN_UNAVAILABLE',
        sha256: null,
        size: null,
        playback_url: null,
      });
      expect(response.body).not.toContain(`https://fixture.test/${f.old}.png`);
    });
    it('marks a missing frozen MinIO object unavailable without retaining verified bytes', async () => {
      const f = await fixture();
      const response = await get(f, false, true);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        ready_reference_status: 'FROZEN_UNAVAILABLE',
        ready_object_id: f.old,
        sha256: null,
        size: null,
        playback_url: null,
      });
    });
    it('does not adopt rewritten bytes under the same frozen storage UUID', async () => {
      const f = await fixture();
      await f.db
        .update(schema.storageObjects)
        .set({ sha256: 'c'.repeat(64), size: 303 })
        .where(eq(schema.storageObjects.id, f.old));
      const response = await get(f);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        ready_reference_status: 'FROZEN_UNAVAILABLE',
        sha256: null,
        size: null,
        playback_url: null,
      });
      expect(response.body).not.toContain(`https://fixture.test/${f.old}.png`);
    });
    it('does not retroactively trust an old frozen UUID without its expected checksum and bytes', async () => {
      const f = await fixture(),
        media = f.payload.schedule.items[0].presentation.items[0].media as any;
      delete media.sha256;
      delete media.size;
      await f.db
        .update(schema.scheduleSnapshots)
        .set({ payload: f.payload })
        .where(eq(schema.scheduleSnapshots.id, f.snapshot));
      const response = await get(f);
      expect(response.statusCode).toBe(200);
      expect(response.json().media_assets[f.media]).toMatchObject({
        ready_reference_status: 'LEGACY_UNKNOWN',
        sha256: null,
        size: null,
        playback_url: `https://fixture.test/${f.old}.png`,
      });
    });
    it('freezes delivered READY checksum and size for newly published items and slots using only PostgreSQL', async () => {
      const f = await fixture(),
        presentation = randomUUID();
      await f.db
        .insert(schema.presentations)
        .values({ id: presentation, name: 'publisher frozen fixture', created_by: testUser.id });
      await f.db.insert(schema.presentationItems).values({
        presentation_id: presentation,
        media_id: f.media,
        order: 0,
        duration_seconds: 15,
      });
      await f.db.insert(schema.presentationSlotItems).values({
        presentation_id: presentation,
        slot_id: 'main',
        media_id: f.media,
        order: 0,
        duration_seconds: 15,
      });
      await f.db.insert(schema.scheduleItems).values({
        schedule_id: f.payload.schedule.id,
        presentation_id: presentation,
        start_at: new Date(),
        end_at: new Date(Date.now() + 3600_000),
        screen_ids: [f.screen],
      });
      const head = vi
        .spyOn(s3, 'headObject')
        .mockRejectedValue(new Error('publisher must not call MinIO'));
      const signing = vi
        .spyOn(s3, 'getPresignedUrl')
        .mockRejectedValue(new Error('publisher must not sign URLs'));
      try {
        const response = await server.inject({
          method: 'POST',
          url: `/api/v1/schedules/${f.payload.schedule.id}/publish`,
          headers: { authorization: `Bearer ${token}` },
          payload: { screen_ids: [f.screen] },
        });
        expect(response.statusCode).toBe(200);
        const [snapshot] = await f.db
          .select()
          .from(schema.scheduleSnapshots)
          .where(eq(schema.scheduleSnapshots.id, response.json().snapshot_id));
        const payload = snapshot.payload as any,
          descriptor = { ready_object_id: f.current, sha256: 'b'.repeat(64), size: 202 };
        expect(payload.schedule.items[0].presentation.items[0].media).toMatchObject(descriptor);
        expect(payload.schedule.items[0].presentation.slots[0].media).toMatchObject(descriptor);
        expect(head).not.toHaveBeenCalled();
        expect(signing).not.toHaveBeenCalled();
      } finally {
        head.mockRestore();
        signing.mockRestore();
      }
    });
  }
);

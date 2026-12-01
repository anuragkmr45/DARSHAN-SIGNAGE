import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { closeTestServer, createTestServer, testUser } from '@/test/helpers';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import { getDatabase, schema } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { buildDeviceRequestSignaturePayload } from '@/utils/device-request-auth';
import * as s3 from '@/s3';
import * as jobs from '@/jobs';
import * as mediaAccess from '@/utils/media-access';
import { resolveDefaultMediaForScreen } from '@/utils/default-media';
import { capturePlaybackControl, resolveDefaultMediaControl } from './playback-control';

vi.mock('./ordinary-authority-epoch', () => ({
  ordinaryAuthorityEnabled: () => true,
  assertOrdinaryAuthorityReady: async () => ({
    deployment_id: 'default-review',
    generation: '1',
    epoch: '11111111-1111-4111-8111-111111111168',
  }),
}));

describe.runIf(process.env.TAKE_DOWN_DEFAULT_AUTHORITY_TEST === '1')(
  'immutable default selection version',
  () => {
    let server: Awaited<ReturnType<typeof createTestServer>>, token: string;
    beforeAll(async () => {
      assertDedicatedTestDatabase(
        process.env.DATABASE_URL ?? '',
        'Default authority historical fixture'
      );
      server = await createTestServer();
      // A migrated database already owns the unique ADMIN role name; the
      // generic seed's historical fixed UUID may not be that role's identity.
      const db = getDatabase();
      const [role] = await db.select().from(schema.roles).where(eq(schema.roles.name, 'ADMIN'));
      expect(role).toBeDefined();
      await db.update(schema.users).set({ role_id: role.id }).where(eq(schema.users.id, testUser.id));
      const access = await generateAccessToken(testUser.id, testUser.email, role.id, role.name);
      await createSessionRepository().create({ user_id: testUser.id, access_jti: access.jti, expires_at: access.expiresAt });
      token = access.token;
    });
    afterAll(async () => {
      await getDatabase()
        .delete(schema.settings)
        .where(
          inArray(schema.settings.key, [
            'default_media_id',
            'default_media_variants',
            'default_media_targets',
          ])
        );
      await closeTestServer(server);
    });
    it('changes version and captured revision when only selected READY object bytes change, consistently across device endpoints', async () => {
      const db = getDatabase(),
        screen = randomUUID(),
        media = randomUUID(),
        object = randomUUID(),
        serial = `default-${randomUUID()}`;
      await db
        .delete(schema.settings)
        .where(
          inArray(schema.settings.key, [
            'default_media_id',
            'default_media_variants',
            'default_media_targets',
          ])
        );
      await db.insert(schema.screens).values({ id: screen, name: 'default immutable version' });
      await db.insert(schema.storageObjects).values({
        id: object,
        bucket: 'ready',
        object_key: `${object}.pdf`,
        sha256: 'a'.repeat(64),
        size: 314,
        content_type: 'application/pdf',
      });
      await db.insert(schema.media).values({
        id: media,
        name: 'converted.docx',
        type: 'DOCUMENT',
        status: 'READY',
        created_by: testUser.id,
        ready_object_id: object,
        source_size: 9999,
      });
      await db.insert(schema.settings).values({ key: 'default_media_id', value: media });
      const keys = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      await db.insert(schema.deviceCertificates).values({
        screen_id: screen,
        serial,
        certificate_pem: 'fixture',
        public_key_pem: keys.publicKey,
        auth_version: 'signature_v1',
        expires_at: new Date(Date.now() + 3600_000),
      });
      const signed = async (method: 'GET' | 'POST', url: string, payload?: object) => {
        const timestamp = Date.now().toString(),
          signer = createSign('RSA-SHA256');
        signer.update(
          buildDeviceRequestSignaturePayload({ method, url, deviceId: screen, timestamp })
        );
        signer.end();
        return server.inject({
          method,
          url,
          payload,
          headers: {
            'x-device-serial': serial,
            'x-device-auth-version': 'v1',
            'x-device-timestamp': timestamp,
            'x-device-signature': signer.sign(keys.privateKey, 'base64'),
          },
        });
      };
      const get = async (path: string) =>
        server.inject({
          method: 'GET',
          url: `/api/v1/device/${screen}/${path}`,
          headers: { authorization: `Bearer ${token}` },
        });
      const head = vi
          .spyOn(s3, 'headObject')
          .mockResolvedValue({ ContentType: 'application/pdf' } as any),
        sign = vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://fixture.test/ready.pdf'),
        queued = vi
          .spyOn(jobs, 'queueHeartbeatTelemetry')
          .mockResolvedValue('default-authority-test');
      try {
        const [mediaBefore] = await db
          .select()
          .from(schema.media)
          .where(eq(schema.media.id, media));
        const initial = await get('default-media');
        expect(initial.statusCode, initial.body).toBe(200);
        const before = (await capturePlaybackControl(screen))!;
        expect(before.control.selection).toMatchObject({
          kind: 'default',
          media_id: media,
          version: initial.json().default_media_version,
        });
        // The actual processor upserts storage metadata without changing this media row.
        await db
          .update(schema.storageObjects)
          .set({ sha256: 'b'.repeat(64), size: 628 })
          .where(eq(schema.storageObjects.id, object));
        const [mediaAfter] = await db.select().from(schema.media).where(eq(schema.media.id, media));
        expect(mediaAfter.updated_at).toEqual(mediaBefore.updated_at);
        const updated = await get('default-media');
        expect(updated.statusCode).toBe(200);
        expect(updated.json().media).toMatchObject({
          sha256: 'b'.repeat(64),
          size: 628,
          ready_object_id: object,
        });
        const version = updated.json().default_media_version;
        expect(version).not.toBe(initial.json().default_media_version);
        const after = (await capturePlaybackControl(screen))!;
        expect(BigInt(after.control.revision)).toBeGreaterThan(BigInt(before.control.revision));
        expect(after.control.selection).toEqual({ kind: 'default', media_id: media, version });
        const snapshot = await get('snapshot?include_urls=true');
        expect(snapshot.statusCode).toBe(200);
        expect(snapshot.json()).toMatchObject({
          default_media_version: version,
          default_media: { sha256: 'b'.repeat(64), size: 628 },
          playback_control: {
            selection: after.control.selection,
            revision: after.control.revision,
          },
        });
        const desired = await signed('GET', `/api/v1/device/${screen}/desired-state`);
        expect(desired.statusCode).toBe(200);
        expect(desired.json().playback_control).toMatchObject({
          selection: after.control.selection,
          revision: after.control.revision,
        });
        const heartbeat = await signed('POST', '/api/v1/device/heartbeat', {
          device_id: screen,
          status: 'ONLINE',
          uptime: 1,
          cpu_usage: 0,
          memory_usage: 0,
        });
        expect(heartbeat.statusCode).toBe(200);
        expect(heartbeat.json().playback_control.selection).toEqual(after.control.selection);
        expect(BigInt(heartbeat.json().playback_control.revision)).toBeGreaterThanOrEqual(
          BigInt(after.control.revision)
        );
        head.mockClear();
        sign.mockClear();
        const [screenRow] = await db
          .select()
          .from(schema.screens)
          .where(eq(schema.screens.id, screen));
        expect((await resolveDefaultMediaControl(screenRow, db)).version).toBe(version);
        const metadataOnly = await get('snapshot?include_urls=false');
        expect(metadataOnly.statusCode).toBe(200);
        expect(metadataOnly.json()).toMatchObject({
          default_media_version: version,
          default_media: { sha256: 'b'.repeat(64), size: 628, playback_url: null },
        });
        expect(head).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
      } finally {
        head.mockRestore();
        sign.mockRestore();
        queued.mockRestore();
      }
    });
    it.each(['default-media', 'snapshot?include_urls=true'])(
      'does not pair a captured default version with changed READY bytes during optional hydration: %s',
      async (path) => {
        const db = getDatabase(),
          screen = randomUUID(),
          media = randomUUID(),
          object = randomUUID();
        await db
          .delete(schema.settings)
          .where(
            inArray(schema.settings.key, [
              'default_media_id',
              'default_media_variants',
              'default_media_targets',
            ])
          );
        await db.insert(schema.screens).values({ id: screen, name: 'default hydration race' });
        await db.insert(schema.storageObjects).values({
          id: object,
          bucket: 'ready',
          object_key: `${object}.png`,
          sha256: 'a'.repeat(64),
          size: 101,
          content_type: 'image/png',
        });
        await db.insert(schema.media).values({
          id: media,
          name: 'race.png',
          type: 'IMAGE',
          status: 'READY',
          created_by: testUser.id,
          ready_object_id: object,
        });
        await db.insert(schema.settings).values({ key: 'default_media_id', value: media });
        const [screenRow] = await db
          .select()
          .from(schema.screens)
          .where(eq(schema.screens.id, screen));
        const captured = await resolveDefaultMediaControl(screenRow, db);
        const original = mediaAccess.resolveMediaAccess;
        const access = vi
          .spyOn(mediaAccess, 'resolveMediaAccess')
          .mockImplementationOnce(async (...args) => {
            await db
              .update(schema.storageObjects)
              .set({ sha256: 'b'.repeat(64), size: 202 })
              .where(eq(schema.storageObjects.id, object));
            return original(...args);
          });
        const head = vi
            .spyOn(s3, 'headObject')
            .mockResolvedValue({ ContentType: 'image/png' } as any),
          sign = vi
            .spyOn(s3, 'getPresignedUrl')
            .mockResolvedValue('https://fixture.test/changed.png');
        try {
          const response = await server.inject({
            method: 'GET',
            url: `/api/v1/device/${screen}/${path}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(response.statusCode, response.body).toBe(200);
          expect(response.json().default_media_version).toBe(captured.version);
          const delivered =
            path === 'default-media' ? response.json().media : response.json().default_media;
          expect(delivered.sha256).toBeNull();
          expect(delivered.playback_url).toBeNull();
          if (path !== 'default-media')
            expect(response.json().playback_control.selection).toEqual({
              kind: 'default',
              media_id: media,
              version: captured.version,
            });
        } finally {
          access.mockRestore();
          head.mockRestore();
          sign.mockRestore();
        }
      }
    );
    it('withdraws historical inconsistent deleted READY defaults from every precedence level without depending on media updated_at', async () => {
      const db = getDatabase(),
        screen = randomUUID(),
        group = randomUUID(),
        ids = Array.from({ length: 4 }, () => randomUUID());
      await db
        .delete(schema.settings)
        .where(
          inArray(schema.settings.key, [
            'default_media_id',
            'default_media_variants',
            'default_media_targets',
          ])
        );
      await db
        .insert(schema.screens)
        .values({ id: screen, name: 'deleted default precedence', aspect_ratio: '16:9' });
      await db.insert(schema.screenGroups).values({ id: group, name: 'deleted default group' });
      await db.insert(schema.screenGroupMembers).values({ screen_id: screen, group_id: group });
      for (const id of ids) {
        await db
          .insert(schema.storageObjects)
          .values({
            id,
            bucket: 'ready',
            object_key: `${id}.png`,
            sha256: 'a'.repeat(64),
            size: 101,
            content_type: 'image/png',
          });
        await db
          .insert(schema.media)
          .values({
            id,
            name: 'default.png',
            type: 'IMAGE',
            status: 'READY',
            created_by: testUser.id,
            ready_object_id: id,
          });
      }
      await db.insert(schema.settings).values([
        { key: 'default_media_id', value: ids[3] },
        { key: 'default_media_variants', value: { '16:9': ids[2] } },
        {
          key: 'default_media_targets',
          value: [
            { target_type: 'SCREEN', target_id: screen, media_id: ids[0], aspect_ratio: '16:9' },
            {
              target_type: 'GROUP',
              target_id: group,
              media_id: ids[1],
              aspect_ratio: '16:9',
              priority: 10,
            },
          ],
        },
      ]);
      const [screenRow] = await db
        .select()
        .from(schema.screens)
        .where(eq(schema.screens.id, screen));
      const head = vi
          .spyOn(s3, 'headObject')
          .mockResolvedValue({ ContentType: 'image/png' } as any),
        sign = vi
          .spyOn(s3, 'getPresignedUrl')
          .mockResolvedValue('https://fixture.test/eligible.png');
      try {
        let prior = (await capturePlaybackControl(screen))!;
        expect(prior.control.selection).toMatchObject({ kind: 'default', media_id: ids[0] });
        for (let i = 0; i < ids.length; i++) {
          const [before] = await db.select().from(schema.media).where(eq(schema.media.id, ids[i]));
          // Explicit historical/inconsistent fixture: admitted production writes
          // reject this with23503. Disable only the named guard transactionally
          // in the owned disposable test DB, retaining authority triggers.
          await db.transaction(async (tx) => {
            await tx.execute(sql`ALTER TABLE media DISABLE TRIGGER media_reference_delete_guard`);
            await tx
              .update(schema.media)
              .set({ deleted_at: new Date() })
              .where(eq(schema.media.id, ids[i]));
            await tx.execute(sql`ALTER TABLE media ENABLE TRIGGER media_reference_delete_guard`);
          });
          const [after] = await db.select().from(schema.media).where(eq(schema.media.id, ids[i]));
          expect(after.updated_at).toEqual(before.updated_at);
          const expected = ids[i + 1] ?? null,
            frame = (await capturePlaybackControl(screen))!;
          expect(frame.fallback.media_id).toBe(expected);
          expect(BigInt(frame.control.revision)).toBeGreaterThan(BigInt(prior.control.revision));
          expect(frame.control.selection).toEqual(
            expected
              ? { kind: 'default', media_id: expected, version: frame.fallback.version }
              : { kind: 'empty' }
          );
          expect((await resolveDefaultMediaForScreen(screenRow, db)).media_id).toBe(expected);
          for (const path of ['default-media', 'snapshot?include_urls=false']) {
            const response = await server.inject({
              method: 'GET',
              url: `/api/v1/device/${screen}/${path}`,
              headers: { authorization: `Bearer ${token}` },
            });
            expect(response.statusCode, response.body).toBe(200);
            if (path === 'default-media') expect(response.json().media_id).toBe(expected);
            else
              expect(response.json().playback_control.selection).toEqual(frame.control.selection);
          }
          prior = frame;
        }
      } finally {
        head.mockRestore();
        sign.mockRestore();
      }
    });
  }
);

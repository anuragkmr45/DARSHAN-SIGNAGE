import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestServer, closeTestServer, testUser } from '@/test/helpers';
import { getDatabase, getDatabasePool, schema } from '@/db';
import { buildDeviceRequestSignaturePayload } from '@/utils/device-request-auth';
import { createScheduleReservationService } from './scheduling/reservation-service';
import * as jobs from '@/jobs';
import { recordAuthenticatedAppliedReport } from './playback-applied-reports';
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';
import { lockScreenTargetReferences } from './screen-deletion-guard';

// Prospective regression for retained authenticated report audience. Explicitly
// opted in while this next slice is being designed; no mocked auth or report DB.
describe.runIf(process.env.TAKE_DOWN_APPLIED_REPORTS_TEST === '1')(
  'authenticated applied report retained audience',
  () => {
    let server: Awaited<ReturnType<typeof createTestServer>>;
    beforeAll(async () => {
      server = await createTestServer();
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
        certificate = randomUUID(),
        serial = `report-${randomUUID()}`;
      const keys = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      await db.insert(schema.screens).values({ id: screen, name: 'applied report fixture' });
      await db
        .insert(schema.deviceCertificates)
        .values({
          id: certificate,
          screen_id: screen,
          serial,
          certificate_pem: 'fixture',
          public_key_pem: keys.publicKey,
          auth_version: 'signature_v1',
          expires_at: new Date(Date.now() + 3600_000),
        });
      await db
        .insert(schema.schedules)
        .values({
          id: schedule,
          name: 'report fixture',
          created_by: testUser.id,
          start_at: new Date(),
          end_at: new Date(Date.now() + 3600_000),
        });
      await db
        .insert(schema.scheduleSnapshots)
        .values({ id: snapshot, schedule_id: schedule, payload: {} });
      await db
        .insert(schema.publishes)
        .values({
          id: publication,
          schedule_id: schedule,
          snapshot_id: snapshot,
          published_by: testUser.id,
        });
      await db.insert(schema.publishTargets).values({ publish_id: publication, screen_id: screen });
      return { db, screen, snapshot, publication, certificate, serial, keys };
    }
    async function report(
      f: Awaited<ReturnType<typeof fixture>>,
      signed: boolean,
      snapshot = f.snapshot,
      runtime = randomUUID()
    ) {
      const timestamp = Date.now().toString(),
        url = '/api/v1/device/heartbeat';
      const signer = createSign('RSA-SHA256');
      signer.update(
        buildDeviceRequestSignaturePayload({ method: 'POST', url, deviceId: f.screen, timestamp })
      );
      signer.end();
      const queued = vi
        .spyOn(jobs, 'queueHeartbeatTelemetry')
        .mockResolvedValue('owned-report-fixture');
      try {
        return await server.inject({
          method: 'POST',
          url,
          headers: {
            'x-device-serial': f.serial,
            ...(signed
              ? {
                  'x-device-auth-version': 'v1',
                  'x-device-timestamp': timestamp,
                  'x-device-signature': signer.sign(f.keys.privateKey, 'base64'),
                }
              : {}),
          },
          payload: {
            device_id: f.screen,
            status: 'ONLINE',
            uptime: 1,
            cpu_usage: 0,
            memory_usage: 0,
            runtime_session_id: runtime,
            applied_publish_id: f.publication,
            applied_snapshot_id: snapshot,
          },
        });
      } finally {
        queued.mockRestore();
      }
    }
    async function withdrawAfterPruningTargets(f: Awaited<ReturnType<typeof fixture>>) {
      await f.db
        .delete(schema.publishTargets)
        .where(eq(schema.publishTargets.publish_id, f.publication));
      const result = await createScheduleReservationService().takeDownPublish({
        publishId: f.publication,
        takenDownBy: testUser.id,
      });
      return f.db
        .select()
        .from(schema.playbackTransitionTargets)
        .where(eq(schema.playbackTransitionTargets.operation_id, result.operationId));
    }
    it('retains a signature-authenticated exact applied pair after publication target pruning', async () => {
      const f = await fixture(),
        response = await report(f, true);
      expect(response.statusCode).toBe(200);
      expect(response.json().publish_delivery_ack.status).toBe('APPLIED');
      const targets = await withdrawAfterPruningTargets(f);
      expect(targets.map((row) => row.screen_id)).toContain(f.screen);
      expect(targets.find((row) => row.screen_id === f.screen)?.provenance).toContain(
        'authenticated_applied_report'
      );
    });
    it('does not turn a legacy-serial heartbeat into retained trusted-report audience', async () => {
      const f = await fixture(),
        response = await report(f, false);
      expect(response.statusCode).toBe(200);
      expect(await withdrawAfterPruningTargets(f)).toHaveLength(0);
    });
    it('does not retain a signature-authenticated mismatched publication/snapshot pair', async () => {
      const f = await fixture(),
        response = await report(f, true, randomUUID());
      expect(response.statusCode).toBe(200);
      expect(response.json().publish_delivery_ack).toMatchObject({
        status: 'REJECTED',
        reason: 'SNAPSHOT_MISMATCH',
      });
      expect(await withdrawAfterPruningTargets(f)).toHaveLength(0);
    });
    const input = (
      f: Awaited<ReturnType<typeof fixture>>,
      runtime = randomUUID(),
      at = new Date()
    ) => ({
      screenId: f.screen,
      publishId: f.publication,
      snapshotId: f.snapshot,
      certificateId: f.certificate,
      authMethod: 'signature',
      runtimeSessionId: runtime,
      receivedAt: at,
    });
    const stored = async (f: Awaited<ReturnType<typeof fixture>>) =>
      (
        await f.db
          .select()
          .from(schema.playbackAppliedReports)
          .where(eq(schema.playbackAppliedReports.publish_id, f.publication))
      )[0];
    it('retains first provenance across actual signed runtime/certificate rotation and never claims body signature', async () => {
      const f = await fixture(),
        firstRuntime = randomUUID(),
        secondRuntime = randomUUID();
      expect((await report(f, true, f.snapshot, firstRuntime)).statusCode).toBe(200);
      const first = await stored(f),
        certificate = randomUUID(),
        serial = `rotation-${randomUUID()}`;
      await f.db
        .insert(schema.deviceCertificates)
        .values({
          id: certificate,
          screen_id: f.screen,
          serial,
          certificate_pem: 'fixture',
          public_key_pem: f.keys.publicKey,
          auth_version: 'signature_v1',
          expires_at: new Date(Date.now() + 3600_000),
        });
      const rotated = { ...f, certificate, serial };
      expect((await report(rotated, true, f.snapshot, secondRuntime)).statusCode).toBe(200);
      const latest = await stored(f);
      expect(latest).toMatchObject({
        first_certificate_id: f.certificate,
        first_runtime_session_id: firstRuntime,
        first_received_at: first.first_received_at,
        last_certificate_id: certificate,
        last_runtime_session_id: secondRuntime,
        auth_method: 'SIGNATURE_AUTHENTICATED_TRANSPORT',
        signature_version: 'v1',
        body_signature_verified: false,
      });
      await recordAuthenticatedAppliedReport(
        input(rotated, randomUUID(), new Date(first.first_received_at.getTime() - 1000))
      );
      expect(await stored(f)).toEqual(latest);
      await f.db
        .update(schema.deviceCertificates)
        .set({ is_revoked: true, revoked_at: new Date() })
        .where(eq(schema.deviceCertificates.id, f.certificate));
      expect((await stored(f)).first_certificate_id).toBe(f.certificate);
    });
    it('does not fabricate a runtime UUID for an older genuinely signed heartbeat', async () => {
      const f = await fixture();
      expect((await report(f, true, f.snapshot, 'legacy-runtime-not-a-uuid')).statusCode).toBe(200);
      expect(await stored(f)).toMatchObject({
        first_runtime_session_id: null,
        last_runtime_session_id: null,
      });
    });
    it('stores the exact server UTC instant under a non-UTC process timezone', async () => {
      const f = await fixture(),
        at = new Date('2026-01-02T03:04:05.123Z');
      await recordAuthenticatedAppliedReport(input(f, randomUUID(), at));
      const row = await stored(f);
      expect(row.first_received_at.toISOString()).toBe(at.toISOString());
      expect(row.last_received_at.toISOString()).toBe(at.toISOString());
      expect(
        (
          await f.db.execute(
            sql`SELECT to_char(first_received_at,'YYYY-MM-DD HH24:MI:SS.MS') AS utc FROM playback_applied_reports WHERE publish_id=${f.publication}`
          )
        ).rows[0].utc
      ).toBe('2026-01-02 03:04:05.123');
    });
    it('materializes only existing operation delivery targets after withdrawal without changing authority/audit or reopening evidence', async () => {
      const f = await fixture();
      await f.db
        .delete(schema.publishTargets)
        .where(eq(schema.publishTargets.publish_id, f.publication));
      const operation = await createScheduleReservationService().takeDownPublish({
        publishId: f.publication,
        takenDownBy: testUser.id,
      });
      await f.db
        .update(schema.playbackTransitions)
        .set({ latest_generation: 2 })
        .where(eq(schema.playbackTransitions.id, operation.operationId));
      const before = (
        await f.db
          .select()
          .from(schema.playbackTransitions)
          .where(eq(schema.playbackTransitions.id, operation.operationId))
      )[0];
      const authority = (
        await f.db
          .select()
          .from(schema.playbackAuthority)
          .where(eq(schema.playbackAuthority.screen_id, f.screen))
      )[0];
      expect(await recordAuthenticatedAppliedReport(input(f))).toEqual({
        recorded: true,
        materializedTargets: 2,
      });
      expect(
        (
          await f.db
            .select()
            .from(schema.playbackAuthority)
            .where(eq(schema.playbackAuthority.screen_id, f.screen))
        )[0]
      ).toEqual(authority);
      expect(
        (
          await f.db
            .select()
            .from(schema.playbackTransitions)
            .where(eq(schema.playbackTransitions.id, operation.operationId))
        )[0]
      ).toEqual(before);
      expect(await reconcilePlaybackAuthorityBatch(1, f.screen)).toMatchObject({ repaired: 1 });
      const commands = await f.db
        .select()
        .from(schema.deviceCommands)
        .where(eq(schema.deviceCommands.screen_id, f.screen));
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({
        desired_snapshot_id: null,
        payload: { operation_id: operation.operationId, generation: 2 },
      });
      await f.db
        .execute(sql`UPDATE playback_transition_targets SET status='RENDERER_APPLIED',attempts=5,next_attempt_at=now()+interval '1 day'
      WHERE operation_id=${operation.operationId} AND generation=2`);
      const target = (
        await f.db.execute(
          sql`SELECT * FROM playback_transition_targets WHERE operation_id=${operation.operationId} AND generation=2`
        )
      ).rows[0];
      expect(await recordAuthenticatedAppliedReport(input(f))).toEqual({
        recorded: true,
        materializedTargets: 0,
      });
      expect(
        (
          await f.db.execute(
            sql`SELECT * FROM playback_transition_targets WHERE operation_id=${operation.operationId} AND generation=2`
          )
        ).rows[0]
      ).toEqual(target);
    });
    it('rolls report evidence and late target materialization back with their caller transaction', async () => {
      const f = await fixture();
      await f.db
        .delete(schema.publishTargets)
        .where(eq(schema.publishTargets.publish_id, f.publication));
      const operation = await createScheduleReservationService().takeDownPublish({
        publishId: f.publication,
        takenDownBy: testUser.id,
      });
      await expect(
        f.db.transaction(async (tx) => {
          await recordAuthenticatedAppliedReport(input(f), tx);
          throw new Error('injected report rollback');
        })
      ).rejects.toThrow('injected report rollback');
      expect(await stored(f)).toBeUndefined();
    await expect(recordAuthenticatedAppliedReport(input(f),f.db)).rejects.toMatchObject({code:'25P01'});
      expect(
        await f.db
          .select()
          .from(schema.playbackTransitionTargets)
          .where(eq(schema.playbackTransitionTargets.operation_id, operation.operationId))
      ).toHaveLength(0);
      expect(
        await recordAuthenticatedAppliedReport({ ...input(f), authMethod: 'legacy_serial' })
      ).toMatchObject({ recorded: false });
    });
    it('serializes a real signed report behind withdrawal and repairs that same canonical operation after commit', async () => {
      const f = await fixture();
      await f.db
        .delete(schema.publishTargets)
        .where(eq(schema.publishTargets.publish_id, f.publication));
      let pending: ReturnType<typeof report> | undefined, operationId: string | undefined;
      try {
        await f.db.transaction(async (tx) => {
          await lockScreenTargetReferences(tx);
          const pid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
          pending = report(f, true);
          void pending.catch(() => undefined);
          const deadline = Date.now() + 3000;
          let blocked = false;
          while (Date.now() < deadline) {
            const result = await getDatabasePool()!.query(
              `SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND wait_event='advisory'`,
              [pid]
            );
            if (result.rowCount) {
              blocked = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          expect(blocked).toBe(true);
          operationId = (
            await createScheduleReservationService().takeDownPublish(
              { publishId: f.publication, takenDownBy: testUser.id },
              tx
            )
          ).operationId;
        });
        expect((await pending!).statusCode).toBe(200);
        const targets = await f.db
          .select()
          .from(schema.playbackTransitionTargets)
          .where(eq(schema.playbackTransitionTargets.operation_id, operationId!));
        expect(targets).toHaveLength(1);
        expect(targets[0]).toMatchObject({ screen_id: f.screen, generation: 0 });
        expect(
          (
            await f.db
              .select()
              .from(schema.playbackTransitions)
              .where(eq(schema.playbackTransitions.id, operationId!))
          )[0]
        ).toMatchObject({
          actor_id: testUser.id,
          latest_generation: 0,
          publish_ids: [f.publication],
        });
      } finally {
        if (pending) await pending.catch(() => undefined);
      }
    });
  }
);

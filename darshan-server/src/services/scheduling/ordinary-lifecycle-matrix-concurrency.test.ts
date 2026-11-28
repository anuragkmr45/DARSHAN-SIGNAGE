import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, getDatabasePool, initializeDatabase, schema } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { config } from '@/config';
import { seedTestData, testUser } from '@/test/helpers';
import { createScheduleReservationService } from './reservation-service';
import { assertTargetCanBeDeleted, lockScreenTargetReferences } from '@/services/screen-deletion-guard';
import { publishScheduleSnapshot } from '@/routes/schedule-publish-helper';

type Action = 'approve' | 'publish' | 'cancel' | 'withdraw';
type Mutation = 'expiry' | 'membership' | 'delete';
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const outcome = <T>(promise: Promise<T>) => promise.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));

// Some first actors legitimately fail domain validation. Pausing after their
// actual lock SELECT returns lets the other actor demonstrably queue, without
// swallowing an error inside a transaction or committing rolled-back writes.
async function orderedTransactions(first: (tx: any) => Promise<unknown>, second: (tx: any) => Promise<unknown>) {
  const ready = deferred(), release = deferred(), started = deferred();
  let firstPid = 0, secondPid = 0, paused = false;
  const prototype = Client.prototype as any, original = prototype.query;
  const observer = vi.spyOn(prototype, 'query').mockImplementation(function (this: any, ...args: any[]) {
    const result = original.apply(this, args);
    const text = typeof args[0] === 'string' ? args[0] : args[0]?.text;
    if (!paused && this.processID === firstPid && typeof text === 'string'
      && text.includes("pg_advisory_xact_lock(hashtext('darshan_screen_target_references_v1'))")) {
      paused = true;
      return result.then(async (value: unknown) => { ready.resolve(); await release.promise; return value; });
    }
    return result;
  });
  let secondResult: ReturnType<typeof outcome> | undefined;
  const firstResult = outcome(getDatabase().transaction(async tx => {
    firstPid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
    return first(tx);
  }));
  try {
    await Promise.race([ready.promise, firstResult.then(result => { throw new Error(`First actor ended before its real reference lock: ${result.ok ? 'committed' : String(result.error)}`); })]);
    secondResult = outcome(getDatabase().transaction(async tx => {
      secondPid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
      started.resolve(); return second(tx);
    }));
    await started.promise;
    expect(secondPid).not.toBe(firstPid);
    let blocked = false;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const result = await getDatabasePool()!.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked', [firstPid, secondPid]);
      if (result.rows[0].blocked) { blocked = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(blocked, 'second actor must wait for the first actual transaction').toBe(true);
    release.resolve();
    return [await firstResult, await secondResult] as const;
  } finally {
    release.resolve();
    await Promise.allSettled([firstResult, ...(secondResult ? [secondResult] : [])]);
    observer.mockRestore();
  }
}

const cases = (['approve', 'publish', 'cancel', 'withdraw'] as const).flatMap(action =>
  (['expiry', 'membership', 'delete'] as const).flatMap(mutation =>
    (['action-first', 'mutation-first'] as const).map(order => ({ action, mutation, order }))));

describe.runIf(process.env.TAKE_DOWN_LIFECYCLE_RACE_TEST === '1')('ordinary action/reference ordered matrix (TD15)', () => {
  beforeAll(async () => { assertDedicatedTestDatabase(config.DATABASE_URL); await initializeDatabase(); await seedTestData(); });
  afterAll(closeDatabase);

  async function fixture(action: Action, mutation: Mutation) {
    const db = getDatabase(), service = createScheduleReservationService();
    const screen = randomUUID(), replacement = randomUUID(), group = randomUUID(), schedule = randomUUID();
    const request = randomUUID(), item = randomUUID(), presentation = randomUUID();
    const start = new Date(Date.now() + 3600_000), end = new Date(Date.now() + 7200_000);
    await db.insert(schema.screens).values([screen, replacement].map(id => ({ id, name: 'owned TD15 ordered matrix' })));
    await db.insert(schema.screenGroups).values({ id: group, name: 'owned TD15 ordered group' });
    await db.insert(schema.screenGroupMembers).values({ group_id: group, screen_id: screen });
    // Empty ordinary presentation is admitted by the actual publisher; this
    // matrix exercises authority/audience ownership, not asset rendering.
    await db.insert(schema.presentations).values({ id: presentation, name: 'owned TD15 presentation', created_by: testUser.id });
    await db.insert(schema.schedules).values({ id: schedule, name: 'owned TD15 schedule', start_at: start, end_at: end, created_by: testUser.id });
    await db.insert(schema.scheduleItems).values({ id: item, schedule_id: schedule, presentation_id: presentation, start_at: start, end_at: end,
      screen_ids: mutation === 'membership' ? [] : [screen], screen_group_ids: mutation === 'membership' ? [group] : [] });
    await db.insert(schema.scheduleRequests).values({ id: request, schedule_id: schedule, requested_by: testUser.id, status: 'PENDING', schedule_payload: { owned_audit: request } });
    await service.acquireHoldsForRequest({ scheduleRequestId: request, scheduleId: schedule, ownerUserId: testUser.id, allowPrivateRefs: true });
    if (action === 'publish' || action === 'withdraw') await service.promoteRequestHold({ scheduleRequestId: request, reviewerId: testUser.id, reviewNotes: 'retained initial reviewer' });
    const publish = async (tx: any) => {
      await service.validateApprovedRequestForPublish(request, tx);
      return publishScheduleSnapshot({ scheduleId: schedule, publishedBy: testUser.id, db: tx,
        onPublished: async ({ tx: writer, publish: publication }) => {
          await service.finalizeRequestPublish({ scheduleRequestId: request, publishId: publication.id }, writer);
        } });
    };
    let publication: typeof schema.publishes.$inferSelect | undefined;
    if (action === 'withdraw') {
      const result = await db.transaction(publish);
      // The helper returns its initial INSERT row; onPublished subsequently
      // links the request. Preserve the actual committed audit as baseline.
      [publication] = await db.select().from(schema.publishes).where(eq(schema.publishes.id, result.publish.id));
    }
    if (mutation === 'expiry') {
      if (action === 'approve' || action === 'cancel') {
        await db.update(schema.scheduleReservations).set({ hold_expires_at: new Date(Date.now() - 1000) }).where(eq(schema.scheduleReservations.schedule_request_id, request));
      } else {
        await db.update(schema.scheduleReservations).set({ start_at: new Date(Date.now() - 7200_000), end_at: new Date(Date.now() - 3600_000) })
          .where(eq(schema.scheduleReservations.schedule_request_id, request));
      }
    }
    const [before] = await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, request));
    const [owner] = await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, request));
    return { db, service, screen, replacement, group, schedule, request, before, owner, publication, publish };
  }

  it.each(cases)('$action / $mutation / $order commits one legal result without losing audit or ownership', async ({ action, mutation, order }) => {
    const f = await fixture(action, mutation);
    const act = async (tx: any) => {
      if (action === 'approve') return f.service.promoteRequestHold({ scheduleRequestId: f.request, reviewerId: testUser.id, reviewNotes: 'matrix concurrent approval' }, tx);
      if (action === 'publish') return f.publish(tx);
      if (action === 'cancel') return f.service.releaseRequestReservations({ scheduleRequestId: f.request, nextStatus: 'CANCELLED', releaseState: 'CANCELLED',
        releaseReason: 'request-cancelled-by-admin', reviewedBy: testUser.id, reviewNotes: 'matrix concurrent cancel' }, tx);
      return f.service.takeDownPublishedRequest({ scheduleRequestId: f.request, takenDownBy: testUser.id, takedownReason: 'matrix concurrent withdrawal' }, tx);
    };
    const mutate = async (tx: any) => {
      if (mutation === 'expiry') return f.service.expireStaleHolds(tx);
      await lockScreenTargetReferences(tx);
      if (mutation === 'membership') {
        // Same reference-lock/replacement critical section as the real group repository.
        await tx.delete(schema.screenGroupMembers).where(eq(schema.screenGroupMembers.group_id, f.group));
        return tx.insert(schema.screenGroupMembers).values({ group_id: f.group, screen_id: f.replacement });
      }
      // Real Screen-delete route predicate, row lock and DML. Every schedule
      // here still has a future item, so409 is required even after cancellation
      // or withdrawal; neither action deletes the future schedule reference.
      await tx.select().from(schema.screens).where(eq(schema.screens.id, f.screen)).for('update');
      await assertTargetCanBeDeleted(tx, { kind: 'SCREEN', id: f.screen, groupIds: [f.group] });
      await tx.delete(schema.screenGroupMembers).where(eq(schema.screenGroupMembers.screen_id, f.screen));
      return tx.delete(schema.screens).where(eq(schema.screens.id, f.screen));
    };
    const [first, second] = await orderedTransactions(order === 'action-first' ? act : mutate, order === 'action-first' ? mutate : act);
    const actionResult = order === 'action-first' ? first : second, mutationResult = order === 'action-first' ? second : first;
    const actionFails = mutation === 'expiry' && (action === 'approve' || action === 'publish' || (action === 'cancel' && order === 'mutation-first'))
      || mutation === 'membership' && order === 'mutation-first' && (action === 'approve' || action === 'publish');
    if (actionFails) {
      expect(actionResult.ok).toBe(false);
      if (!actionResult.ok) expect(actionResult.error).toMatchObject({ statusCode: mutation === 'expiry' && action === 'publish' ? 400 : 409 });
    } else {
      expect(actionResult).toMatchObject({ ok: true });
    }
    if (mutation === 'delete') {
      expect(mutationResult.ok).toBe(false);
      if (!mutationResult.ok) expect(mutationResult.error).toMatchObject({ statusCode: 409, code: 'SCREEN_IN_USE' });
    } else expect(mutationResult).toMatchObject({ ok: true });

    const [after] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.request));
    const owners = await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, f.request));
    expect(owners).toHaveLength(1);
    const owner = owners[0];
    expect(owner).toMatchObject({ id: f.owner.id, screen_id: f.screen, schedule_id: f.schedule, schedule_request_id: f.request,
      owner_user_id: f.owner.owner_user_id, reservation_token: f.owner.reservation_token, created_at: f.owner.created_at });
    expect(after).toMatchObject({ requested_by: f.before.requested_by, schedule_payload: f.before.schedule_payload,
      reservation_token: f.before.reservation_token, reservation_version: f.before.reservation_version, created_at: f.before.created_at });
    expect(await f.db.select().from(schema.screens).where(eq(schema.screens.id, f.screen))).toHaveLength(1);
    const members = await f.db.select().from(schema.screenGroupMembers).where(eq(schema.screenGroupMembers.group_id, f.group));
    expect(members.map(member => member.screen_id)).toEqual([mutation === 'membership' ? f.replacement : f.screen]);

    if (mutation === 'expiry' && action !== 'withdraw') {
      const cancelled = action === 'cancel' && order === 'action-first';
      expect(after.status).toBe(cancelled ? 'CANCELLED' : 'EXPIRED');
      expect(owner.state).toBe(cancelled ? 'CANCELLED' : 'EXPIRED');
      if (!cancelled) expect(after).toEqual({ ...f.before, status: 'EXPIRED', reservation_state: 'EXPIRED', updated_at: expect.any(Date) });
    } else if (actionFails) {
      // A failed service's incidental expiry/validation writes really roll
      // back with its caller transaction; no catch occurs inside that tx.
      expect(after).toEqual(f.before); expect(owner).toEqual(f.owner);
    } else if (action === 'approve') {
      expect(after).toMatchObject({ status: 'APPROVED', reservation_state: 'RESERVED', reviewed_by: testUser.id, review_notes: 'matrix concurrent approval' });
      expect(owner.state).toBe('RESERVED');
    } else if (action === 'cancel') {
      expect(after).toMatchObject({ status: 'CANCELLED', reservation_state: 'CANCELLED', reviewed_by: testUser.id, review_notes: 'matrix concurrent cancel' });
      expect(owner).toMatchObject({ state: 'CANCELLED', release_reason: 'request-cancelled-by-admin' });
    } else if (action === 'publish') {
      expect(after).toMatchObject({ status: 'PUBLISHED', reservation_state: 'PUBLISHED', reviewed_at: f.before.reviewed_at, review_notes: f.before.review_notes, published_at: expect.any(Date) });
      expect(owner).toMatchObject({ state: 'PUBLISHED', publish_id: expect.any(String) });
    }
    const publications = await f.db.select().from(schema.publishes).where(eq(schema.publishes.schedule_id, f.schedule));
    const snapshots = await f.db.select().from(schema.scheduleSnapshots).where(eq(schema.scheduleSnapshots.schedule_id, f.schedule));
    if (action === 'publish' && !actionFails) {
      expect(publications).toHaveLength(1); expect(snapshots).toHaveLength(1);
      expect(publications[0]).toMatchObject({ status: 'ACTIVE', schedule_request_id: f.request, published_by: testUser.id });
      const targets = await f.db.select().from(schema.publishTargets).where(eq(schema.publishTargets.publish_id, publications[0].id));
      expect(targets.filter(target => target.screen_id).map(target => target.screen_id)).toEqual([f.screen]);
    } else if (action !== 'withdraw') {
      expect(publications).toHaveLength(0); expect(snapshots).toHaveLength(0);
    } else {
      expect(after).toMatchObject({ status: 'TAKEN_DOWN', reservation_state: 'TAKEN_DOWN', published_at: f.before.published_at,
        reviewed_at: f.before.reviewed_at, review_notes: f.before.review_notes, taken_down_by: testUser.id, takedown_reason: 'matrix concurrent withdrawal' });
      expect(owner).toMatchObject({ state: 'RELEASED', publish_id: f.publication!.id });
      expect(publications).toHaveLength(1); expect(snapshots).toHaveLength(1);
      expect(publications[0]).toEqual({ ...f.publication!, status: 'TAKEN_DOWN', taken_down_at: expect.any(Date), taken_down_by: testUser.id, takedown_reason: 'matrix concurrent withdrawal' });
      const operations = await f.db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.schedule_request_id, f.request));
      expect(operations).toHaveLength(1); expect(operations[0]).toMatchObject({ latest_generation: 0, actor_id: testUser.id, reason: 'matrix concurrent withdrawal' });
      const targets = await f.db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, operations[0].id));
      const expectedAudience = mutation === 'membership' && order === 'mutation-first' ? [f.screen, f.replacement].sort() : [f.screen];
      expect(targets.map(target => target.screen_id).sort()).toEqual(expectedAudience);
      expect(targets.every(target => target.generation === 0 && target.status === 'PENDING' && target.command_id)).toBe(true);
      const commands = await f.db.select().from(schema.deviceCommands).where(and(eq(schema.deviceCommands.screen_id, f.screen), eq(schema.deviceCommands.type, 'REFRESH')));
      expect(commands).toHaveLength(1); expect(commands[0].payload).toMatchObject({ reason: 'TAKE_DOWN', operation_id: operations[0].id, generation: 0 });
      const outbox = await f.db.select().from(schema.commandOutbox).where(eq(schema.commandOutbox.command_id, commands[0].id));
      expect(outbox).toHaveLength(1);
    }
  }, 15000);
});

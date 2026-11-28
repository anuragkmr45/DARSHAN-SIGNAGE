import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, getDatabasePool, initializeDatabase, schema } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { config } from '@/config';
import { seedTestData, testUser } from '@/test/helpers';
import { createScheduleReservationService } from './reservation-service';
import { assertTargetCanBeDeleted, lockScreenTargetReferences } from '@/services/screen-deletion-guard';
import { createEmergencyRepository } from '@/db/repositories/emergency';
import { reconcileEmergencyTransitions } from '@/services/emergency-transition-outbox';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

// Assert an actual wait edge. Polling only discovers the edge; elapsed time is
// never used as evidence that either production operation has reached a lock.
async function blockedBy(blocker: number, waiter?: number): Promise<number> {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const result = await getDatabasePool()!.query(
      `SELECT pid FROM pg_stat_activity WHERE datname=current_database()
       AND $1::int=ANY(pg_blocking_pids(pid)) AND ($2::int IS NULL OR pid=$2::int)`,
      [blocker, waiter ?? null],
    );
    if (result.rows.length) return Number(result.rows[0].pid);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`No PostgreSQL wait edge from ${waiter ?? 'a second connection'} to ${blocker}`);
}

async function serialize(first: (tx: any) => Promise<unknown>, second: (tx: any) => Promise<unknown>) {
  const ready = deferred(), gate = deferred(), started = deferred();
  let firstPid = 0, secondPid = 0;
  const writer = getDatabase().transaction(async tx => {
    firstPid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
    const result = await first(tx);
    ready.resolve(); await gate.promise;
    return result;
  });
  let waiter: Promise<unknown> | undefined;
  try {
    await Promise.race([ready.promise, writer.then(() => { throw new Error('writer ended before barrier'); })]);
    waiter = getDatabase().transaction(async tx => {
      secondPid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
      started.resolve(); return second(tx);
    });
    // Attach a rejection handler immediately, retaining the actual result.
    const outcome = waiter.then(value => ({ value }), error => ({ error }));
    await started.promise;
    expect(firstPid).not.toBe(secondPid);
    expect(await blockedBy(firstPid, secondPid)).toBe(secondPid);
    gate.resolve(); await writer;
    const result = await outcome;
    if ('error' in result) throw result.error;
    return result.value;
  } finally {
    gate.resolve(); await Promise.allSettled([writer, ...(waiter ? [waiter] : [])]);
  }
}

describe.runIf(process.env.TAKE_DOWN_LIFECYCLE_RACE_TEST === '1')('expiry/reference two-connection serialization (TD15/16)', () => {
  beforeAll(async () => { assertDedicatedTestDatabase(config.DATABASE_URL); await initializeDatabase(); await seedTestData(); });
  afterAll(closeDatabase);

  async function ordinaryFixture(groupTarget: boolean) {
    const db = getDatabase(), screen = randomUUID(), replacement = randomUUID(), group = randomUUID();
    const schedule = randomUUID(), request = randomUUID(), presentation = randomUUID(), item = randomUUID();
    const start = new Date(Date.now() + 3600_000), end = new Date(Date.now() + 7200_000);
    await db.insert(schema.screens).values([screen, replacement].map(id => ({ id, name: 'owned expiry race' })));
    await db.insert(schema.screenGroups).values({ id: group, name: 'owned expiry race group' });
    await db.insert(schema.screenGroupMembers).values({ group_id: group, screen_id: screen });
    await db.insert(schema.presentations).values({ id: presentation, name: 'owned expiry race presentation', created_by: testUser.id });
    await db.insert(schema.schedules).values({ id: schedule, name: 'owned expiry race schedule', created_by: testUser.id, start_at: start, end_at: end });
    await db.insert(schema.scheduleItems).values({ id: item, schedule_id: schedule, presentation_id: presentation, start_at: start, end_at: end,
      screen_ids: groupTarget ? [] : [screen], screen_group_ids: groupTarget ? [group] : [] });
    await db.insert(schema.scheduleRequests).values({ id: request, schedule_id: schedule, requested_by: testUser.id, status: 'PENDING', schedule_payload: { owned_audit: request } });
    const service = createScheduleReservationService();
    await service.acquireHoldsForRequest({ scheduleRequestId: request, scheduleId: schedule, ownerUserId: testUser.id, allowPrivateRefs: true });
    await db.update(schema.scheduleReservations).set({ hold_expires_at: new Date(Date.now() - 1000) })
      .where(eq(schema.scheduleReservations.schedule_request_id, request));
    const [before] = await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, request));
    const ownership = await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, request));
    return { db, screen, replacement, group, schedule, request, item, before, ownership, service };
  }

  it.each(['expiry-first', 'membership-first'] as const)('%s: replacing a group member cannot move or strand expiring ownership', async order => {
    const f = await ordinaryFixture(true);
    const expiry = (tx: any) => f.service.expireStaleHolds(tx);
    // The repository's membership-replacement critical section, including its
    // production lock and the database's BEFORE STATEMENT reference triggers.
    const membership = async (tx: any) => {
      await lockScreenTargetReferences(tx);
      await tx.delete(schema.screenGroupMembers).where(eq(schema.screenGroupMembers.group_id, f.group));
      await tx.insert(schema.screenGroupMembers).values({ group_id: f.group, screen_id: f.replacement });
    };
    await serialize(order === 'expiry-first' ? expiry : membership, order === 'expiry-first' ? membership : expiry);
    const [after] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.request));
    expect(after).toEqual({ ...f.before, status: 'EXPIRED', reservation_state: 'EXPIRED', updated_at: expect.any(Date) });
    const rows = await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, f.request));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: f.ownership[0].id, screen_id: f.screen, reservation_token: f.ownership[0].reservation_token,
      owner_user_id: f.ownership[0].owner_user_id, state: 'EXPIRED', release_reason: 'hold-expired', released_at: expect.any(Date) });
    expect((await f.db.select().from(schema.screenGroupMembers).where(eq(schema.screenGroupMembers.group_id, f.group))).map(row => row.screen_id)).toEqual([f.replacement]);
  }, 15000);

  it.each(['expiry-first', 'delete-first'] as const)('%s: deleting an ended Screen preserves and expires historical ownership', async order => {
    const f = await ordinaryFixture(false), start = new Date(Date.now() - 7200_000), end = new Date(Date.now() - 3600_000);
    // Legal deletion fixture: there is no current/future schedule, publication,
    // emergency or default. A still-future schedule would correctly return409.
    await f.db.update(schema.schedules).set({ start_at: start, end_at: end }).where(eq(schema.schedules.id, f.schedule));
    await f.db.update(schema.scheduleItems).set({ start_at: start, end_at: end }).where(eq(schema.scheduleItems.id, f.item));
    await f.db.update(schema.scheduleReservations).set({ start_at: start, end_at: end }).where(eq(schema.scheduleReservations.schedule_request_id, f.request));
    const expiry = (tx: any) => f.service.expireStaleHolds(tx);
    const deletion = async (tx: any) => {
      await lockScreenTargetReferences(tx);
      await tx.select().from(schema.screens).where(eq(schema.screens.id, f.screen)).for('update');
      await assertTargetCanBeDeleted(tx, { kind: 'SCREEN', id: f.screen, groupIds: [f.group] });
      await tx.delete(schema.screenGroupMembers).where(eq(schema.screenGroupMembers.screen_id, f.screen));
      await tx.delete(schema.screens).where(eq(schema.screens.id, f.screen));
    };
    await serialize(order === 'expiry-first' ? expiry : deletion, order === 'expiry-first' ? deletion : expiry);
    expect(await f.db.select().from(schema.screens).where(eq(schema.screens.id, f.screen))).toHaveLength(0);
    const [after] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.request));
    expect(after).toEqual({ ...f.before, status: 'EXPIRED', reservation_state: 'EXPIRED', updated_at: expect.any(Date) });
    const rows = await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, f.request));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: f.ownership[0].id, screen_id: f.screen, reservation_token: f.ownership[0].reservation_token,
      state: 'EXPIRED', release_reason: 'hold-expired', released_at: expect.any(Date) });
  }, 15000);

  it.each(['clear-first', 'expiry-first'] as const)('%s: actual emergency expiry and clear commit exactly one terminal transition', async order => {
    const db = getDatabase(), emergency = randomUUID(), screen = randomUUID(), repo = createEmergencyRepository();
    await db.insert(schema.screens).values({ id: screen, name: 'owned emergency expiry race' });
    await db.insert(schema.emergencies).values({ id: emergency, message: 'owned emergency audit', triggered_by: testUser.id,
      screen_ids: [screen], expires_at: new Date(Date.now() - 1000), audit_note: 'must survive either terminal actor' });
    const [before] = await db.select().from(schema.emergencies).where(eq(schema.emergencies.id, emergency));
    const expire = () => reconcileEmergencyTransitions({ transitionId: randomUUID(), maxRows: 1 });
    const clear = async (tx: any) => {
      await lockScreenTargetReferences(tx);
      return repo.clear(emergency, testUser.id, 'owned operator clear', tx);
    };
    let clearResult: any;
    if (order === 'clear-first') {
      const ready = deferred(), gate = deferred(); let pid = 0;
      const writer = db.transaction(async tx => {
        pid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
        clearResult = await clear(tx); ready.resolve(); await gate.promise;
      });
      let waiter: ReturnType<typeof expire> | undefined;
      try {
        await Promise.race([ready.promise, writer.then(() => { throw new Error('clear ended before barrier'); })]);
        waiter = expire(); const outcome = waiter.then(value => ({ value }), error => ({ error }));
        await blockedBy(pid); gate.resolve(); await writer;
        const result = await outcome; if ('error' in result) throw result.error;
        expect(result.value.expiredCount).toBe(0);
      } finally { gate.resolve(); await Promise.allSettled([writer, ...(waiter ? [waiter] : [])]); }
    } else {
      // Hold the real expiry UPDATE after its production row change, before
      // commit. This scoped trigger only blocks our emergency's inactive row;
      // it does not replace production expiry SQL or its predicates.
      const barrier = await getDatabasePool()!.connect();
      const key = Math.floor(Math.random() * 1_000_000_000), name = `qa_expiry_${emergency.replaceAll('-', '')}`;
      let expiry: ReturnType<typeof expire> | undefined, clearing: Promise<unknown> | undefined;
      try {
        await barrier.query('SELECT pg_advisory_lock(181947219, $1)', [key]);
        const barrierPid = Number((await barrier.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        await db.execute(sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.id='${emergency}'::uuid AND OLD.is_active AND NOT NEW.is_active THEN
            PERFORM pg_advisory_xact_lock(181947219, ${key});
          END IF; RETURN NEW; END $$`));
        await db.execute(sql.raw(`CREATE TRIGGER ${name} AFTER UPDATE ON emergencies FOR EACH ROW EXECUTE FUNCTION ${name}()`));
        expiry = expire(); const expiredOutcome = expiry.then(value => ({ value }), error => ({ error }));
        const expiryPid = await blockedBy(barrierPid);
        const started = deferred(); let clearPid = 0;
        clearing = db.transaction(async tx => {
          clearPid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid); started.resolve();
          clearResult = await clear(tx);
        });
        const clearOutcome = clearing.then(value => ({ value }), error => ({ error }));
        await started.promise; expect(await blockedBy(expiryPid, clearPid)).toBe(clearPid);
        await barrier.query('SELECT pg_advisory_unlock(181947219, $1)', [key]);
        const result = await expiredOutcome; if ('error' in result) throw result.error;
        expect(result.value.expiredCount).toBe(1);
        const cleared = await clearOutcome; if ('error' in cleared) throw cleared.error;
      } finally {
        await barrier.query('SELECT pg_advisory_unlock_all()');
        await Promise.allSettled([...(expiry ? [expiry] : []), ...(clearing ? [clearing] : [])]);
        await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${name} ON emergencies`));
        await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${name}()`));
        barrier.release();
      }
    }
    const [after] = await db.select().from(schema.emergencies).where(eq(schema.emergencies.id, emergency));
    expect(after).toEqual({ ...before, is_active: false, transition_version: 2, updated_at: expect.any(Date),
      ...(order === 'clear-first' ? { cleared_at: expect.any(Date), cleared_by: testUser.id, clear_reason: 'owned operator clear' } : {}) });
    expect(clearResult.transitioned).toBe(order === 'clear-first');
    const rows = await db.select().from(schema.emergencyTransitionOutbox).where(eq(schema.emergencyTransitionOutbox.emergency_id, emergency));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ transition: order === 'clear-first' ? 'CLEAR' : 'EXPIRE', transition_version: 2, status: 'PENDING', attempts: 0,
      actor_id: testUser.id, selector: { target_all: false, screen_ids: [screen], screen_group_ids: [] } });
    // Idempotent clear and another real expiry pass create no repeat effect.
    expect((await repo.clear(emergency, testUser.id, 'must not replace original audit'))?.transitioned).toBe(false);
    expect((await expire()).expiredCount).toBe(0);
    expect((await db.select().from(schema.emergencyTransitionOutbox).where(eq(schema.emergencyTransitionOutbox.emergency_id, emergency)))).toEqual(rows);
  }, 20000);
});

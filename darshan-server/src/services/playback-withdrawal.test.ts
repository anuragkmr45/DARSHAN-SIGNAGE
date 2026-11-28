import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, getDatabasePool, schema } from '@/db';
import { seedTestData, testUser } from '@/test/helpers';
import { createScheduleReservationService } from '@/services/scheduling/reservation-service';
import { reconcilePlaybackTransition, findPlaybackTransition, MAX_WITHDRAWAL_REPAIR_GENERATIONS } from './playback-transition-operations';
import { createPlaybackRefreshCommands } from './playback-refresh-commands';
import { acknowledgeAppliedPublish } from './publish-delivery-service';
import { lockScreenTargetReferences } from './screen-deletion-guard';
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';

const flags = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/config', async importOriginal => {
  const actual = await importOriginal<typeof import('@/config')>();
  return { ...actual, config: { ...actual.config, get COMMAND_OUTBOX_WRITE_ENABLED() { return flags.enabled; } } };
});

describe('atomic playback withdrawal', () => {
  beforeAll(async () => { await initializeDatabase(); await seedTestData(); });
  beforeEach(() => { flags.enabled = true; });
  afterAll(closeDatabase);

  async function fixture(screenId = randomUUID(), request = true) {
    const db = getDatabase(), scheduleId = randomUUID(), snapshotId = randomUUID(), publishId = randomUUID();
    const requestId = request ? randomUUID() : null, itemId = randomUUID(), presentationId = randomUUID();
    const start = new Date(Date.now() + 3600_000), end = new Date(Date.now() + 7200_000);
    await db.insert(schema.screens).values({ id: screenId, name: 'Withdrawal fixture' }).onConflictDoNothing();
    await db.insert(schema.schedules).values({ id: scheduleId, name: 'Withdrawal fixture', created_by: testUser.id, start_at: start, end_at: end });
    await db.insert(schema.scheduleSnapshots).values({ id: snapshotId, schedule_id: scheduleId, payload: { schedule: { id: scheduleId, items: [] } } });
    await db.insert(schema.publishes).values({ id: publishId, snapshot_id: snapshotId, schedule_id: scheduleId, published_by: testUser.id });
    await db.insert(schema.publishTargets).values({ publish_id: publishId, screen_id: screenId, resolved_screen_ids: [screenId] });
    if (requestId) {
      await db.insert(schema.presentations).values({ id: presentationId, name: 'Fixture', created_by: testUser.id });
      await db.insert(schema.scheduleItems).values({ id: itemId, schedule_id: scheduleId, presentation_id: presentationId, start_at: start, end_at: end, screen_ids: [screenId] });
      await db.insert(schema.scheduleRequests).values({ id: requestId, schedule_id: scheduleId, schedule_payload: {}, requested_by: testUser.id, status: 'PUBLISHED' });
      await db.insert(schema.scheduleReservations).values({ screen_id: screenId, schedule_id: scheduleId, schedule_item_id: itemId,
        schedule_request_id: requestId, publish_id: publishId, owner_user_id: testUser.id, state: 'PUBLISHED', start_at: start, end_at: end, reservation_token: randomUUID() });
    }
    return { screenId, publishId, requestId };
  }

  it('gives unrelated withdrawals fresh correlated intent on the same screen (TD-01)', async () => {
    const service = createScheduleReservationService(), a = await fixture();
    const first = await service.takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id });
    const b = await fixture(a.screenId);
    const second = await service.takeDownPublishedRequest({ scheduleRequestId: b.requestId!, takenDownBy: testUser.id });
    const commands = await getDatabase().select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, a.screenId));
    expect(commands.filter(command => (command.payload as any)?.reason === 'TAKE_DOWN')).toHaveLength(2);
    expect((first as any).operationId).toEqual(expect.any(String));
    expect((second as any).operationId).not.toBe((first as any).operationId);
  });

  it('unifies linked endpoints and preserves original publication audit on retry (TD-02)', async () => {
    const service = createScheduleReservationService(), a = await fixture();
    const first = await service.takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id, takedownReason: 'original' });
    const [before] = await getDatabase().select().from(schema.publishes).where(eq(schema.publishes.id, a.publishId));
    const again = await service.takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id, takedownReason: 'must not replace' });
    const [after] = await getDatabase().select().from(schema.publishes).where(eq(schema.publishes.id, a.publishId));
    expect(after).toEqual(before);
    expect((again as any).operationId).toBe((first as any).operationId);
    expect(again.alreadyTakenDown).toBe(true);
  });

  it('withdraws legacy direct publication target audience without reservations (TD-06/10)', async () => {
    const a = await fixture(undefined, false);
    const result = await createScheduleReservationService().takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id });
    expect(result.screenIds).toContain(a.screenId);
    const commands = await getDatabase().select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, a.screenId));
    expect(commands).toHaveLength(1);
  });

  it('rolls authority and every intent write back when outbox materialization fails (TD-03)', async () => {
    const a = await fixture();
    const beforeAuthority = await getDatabase().select().from(schema.playbackAuthority).where(eq(schema.playbackAuthority.screen_id, a.screenId));
    await expect(getDatabase().transaction(async tx => {
      // Transaction-local trigger affects only this owned fixture and rolls
      // back with the test; it cannot poison unrelated workers or later cases.
      await tx.execute(sql`CREATE FUNCTION pg_temp.reject_withdrawal_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected outbox failure'; END $$`);
      await tx.execute(sql`CREATE TRIGGER withdrawal_fault BEFORE INSERT ON command_outbox FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_withdrawal_outbox()`);
      await createScheduleReservationService().takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id }, tx);
    })).rejects.toThrow('injected outbox failure');
    const [publication] = await getDatabase().select().from(schema.publishes).where(eq(schema.publishes.id, a.publishId));
    expect(publication.status).toBe('ACTIVE');
    const [request] = await getDatabase().select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, a.requestId!));
    expect(request.status).toBe('PUBLISHED');
    expect(await getDatabase().select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, a.screenId))).toHaveLength(0);
    expect(await getDatabase().select().from(schema.scheduleReservations).where(and(eq(schema.scheduleReservations.publish_id, a.publishId), eq(schema.scheduleReservations.state, 'PUBLISHED')))).toHaveLength(1);
    expect(await getDatabase().select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.schedule_request_id, a.requestId!))).toHaveLength(0);
    expect(await getDatabase().select().from(schema.playbackAuthority).where(eq(schema.playbackAuthority.screen_id, a.screenId))).toEqual(beforeAuthority);
  });

  it('rejects disabled durable intent before any authority change (TD-19)', async () => {
    const a = await fixture(); flags.enabled = false;
    await expect(createScheduleReservationService().takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id }))
      .rejects.toMatchObject({ code: 'WITHDRAWAL_INTENT_DISABLED', statusCode: 503 });
    const [publication] = await getDatabase().select().from(schema.publishes).where(eq(schema.publishes.id, a.publishId));
    expect(publication.status).toBe('ACTIVE');
    expect(await getDatabase().select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.schedule_request_id, a.requestId!))).toHaveLength(0);
  });

  it('serializes two callers to one operation and one initial generation', async () => {
    const a = await fixture(), service = createScheduleReservationService();
    const results = await Promise.all([
      service.takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id, takedownReason: 'first' }),
      service.takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id, takedownReason: 'second' }),
    ]);
    expect(results[0].operationId).toBe(results[1].operationId);
    expect(results.filter(row => !row.alreadyTakenDown)).toHaveLength(1);
    const targets = await getDatabase().select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, results[0].operationId));
    expect(targets).toHaveLength(1);
    expect(targets[0].generation).toBe(0);
    const [authority] = await getDatabase().select().from(schema.playbackAuthority).where(eq(schema.playbackAuthority.screen_id, a.screenId));
    expect(targets[0].required_revision).toBe(authority.revision);
    expect(targets[0].required_revision).toBeGreaterThan(0n);
    expect(await getDatabase().select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, a.screenId))).toHaveLength(1);
  });

  it('retains canonical history after legacy reservation linkage is pruned', async () => {
    const a = await fixture(), service = createScheduleReservationService(), db = getDatabase();
    const first = await service.takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id, takedownReason: 'retained' });
    await db.delete(schema.scheduleReservations).where(eq(schema.scheduleReservations.publish_id, a.publishId));
    const throughPublish = await service.takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id, takedownReason: 'ignored' });
    const throughRequest = await service.takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id });
    expect(throughPublish.operationId).toBe(first.operationId);
    expect(throughRequest.operationId).toBe(first.operationId);
    expect(throughRequest.screenIds).toEqual([a.screenId]);
    const [operation] = await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id, first.operationId));
    expect(operation.reason).toBe('retained');
  });

  it('preserves historical target identity after permitted Screen deletion without recreating the Screen (TD-08)', async () => {
    const a = await fixture(undefined, false), db = getDatabase(), service = createScheduleReservationService();
    const first = await service.takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id });
    await db.delete(schema.screens).where(eq(schema.screens.id, a.screenId));
    const again = await service.takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id });
    expect(again.operationId).toBe(first.operationId);
    const [target] = await db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, first.operationId));
    expect(target).toMatchObject({ screen_id: a.screenId, status: 'MISSING', generation: 0 });
    expect(await db.select().from(schema.screens).where(eq(schema.screens.id, a.screenId))).toHaveLength(0);
    expect(await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, a.screenId))).toHaveLength(1);
  });

  it('rejects ambiguous historical request linkage through either endpoint (TD-07)', async () => {
    const a = await fixture(), db = getDatabase();
    const [request] = await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, a.requestId!));
    const [reservation] = await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.publish_id, a.publishId));
    const other = randomUUID();
    await db.insert(schema.scheduleRequests).values({ schedule_id: request.schedule_id, id: other, schedule_payload: {}, requested_by: testUser.id, status: 'PUBLISHED' });
    await db.insert(schema.scheduleReservations).values({ ...reservation, id: randomUUID(), schedule_request_id: other, state: 'RELEASED' });
    const service = createScheduleReservationService();
    for (const invocation of [() => service.takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id }),
      () => service.takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id })]) {
      await expect(invocation()).rejects.toMatchObject({ statusCode: 409, details: { conflict_type: 'INVALID_PUBLISH_LINKAGE' } });
    }
    const [publication] = await db.select().from(schema.publishes).where(eq(schema.publishes.id, a.publishId));
    expect(publication.status).toBe('ACTIVE');
    expect(await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, a.screenId))).toHaveLength(0);
  });

  it('rejects reassignment to a different request when retained operation proves the original owner', async () => {
    const a = await fixture(), db = getDatabase(), service = createScheduleReservationService();
    const first = await service.takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id });
    const [request] = await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, a.requestId!));
    const other = randomUUID();
    await db.insert(schema.scheduleRequests).values({ id: other, schedule_id: request.schedule_id, schedule_payload: {}, requested_by: testUser.id, status: 'PUBLISHED' });
    await db.delete(schema.scheduleReservations).where(eq(schema.scheduleReservations.publish_id, a.publishId));
    await db.update(schema.publishes).set({ schedule_request_id: other }).where(eq(schema.publishes.id, a.publishId));
    await expect(service.takeDownPublishedRequest({ scheduleRequestId: other, takenDownBy: testUser.id })).rejects.toMatchObject({
      statusCode: 409, details: { conflict_type: 'INVALID_PUBLISH_LINKAGE' },
    });
    const [operation] = await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id, first.operationId));
    expect(operation.schedule_request_id).toBe(a.requestId);
    const [otherRequest] = await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, other));
    expect(otherRequest.status).toBe('PUBLISHED');
  });

  it('withdraws proven active publication under a regressed request status and releases stranded future ownership (TD-13)', async () => {
    const a = await fixture(), db = getDatabase(), otherScreen = randomUUID();
    const [reservation] = await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.publish_id, a.publishId));
    await db.insert(schema.screens).values({ id: otherScreen, name: 'Historical stranded reservation' });
    await db.insert(schema.scheduleReservations).values({ ...reservation, id: randomUUID(), screen_id: otherScreen, publish_id: null, state: 'RESERVED' });
    await db.update(schema.scheduleRequests).set({ status: 'APPROVED' }).where(eq(schema.scheduleRequests.id, a.requestId!));
    const result = await createScheduleReservationService().takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id });
    expect(result.screenIds).toEqual([a.screenId, otherScreen].sort());
    const rows = await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, a.requestId!));
    expect(rows.every(row => row.state === 'RELEASED')).toBe(true);
    const [request] = await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, a.requestId!));
    expect(request.status).toBe('TAKEN_DOWN');
  });

  it('unions distinct reservation, concrete and saved resolved recipients (TD-10)', async () => {
    const a = await fixture(), other = randomUUID(), saved = randomUUID(), db = getDatabase();
    await db.insert(schema.screens).values([{ id: other, name: 'Concrete' }, { id: saved, name: 'Historical saved group recipient' }]);
    await db.insert(schema.publishTargets).values({ publish_id: a.publishId, screen_id: other, resolved_screen_ids: [saved] });
    const result = await createScheduleReservationService().takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id });
    expect(result.screenIds).toEqual([a.screenId, other, saved].sort());
    const targets = await db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, result.operationId));
    expect(targets).toHaveLength(3);
    expect(targets.every(row => row.command_id && row.status === 'PENDING')).toBe(true);
  });

  it('materializes the entire 4,682-screen withdrawal in one bounded transaction (TD-18)', async () => {
    const a = await fixture(undefined, false), db = getDatabase();
    const ids = [a.screenId, ...Array.from({ length: 4681 }, () => randomUUID())].sort();
    for (let offset = 0; offset < ids.length; offset += 100) {
      await db.insert(schema.screens).values(ids.slice(offset, offset + 100).map(id => ({ id, name: 'Fleet fixture' }))).onConflictDoNothing();
    }
    await db.update(schema.publishTargets).set({ resolved_screen_ids: ids }).where(eq(schema.publishTargets.publish_id, a.publishId));
    const result = await createScheduleReservationService().takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id });
    expect(result.screenIds).toEqual(ids);
    const targets = await db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, result.operationId));
    expect(targets).toHaveLength(4682);
    expect(targets.every(target => target.command_id && target.required_revision > 0n)).toBe(true);
    const mismatches = await db.execute(sql`SELECT count(*)::int AS count FROM playback_transition_targets t
      JOIN playback_authority a ON a.screen_id=t.screen_id WHERE t.operation_id=${result.operationId}::uuid AND t.required_revision <> a.revision`);
    expect(mismatches.rows[0]).toMatchObject({ count: 0 });
    const count = await db.execute(sql`SELECT count(*)::int AS count FROM command_outbox o JOIN playback_transition_targets t ON t.command_id=o.command_id WHERE t.operation_id=${result.operationId}::uuid`);
    expect(count.rows[0]).toMatchObject({ count: 4682 });
  }, 30_000);

  it.each([0, 1, 8, 9, 10, 12, 20, 100, 101, 5000])('retains exact intent cardinality for %i targets without a ninth-screen threshold (TD-18)', async (size) => {
    const a = await fixture(undefined, false), db = getDatabase();
    const ids = size ? [a.screenId, ...Array.from({ length: size - 1 }, () => randomUUID())].sort() : [];
    for (let offset = 0; offset < ids.length; offset += 100) {
      await db.insert(schema.screens).values(ids.slice(offset, offset + 100).map(id => ({ id, name: 'Cardinality fixture' }))).onConflictDoNothing();
    }
    if (size) await db.update(schema.publishTargets).set({ resolved_screen_ids: ids }).where(eq(schema.publishTargets.publish_id, a.publishId));
    else await db.delete(schema.publishTargets).where(eq(schema.publishTargets.publish_id, a.publishId));
    const started = performance.now(), heapBefore = process.memoryUsage().heapUsed;
    const result = await createScheduleReservationService().takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id });
    const elapsedMs = performance.now() - started;
    expect(result.screenIds).toEqual(ids);
    const counts = (await db.execute(sql`SELECT count(*)::int AS targets,
      count(DISTINCT t.screen_id)::int AS screens, count(DISTINCT t.command_id)::int AS commands,
      count(o.id)::int AS outbox FROM playback_transition_targets t
      LEFT JOIN command_outbox o ON o.command_id=t.command_id
      WHERE t.operation_id=${result.operationId}::uuid AND t.generation=0`)).rows[0];
    expect(counts).toEqual({ targets: size, screens: size, commands: size, outbox: size });
    // Measurements characterize this disposable fixture, not site capacity or
    // commit-to-renderer latency. No arbitrary production limit is inferred.
    console.info(JSON.stringify({ evidence: 'TD-18-cardinality', targets: size, elapsed_ms: Math.round(elapsedMs),
      heap_delta_bytes: process.memoryUsage().heapUsed - heapBefore }));
  }, 30_000);

  it('repairs using current B without replaying withdrawn A and reuses a lost-response key', async () => {
    const a = await fixture(undefined, false), db = getDatabase();
    const original = await createScheduleReservationService().takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id, takedownReason: 'original audit' });
    const b = await fixture(a.screenId, false);
    const [publicationB] = await db.select().from(schema.publishes).where(eq(schema.publishes.id, b.publishId));
    const repair = () => db.transaction(tx => reconcilePlaybackTransition(tx, { publishId: a.publishId }, original.operationId, 'lost-response', testUser.id));
    expect(await repair()).toMatchObject({ delivery_generation: 1, repeated: false });
    expect(await repair()).toMatchObject({ delivery_generation: 1, repeated: true });
    const commands = await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, a.screenId));
    const command = commands.find(row => (row.payload as any)?.generation === 1)!;
    expect(command.desired_snapshot_id).toBe(publicationB.snapshot_id);
    const [operation] = await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id, original.operationId));
    expect(operation.reason).toBe('original audit');
    expect(operation.publish_ids).toEqual([a.publishId]);
    expect(commands.filter(row => (row.payload as any)?.generation === 1)).toHaveLength(1);
    await expect(db.transaction(tx => findPlaybackTransition(tx, { publishId: b.publishId }, original.operationId))).rejects.toMatchObject({ statusCode: 404 });
  });

  it('repairs missing initial target/outbox despite retained gen0 command without restoring withdrawn A (TD-04)', async () => {
    const a=await fixture(undefined,false),db=getDatabase(),service=createScheduleReservationService();
    const original=await service.takeDownPublish({publishId:a.publishId,takenDownBy:testUser.id,takedownReason:'immutable original'});
    const [audit]=await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id,original.operationId));
    const [retained]=await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id,a.screenId));
    await db.delete(schema.commandOutbox).where(eq(schema.commandOutbox.command_id,retained.id));
    await db.delete(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id,original.operationId));
    const b=await fixture(a.screenId,false),[current]=await db.select().from(schema.publishes).where(eq(schema.publishes.id,b.publishId));
    const retry=await service.takeDownPublish({publishId:a.publishId,takenDownBy:testUser.id,takedownReason:'must not replace'});
    expect(retry).toMatchObject({operationId:original.operationId,alreadyTakenDown:true});
    const repair=()=>db.transaction(tx=>reconcilePlaybackTransition(tx,{publishId:a.publishId},original.operationId,'recover-missing-intent',testUser.id));
    expect(await repair()).toMatchObject({delivery_generation:1,repeated:false});
    expect(await repair()).toMatchObject({delivery_generation:1,repeated:true});
    const commands=await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id,a.screenId));
    expect(commands.filter(row=>(row.payload as any)?.generation===1)).toHaveLength(1);
    expect(commands.find(row=>(row.payload as any)?.generation===1)?.desired_snapshot_id).toBe(current.snapshot_id);
    expect(commands.find(row=>row.id===retained.id)).toEqual(retained);
    const [desired]=await db.select().from(schema.deviceDesiredState).where(eq(schema.deviceDesiredState.screen_id,a.screenId));
    expect(desired.snapshot_id).toBe(current.snapshot_id);
    const [after]=await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id,original.operationId));
    expect({...after,latest_generation:audit.latest_generation}).toEqual(audit);
    const generated=commands.find(row=>(row.payload as any)?.generation===1)!;
    expect(await db.select().from(schema.commandOutbox).where(eq(schema.commandOutbox.command_id,generated.id))).toHaveLength(1);
    expect(commands).toHaveLength(2);
  });

  it('worker repairs a restored PENDING null-command gen0 target using current B without resetting retained work (TD-04)', async () => {
    const a=await fixture(undefined,false),db=getDatabase(),service=createScheduleReservationService();
    const original=await service.takeDownPublish({publishId:a.publishId,takenDownBy:testUser.id,takedownReason:'immutable worker original'});
    const [retained]=await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id,a.screenId));
    await db.delete(schema.commandOutbox).where(eq(schema.commandOutbox.command_id,retained.id));
    await db.delete(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id,original.operationId));
    const b=await fixture(a.screenId,false),[current]=await db.select().from(schema.publishes).where(eq(schema.publishes.id,b.publishId));
    const start=new Date(Date.now()-1000),end=new Date(Date.now()+3600_000);
    await db.update(schema.schedules).set({start_at:start,end_at:end}).where(eq(schema.schedules.id,current.schedule_id));
    await db.update(schema.scheduleSnapshots).set({payload:{schedule:{id:current.schedule_id,items:[{id:randomUUID(),screen_ids:[a.screenId],start_at:start.toISOString(),end_at:end.toISOString()}]}}}).where(eq(schema.scheduleSnapshots.id,current.snapshot_id));
    await service.takeDownPublish({publishId:a.publishId,takenDownBy:testUser.id});
    const [pending]=await db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id,original.operationId));
    expect(pending).toMatchObject({generation:0,status:'PENDING',command_id:null,attempts:0,renderer_applied_at:null});
    expect(await reconcilePlaybackAuthorityBatch(1,a.screenId)).toMatchObject({repaired:1});
    await service.takeDownPublish({publishId:a.publishId,takenDownBy:testUser.id});
    expect(await reconcilePlaybackAuthorityBatch(1,a.screenId)).toMatchObject({repaired:0});
    const [target]=await db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id,original.operationId));
    expect(target).toMatchObject({generation:0,status:'PENDING',attempts:1,renderer_applied_at:null});
    expect(target.command_id).not.toBe(retained.id);
    const commands=await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id,a.screenId));
    expect(commands).toHaveLength(2);expect(commands.find(row=>row.id===retained.id)).toEqual(retained);
    expect(commands.find(row=>row.id===target.command_id)).toMatchObject({desired_snapshot_id:current.snapshot_id,payload:expect.objectContaining({operation_id:original.operationId,generation:0})});
    expect(await db.select().from(schema.commandOutbox).where(eq(schema.commandOutbox.command_id,target.command_id!))).toHaveLength(1);
    const [operation]=await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id,original.operationId));
    expect(operation).toMatchObject({latest_generation:0,reason:'immutable worker original'});
  });

  it('caps distinct repair generations while preserving repeated keys and missing-screen history', async () => {
    const a = await fixture(undefined, false), db = getDatabase();
    const original = await createScheduleReservationService().takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id });
    await db.delete(schema.screens).where(eq(schema.screens.id, a.screenId));
    const repair = (key: string) => db.transaction(tx => reconcilePlaybackTransition(tx, { publishId: a.publishId }, original.operationId, key, testUser.id));
    for (let i = 1; i <= MAX_WITHDRAWAL_REPAIR_GENERATIONS; i++) expect(await repair(`repair-${i}`)).toMatchObject({ delivery_generation: i });
    expect(await repair('repair-1')).toMatchObject({ delivery_generation: 1, repeated: true });
    await expect(repair('exceeds-cap')).rejects.toMatchObject({ statusCode: 409 });
    const targets = await db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, original.operationId));
    expect(targets).toHaveLength(1 + MAX_WITHDRAWAL_REPAIR_GENERATIONS);
    expect(targets.every(row => row.status === 'MISSING')).toBe(true);
    expect(await db.select().from(schema.screens).where(eq(schema.screens.id, a.screenId))).toHaveLength(0);
  });

  it('fences a delayed PUBLISH job after Take Down and a superseding publication', async () => {
    const a = await fixture(undefined, false), db = getDatabase();
    const [old] = await db.select().from(schema.publishes).where(eq(schema.publishes.id, a.publishId));
    await createScheduleReservationService().takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id });
    const b = await fixture(a.screenId, false);
    const [current] = await db.select().from(schema.publishes).where(eq(schema.publishes.id, b.publishId));
    await createPlaybackRefreshCommands({ reason: 'PUBLISH', screenIds: [a.screenId], createdBy: testUser.id, publishId: a.publishId, snapshotId: old.snapshot_id });
    const [desired] = await db.select().from(schema.deviceDesiredState).where(eq(schema.deviceDesiredState.screen_id, a.screenId));
    expect(desired.snapshot_id).toBe(current.snapshot_id);
    expect(desired.snapshot_id).not.toBe(old.snapshot_id);
  });

  it('takes publication ACK advisory lock before its row lock against concurrent withdrawal (TD-16)', async () => {
    const a = await fixture(undefined, false), db = getDatabase();
    const [publication] = await db.select().from(schema.publishes).where(eq(schema.publishes.id, a.publishId));
    let ack: ReturnType<typeof acknowledgeAppliedPublish> | undefined;
    try {
      await db.transaction(async tx => {
        await tx.execute(sql`SET LOCAL lock_timeout='1500ms'`);
        await lockScreenTargetReferences(tx);
        const pid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
        ack = acknowledgeAppliedPublish({ screenId: a.screenId, publishId: a.publishId, snapshotId: publication.snapshot_id, receivedAt: new Date() });
        void ack.catch(() => undefined);
        // Observe the real second connection waiting on our advisory lock,
        // then attempt the publication row lock in the real withdrawal path.
        const until = Date.now() + 2000;
        let waiting = false;
        while (Date.now() < until) {
          const result = await getDatabasePool()!.query(`SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid)) AND wait_event='advisory'`, [pid]);
          if (result.rowCount) { waiting = true; break; }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(waiting).toBe(true);
        await createScheduleReservationService().takeDownPublish({ publishId: a.publishId, takenDownBy: testUser.id }, tx);
      });
      expect(await ack).toMatchObject({ status: 'REJECTED', reason: 'PUBLISH_NOT_ACTIVE' });
    } finally { if (ack) await ack.catch(() => undefined); }
  });

  it('releases a historical missing-screen reservation without recreating the device (TD-08)', async () => {
    const a = await fixture(), db = getDatabase();
    // Simulates imported/legacy corruption; API deletion still blocks active
    // ownership. Releasing that historical owner must remain possible.
    await db.delete(schema.screens).where(eq(schema.screens.id, a.screenId));
    const result = await createScheduleReservationService().takeDownPublishedRequest({ scheduleRequestId: a.requestId!, takenDownBy: testUser.id });
    const [target] = await db.select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, result.operationId));
    expect(target).toMatchObject({ screen_id: a.screenId, status: 'MISSING', command_id: null });
    const reservations = await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, a.requestId!));
    expect(reservations.every(row => row.state === 'RELEASED')).toBe(true);
    expect(await db.select().from(schema.screens).where(eq(schema.screens.id, a.screenId))).toHaveLength(0);
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, schema } from '@/db';
import { seedTestData, testUser } from '@/test/helpers';
import { createScheduleReservationService } from './reservation-service';
import { createScheduleReservationRepository } from '@/db/repositories/schedule-reservation';

describe('ordinary reservation lifecycle invariants', () => {
  beforeAll(async () => { await initializeDatabase(); await seedTestData(); });
  afterAll(closeDatabase);
  const service = createScheduleReservationService();
  async function fixture(group = false, itemCount = 1) {
    const db = getDatabase(), scheduleId = randomUUID(), requestId = randomUUID(), presentation = randomUUID(), groupId = randomUUID();
    const ids = Array.from({ length: group ? 9 : 2 }, () => randomUUID());
    const start = new Date(Date.now() + 3600000), end = new Date(Date.now() + 7200000);
    await db.insert(schema.screens).values(ids.map(id => ({ id, name: 'Lifecycle fixture' })));
    if (group) {
      await db.insert(schema.screenGroups).values({ id: groupId, name: 'Lifecycle group' });
      await db.insert(schema.screenGroupMembers).values(ids.map(screen_id => ({ screen_id, group_id: groupId })));
    }
    await db.insert(schema.presentations).values({ id: presentation, name: 'Lifecycle fixture', created_by: testUser.id });
    await db.insert(schema.schedules).values({ id: scheduleId, name: 'Lifecycle fixture', created_by: testUser.id, start_at: start, end_at: end });
    const itemIds = Array.from({ length: itemCount }, () => randomUUID());
    await db.insert(schema.scheduleItems).values(itemIds.map((id, index) => ({ id, schedule_id: scheduleId, presentation_id: presentation,
      start_at: new Date(start.getTime() + index * 3600000), end_at: new Date(end.getTime() + index * 3600000),
      screen_ids: group ? [] : [ids[0]], screen_group_ids: group ? [groupId] : [] })));
    await db.insert(schema.scheduleRequests).values({ id: requestId, schedule_id: scheduleId, requested_by: testUser.id, status: 'PENDING', schedule_payload: {} });
    await service.acquireHoldsForRequest({ scheduleRequestId: requestId, scheduleId, ownerUserId: testUser.id, allowPrivateRefs: true });
    return { db, ids, groupId, scheduleId, requestId, itemIds };
  }
  const approve = (requestId: string) => service.promoteRequestHold({ scheduleRequestId: requestId, reviewerId: testUser.id });

  it('rejects group expansion from9 to12 between hold and approval (TD-09)', async () => {
    const f = await fixture(true), extra = Array.from({ length: 3 }, () => randomUUID());
    await f.db.insert(schema.screens).values(extra.map(id => ({ id, name: 'Late member' })));
    await f.db.insert(schema.screenGroupMembers).values(extra.map(screen_id => ({ screen_id, group_id: f.groupId })));
    await expect(approve(f.requestId)).rejects.toMatchObject({ statusCode: 409 });
    const [request] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.requestId));
    expect(request.status).toBe('PENDING');
    expect(await f.db.select().from(schema.scheduleReservations).where(and(eq(schema.scheduleReservations.schedule_request_id, f.requestId), eq(schema.scheduleReservations.state, 'HELD')))).toHaveLength(9);
  });

  it('rejects same-count group replacement after approval before publication (TD-09/15)', async () => {
    const f = await fixture(true), replacement = randomUUID();
    await approve(f.requestId);
    await f.db.insert(schema.screens).values({ id: replacement, name: 'Replacement member' });
    await f.db.delete(schema.screenGroupMembers).where(and(eq(schema.screenGroupMembers.group_id, f.groupId), eq(schema.screenGroupMembers.screen_id, f.ids[0])));
    await f.db.insert(schema.screenGroupMembers).values({ group_id: f.groupId, screen_id: replacement });
    await expect(service.validateApprovedRequestForPublish(f.requestId)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('rejects explicit direct recipients that disagree with item windows (TD-11)', async () => {
    const f = await fixture();
    await expect(service.resolveScheduleWindows({ scheduleId: f.scheduleId, explicitScreenIds: [f.ids[1]] }))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  it('rejects stale approve and reject once publication committed (TD-12)', async () => {
    const f = await fixture();
    await approve(f.requestId);
    const snapshot = randomUUID(), publication = randomUUID();
    await f.db.insert(schema.scheduleSnapshots).values({ id: snapshot, schedule_id: f.scheduleId, payload: {} });
    await f.db.insert(schema.publishes).values({ id: publication, schedule_id: f.scheduleId, snapshot_id: snapshot, published_by: testUser.id });
    await service.finalizeRequestPublish({ scheduleRequestId: f.requestId, publishId: publication });
    const [before] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.requestId));
    await expect(approve(f.requestId)).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.releaseRequestReservations({ scheduleRequestId: f.requestId, nextStatus: 'REJECTED', releaseState: 'RELEASED',
      releaseReason: 'stale-reject', reviewedBy: testUser.id })).rejects.toMatchObject({ statusCode: 409 });
    const [after] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.requestId));
    expect(after).toEqual(before);
    expect(await f.db.select().from(schema.scheduleReservations).where(and(eq(schema.scheduleReservations.schedule_request_id, f.requestId), eq(schema.scheduleReservations.state, 'PUBLISHED')))).toHaveLength(1);
  });

  it('expires the whole approved request when one owned item elapsed (TD-14)', async () => {
    const f = await fixture(false, 2);
    await approve(f.requestId);
    await f.db.update(schema.scheduleReservations).set({ start_at: new Date(Date.now() - 7200000), end_at: new Date(Date.now() - 3600000) })
      .where(eq(schema.scheduleReservations.schedule_item_id, f.itemIds[0]));
    await service.expireStaleHolds();
    const [request] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.requestId));
    expect(request.status).toBe('EXPIRED');
    const active = await f.db.select().from(schema.scheduleReservations).where(and(eq(schema.scheduleReservations.schedule_request_id, f.requestId),
      inArray(schema.scheduleReservations.state, ['HELD', 'RESERVED'])));
    expect(active).toHaveLength(0);
  });

  it('rolls whole-request expiry back when releasing a future sibling fails', async () => {
    const f = await fixture(false, 2);
    await approve(f.requestId);
    await f.db.update(schema.scheduleReservations).set({ start_at: new Date(Date.now() - 7200000), end_at: new Date(Date.now() - 3600000) })
      .where(eq(schema.scheduleReservations.schedule_item_id, f.itemIds[0]));
    const before = await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, f.requestId)).orderBy(schema.scheduleReservations.id);
    await expect(f.db.transaction(async tx => {
      await tx.execute(sql`CREATE FUNCTION pg_temp.reject_sibling_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.release_reason='request-window-expired' THEN RAISE EXCEPTION 'injected sibling expiry failure'; END IF; RETURN NEW; END $$`);
      await tx.execute(sql`CREATE TRIGGER sibling_expiry_fault BEFORE UPDATE ON schedule_reservations FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_sibling_expiry()`);
      await service.expireStaleHolds(tx);
    })).rejects.toThrow('injected sibling expiry failure');
    const after = await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, f.requestId)).orderBy(schema.scheduleReservations.id);
    expect(after).toEqual(before);
    const [request] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.requestId));
    expect(request.status).toBe('APPROVED');
  });

  it('releases reserved ownership at the exact half-open end boundary', async () => {
    const f = await fixture();
    await approve(f.requestId);
    const boundary = new Date();
    await f.db.update(schema.scheduleReservations).set({ start_at: new Date(boundary.getTime() - 3600000), end_at: boundary })
      .where(eq(schema.scheduleReservations.schedule_request_id, f.requestId));
    await createScheduleReservationRepository().expireStaleHolds(boundary);
    const [request] = await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, f.requestId));
    expect(request.status).toBe('EXPIRED');
  });

  async function publishAndRegress() {
    const f = await fixture(); await approve(f.requestId);
    const snapshot = randomUUID(), publication = randomUUID();
    await f.db.insert(schema.scheduleSnapshots).values({id:snapshot,schedule_id:f.scheduleId,payload:{}});
    await f.db.insert(schema.publishes).values({id:publication,schedule_id:f.scheduleId,snapshot_id:snapshot,published_by:testUser.id});
    await service.finalizeRequestPublish({scheduleRequestId:f.requestId,publishId:publication});
    await f.db.update(schema.scheduleRequests).set({status:'APPROVED'}).where(eq(schema.scheduleRequests.id,f.requestId));
    return {...f,publication};
  }
  const reject = (id:string,nextStatus:'REJECTED'|'CANCELLED'='REJECTED') => service.releaseRequestReservations({scheduleRequestId:id,
    nextStatus,releaseState:'RELEASED',releaseReason:'review-test',reviewedBy:testUser.id});
  it('blocks stale review when PUBLISHED screen ownership survives a regressed request status', async () => {
    const f = await publishAndRegress();
    await f.db.update(schema.publishes).set({status:'TAKEN_DOWN'}).where(eq(schema.publishes.id,f.publication));
    const before = await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id,f.requestId));
    const requestBefore = (await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id,f.requestId)))[0];
    for (const action of [() => approve(f.requestId),() => reject(f.requestId),() => reject(f.requestId,'CANCELLED')]) {
      await expect(action()).rejects.toMatchObject({statusCode:409,code:'PUBLISHED_OWNERSHIP_REQUIRES_TAKE_DOWN'});
    }
    expect(await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id,f.requestId))).toEqual(before);
    expect((await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id,f.requestId)))[0]).toEqual(requestBefore);
  });
  it('blocks review on proven ACTIVE publication even when its reservation was released, and Take Down still works', async () => {
    const f = await publishAndRegress();
    await f.db.update(schema.scheduleReservations).set({state:'RELEASED'}).where(eq(schema.scheduleReservations.schedule_request_id,f.requestId));
    await expect(reject(f.requestId)).rejects.toMatchObject({statusCode:409,code:'PUBLISHED_OWNERSHIP_REQUIRES_TAKE_DOWN'});
    await expect(approve(f.requestId)).rejects.toMatchObject({statusCode:409,code:'PUBLISHED_OWNERSHIP_REQUIRES_TAKE_DOWN'});
    const result = await service.takeDownPublishedRequest({scheduleRequestId:f.requestId,takenDownBy:testUser.id});
    expect(result.authorityStatus).toBe('WITHDRAWN');
    expect((await f.db.select().from(schema.publishes).where(eq(schema.publishes.id,f.publication)))[0].status).toBe('TAKEN_DOWN');
  });
  it.each([false,true])('still rejects normal %s prepublication ownership with unrelated same-schedule ACTIVE publication', async reserved => {
    const f = await fixture(); if (reserved) await approve(f.requestId);
    const snapshot = randomUUID();
    await f.db.insert(schema.scheduleSnapshots).values({id:snapshot,schedule_id:f.scheduleId,payload:{}});
    await f.db.insert(schema.publishes).values({schedule_id:f.scheduleId,snapshot_id:snapshot,published_by:testUser.id});
    await reject(f.requestId);
    expect((await f.db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id,f.requestId)))[0].status).toBe('REJECTED');
    expect((await f.db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id,f.requestId))).every(row => row.state==='RELEASED')).toBe(true);
  });
  it('preserves valid published LIVE history under an imported APPROVED request until Take Down', async () => {
    const f = await fixture(); await approve(f.requestId);
    const live = randomUUID(), preparation = randomUUID(), presentation = randomUUID(), media = randomUUID(), object = randomUUID(), occurrence = randomUUID(), publication = randomUUID(), snapshot = randomUUID();
    await f.db.insert(schema.liveSessions).values({id:live,name:'legacy live owner',presenter_user_id:testUser.id,created_by:testUser.id});
    await f.db.insert(schema.presentations).values({id:presentation,name:'legacy fallback',created_by:testUser.id});
    await f.db.insert(schema.storageObjects).values({id:object,bucket:'fixture',object_key:object,sha256:'a'.repeat(64),size:64,content_type:'image/png'});
    await f.db.insert(schema.media).values({id:media,name:'fallback',type:'IMAGE',status:'READY',created_by:testUser.id,ready_object_id:object});
    await f.db.insert(schema.liveFallbackPreparations).values({id:preparation,presentation_id:presentation,created_by:testUser.id,source_fingerprint:'a'.repeat(64),source_graph:{purpose:'valid SQL legacy history'}});
    await f.db.execute(sql`INSERT INTO live_fallback_preparation_assets(preparation_id,asset_id,media_id,storage_object_id,sha256,size,content_type,render_type,source_type,representation)
      VALUES(${preparation},${media},${media},${object},${'a'.repeat(64)},64,'image/png','image','IMAGE','READY_OBJECT')`);
    await f.db.update(schema.liveFallbackPreparations).set({state:'READY',manifest:{assets:[{id:media}]}}).where(eq(schema.liveFallbackPreparations.id,preparation));
    await f.db.insert(schema.scheduleSnapshots).values({id:snapshot,schedule_id:f.scheduleId,payload:{}});
    await f.db.insert(schema.publishes).values({id:publication,schedule_id:f.scheduleId,snapshot_id:snapshot,published_by:testUser.id,status:'TAKEN_DOWN'});
    await f.db.transaction(async tx => {
      await tx.insert(schema.liveScheduleOccurrences).values({id:occurrence,schedule_id:f.scheduleId,schedule_item_id:f.itemIds[0],schedule_request_id:f.requestId,
        reservation_token:randomUUID(),schedule_revision:1,owner_user_id:testUser.id,live_session_id:live,presenter_user_id:testUser.id,policy_revision:1,
        preparation_id:preparation,approval_fingerprint:'a'.repeat(64),item_fingerprint:'a'.repeat(64),frozen_policy:{purpose:'valid SQL legacy history'},screen_ids:[f.ids[0]],
        capacity_slot:1,start_at:new Date(Date.now()+3600_000),end_at:new Date(Date.now()+7200_000),state:'PUBLISHED',publish_id:publication,published_at:new Date()});
      await tx.execute(sql`INSERT INTO live_occurrence_assets(occurrence_id,asset_id,media_id,storage_object_id,sha256,size,content_type,render_type,source_type,representation)
        SELECT ${occurrence},asset_id,media_id,storage_object_id,sha256,size,content_type,render_type,source_type,representation FROM live_fallback_preparation_assets WHERE preparation_id=${preparation}`);
    });
    const before = (await f.db.select().from(schema.liveScheduleOccurrences).where(eq(schema.liveScheduleOccurrences.id,occurrence)))[0];
    try {
      await expect(reject(f.requestId)).rejects.toMatchObject({statusCode:409,code:'PUBLISHED_OWNERSHIP_REQUIRES_TAKE_DOWN'});
      await expect(approve(f.requestId)).rejects.toMatchObject({statusCode:409,code:'PUBLISHED_OWNERSHIP_REQUIRES_TAKE_DOWN'});
      expect((await f.db.select().from(schema.liveScheduleOccurrences).where(eq(schema.liveScheduleOccurrences.id,occurrence)))[0]).toEqual(before);
      await service.takeDownPublishedRequest({scheduleRequestId:f.requestId,takenDownBy:testUser.id});
      expect((await f.db.select().from(schema.liveScheduleOccurrences).where(eq(schema.liveScheduleOccurrences.id,occurrence)))[0]).toMatchObject({state:'RELEASED',frozen_policy:before.frozen_policy,published_at:before.published_at});
    } finally {
      await f.db.update(schema.liveScheduleOccurrences).set({state:'RELEASED',release_reason:'owned-test-cleanup'})
        .where(and(eq(schema.liveScheduleOccurrences.id,occurrence),eq(schema.liveScheduleOccurrences.state,'PUBLISHED')));
    }
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestServer, closeTestServer, generateTestToken, testUser } from '@/test/helpers';
import { getDatabase, schema } from '@/db';
import { capturePlaybackControl } from './playback-control';
import { withdrawPlayback } from './playback-withdrawal';
import * as mediaAccess from '@/utils/media-access';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import * as s3 from '@/s3';

vi.mock('./ordinary-authority-epoch', () => ({ ordinaryAuthorityEnabled: () => true,
  assertOrdinaryAuthorityReady: async () => ({ deployment_id: 'review', generation: '1', epoch: '11111111-1111-4111-8111-111111111168' }) }));

describe.runIf(process.env.TAKE_DOWN_CONTROL_REVIEW_TEST === '1')('independent playback control/repair security review', () => {
  let server: Awaited<ReturnType<typeof createTestServer>>, token: string;
  beforeAll(async () => { server = await createTestServer(); token = await generateTestToken(testUser.id); });
  afterAll(async () => { await closeTestServer(server); });
  async function publication() {
    const db = getDatabase(), screen = randomUUID(), schedule = randomUUID(), snapshot = randomUUID(), publish = randomUUID();
    await db.insert(schema.screens).values({ id: screen, name: 'review fixture' });
    await db.insert(schema.schedules).values({ id: schedule, name: 'review schedule', start_at: new Date(),
      end_at: new Date(Date.now()+3600_000), created_by: testUser.id, owner_scope: 'ORGANIZATION' });
    await db.insert(schema.scheduleSnapshots).values({ id: snapshot, schedule_id: schedule, payload: { schedule: { id: schedule, items: [] } } });
    await db.insert(schema.publishes).values({ id: publish, schedule_id: schedule, snapshot_id: snapshot, published_by: testUser.id });
    await db.insert(schema.publishTargets).values({ publish_id: publish, screen_id: screen });
    return { screen, schedule, snapshot, publish };
  }
  const request = (method: 'GET'|'POST', url: string, access = token, payload?: unknown, headers = {}) => server.inject({ method, url,
    headers: { authorization: `Bearer ${access}`, ...headers }, payload });
  it('returns complete control for READY default even when optional media access fails and URLs were not requested', async () => {
    const { screen } = await publication(), media = randomUUID();
    await getDatabase().insert(schema.media).values({ id: media, name: 'ready default', type: 'IMAGE', status: 'READY', created_by: testUser.id });
    await getDatabase().insert(schema.settings).values({ key: 'default_media_id', value: media }).onConflictDoUpdate({ target: schema.settings.key, set: { value: media } });
    const access = vi.spyOn(mediaAccess, 'resolveMediaAccess').mockRejectedValue(new Error('optional signing unavailable'));
    try {
      const response = await request('GET', `/api/v1/device/${screen}/snapshot?include_urls=false`);
      expect(response.statusCode).toBe(200);
      expect(response.json().playback_control).toMatchObject({ complete: true, selection: { kind: 'default', media_id: media } });
      expect(access).not.toHaveBeenCalled();
    } finally { access.mockRestore(); await getDatabase().delete(schema.settings).where(eq(schema.settings.key,'default_media_id')); }
  });
  it('preserves default identity/revision with unavailable URL metadata when optional signing fails', async () => {
    const { screen } = await publication(), media = randomUUID();
    await getDatabase().insert(schema.media).values({ id:media,name:'unavailable default',type:'IMAGE',status:'READY',created_by:testUser.id });
    await getDatabase().insert(schema.settings).values({key:'default_media_id',value:media}).onConflictDoUpdate({target:schema.settings.key,set:{value:media}});
    const before = (await capturePlaybackControl(screen))!;
    const access = vi.spyOn(mediaAccess,'resolveMediaAccess').mockRejectedValue(new Error('secret-storage-credential-must-not-escape'));
    try {
      const response = await request('GET',`/api/v1/device/${screen}/snapshot?include_urls=true`);
      expect(response.statusCode).toBe(200);
      expect(response.json().playback_control).toMatchObject({complete:true,revision:before.control.revision,selection:before.control.selection});
      expect(response.json().default_media_version).toBe(before.fallback.version);
      expect(response.json().default_media).toMatchObject({media_id:media,media_url:null,playback_url:null});
      expect(response.json().default_media_resolution).toMatchObject({availability:'UNAVAILABLE'});
      expect(response.body).not.toContain('secret-storage-credential');
    } finally { access.mockRestore(); await getDatabase().delete(schema.settings).where(eq(schema.settings.key,'default_media_id')); }
  });
  it('rejects a guessed operation under another publication without withdrawing that parent', async () => {
    const a = await publication(), b = await publication();
    const operation = await getDatabase().transaction(tx => withdrawPlayback(tx,{ publishId: a.publish, takenDownBy: testUser.id }));
    const response = await request('POST',`/api/v1/publishes/${b.publish}/playback-transitions/${operation.operationId}/reconcile`,token,{}, {'idempotency-key':'wrong-parent'});
    expect(response.statusCode).toBe(404);
    expect((await getDatabase().select().from(schema.publishes).where(eq(schema.publishes.id,b.publish)))[0].status).toBe('ACTIVE');
    expect((await getDatabase().execute(sql`SELECT count(*) FROM playback_transitions WHERE publish_ids @> ARRAY[${b.publish}::uuid]`)).rows[0].count).toBe('0');
  });
  it('serves the stored READY representation checksum and bytes in snapshot/default asset paths', async () => {
    const a = await publication(), media = randomUUID(), object = randomUUID(), hash = 'ab'.repeat(32), db = getDatabase();
    await db.insert(schema.storageObjects).values({id:object,bucket:'media-ready',object_key:`${object}/ready.pdf`,content_type:'application/pdf',size:314,sha256:hash});
    await db.insert(schema.media).values({id:media,name:'converted.docx',type:'DOCUMENT',status:'READY',created_by:testUser.id,
      ready_object_id:object,source_size:9999,source_content_type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
    const frozen = {schedule:{id:a.schedule,items:[{id:randomUUID(),start_at:new Date(Date.now()-1000).toISOString(),end_at:new Date(Date.now()+3600_000).toISOString(),
      screen_ids:[a.screen],presentation:{items:[{media_id:media,media:{id:media,type:'DOCUMENT',status:'READY',ready_object_id:object,sha256:hash,size:314}}]}}]}};
    await db.update(schema.scheduleSnapshots).set({payload:frozen}).where(eq(schema.scheduleSnapshots.id,a.snapshot));
    await db.insert(schema.settings).values({key:'default_media_id',value:media}).onConflictDoUpdate({target:schema.settings.key,set:{value:media}});
    const head = vi.spyOn(s3,'headObject').mockResolvedValue({ContentType:'application/pdf',ContentLength:314} as any);
    const signing = vi.spyOn(s3,'getPresignedUrl').mockResolvedValue('https://fixture.test/ready.pdf');
    try {
      const response = await request('GET',`/api/v1/device/${a.screen}/snapshot?include_urls=true`);
      expect(response.statusCode).toBe(200);
      const body = response.json(), descriptor = {sha256:hash,size:314,ready_object_id:object,content_type:'application/pdf'};
      expect(body.media_assets[media]).toMatchObject(descriptor);
      expect(body.snapshot.schedule.items[0].presentation.items[0].media).toMatchObject(descriptor);
      expect(body.default_media).toMatchObject(descriptor);
      expect(body.default_media_version).not.toBe(hash); // Selection version is not the file checksum.
      const defaultResponse = await request('GET',`/api/v1/device/${a.screen}/default-media`);
      expect(defaultResponse.statusCode).toBe(200);
      expect(defaultResponse.json().media).toMatchObject(descriptor);
      expect(defaultResponse.json().default_media_version).toBe(body.default_media_version);
    } finally { head.mockRestore(); signing.mockRestore(); await db.delete(schema.settings).where(eq(schema.settings.key,'default_media_id')); }
  });
  it('allows parent read while withholding repair and ungranted screen identity, then honors role revocation', async () => {
    const a = await publication(), role = randomUUID(), user = randomUUID();
    const operation = await getDatabase().transaction(tx => withdrawPlayback(tx,{ publishId: a.publish, takenDownBy: testUser.id }));
    await getDatabase().insert(schema.roles).values({ id: role, name: `review-reader-${role}`, permissions: { grants: [{action:'read',subject:'Schedule'}] } });
    await getDatabase().insert(schema.users).values({ id:user, email:`${user}@fixture.test`,password_hash:'fixture-not-login',role_id:role });
    const issued = await generateAccessToken(user,'reader@fixture.test',role,`review-reader-${role}`);
    await createSessionRepository().create({user_id:user,access_jti:issued.jti,expires_at:issued.expiresAt});
    const path = `/api/v1/publishes/${a.publish}/playback-transitions/${operation.operationId}`;
    const read = await request('GET',path,issued.token);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ allowed_actions:{reconcile:null}, targets:[{screen_id:null,status:'RESTRICTED_OR_UNKNOWN'}] });
    expect(JSON.stringify(read.json())).not.toContain(a.screen);
    expect((await request('POST',`${path}/reconcile`,issued.token,{}, {'idempotency-key':'reader-cannot-repair'})).statusCode).toBe(403);
    await getDatabase().update(schema.roles).set({permissions:{grants:[]}}).where(eq(schema.roles.id,role));
    expect((await request('GET',path,issued.token)).statusCode).toBe(403);
  });
  it('rejects browser submission of a genuine control token without retaining renderer evidence', async () => {
    const a = await publication(), runtime = randomUUID();
    const operation = await getDatabase().transaction(tx => withdrawPlayback(tx,{publishId:a.publish,takenDownBy:testUser.id}));
    const control = (await capturePlaybackControl(a.screen))!.control;
    const response = await request('POST','/api/v1/device/heartbeat',token,{ device_id:a.screen,status:'ONLINE',uptime:1,cpu_usage:0,memory_usage:0,
      runtime_session_id:runtime,playback_receipt:{control,phase:'RENDERER_APPLIED',runtime_session_id:runtime,content_epoch:randomUUID(),selection:{kind:'empty'}} });
    expect(response.statusCode).toBe(401);
    expect((await getDatabase().select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id,operation.operationId)))[0].status).toBe('PENDING');
  });
  it('permits historical reservation release while refusing missing-screen active admission/reactivation', async () => {
    const a = await publication(), db = getDatabase(), reservation = randomUUID(), item = randomUUID(), presentation = randomUUID();
    await db.insert(schema.presentations).values({id:presentation,name:'reservation guard fixture',created_by:testUser.id});
    await db.insert(schema.scheduleItems).values({id:item,schedule_id:a.schedule,presentation_id:presentation,start_at:new Date(),end_at:new Date(Date.now()+3600_000),screen_ids:[a.screen]});
    await db.insert(schema.scheduleReservations).values({id:reservation,screen_id:a.screen,schedule_id:a.schedule,schedule_item_id:item,
      owner_user_id:testUser.id,state:'PUBLISHED',publish_id:a.publish,start_at:new Date(),end_at:new Date(Date.now()+3600_000),reservation_token:randomUUID()});
    await db.delete(schema.screens).where(eq(schema.screens.id,a.screen));
    await db.update(schema.scheduleReservations).set({state:'RELEASED',release_reason:'historical-review',released_at:new Date()}).where(eq(schema.scheduleReservations.id,reservation));
    for (const state of ['HELD','RESERVED','PUBLISHED'] as const) {
      await expect(db.update(schema.scheduleReservations).set({state}).where(eq(schema.scheduleReservations.id,reservation))).rejects.toMatchObject({code:'23503'});
    }
    await expect(db.insert(schema.scheduleReservations).values({screen_id:a.screen,schedule_id:a.schedule,schedule_item_id:item,
      owner_user_id:testUser.id,state:'HELD',start_at:new Date(),end_at:new Date(Date.now()+3600_000),reservation_token:randomUUID()})).rejects.toMatchObject({code:'23503'});
    expect((await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.id,reservation)))[0])
      .toMatchObject({state:'RELEASED',screen_id:a.screen,publish_id:a.publish,release_reason:'historical-review'});
    expect(await db.select().from(schema.screens).where(eq(schema.screens.id,a.screen))).toHaveLength(0);
  });
});

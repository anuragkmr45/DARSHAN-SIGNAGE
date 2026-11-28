import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { createTestServer, closeTestServer, generateTestToken, testUser } from '@/test/helpers';
import { getDatabase, schema } from '@/db';
import { capturePlaybackControl } from '@/services/playback-control';
import * as s3 from '@/s3';
import { acceptPlaybackReceipt, signPlaybackControl } from '@/services/playback-control-receipts';

const authority = vi.hoisted(() => ({ available: true, epoch: '1594e12c-bb98-471a-924f-510386b639a0' }));
// Real witness file/DB-generation policy is tested separately against PostgreSQL.
// This suite fixes that identity to exercise actual HTTP/selection transactions.
vi.mock('@/services/ordinary-authority-epoch', () => ({
  ordinaryAuthorityEnabled: () => true,
  assertOrdinaryAuthorityReady: async () => {
    if (!authority.available) throw Object.assign(new Error('authority unavailable'), { statusCode: 503, code: 'PLAYBACK_AUTHORITY_UNAVAILABLE' });
    return { deployment_id: 'control-test', generation: '9007199254740993', epoch: authority.epoch };
  },
}));

describe('ordinary playback control HTTP contract', () => {
  let server: Awaited<ReturnType<typeof createTestServer>>, token: string;
  const deviceId = randomUUID();
  const url = `/api/v1/device/${deviceId}/snapshot?include_urls=false`;
  beforeAll(async () => {
    server = await createTestServer();
    token = await generateTestToken(testUser.id, 'SUPER_ADMIN');
    await getDatabase().delete(schema.settings).where(inArray(schema.settings.key, ['default_media_id', 'default_media_variants', 'default_media_targets']));
    await getDatabase().insert(schema.screens).values({ id: deviceId, name: 'Control fixture' });
  });
  afterAll(async () => { authority.available = true; await closeTestServer(server); });
  const get = (path = url, headers = {}) => server.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${token}`, ...headers } });

  it('issues complete bounded authority independent of optional media access', async () => {
    const signing = vi.spyOn(s3, 'getPresignedUrl').mockRejectedValue(new Error('MinIO unavailable'));
    try {
      const response = await get();
      expect(response.statusCode).toBe(200);
      const control = response.json().playback_control;
      expect(control).toMatchObject({ version: 1, complete: true, device_id: deviceId, generation: '9007199254740993', selection: { kind: 'empty' } });
      expect(control.revision).toMatch(/^[0-9]+$/);
      expect(Date.parse(control.valid_until) - Date.parse(control.issued_at)).toBe(120000);
      expect(Buffer.byteLength(JSON.stringify(control))).toBeLessThanOrEqual(4096);
      expect(signing).not.toHaveBeenCalled();
    } finally { signing.mockRestore(); }
  });

  it('pairs a fresh 304 control with the exact unchanged representation', async () => {
    const first = await get(), body = first.json();
    const second = await get(url, { 'if-none-match': first.headers.etag });
    expect(second.statusCode).toBe(304);
    const control = JSON.parse(Buffer.from(String(second.headers['x-darshan-playback-control']), 'base64url').toString());
    expect(control.revision).toBe(body.playback_control.revision);
    expect(control.selection).toEqual(body.playback_control.selection);
    expect(second.headers.etag).toBe(first.headers.etag);
    await getDatabase().update(schema.screens).set({ orientation: 'PORTRAIT' }).where(eq(schema.screens.id, deviceId));
    const changed = await get(url, { 'if-none-match': first.headers.etag });
    expect(changed.statusCode).toBe(200);
    expect(BigInt(changed.json().playback_control.revision)).toBeGreaterThan(BigInt(control.revision));
    expect(changed.headers.etag).not.toBe(first.headers.etag);
  });

  it('rejects partial reported identity and never authorizes a withdrawn/unknown pair', async () => {
    expect((await get(`${url}&reported_publish_id=${randomUUID()}`)).statusCode).toBe(422);
    const pair = { publish_id: randomUUID(), snapshot_id: randomUUID() };
    const frame = await capturePlaybackControl(deviceId, pair);
    expect(frame!.control.reported_publication).toEqual({ ...pair, authorized: false });
  });

  it('fails closed instead of emitting a legacy response when the configured witness fails', async () => {
    authority.available = false;
    try { expect((await get()).statusCode).toBe(503); }
    finally { authority.available = true; }
  });

  it('keeps control acceptance separate from observed renderer disposal and media readiness', async () => {
    const frame = (await capturePlaybackControl(deviceId))!, operationId = randomUUID(), runtime = randomUUID();
    await getDatabase().insert(schema.playbackTransitions).values({ id: operationId, operation_key: `receipt:${operationId}`,
      publish_ids: [randomUUID()], actor_id: testUser.id, committed_at: new Date() });
    await getDatabase().insert(schema.playbackTransitionTargets).values({ operation_id: operationId, screen_id: deviceId,
      generation: 0, required_revision: BigInt(frame.control.revision), provenance: ['receipt-fixture'] });
    const contentEpoch = randomUUID();
    const receipt = { control: frame.control, phase: 'CONTROL_ACCEPTED' as const, runtime_session_id: runtime, content_epoch: contentEpoch, selection: frame.control.selection };
    expect(await acceptPlaybackReceipt(deviceId, runtime, receipt)).toMatchObject({ accepted: true, updated_targets: 1 });
    const target = async () => (await getDatabase().select().from(schema.playbackTransitionTargets).where(eq(schema.playbackTransitionTargets.operation_id, operationId)))[0];
    expect(await target()).toMatchObject({ status: 'CONTROL_ACCEPTED', renderer_applied_at: null, replacement_ready_at: null });
    expect(await acceptPlaybackReceipt(deviceId, randomUUID(), { ...receipt, phase: 'RENDERER_APPLIED' })).toMatchObject({ accepted: false });
    expect(await acceptPlaybackReceipt(randomUUID(), runtime, receipt)).toMatchObject({ accepted: false });
    const forged = { ...frame.control, revision: String(BigInt(frame.control.revision) + 100n) };
    expect(await acceptPlaybackReceipt(deviceId, runtime, { ...receipt, control: forged })).toMatchObject({ accepted: false });
    forged.receipt_token = signPlaybackControl(forged);
    expect(await acceptPlaybackReceipt(deviceId, runtime, { ...receipt, control: forged })).toMatchObject({ accepted: false });
    expect(await acceptPlaybackReceipt(deviceId, runtime, { ...receipt, phase: 'RENDERER_APPLIED', selection: { kind: 'empty' } })).toMatchObject({ accepted: true, updated_targets: 1 });
    expect(await target()).toMatchObject({ status: 'RENDERER_APPLIED', renderer_applied_at: expect.any(Date), replacement_ready_at: null });
    expect(await acceptPlaybackReceipt(deviceId, runtime, { ...receipt, phase: 'REPLACEMENT_READY' })).toMatchObject({ accepted: true, updated_targets: 1 });
    expect(await target()).toMatchObject({ replacement_ready_at: expect.any(Date) });
    const evidence = await getDatabase().select().from(schema.playbackTransitionReceipts).where(eq(schema.playbackTransitionReceipts.operation_id, operationId));
    expect(evidence).toHaveLength(3);
    expect(evidence.every(row => row.authority_generation === 9007199254740993n && row.runtime_session_id === runtime && row.content_epoch === contentEpoch)).toBe(true);
  });

  it('never treats generic browser credentials as a player receipt', async () => {
    const response = await server.inject({ method: 'POST', url: '/api/v1/device/heartbeat', headers: { authorization: `Bearer ${token}` },
      payload: { device_id: deviceId, status: 'ONLINE', uptime: 1, cpu_usage: 0, memory_usage: 0 } });
    expect(response.statusCode).toBe(401);
  });

  it('does not make an ordinary end/start boundary revoke the selected emergency', async () => {
    const db = getDatabase(), schedule = randomUUID(), snapshot = randomUUID(), publication = randomUUID(), emergency = randomUUID();
    const now = Date.now(), expiry = new Date(now + 60000);
    await db.insert(schema.schedules).values({ id: schedule, name: 'Emergency masks ordinary boundary', created_by: testUser.id,
      start_at: new Date(now - 60000), end_at: new Date(now + 30000) });
    await db.insert(schema.scheduleSnapshots).values({ id: snapshot, schedule_id: schedule, payload: { schedule: { id: schedule, items: [
      { id: randomUUID(), start_at: new Date(now - 60000).toISOString(), end_at: new Date(now + 15000).toISOString(), screen_ids: [deviceId], screen_group_ids: [] },
      { id: randomUUID(), start_at: new Date(now + 20000).toISOString(), end_at: new Date(now + 30000).toISOString(), screen_ids: [deviceId], screen_group_ids: [] },
    ] } } });
    await db.insert(schema.publishes).values({ id: publication, schedule_id: schedule, snapshot_id: snapshot, published_by: testUser.id });
    await db.insert(schema.publishTargets).values({ publish_id: publication, screen_id: deviceId });
    await db.insert(schema.emergencies).values({ id: emergency, message: 'Still active beyond ordinary boundary', screen_ids: [deviceId],
      triggered_by: testUser.id, expires_at: expiry });
    const frame = (await capturePlaybackControl(deviceId))!;
    expect(frame.control.selection).toMatchObject({ kind: 'emergency', emergency_id: emergency });
    expect(frame.control.next_transition_at).toBe(expiry.toISOString());
    expect(frame.control.next_selection).toBeNull();
    await db.update(schema.emergencies).set({ expires_at: null }).where(eq(schema.emergencies.id, emergency));
    const indefinite = (await capturePlaybackControl(deviceId))!;
    expect(indefinite.control.next_transition_at).toBeNull();
  });
});

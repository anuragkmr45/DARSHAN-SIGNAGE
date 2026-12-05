import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import { randomUUID } from 'crypto';
import { eq, and } from 'drizzle-orm';
import { NotificationRepository } from '@/db/repositories/notification';
import * as notificationEvents from '@/realtime/notifications-namespace';
import { closeTestServer, createTestServer, testUser } from '@/test/helpers';
import { getDatabase, schema } from '@/db';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import { hashPassword } from '@/auth/password';
import { HTTP_STATUS } from '@/http-status-codes';
import * as screenNotifications from '@/realtime/screens-namespace';

async function issueSuperAdminToken(userId: string, email: string) {
  const db = getDatabase();
  const [superAdminRole] = await db.select().from(schema.roles).where(eq(schema.roles.name, 'SUPER_ADMIN')).limit(1);
  if (!superAdminRole) {
    throw new Error('SUPER_ADMIN role is required for reservation tests');
  }

  const token = await generateAccessToken(userId, email, superAdminRole.id, superAdminRole.name);
  await createSessionRepository().create({
    user_id: userId,
    access_jti: token.jti,
    expires_at: token.expiresAt,
  });
  return { token: token.token, roleId: superAdminRole.id };
}

async function ensureUser(id: string, email: string, roleId: string) {
  const db = getDatabase();
  await db
    .insert(schema.users)
    .values({
      id,
      email,
      password_hash: await hashPassword('TestPassword123!'),
      first_name: email.split('@')[0],
      last_name: 'Admin',
      role_id: roleId,
      is_active: true,
    })
    .onConflictDoNothing();
}

async function seedReadySchedule(params: {
  screenId: string;
  createdBy: string;
  name: string;
  startAt: Date;
  endAt: Date;
}) {
  const db = getDatabase();
  const mediaId = randomUUID();
  const presentationId = randomUUID();
  const scheduleId = randomUUID();
  const scheduleItemId = randomUUID();

  await db.insert(schema.media).values({
    id: mediaId,
    name: `${params.name} Media`,
    type: 'IMAGE',
    status: 'READY',
    created_by: params.createdBy,
  });

  await db.insert(schema.presentations).values({
    id: presentationId,
    name: `${params.name} Presentation`,
    created_by: params.createdBy,
  });

  await db.insert(schema.presentationItems).values({
    id: randomUUID(),
    presentation_id: presentationId,
    media_id: mediaId,
    order: 0,
    duration_seconds: 15,
  });

  await db.insert(schema.schedules).values({
    id: scheduleId,
    name: params.name,
    start_at: params.startAt,
    end_at: params.endAt,
    is_active: true,
    created_by: params.createdBy,
  });

  await db.insert(schema.scheduleItems).values({
    id: scheduleItemId,
    schedule_id: scheduleId,
    presentation_id: presentationId,
    start_at: params.startAt,
    end_at: params.endAt,
    priority: 0,
    screen_ids: [params.screenId],
    screen_group_ids: [],
  });

  return { scheduleId };
}

describe('Hybrid schedule reservations', () => {
  let server: FastifyInstance;
  let tokenOne: string;
  let tokenTwo: string;
  let secondUserId: string;

  beforeAll(async () => {
    server = await createTestServer();
    const firstAuth = await issueSuperAdminToken(testUser.id, testUser.email);
    tokenOne = firstAuth.token;

    secondUserId = randomUUID();
    const secondEmail = `second-admin-${secondUserId}@example.com`;
    await ensureUser(secondUserId, secondEmail, firstAuth.roleId);
    tokenTwo = (await issueSuperAdminToken(secondUserId, secondEmail)).token;
  });

  afterAll(async () => {
    await closeTestServer(server);
  });

  it('persists scoped approval notifications with the request, keeps counters and suppresses replay duplicates', async () => {
    const db = getDatabase();
    const screenId = randomUUID();
    await db.insert(schema.screens).values({ id: screenId, name: 'Notification fixture', status: 'OFFLINE' });
    const seed = async (hours: number) => seedReadySchedule({ screenId, createdBy: testUser.id,
      name: `Notification schedule ${hours}`, startAt: new Date(Date.now() + hours * 3600000),
      endAt: new Date(Date.now() + (hours + 1) * 3600000) });
    const notices = async (id: string) => (await db.select().from(schema.notifications))
      .filter(row => (row.data as any)?.schedule_request_id === id);
    const submit = (scheduleId: string) => server.inject({ method: 'POST', url: '/api/v1/schedule-requests',
      headers: { authorization: `Bearer ${tokenOne}` }, payload: { schedule_id: scheduleId } });
    const first = await seed(72);
    const created = await submit(first.scheduleId);
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    expect(await notices(id)).toEqual(expect.arrayContaining([expect.objectContaining({
      user_id: secondUserId, type: 'SCHEDULE_REQUEST_SUBMITTED', is_read: false,
    })]));
    expect((await notices(id)).some(row => row.user_id === testUser.id)).toBe(false);
    const wakeFailure = vi.spyOn(notificationEvents, 'emitNotificationCountEvent').mockImplementation(() => { throw Error('fixture dropped socket'); });
    const approve = () => server.inject({ method: 'POST', url: `/api/v1/schedule-requests/${id}/approve`,
      headers: { authorization: `Bearer ${tokenTwo}` }, payload: { comment: 'reviewed' } });
    expect((await approve()).statusCode).toBe(200);
    wakeFailure.mockRestore();
    expect((await approve()).statusCode).toBe(200);
    const approved = (await notices(id)).filter(row => row.type === 'SCHEDULE_REQUEST_APPROVED');
    expect(approved).toHaveLength(1);
    expect(approved[0].user_id).toBe(testUser.id);
    const counter = await db.select().from(schema.userNotificationCounters).where(eq(schema.userNotificationCounters.user_id, testUser.id));
    const unread = await db.select().from(schema.notifications).where(and(eq(schema.notifications.user_id, testUser.id), eq(schema.notifications.is_read, false)));
    expect(counter[0].unread_total).toBe(unread.length);
    const second = await seed(75);
    const rejection = await submit(second.scheduleId);
    expect(rejection.statusCode, rejection.body).toBe(201);
    const reject = () => server.inject({ method: 'POST', url: `/api/v1/schedule-requests/${rejection.json().id}/reject`,
      headers: { authorization: `Bearer ${tokenTwo}` }, payload: { comment: 'needs changes' } });
    expect((await reject()).statusCode).toBe(200);
    expect((await reject()).statusCode).toBe(200);
    expect((await notices(rejection.json().id)).filter(row => row.type === 'SCHEDULE_REQUEST_REJECTED')).toHaveLength(1);
    const third = await seed(78);
    const failWrite = vi.spyOn(NotificationRepository.prototype, 'createForLockedRecipient').mockRejectedValueOnce(Error('fixture persistence failure'));
    try {
      expect((await submit(third.scheduleId)).statusCode).toBe(500);
      expect(await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.schedule_id, third.scheduleId))).toHaveLength(0);
      expect(await db.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_id, third.scheduleId))).toHaveLength(0);
    } finally { failWrite.mockRestore(); }
  }, 20_000);

  it('acquires a hold on submit and blocks overlapping request submission for another user', async () => {
    const db = getDatabase();
    const screenId = randomUUID();
    const now = new Date();
    const startAt = new Date(now.getTime() + 20 * 60 * 1000);
    const endAt = new Date(now.getTime() + 80 * 60 * 1000);

    await db.insert(schema.screens).values({
      id: screenId,
      name: 'Reservation Screen',
      status: 'OFFLINE',
    });

    const scheduleOne = await seedReadySchedule({
      screenId,
      createdBy: testUser.id,
      name: 'Reservation Schedule One',
      startAt,
      endAt,
    });

    const scheduleTwo = await seedReadySchedule({
      screenId,
      createdBy: secondUserId,
      name: 'Reservation Schedule Two',
      startAt: new Date(startAt.getTime() + 5 * 60 * 1000),
      endAt: new Date(endAt.getTime() - 5 * 60 * 1000),
    });

    const firstResponse = await server.inject({
      method: 'POST',
      url: '/api/v1/schedule-requests',
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: {
        schedule_id: scheduleOne.scheduleId,
        notes: 'first hold',
      },
    });

    expect(firstResponse.statusCode).toBe(HTTP_STATUS.CREATED);
    const firstBody = JSON.parse(firstResponse.body);
    expect(firstBody.reservation_summary?.state).toBe('HELD');
    expect(firstBody.reservation_summary?.version).toBe(1);

    const secondResponse = await server.inject({
      method: 'POST',
      url: '/api/v1/schedule-requests',
      headers: { authorization: `Bearer ${tokenTwo}` },
      payload: {
        schedule_id: scheduleTwo.scheduleId,
        notes: 'second hold',
      },
    });

    expect(secondResponse.statusCode).toBe(HTTP_STATUS.CONFLICT);
    const secondBody = JSON.parse(secondResponse.body);
    expect(secondBody.error.details?.conflict_type).toBe('SCREEN_TIME_WINDOW_CONFLICT');
    expect(secondBody.error.details?.reservation_conflicts?.[0]?.screen_id).toBe(screenId);
  });

  it('promotes a hold to reserved, publishes it, and rejects conflicting direct publish', async () => {
    const db = getDatabase();
    const screenId = randomUUID();
    const now = new Date();
    const startAt = new Date(now.getTime() + 100 * 60 * 1000);
    const endAt = new Date(now.getTime() + 160 * 60 * 1000);

    await db.insert(schema.screens).values({
      id: screenId,
      name: 'Reserved Publish Screen',
      status: 'OFFLINE',
    });

    const requestSchedule = await seedReadySchedule({
      screenId,
      createdBy: testUser.id,
      name: 'Reserved Publish Schedule',
      startAt,
      endAt,
    });

    const conflictingSchedule = await seedReadySchedule({
      screenId,
      createdBy: secondUserId,
      name: 'Direct Publish Conflict Schedule',
      startAt,
      endAt,
    });

    const created = await server.inject({
      method: 'POST',
      url: '/api/v1/schedule-requests',
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: {
        schedule_id: requestSchedule.scheduleId,
        notes: 'approve then publish',
      },
    });

    const createdBody = JSON.parse(created.body);
    const requestId = createdBody.id as string;

    const approved = await server.inject({
      method: 'POST',
      url: `/api/v1/schedule-requests/${requestId}/approve`,
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: { comment: 'approved' },
    });

    expect(approved.statusCode).toBe(HTTP_STATUS.OK);
    const approvedBody = JSON.parse(approved.body);
    expect(approvedBody.reservation_summary?.state).toBe('RESERVED');

    const published = await server.inject({
      method: 'POST',
      url: `/api/v1/schedule-requests/${requestId}/publish`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    expect(published.statusCode).toBe(HTTP_STATUS.OK);
    const publishedBody = JSON.parse(published.body);
    expect(publishedBody.publish_id).toBeTruthy();

    const refreshCommands = await db
      .select()
      .from(schema.deviceCommands)
      .where(eq(schema.deviceCommands.screen_id, screenId));
    expect(refreshCommands.some((command) => command.type === 'REFRESH' && command.status === 'PENDING')).toBe(true);
    const refreshPayload = refreshCommands.find((command) => command.type === 'REFRESH')?.payload as
      | { reason?: string; publish_id?: string | null; snapshot_id?: string | null }
      | undefined;
    expect(refreshPayload?.reason).toBe('PUBLISH');
    expect(refreshPayload?.publish_id).toBe(publishedBody.publish_id);
    expect(refreshPayload?.snapshot_id).toBe(publishedBody.snapshot_id);

    const requestDetail = await server.inject({
      method: 'GET',
      url: `/api/v1/schedule-requests/${requestId}`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    const requestDetailBody = JSON.parse(requestDetail.body);
    expect(requestDetailBody.status).toBe('PUBLISHED');
    expect(requestDetailBody.reservation_summary?.state).toBe('PUBLISHED');

    const conflictingPublish = await server.inject({
      method: 'POST',
      url: `/api/v1/schedules/${conflictingSchedule.scheduleId}/publish`,
      headers: { authorization: `Bearer ${tokenTwo}` },
      payload: {
        screen_ids: [screenId],
      },
    });

    expect(conflictingPublish.statusCode).toBe(HTTP_STATUS.CONFLICT);
    const conflictingBody = JSON.parse(conflictingPublish.body);
    expect(conflictingBody.error.details?.conflict_type).toBe('SCREEN_TIME_WINDOW_CONFLICT');
  });

  it('allows an admin to take down a published request and clears active ownership for the screen', async () => {
    const db = getDatabase();
    const screenId = randomUUID();
    const fallbackMediaId = randomUUID();
    const now = new Date();
    const startAt = new Date(now.getTime() + 180 * 60 * 1000);
    const endAt = new Date(now.getTime() + 240 * 60 * 1000);

    await db.insert(schema.media).values({
      id: fallbackMediaId,
      name: 'Take Down Default Media',
      type: 'IMAGE',
      status: 'READY',
      created_by: testUser.id,
      width: 1920,
      height: 1080,
    });

    await db.insert(schema.screens).values({
      id: screenId,
      name: 'Take Down Screen',
      status: 'OFFLINE',
      aspect_ratio: '16:9',
    });

    await db.delete(schema.settings).where(eq(schema.settings.key, 'default_media_targets'));
    await db.delete(schema.settings).where(eq(schema.settings.key, 'default_media_variants'));
    await db.delete(schema.settings).where(eq(schema.settings.key, 'default_media_id'));

    await db
      .insert(schema.settings)
      .values({
        key: 'default_media_id',
        value: fallbackMediaId,
      })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: {
          value: fallbackMediaId,
          updated_at: new Date(),
        },
      });

    await db
      .insert(schema.settings)
      .values({
        key: 'default_media_variants',
        value: { '16:9': fallbackMediaId },
      })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: {
          value: { '16:9': fallbackMediaId },
          updated_at: new Date(),
        },
      });

    const publishedSchedule = await seedReadySchedule({
      screenId,
      createdBy: testUser.id,
      name: 'Take Down Schedule',
      startAt,
      endAt,
    });

    const created = await server.inject({
      method: 'POST',
      url: '/api/v1/schedule-requests',
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: {
        schedule_id: publishedSchedule.scheduleId,
        notes: 'publish then take down',
      },
    });

    const createdBody = JSON.parse(created.body);
    const requestId = createdBody.id as string;

    await server.inject({
      method: 'POST',
      url: `/api/v1/schedule-requests/${requestId}/approve`,
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: { comment: 'approved for takedown test' },
    });

    const published = await server.inject({
      method: 'POST',
      url: `/api/v1/schedule-requests/${requestId}/publish`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    expect(published.statusCode).toBe(HTTP_STATUS.OK);

    const notificationFailure = vi.spyOn(screenNotifications, 'emitScreensRefreshRequired').mockImplementationOnce(() => { throw new Error('injected postcommit socket failure'); });
    const takenDown = await server.inject({
      method: 'POST',
      url: `/api/v1/schedule-requests/${requestId}/take-down`,
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: { reason: 'Removed by admin' },
    });

    expect(takenDown.statusCode).toBe(HTTP_STATUS.OK);
    expect(notificationFailure).toHaveBeenCalled();
    notificationFailure.mockRestore();
    const takenDownBody = JSON.parse(takenDown.body);
    expect(takenDownBody.operation_id).toEqual(expect.any(String));
    expect(takenDownBody.authority_status).toBe('WITHDRAWN');
    expect(takenDownBody.message).toBe('Withdrawal saved. Check per-screen delivery status for player confirmation.');
    const operationPath = `/api/v1/schedule-requests/${requestId}/playback-transitions/${takenDownBody.operation_id}`;
    const operationRead = await server.inject({ method: 'GET', url: operationPath, headers: { authorization: `Bearer ${tokenOne}` } });
    expect(operationRead.statusCode, operationRead.body).toBe(HTTP_STATUS.OK);
    expect(operationRead.json()).toMatchObject({ operation_id: takenDownBody.operation_id, authority_status: 'WITHDRAWN', target_counts: { total: 1, confirmed: 0 } });
    for (let attempt = 0; attempt < 2; attempt++) {
      const repair = await server.inject({ method: 'POST', url: `${operationPath}/reconcile`,
        headers: { authorization: `Bearer ${tokenOne}`, 'idempotency-key': 'lost-repair-response' } });
      expect(repair.statusCode, repair.body).toBe(HTTP_STATUS.OK);
      expect(repair.json()).toMatchObject({ operation_id: takenDownBody.operation_id, delivery_generation: 1 });
    }
    expect(takenDownBody.status).toBe('TAKEN_DOWN');
    expect(takenDownBody.takedown_reason).toBe('Removed by admin');
    expect(takenDownBody.resolved_screen_ids).toContain(screenId);

    const reservations = await db
      .select()
      .from(schema.scheduleReservations)
      .where(eq(schema.scheduleReservations.schedule_request_id, requestId));
    expect(reservations.every((row) => row.state === 'RELEASED')).toBe(true);
    expect(reservations.every((row) => row.release_reason === 'request-taken-down-by-admin')).toBe(true);

    const refreshCommands = await db
      .select()
      .from(schema.deviceCommands)
      .where(eq(schema.deviceCommands.screen_id, screenId));
    expect(refreshCommands.some((command) => command.type === 'REFRESH' && command.status === 'PENDING')).toBe(true);
    const refreshReasons = refreshCommands
      .filter((command) => command.type === 'REFRESH')
      .map((command) => (command.payload as { reason?: string } | null)?.reason);
    expect(refreshReasons).toContain('TAKE_DOWN');

    const requestDetail = await server.inject({
      method: 'GET',
      url: `/api/v1/schedule-requests/${requestId}`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    const detailBody = JSON.parse(requestDetail.body);
    expect(detailBody.status).toBe('TAKEN_DOWN');
    expect(detailBody.taken_down_at).toBeTruthy();
    expect(detailBody.takedown_reason).toBe('Removed by admin');

    const deviceSnapshot = await server.inject({
      method: 'GET',
      url: `/api/v1/device/${screenId}/snapshot`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    expect(deviceSnapshot.statusCode).toBe(HTTP_STATUS.OK);
    const snapshotBody = JSON.parse(deviceSnapshot.body);
    expect(snapshotBody.publish).toBeNull();
    expect(snapshotBody.default_media).toEqual(
      expect.objectContaining({
        media_id: fallbackMediaId,
        id: fallbackMediaId,
      })
    );
    expect(snapshotBody.default_media_resolution).toEqual({
      source: 'ASPECT_RATIO',
      aspect_ratio: '16:9',
    });

    const adminSnapshot = await server.inject({
      method: 'GET',
      url: `/api/v1/screens/${screenId}/snapshot?include_urls=true`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    expect(adminSnapshot.statusCode).toBe(HTTP_STATUS.OK);
    const adminSnapshotBody = JSON.parse(adminSnapshot.body);
    expect(adminSnapshotBody.publish).toBeNull();
    expect(adminSnapshotBody.snapshot).toBeNull();
    expect(adminSnapshotBody.default_media).toEqual(
      expect.objectContaining({
        media_id: fallbackMediaId,
        id: fallbackMediaId,
      })
    );
  });

  it('allows an admin to take down a direct publish and fall back to default media', async () => {
    const db = getDatabase();
    const screenId = randomUUID();
    const fallbackMediaId = randomUUID();
    const now = new Date();
    const startAt = new Date(now.getTime() + 260 * 60 * 1000);
    const endAt = new Date(now.getTime() + 320 * 60 * 1000);

    await db.insert(schema.media).values({
      id: fallbackMediaId,
      name: 'Direct Publish Fallback Media',
      type: 'IMAGE',
      status: 'READY',
      created_by: testUser.id,
      width: 1920,
      height: 1080,
    });

    await db.insert(schema.screens).values({
      id: screenId,
      name: 'Direct Publish Screen',
      status: 'OFFLINE',
      aspect_ratio: '16:9',
    });

    await db.delete(schema.settings).where(eq(schema.settings.key, 'default_media_targets'));
    await db.delete(schema.settings).where(eq(schema.settings.key, 'default_media_variants'));
    await db.delete(schema.settings).where(eq(schema.settings.key, 'default_media_id'));

    await db
      .insert(schema.settings)
      .values({
        key: 'default_media_id',
        value: fallbackMediaId,
      })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: {
          value: fallbackMediaId,
          updated_at: new Date(),
        },
      });

    await db
      .insert(schema.settings)
      .values({
        key: 'default_media_variants',
        value: { '16:9': fallbackMediaId },
      })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: {
          value: { '16:9': fallbackMediaId },
          updated_at: new Date(),
        },
      });

    const directSchedule = await seedReadySchedule({
      screenId,
      createdBy: testUser.id,
      name: 'Direct Publish Schedule',
      startAt,
      endAt,
    });

    const published = await server.inject({
      method: 'POST',
      url: `/api/v1/schedules/${directSchedule.scheduleId}/publish`,
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: {},
    });

    expect(published.statusCode).toBe(HTTP_STATUS.OK);
    const publishedBody = JSON.parse(published.body);
    const publishId = publishedBody.publish_id as string;

    const takenDown = await server.inject({
      method: 'POST',
      url: `/api/v1/publishes/${publishId}/take-down`,
      headers: { authorization: `Bearer ${tokenOne}` },
      payload: { reason: 'Direct publish removed by admin' },
    });

    expect(takenDown.statusCode).toBe(HTTP_STATUS.OK);
    const takenDownBody = JSON.parse(takenDown.body);
    expect(takenDownBody.status).toBe('TAKEN_DOWN');
    expect(takenDownBody.takedown_reason).toBe('Direct publish removed by admin');
    expect(takenDownBody.resolved_screen_ids).toContain(screenId);

    const reservations = await db
      .select()
      .from(schema.scheduleReservations)
      .where(eq(schema.scheduleReservations.publish_id, publishId));
    expect(reservations.length).toBeGreaterThan(0);
    expect(reservations.every((row) => row.state === 'RELEASED')).toBe(true);
    expect(reservations.every((row) => row.release_reason === 'publish-taken-down-by-admin')).toBe(true);

    const [publish] = await db
      .select()
      .from(schema.publishes)
      .where(eq(schema.publishes.id, publishId));
    expect(publish?.status).toBe('TAKEN_DOWN');
    expect(publish?.taken_down_by).toBe(testUser.id);
    expect(publish?.takedown_reason).toBe('Direct publish removed by admin');

    const refreshCommands = await db
      .select()
      .from(schema.deviceCommands)
      .where(eq(schema.deviceCommands.screen_id, screenId));
    expect(refreshCommands.some((command) => command.type === 'REFRESH' && command.status === 'PENDING')).toBe(true);

    const deviceSnapshot = await server.inject({
      method: 'GET',
      url: `/api/v1/device/${screenId}/snapshot`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    expect(deviceSnapshot.statusCode).toBe(HTTP_STATUS.OK);
    const snapshotBody = JSON.parse(deviceSnapshot.body);
    expect(snapshotBody.publish).toBeNull();
    expect(snapshotBody.default_media).toEqual(
      expect.objectContaining({
        media_id: fallbackMediaId,
        id: fallbackMediaId,
      })
    );
    expect(snapshotBody.default_media_resolution).toEqual({
      source: 'ASPECT_RATIO',
      aspect_ratio: '16:9',
    });

    const adminSnapshot = await server.inject({
      method: 'GET',
      url: `/api/v1/screens/${screenId}/snapshot?include_urls=true`,
      headers: { authorization: `Bearer ${tokenOne}` },
    });

    expect(adminSnapshot.statusCode).toBe(HTTP_STATUS.OK);
    const adminSnapshotBody = JSON.parse(adminSnapshot.body);
    expect(adminSnapshotBody.publish).toBeNull();
    expect(adminSnapshotBody.snapshot).toBeNull();
    expect(adminSnapshotBody.default_media).toEqual(
      expect.objectContaining({
        media_id: fallbackMediaId,
        id: fallbackMediaId,
      })
    );
  });
});

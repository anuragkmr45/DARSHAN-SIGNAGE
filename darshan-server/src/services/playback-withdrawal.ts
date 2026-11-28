import { randomUUID } from 'node:crypto';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { config } from '@/config';
import { schema, type DbExecutor } from '@/db';
import { AppError } from '@/utils/app-error';
import { lockScreenTargetReferences } from './screen-deletion-guard';
import { createDeviceCommandsInTransaction } from './command-lifecycle-service';
import { releaseLiveReservations } from './live-scheduling';
import { ordinaryAuthorityEnabled, assertOrdinaryAuthorityReady } from './ordinary-authority-epoch';
import { getLatestPublishByScreenId } from '@/screens/playback';

type WithdrawalInput = { requestId?: string; publishId?: string; takenDownBy: string; reason?: string | null };
const unique = (values: Array<string | null | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value)))].sort();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Caller retains authorization and transaction ownership. No network effects. */
export async function withdrawPlayback(tx: DbExecutor, input: WithdrawalInput) {
  await tx.execute(sql`SAVEPOINT playback_withdrawal_transaction_guard`);
  await tx.execute(sql`RELEASE SAVEPOINT playback_withdrawal_transaction_guard`);
  if (ordinaryAuthorityEnabled()) await assertOrdinaryAuthorityReady(tx);
  if (!config.COMMAND_OUTBOX_WRITE_ENABLED || !config.DEVICE_DESIRED_STATE_ENABLED) {
    throw new AppError({ statusCode: 503, code: 'WITHDRAWAL_INTENT_DISABLED', message: 'Take Down requires durable command outbox and desired-state writes.' });
  }
  await lockScreenTargetReferences(tx);
  const [reference] = input.publishId
    ? await tx.select().from(schema.publishes).where(eq(schema.publishes.id, input.publishId))
    : [];
  if (input.publishId && !reference) throw AppError.notFound('Publish not found');
  let requestId = input.requestId ?? reference?.schedule_request_id ?? null;
  if (reference) {
    const reservations = await tx.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.publish_id, reference.id));
    const occurrences = await tx.select().from(schema.liveScheduleOccurrences).where(eq(schema.liveScheduleOccurrences.publish_id, reference.id));
    const retained = await tx.select().from(schema.playbackTransitions).where(sql`${schema.playbackTransitions.publish_ids} @> ${sql.param([reference.id])}::uuid[]`);
    const links = unique([requestId, ...retained.map(row => row.schedule_request_id), ...reservations.map(row => row.schedule_request_id), ...occurrences.map(row => row.schedule_request_id)]);
    if (links.length > 1) throw AppError.conflict('Publish has ambiguous request linkage.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
    requestId = links[0] ?? null;
  }
  const [requestReference] = requestId ? await tx.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, requestId)) : [];
  if (requestId && !requestReference) throw AppError.conflict('Linked request is unavailable.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
  const scheduleId = requestReference?.schedule_id ?? reference!.schedule_id;
  await tx.select({ id: schema.schedules.id }).from(schema.schedules).where(eq(schema.schedules.id, scheduleId)).for('update');
  const [request] = requestId ? await tx.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, requestId)).for('update') : [];
  const requestReservations = requestId ? await tx.select().from(schema.scheduleReservations).where(eq(schema.scheduleReservations.schedule_request_id, requestId)) : [];
  const requestOccurrences = requestId ? await tx.select().from(schema.liveScheduleOccurrences).where(eq(schema.liveScheduleOccurrences.schedule_request_id, requestId)) : [];
  const explicit = requestId ? await tx.select().from(schema.publishes).where(eq(schema.publishes.schedule_request_id, requestId)) : [];
  const retained = requestId ? await tx.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.schedule_request_id, requestId)) : [];
  const publishIds = unique([input.publishId, ...retained.flatMap(row => row.publish_ids), ...explicit.map(row => row.id), ...requestReservations.map(row => row.publish_id), ...requestOccurrences.map(row => row.publish_id)]);
  // A schedule UUID alone does not prove who approved an old publication.
  if (!publishIds.length) throw AppError.conflict('No proven publication link; review legacy publication history.', { conflict_type: 'MISSING_PUBLISH_LINKAGE' });
  const publications = await tx.select().from(schema.publishes).where(inArray(schema.publishes.id, publishIds)).orderBy(schema.publishes.id).for('update');
  if (publications.length !== publishIds.length || publications.some(row => row.schedule_id !== scheduleId || (row.schedule_request_id && row.schedule_request_id !== requestId))) {
    throw AppError.conflict('Publication linkage is inconsistent.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
  }
  if (request && !['PUBLISHED', 'TAKEN_DOWN'].includes(request.status) && !publications.some(row => row.status === 'ACTIVE') &&
    !requestReservations.some(row => row.state === 'PUBLISHED') && !requestOccurrences.some(row => row.state === 'PUBLISHED')) {
    throw AppError.badRequest('Only a published schedule request can be taken down');
  }
  const key = requestId ? `request:${requestId}` : `publish:${publishIds[0]}`;
  const operations = await tx.select().from(schema.playbackTransitions).where(or(eq(schema.playbackTransitions.operation_key, key),
    sql`${schema.playbackTransitions.publish_ids} && ${sql.param(publishIds)}::uuid[]`)).for('update');
  if (operations.length > 1) throw AppError.conflict('Publication belongs to conflicting withdrawal operations.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
  let [operation] = operations;
  if (operation?.schedule_request_id && operation.schedule_request_id !== requestId) {
    throw AppError.conflict('Withdrawal has a different retained request owner.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
  }
  if (operation && (operation.publish_ids.length !== publishIds.length || operation.publish_ids.some(id => !publishIds.includes(id)))) {
    throw AppError.conflict('Withdrawal publication linkage changed; review historical ownership.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
  }
  if (operation && requestId && !operation.schedule_request_id) {
    [operation] = await tx.update(schema.playbackTransitions).set({ schedule_request_id: requestId, operation_key: key })
      .where(eq(schema.playbackTransitions.id, operation.id)).returning();
  }
  const alreadyTakenDown = Boolean(operation) || publications.every(row => row.status === 'TAKEN_DOWN');
  const original = publications.find(row => row.taken_down_at);
  if (!operation) {
    [operation] = await tx.insert(schema.playbackTransitions).values({ id: randomUUID(), operation_key: key,
      schedule_request_id: requestId, publish_ids: publishIds, actor_id: request?.taken_down_by ?? original?.taken_down_by ?? input.takenDownBy,
      reason: request?.taken_down_at ? request.takedown_reason : original?.taken_down_at ? original.takedown_reason : input.reason ?? null,
      committed_at: request?.taken_down_at ?? original?.taken_down_at ?? new Date(),
    }).returning();
  }
  const audience = new Map<string, Set<string>>();
  const add = (id: unknown, source: string) => {
    if (typeof id !== 'string' || !uuid.test(id)) return;
    const normalized = id.toLowerCase();
    if (!audience.has(normalized)) audience.set(normalized, new Set());
    audience.get(normalized)!.add(source);
  };
  const reservations = await tx.select().from(schema.scheduleReservations).where(or(inArray(schema.scheduleReservations.publish_id, publishIds), requestId ? eq(schema.scheduleReservations.schedule_request_id, requestId) : sql`false`));
  if (reservations.some(row => row.schedule_request_id && row.schedule_request_id !== requestId)) {
    throw AppError.conflict('Publication has conflicting reservation owners.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
  }
  reservations.forEach(row => add(row.screen_id, 'reservation'));
  const reports = await tx.select({screen_id:schema.playbackAppliedReports.screen_id}).from(schema.playbackAppliedReports)
    .where(inArray(schema.playbackAppliedReports.publish_id,publishIds));
  reports.forEach(row => add(row.screen_id,'authenticated_applied_report'));
  const targets = await tx.select().from(schema.publishTargets).where(inArray(schema.publishTargets.publish_id, publishIds));
  targets.forEach(row => { add(row.screen_id, 'publish_target'); row.resolved_screen_ids.forEach(id => add(id, 'resolved_publish_target')); });
  const snapshots = await tx.select().from(schema.scheduleSnapshots).where(inArray(schema.scheduleSnapshots.id, unique(publications.map(row => row.snapshot_id))));
  const ordinaryGroups = new Set<string>();
  for (const snapshot of snapshots) {
    const payload = snapshot.payload as any;
    for (const item of Array.isArray(payload?.schedule?.items) ? payload.schedule.items : []) {
      const live = item.source_kind === 'LIVE' || item.live_policy || item.live_session_id;
      for (const id of Array.isArray(item.resolved_screen_ids) ? item.resolved_screen_ids : []) add(id, 'snapshot_resolved');
      if (!live) {
        for (const id of Array.isArray(item.screen_ids) ? item.screen_ids : []) add(id, 'snapshot_direct');
        for (const id of Array.isArray(item.screen_group_ids) ? item.screen_group_ids : []) if (typeof id === 'string' && uuid.test(id)) ordinaryGroups.add(id);
      }
    }
  }
  // Supplement legacy wake recipients only. This never creates LIVE authority.
  if (ordinaryGroups.size) {
    const members = await tx.select().from(schema.screenGroupMembers).where(inArray(schema.screenGroupMembers.group_id, [...ordinaryGroups]));
    members.forEach(row => add(row.screen_id, 'current_ordinary_group'));
  }
  const occurrences = await tx.select().from(schema.liveScheduleOccurrences).where(inArray(schema.liveScheduleOccurrences.publish_id, publishIds));
  if (occurrences.some(row => row.schedule_request_id && row.schedule_request_id !== requestId)) {
    throw AppError.conflict('Publication has conflicting live owners.', { conflict_type: 'INVALID_PUBLISH_LINKAGE' });
  }
  occurrences.forEach(row => row.screen_ids.forEach(id => add(id, 'frozen_live_occurrence')));
  const existingTargets = await tx.select().from(schema.playbackTransitionTargets).where(and(eq(schema.playbackTransitionTargets.operation_id, operation.id), eq(schema.playbackTransitionTargets.generation, 0)));
  existingTargets.forEach(row => add(row.screen_id, 'retained_operation'));

  await tx.update(schema.publishes).set({ status: 'TAKEN_DOWN', taken_down_at: operation.committed_at,
    taken_down_by: operation.actor_id, takedown_reason: operation.reason }).where(and(inArray(schema.publishes.id, publishIds), eq(schema.publishes.status, 'ACTIVE')));
  await tx.update(schema.scheduleReservations).set({ state: 'RELEASED', released_at: new Date(),
    release_reason: requestId ? 'request-taken-down-by-admin' : 'publish-taken-down-by-admin', hold_expires_at: null, updated_at: new Date(),
  }).where(and(or(inArray(schema.scheduleReservations.publish_id, publishIds), requestId ? eq(schema.scheduleReservations.schedule_request_id, requestId) : sql`false`),
    inArray(schema.scheduleReservations.state, ['PUBLISHED', 'HELD', 'RESERVED'])));
  if (requestId) await releaseLiveReservations(tx, { scheduleRequestId: requestId, nextState: 'RELEASED', reason: 'request-taken-down-by-admin' });
  else for (const id of publishIds) await releaseLiveReservations(tx, { publishId: id, nextState: 'RELEASED', reason: 'publish-taken-down-by-admin' });
  if (requestId) await tx.update(schema.scheduleRequests).set({ status: 'TAKEN_DOWN', reservation_state: 'TAKEN_DOWN',
    taken_down_at: operation.committed_at, taken_down_by: operation.actor_id, takedown_reason: operation.reason, updated_at: operation.committed_at,
  }).where(eq(schema.scheduleRequests.id, requestId));

  const existing = new Set(existingTargets.map(row => row.screen_id));
  const screenIds = [...audience.keys()].sort();
  for (let offset = 0; offset < screenIds.length; offset += 100) {
    const chunk = screenIds.slice(offset, offset + 100);
    const present = await tx.select({ id: schema.screens.id }).from(schema.screens).where(inArray(schema.screens.id, chunk));
    const presentIds = new Set(present.map(row => row.id));
    const removed = chunk.filter(id => existing.has(id) && !presentIds.has(id));
    if (removed.length) await tx.update(schema.playbackTransitionTargets).set({ status: 'MISSING' }).where(and(
      eq(schema.playbackTransitionTargets.operation_id, operation.id), eq(schema.playbackTransitionTargets.generation, 0),
      inArray(schema.playbackTransitionTargets.screen_id, removed)));
    const ids = chunk.filter(id => !existing.has(id));
    if (!ids.length) continue;
    const revisions = await tx.insert(schema.playbackAuthority).values(ids.map(id => ({ screen_id: id, revision: 1n })))
      .onConflictDoUpdate({ target: schema.playbackAuthority.screen_id, set: { revision: sql`${schema.playbackAuthority.revision} + 1`, updated_at: new Date() } }).returning();
    const revisionByScreen = new Map(revisions.map(row => [row.screen_id, row.revision]));
    // Missing ledger relationships can coexist with the original stable command
    // key. Retain that command untouched; a null target command is durable work
    // for the bounded current-selection repair worker, not a replay of A.
    const current = alreadyTakenDown ? await getLatestPublishByScreenId([...presentIds], tx as any) : null;
    const commands = await createDeviceCommandsInTransaction(tx, ids.filter(id => presentIds.has(id)).map(id => ({ screenId: id,
      type: 'REFRESH', createdBy: operation.actor_id, idempotencyKey: `withdrawal:${operation.id}:0`, desiredSnapshotId: current?.get(id)?.snapshot_id ?? null,
      correlationId: publishIds.length === 1 ? publishIds[0] : null,
      payload: { reason: 'TAKE_DOWN', operation_id: operation.id, generation: 0, publish_ids: publishIds, required_revision: revisionByScreen.get(id)!.toString() },
    })), { ignoreIdempotencyConflicts: alreadyTakenDown });
    const commandByScreen = new Map(commands.map(row => [row.screen_id, row.id]));
    await tx.insert(schema.playbackTransitionTargets).values(ids.map(id => ({ operation_id: operation.id, screen_id: id, generation: 0,
      required_revision: revisionByScreen.get(id)!, provenance: [...audience.get(id)!].sort(), command_id: commandByScreen.get(id) ?? null,
      status: presentIds.has(id) ? 'PENDING' : 'MISSING',
    })));
  }
  const [updatedRequest] = requestId ? await tx.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id, requestId)) : [];
  const [updatedPublish] = await tx.select().from(schema.publishes).where(eq(schema.publishes.id, input.publishId ?? publishIds[0]));
  return { request: updatedRequest, publish: updatedPublish, screenIds, alreadyTakenDown, scheduleRequestId: requestId,
    operationId: operation.id, authorityStatus: 'WITHDRAWN' as const };
}

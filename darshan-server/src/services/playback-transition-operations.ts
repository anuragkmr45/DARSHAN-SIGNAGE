import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { subject } from '@casl/ability';
import { schema, type DbExecutor } from '@/db';
import type { AppAbility } from '@/rbac';
import { AppError } from '@/utils/app-error';
import { withdrawPlayback } from './playback-withdrawal';
import { createDeviceCommandsInTransaction } from './command-lifecycle-service';
import { getLatestPublishByScreenId } from '@/screens/playback';

export type TransitionParent = { requestId: string; publishId?: never } | { publishId: string; requestId?: never };
export const MAX_WITHDRAWAL_REPAIR_GENERATIONS = 5;

function parentPredicate(parent: TransitionParent) {
  return parent.requestId ? eq(schema.playbackTransitions.schedule_request_id, parent.requestId)
    : sql`${schema.playbackTransitions.publish_ids} @> ${sql.param([parent.publishId])}::uuid[]`;
}
export async function findPlaybackTransition(tx: DbExecutor, parent: TransitionParent, operationId: string, lock = false) {
  const query = tx.select().from(schema.playbackTransitions).where(and(eq(schema.playbackTransitions.id, operationId), parentPredicate(parent)));
  const [operation] = await (lock ? query.for('update') : query);
  if (!operation) throw AppError.notFound('Withdrawal operation not found for this resource.');
  return operation;
}
export async function listPlaybackTransitions(tx: DbExecutor, parent: TransitionParent, limit: number, after?: string) {
  const rows = await tx.select().from(schema.playbackTransitions).where(and(parentPredicate(parent),
    after ? gt(schema.playbackTransitions.id, after) : undefined)).orderBy(schema.playbackTransitions.id).limit(limit + 1);
  return { items: rows.slice(0, limit).map(row => ({ operation_id: row.id, authority_status: 'WITHDRAWN',
    delivery_generation: row.latest_generation, committed_at: row.committed_at.toISOString(), actor_id: row.actor_id, reason: row.reason })),
    next_cursor: rows.length > limit ? rows[limit - 1].id : null };
}
export async function readPlaybackTransition(tx: DbExecutor, parent: TransitionParent, operationId: string,
  ability: AppAbility, limit: number, offset = 0) {
  const operation = await findPlaybackTransition(tx, parent, operationId);
  const result = await tx.execute(sql`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE status='RENDERER_APPLIED')::int AS confirmed,
    count(*) FILTER (WHERE status='MISSING')::int AS missing,
    count(*) FILTER (WHERE status IN ('PENDING','CONTROL_ACCEPTED'))::int AS pending
    FROM playback_transition_targets WHERE operation_id=${operation.id}::uuid AND generation=${operation.latest_generation}`);
  const rows = await tx.select({ target: schema.playbackTransitionTargets, screen: schema.screens })
    .from(schema.playbackTransitionTargets).leftJoin(schema.screens, eq(schema.playbackTransitionTargets.screen_id, schema.screens.id))
    .where(and(eq(schema.playbackTransitionTargets.operation_id, operation.id), eq(schema.playbackTransitionTargets.generation, operation.latest_generation)))
    .orderBy(schema.playbackTransitionTargets.screen_id).limit(limit + 1).offset(offset);
  let restricted = 0;
  const targets = rows.slice(0, limit).map(({ target, screen }) => {
    const readable = screen && ability.can('read', subject('Screen', screen) as never);
    if (!readable) { restricted++; return { screen_id: null, status: 'RESTRICTED_OR_UNKNOWN', confirmed: false }; }
    return { screen_id: target.screen_id, name: screen.name, status: target.status, required_revision: target.required_revision.toString(),
      control_accepted_at: target.control_accepted_at?.toISOString() ?? null,
      renderer_applied_at: target.renderer_applied_at?.toISOString() ?? null,
      replacement_ready_at: target.replacement_ready_at?.toISOString() ?? null };
  });
  return { operation_id: operation.id, authority_status: 'WITHDRAWN', committed_at: operation.committed_at.toISOString(),
    actor_id: operation.actor_id, reason: operation.reason, delivery_generation: operation.latest_generation,
    target_counts: result.rows[0], targets, restricted_in_page: restricted,
    next_cursor: rows.length > limit ? `g${operation.latest_generation}:o${offset + limit}` : null };
}

/** Explicit idempotent delivery repair; the caller rechecks current parent permissions. */
export async function reconcilePlaybackTransition(tx: DbExecutor, parent: TransitionParent, operationId: string,
  key: string, actorId: string) {
  if (!/^[\x21-\x7e]{1,128}$/.test(key)) throw AppError.badRequest('A visible ASCII Idempotency-Key of at most128 characters is required.');
  // Re-resolve current historical audience and repair a missing initial intent
  // atomically; this retains original actor/time/reason and canonical identity.
  const initial = await withdrawPlayback(tx, { requestId: parent.requestId, publishId: parent.publishId, takenDownBy: actorId });
  if (initial.operationId !== operationId) throw AppError.notFound('Withdrawal operation not found for this resource.');
  const operation = await findPlaybackTransition(tx, parent, operationId, true);
  const [prior] = await tx.select().from(schema.playbackTransitionRepairs).where(and(
    eq(schema.playbackTransitionRepairs.operation_id, operationId), eq(schema.playbackTransitionRepairs.idempotency_key, key)));
  if (prior) return { operation_id: operationId, delivery_generation: prior.generation, repeated: true };
  if (operation.latest_generation >= MAX_WITHDRAWAL_REPAIR_GENERATIONS) {
    throw AppError.conflict('Delivery repair limit reached; unresolved authority remains retained for reconnect reconciliation.', { code: 'REPAIR_GENERATION_LIMIT' });
  }
  const generation = operation.latest_generation + 1;
  await tx.insert(schema.playbackTransitionRepairs).values({ operation_id: operationId, idempotency_key: key, generation, requested_by: actorId });
  const originals = await tx.select().from(schema.playbackTransitionTargets).where(and(eq(schema.playbackTransitionTargets.operation_id, operationId),
    eq(schema.playbackTransitionTargets.generation, 0))).orderBy(schema.playbackTransitionTargets.screen_id);
  for (let offset = 0; offset < originals.length; offset += 100) {
    const chunk = originals.slice(offset, offset + 100), ids = chunk.map(row => row.screen_id);
    const present = await tx.select({ id: schema.screens.id }).from(schema.screens).where(inArray(schema.screens.id, ids));
    const presentIds = new Set(present.map(row => row.id));
    // Reread selection now. Repair never replays the withdrawn snapshot over B.
    const current = await getLatestPublishByScreenId([...presentIds], tx as any);
    const revisions = await tx.select().from(schema.playbackAuthority).where(inArray(schema.playbackAuthority.screen_id, ids));
    const revisionByScreen = new Map(revisions.map(row => [row.screen_id, row.revision]));
    const commands = await createDeviceCommandsInTransaction(tx, chunk.filter(row => presentIds.has(row.screen_id)).map(row => ({
      screenId: row.screen_id, type: 'REFRESH', createdBy: actorId, idempotencyKey: `withdrawal:${operationId}:${generation}`,
      desiredSnapshotId: current.get(row.screen_id)?.snapshot_id ?? null,
      payload: { reason: 'TAKE_DOWN', operation_id: operationId, generation, publish_ids: operation.publish_ids,
        required_revision: (revisionByScreen.get(row.screen_id) ?? row.required_revision).toString() },
    })));
    const commandByScreen = new Map(commands.map(row => [row.screen_id, row.id]));
    await tx.insert(schema.playbackTransitionTargets).values(chunk.map(row => ({ operation_id: operationId, screen_id: row.screen_id,
      generation, provenance: row.provenance, required_revision: revisionByScreen.get(row.screen_id) ?? row.required_revision,
      status: presentIds.has(row.screen_id) ? 'PENDING' : 'MISSING', command_id: commandByScreen.get(row.screen_id) ?? null,
    })));
  }
  await tx.update(schema.playbackTransitions).set({ latest_generation: generation }).where(eq(schema.playbackTransitions.id, operationId));
  return { operation_id: operationId, delivery_generation: generation, repeated: false };
}

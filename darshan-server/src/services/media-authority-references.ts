import { and, eq, or, sql } from 'drizzle-orm';
import { schema, type DbExecutor } from '@/db';

/** Frozen snapshots are independent of mutable authoring rows. Missing or
 * ambiguous windows stay protected; an expired item is historical only when
 * there is no unconfirmed withdrawal for the same publication. */
export function snapshotMayStillReference(payload: unknown, id: string, now: Date) {
  const schedule = payload && typeof payload === 'object' ? (payload as { schedule?: { items?: unknown } }).schedule : null;
  if (!Array.isArray(schedule?.items)) return true;
  const matched = schedule.items.filter(item => JSON.stringify(item).includes(id));
  if (!matched.length) return true; // Legacy/unrecognized snapshot structure.
  return matched.some(item => {
    const end = item && typeof item === 'object' ? (item as { end_at?: unknown }).end_at : null;
    if (typeof end !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(end)) return true;
    const epoch = Date.parse(end);
    return !Number.isFinite(epoch) || epoch > now.getTime();
  });
}

export async function hasActiveOrUnconfirmedSnapshotReference(id: string, db: DbExecutor, now = new Date()) {
  const pendingWithdrawal = sql<boolean>`EXISTS (
    SELECT 1 FROM ${schema.playbackTransitions} operation
    INNER JOIN ${schema.playbackTransitionTargets} target ON target.operation_id=operation.id
      AND target.generation=operation.latest_generation
    WHERE ${schema.publishes.id}=ANY(operation.publish_ids) AND target.status <> 'RENDERER_APPLIED'
  )`;
  const rows = await db.select({ payload: schema.scheduleSnapshots.payload, pending: pendingWithdrawal })
    .from(schema.publishes).innerJoin(schema.scheduleSnapshots, eq(schema.scheduleSnapshots.id, schema.publishes.snapshot_id))
    .where(and(sql`${schema.scheduleSnapshots.payload}::text LIKE ${`%${id}%`}`,
      or(and(eq(schema.publishes.status, 'ACTIVE'), sql`${schema.publishes.taken_down_at} IS NULL`), pendingWithdrawal)));
  return rows.some(row => row.pending || snapshotMayStillReference(row.payload, id, now));
}

import { assertDatabaseTimeHealthy } from '@/services/database-time-health';
import { eq, sql } from 'drizzle-orm';
import { getDatabase, registerDatabaseShutdownHook, schema, type DbExecutor } from '@/db';
import { createDeviceCommandsInTransaction } from './command-lifecycle-service';
import { capturePlaybackControlInTransaction, resolveDefaultMediaControl } from './playback-control';
import { assertOrdinaryAuthorityReady, ordinaryAuthorityEnabled } from './ordinary-authority-epoch';
import { createLogger } from '@/utils/logger';
import { lockScreenTargetReferences } from './screen-deletion-guard';
import { filterItemsForScreen, getActiveEmergencyForScreen, getGroupIdsForScreen, getLatestPublishForScreen } from '@/screens/playback';

const logger = createLogger('playback-authority-reconciliation');
export const SYSTEM_AUTHORITY_ACTOR = '00000000-0000-4000-8000-000000000068';
const MAX_TARGET_ATTEMPTS = 5;
let timer: NodeJS.Timeout | undefined;
let running: Promise<unknown> | undefined;

/** Small independently claimed slots keep leases fresh; PostgreSQL serializes
 * capture + durable legacy wake + checkpoint in the same transaction. */
export async function reconcilePlaybackAuthorityBatch(limit = 32, onlyScreenId?: string) {
  await assertDatabaseTimeHealthy();
  const enabled = ordinaryAuthorityEnabled();
  if (enabled) await assertOrdinaryAuthorityReady();
  const db = getDatabase();
  let budget = Math.max(1, Math.min(100, Math.floor(limit))), checked = 0, refreshed = 0, repaired = 0;
  const attempted: string[] = [];
  const worker = async () => {
    while (enabled && budget > 0) {
      budget--;
      const lease = new Date(Date.now() + 30_000);
      const leaseUtc = sql`(${lease.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
      const claimed = await db.transaction(tx => tx.execute(sql`
        WITH due AS (SELECT authority.screen_id FROM playback_authority authority JOIN screens screen ON screen.id=authority.screen_id
          WHERE (authority.next_check_at <= now() AT TIME ZONE 'UTC' OR authority.revision > authority.last_notified_revision)
          AND (authority.reconciliation_lease_until IS NULL OR authority.reconciliation_lease_until <= now() AT TIME ZONE 'UTC')
          AND authority.screen_id <> ALL(${sql.param([...attempted])}::uuid[])
          AND ${onlyScreenId ? sql`authority.screen_id=${onlyScreenId}` : sql`true`}
          ORDER BY authority.next_check_at,authority.screen_id LIMIT 1 FOR UPDATE OF authority SKIP LOCKED)
        UPDATE playback_authority authority SET reconciliation_lease_until=${leaseUtc} FROM due
          WHERE authority.screen_id=due.screen_id RETURNING authority.screen_id
      `));
      const id = claimed.rows[0]?.screen_id as string | undefined;
      if (!id) return;
      attempted.push(id);
      try {
        const outcome = await db.transaction(async tx => {
          const captured = await capturePlaybackControlInTransaction(tx, id);
          if (!captured) return null;
          const state = await tx.execute(sql`SELECT last_notified_revision::text AS revision FROM playback_authority WHERE screen_id=${id}`);
          const needsRefresh = BigInt(captured.control.revision) > BigInt(String(state.rows[0]?.revision ?? '0'));
          if (needsRefresh) {
            await createDeviceCommandsInTransaction(tx, [{ screenId: id, type: 'REFRESH', createdBy: SYSTEM_AUTHORITY_ACTOR,
              idempotencyKey: `authority:${captured.control.generation}:${captured.control.epoch}:${captured.control.revision}`,
              desiredSnapshotId: captured.control.selection.kind === 'scheduled' ? captured.control.selection.snapshot_id : null,
              desiredDefaultMediaVersion: captured.fallback.version, desiredEmergencyVersion: captured.emergency?.version ?? null,
              payload: { reason: 'AUTHORITY_RECONCILIATION', actor_kind: 'SYSTEM_BOUNDARY_RECONCILIATION',
                authority_revision: captured.control.revision, authority_epoch: captured.control.epoch },
            }], { ignoreIdempotencyConflicts: true });
            await tx.execute(sql`UPDATE playback_authority SET last_notified_revision=${captured.control.revision}::bigint WHERE screen_id=${id}`);
          }
          await tx.execute(sql`UPDATE playback_authority SET reconciliation_lease_until=NULL WHERE screen_id=${id} AND reconciliation_lease_until=${leaseUtc}`);
          return needsRefresh;
        });
        if (outcome !== null) { checked++; if (outcome) refreshed++; }
      } catch (error) { logger.warn({ err: error, screenId: id }, 'Authority sweep failed; bounded lease remains recoverable'); }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;

  // A retained target stays repairable even after the normal command rows
  // disappear. Retry current authority, never its withdrawn snapshot. The cap
  // limits command growth; complete control checks and receipts remain active.
  const targets = await db.transaction(tx => tx.execute(sql`
    WITH due AS (SELECT target.operation_id,target.screen_id,target.generation
      FROM playback_transition_targets target JOIN playback_transitions operation ON operation.id=target.operation_id AND operation.latest_generation=target.generation
      JOIN screens screen ON screen.id=target.screen_id
      WHERE target.is_current_generation AND target.status IN ('PENDING','CONTROL_ACCEPTED')
      AND target.next_attempt_at <= now() AT TIME ZONE 'UTC'
      AND ${onlyScreenId ? sql`target.screen_id=${onlyScreenId}` : sql`true`}
      AND target.attempts < ${MAX_TARGET_ATTEMPTS}
      AND (target.created_at <= (now() AT TIME ZONE 'UTC') - interval '30 seconds'
        OR NOT EXISTS (SELECT 1 FROM device_commands command WHERE command.id=target.command_id)
        OR EXISTS (SELECT 1 FROM device_commands command WHERE command.id=target.command_id
          AND command.status NOT IN ('PENDING','LEASED','PROCESSING','SENT'))
        OR NOT EXISTS (SELECT 1 FROM command_outbox outbox WHERE outbox.command_id=target.command_id)
        OR EXISTS (SELECT 1 FROM command_outbox outbox WHERE outbox.command_id=target.command_id AND outbox.status='FAILED'))
      ORDER BY target.next_attempt_at,target.operation_id,target.screen_id LIMIT ${Math.min(32, Math.max(1,limit))} FOR UPDATE OF target SKIP LOCKED)
    UPDATE playback_transition_targets target SET next_attempt_at=(now() AT TIME ZONE 'UTC')
        + (LEAST(300,30*power(2,LEAST(target.attempts,4))) * interval '1 second'),
      attempts=target.attempts+1 FROM due
      WHERE target.operation_id=due.operation_id AND target.screen_id=due.screen_id AND target.generation=due.generation
      RETURNING target.operation_id,target.screen_id,target.generation,target.attempts
  `));
  for (const target of targets.rows) {
    if (Number(target.attempts) > MAX_TARGET_ATTEMPTS) continue;
    try {
      const didRepair = await db.transaction(async tx => {
        const desired = await captureRetainedRepairState(tx, String(target.screen_id));
        if (!desired) return false;
        const current = await tx.execute(sql`SELECT target.operation_id FROM playback_transition_targets target
          JOIN playback_transitions operation ON operation.id=target.operation_id AND operation.latest_generation=target.generation
          WHERE target.operation_id=${target.operation_id} AND target.screen_id=${target.screen_id}
          AND target.generation=${target.generation} AND target.attempts=${target.attempts}
          AND target.status IN ('PENDING','CONTROL_ACCEPTED') FOR UPDATE OF target`);
        if (!current.rows.length) return false;
        const commands = await createDeviceCommandsInTransaction(tx, [{ screenId: String(target.screen_id), type: 'REFRESH', createdBy: SYSTEM_AUTHORITY_ACTOR,
          idempotencyKey: `authority-repair:${target.operation_id}:${target.generation}:${target.attempts}`,
          desiredSnapshotId: desired.snapshotId,
          desiredDefaultMediaVersion: desired.defaultVersion, desiredEmergencyVersion: desired.emergencyVersion,
          payload: { reason: 'AUTHORITY_RECONCILIATION', actor_kind: 'SYSTEM_BOUNDARY_RECONCILIATION', operation_id: target.operation_id,
            generation: target.generation, authority_revision: desired.revision, authority_epoch: desired.epoch },
        }], { ignoreIdempotencyConflicts: true });
        if (commands.length) await tx.execute(sql`UPDATE playback_transition_targets SET command_id=${commands[0].id}
          WHERE operation_id=${target.operation_id} AND screen_id=${target.screen_id} AND generation=${target.generation}
          AND attempts=${target.attempts} AND status IN ('PENDING','CONTROL_ACCEPTED')`);
        return commands.length > 0;
      });
      if (didRepair) repaired++;
    } catch (error) { logger.warn({ err: error, operationId: target.operation_id }, 'Retained withdrawal repair deferred'); }
  }
  return { checked, refreshed, repaired };
}

async function captureRetainedRepairState(tx: DbExecutor, screenId: string) {
  if (ordinaryAuthorityEnabled()) {
    const captured = await capturePlaybackControlInTransaction(tx, screenId);
    return captured ? { snapshotId: captured.control.selection.kind === 'scheduled' ? captured.control.selection.snapshot_id : null,
      defaultVersion: captured.fallback.version, emergencyVersion: captured.emergency?.version ?? null,
      revision: captured.control.revision, epoch: captured.control.epoch } : null;
  }
  // Compatibility still reads current database selection. A rejected old
  // publication report is only a wake cause, never desired snapshot authority.
  await lockScreenTargetReferences(tx);
  const [screen] = await tx.select().from(schema.screens).where(eq(schema.screens.id, screenId));
  if (!screen) return null;
  await tx.insert(schema.playbackAuthority).values({ screen_id: screenId, revision: 0n }).onConflictDoNothing();
  const [authority] = await tx.select().from(schema.playbackAuthority).where(eq(schema.playbackAuthority.screen_id, screenId)).for('update');
  const now = new Date(), groups = await getGroupIdsForScreen(screenId, tx as any);
  const latest = await getLatestPublishForScreen(screenId, tx as any, { now, skipReservationExpiry: true });
  const items = latest ? filterItemsForScreen((latest.payload as any)?.schedule?.items ?? [], screenId, groups,
    { scheduleId: latest.schedule_id ?? undefined }) : [];
  const active = items.some((item: any) => Date.parse(item.start_at) <= now.getTime() && Date.parse(item.end_at) > now.getTime());
  const fallback = await resolveDefaultMediaControl(screen, tx);
  const emergency = await getActiveEmergencyForScreen(screenId, { db: tx as any, includeUrls: false, groupIds: groups });
  return { snapshotId: !emergency && active ? latest!.snapshot_id : null, defaultVersion: fallback.version,
    emergencyVersion: emergency?.version ?? null, revision: authority.revision.toString(), epoch: null };
}

/** Caller must have authenticated the reporting device. Existing due/backoff
 * and cap remain authoritative even when every heartbeat rejects old A. */
export async function requestRetainedPlaybackRepair(screenId: string): Promise<void> {
  if (!running) running = reconcilePlaybackAuthorityBatch(1, screenId)
    .catch(error => logger.warn({ err: error, screenId }, 'Reported stale playback repair deferred'))
    .finally(() => { running = undefined; });
  await running;
}

export function startPlaybackAuthorityReconciliation() {
  if (timer) return false;
  timer = setInterval(() => {
    if (running) return;
    running = reconcilePlaybackAuthorityBatch().catch(error => logger.warn({ err: error }, 'Authority reconciliation unavailable'))
      .finally(() => { running = undefined; });
  }, 1000);
  timer.unref?.();
  return true;
}
export async function stopPlaybackAuthorityReconciliation() {
  if (timer) clearInterval(timer);
  timer = undefined;
  await running;
}
registerDatabaseShutdownHook('playback-authority-reconciliation', stopPlaybackAuthorityReconciliation);

import { assertDatabaseTimeHealthy } from '@/services/database-time-health';
import { and, eq, sql } from 'drizzle-orm';
import { config } from '@/config';
import { getDatabase, registerDatabaseShutdownHook, schema } from '@/db';
import { recordOutboxDispatch } from '@/observability/metrics';
import { sendDeviceNotification } from '@/realtime/device-gateway';
import { createLogger } from '@/utils/logger';

const logger = createLogger('outbox-dispatcher');

let dispatcherTimer: NodeJS.Timeout | null = null;
let dispatcherRun: Promise<void> | null = null;
let dispatcherGeneration = 0;

type CommandOutboxRow = typeof schema.commandOutbox.$inferSelect & { claim_timestamp_utc?: string };
export const OUTBOX_DISPATCH_CONCURRENCY = 8;
const MAX_BATCH_SIZE = 1000;

// Raw SQL does not use Drizzle's timestamp column encoder. Node-postgres
// formats Date in the process timezone, while these columns store UTC wall
// time. Raw returned timestamp strings already represent that stored UTC time.
function utcTimestamp(value: Date | string) {
  return value instanceof Date
    ? sql`(${value.toISOString()}::timestamptz AT TIME ZONE 'UTC')`
    : sql`${value}::timestamp`;
}

async function withDeliveryDeadline(row: CommandOutboxRow) {
  const timeoutMs = Math.max(1, Math.min(10_000, Math.floor(config.OUTBOX_DISPATCH_LEASE_MS / 2)));
  let timer: NodeJS.Timeout | undefined;
  try {
    const notification = buildNotification(row);
    return await Promise.race([
      sendDeviceNotification(row.screen_id, notification.type, notification.payload),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Realtime delivery deadline exceeded')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildCommandAvailablePayload(row: CommandOutboxRow) {
  const payload = (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<string, unknown>;
  return {
    state_version: payload.state_version ?? null,
    command_version: payload.command_version ?? null,
    command_hint: {
      command_id: row.command_id,
      command_type: payload.command_type ?? null,
      priority: row.priority,
      reason: row.reason,
    },
  };
}

function buildNotification(row: CommandOutboxRow) {
  if (row.event_type === 'COMMAND_AVAILABLE') {
    return {
      type: 'COMMAND_AVAILABLE' as const,
      payload: buildCommandAvailablePayload(row),
    };
  }

  return {
    type: 'RESYNC_REQUIRED' as const,
    payload: {
      reason: row.reason ?? row.event_type,
      resources: ['commands', 'desired_state'],
    },
  };
}

async function claimDispatchableRows(limit: number, alreadyAttempted: string[], eligibleAt: Date) {
  const db = getDatabase();
  const now = new Date();
  const staleDispatchBefore = new Date(now.getTime() - config.OUTBOX_DISPATCH_LEASE_MS);
  return await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      WITH candidates AS (
        SELECT id
        FROM command_outbox
        WHERE ((
            status = 'PENDING'
            AND available_at <= ${utcTimestamp(eligibleAt)}
            AND (next_attempt_at IS NULL OR next_attempt_at <= ${utcTimestamp(eligibleAt)})
          )
          OR (
            status = 'DISPATCHING'
            AND updated_at <= ${utcTimestamp(staleDispatchBefore)}
          )) AND id <> ALL(${sql.param(alreadyAttempted)}::uuid[])
        ORDER BY priority DESC, available_at ASC, created_at ASC, id ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE command_outbox
      SET status = 'DISPATCHING',
          updated_at = ${utcTimestamp(now)}
      FROM candidates
      WHERE command_outbox.id = candidates.id
      RETURNING command_outbox.*,
        to_char(command_outbox.updated_at,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS claim_timestamp_utc
    `);

    return ((result as unknown as { rows?: CommandOutboxRow[] }).rows ?? []) as CommandOutboxRow[];
  });
}

async function updateOutboxSuccess(row: CommandOutboxRow, deliveredConnections: number) {
  const db = getDatabase();
  const now = new Date();
  return await db
    .update(schema.commandOutbox)
    .set({
      status: 'DISPATCHED',
      dispatched_at: now,
      attempt_count: sql`${schema.commandOutbox.attempt_count} + 1`,
      last_error: null,
      payload: sql`COALESCE(${schema.commandOutbox.payload}, '{}'::jsonb) || ${JSON.stringify({
        realtime_dispatch: {
          delivered_connections: deliveredConnections,
          dispatched_at: now.toISOString(),
        },
      })}::jsonb`,
      updated_at: now,
    })
    .where(and(eq(schema.commandOutbox.id, row.id), eq(schema.commandOutbox.status, 'DISPATCHING'),
      sql`${schema.commandOutbox.updated_at} = ${utcTimestamp(row.claim_timestamp_utc ?? row.updated_at)}`))
    .returning({ id: schema.commandOutbox.id });
}

async function updateOutboxRetry(row: CommandOutboxRow, errorMessage: string) {
  const db = getDatabase();
  const now = new Date();
  const currentAttempts = Number(row.attempt_count ?? 0);
  const maxAttempts = Number(row.max_attempts ?? 5);
  const nextAttempts = currentAttempts + 1;
  const shouldFail = nextAttempts >= maxAttempts;

  const updated = await db
    .update(schema.commandOutbox)
    .set({
      status: shouldFail ? 'FAILED' : 'PENDING',
      next_attempt_at: shouldFail ? null : new Date(now.getTime() + config.OUTBOX_DISPATCH_INTERVAL_MS),
      attempt_count: sql`${schema.commandOutbox.attempt_count} + 1`,
      last_error: errorMessage,
      updated_at: now,
    })
    .where(and(eq(schema.commandOutbox.id, row.id), eq(schema.commandOutbox.status, 'DISPATCHING'),
      sql`${schema.commandOutbox.updated_at} = ${utcTimestamp(row.claim_timestamp_utc ?? row.updated_at)}`))
    .returning({ id: schema.commandOutbox.id });

  return updated.length ? (shouldFail ? 'failed' : 'deferred') : 'superseded';
}

export async function dispatchPendingCommandOutboxBatch(options: { force?: boolean; batchSize?: number } = {}) {
  if (!options.force && (!config.REALTIME_SYNC_ENABLED || !config.OUTBOX_DISPATCH_ENABLED)) {
    recordOutboxDispatch('skipped_disabled', 'all');
    return {
      skipped: true,
      claimed: 0,
      dispatched: 0,
      deferred: 0,
      failed: 0,
    };
  }

  await assertDatabaseTimeHealthy();
  const requestedSize = options.batchSize ?? config.OUTBOX_DISPATCH_BATCH_SIZE;
  const batchSize = Number.isFinite(requestedSize) ? Math.min(MAX_BATCH_SIZE, Math.max(1, Math.floor(requestedSize))) : 1;
  const attempted: string[] = [];
  const eligibleAt = new Date();
  let dispatched = 0;
  let deferred = 0;
  let failed = 0;

  const dispatchRow = async (row: CommandOutboxRow) => {
    try {
      const deliveredConnections = await withDeliveryDeadline(row);
      if (deliveredConnections <= 0) {
        const outcome = await updateOutboxRetry(row, 'No active device realtime connection');
        if (outcome === 'failed') {
          failed += 1;
          recordOutboxDispatch('failed', row.event_type);
        } else if (outcome === 'deferred') {
          deferred += 1;
          recordOutboxDispatch('deferred', row.event_type);
        }
        return;
      }

      const updated = await updateOutboxSuccess(row, deliveredConnections);
      if (updated.length) {
        dispatched += 1;
        recordOutboxDispatch('dispatched', row.event_type);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Outbox dispatch failed';
      logger.warn({ err: error, outboxId: row.id }, 'Command outbox dispatch failed');
      const outcome = await updateOutboxRetry(row, message);
      if (outcome === 'failed') { failed += 1; recordOutboxDispatch('failed', row.event_type); }
      else if (outcome === 'deferred') { deferred += 1; recordOutboxDispatch('deferred', row.event_type); }
    }
  };

  let claimBudget = batchSize;
  const worker = async () => {
    while (claimBudget > 0) {
      // Reserve a budget slot synchronously, then claim only work this worker
      // can attempt now. Idle workers keep progressing past a stalled send.
      claimBudget -= 1;
      const [row] = await claimDispatchableRows(1, [...attempted], eligibleAt);
      if (!row) return;
      attempted.push(row.id);
      try {
        await dispatchRow(row);
      } catch (error) {
        // Preserve recoverability on DB failure and drain all workers before
        // another tick; one failed row cannot strand independent recipients.
        failed += 1;
        recordOutboxDispatch('failed', row.event_type);
        logger.warn({ err: error, outboxId: row.id }, 'Outbox outcome persistence failed; lease remains recoverable');
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(OUTBOX_DISPATCH_CONCURRENCY, batchSize) }, worker));
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }

  return {
    skipped: false,
    claimed: attempted.length,
    dispatched,
    deferred,
    failed,
  };
}

async function runDispatcherTick(generation: number): Promise<void> {
  if (generation !== dispatcherGeneration || dispatcherRun) {
    return;
  }

  const run = dispatchPendingCommandOutboxBatch()
    .then(() => undefined)
    .catch((error) => {
      logger.warn(error, 'Outbox dispatcher tick failed');
    })
    .finally(() => {
      if (dispatcherRun === run) {
        dispatcherRun = null;
      }
    });
  dispatcherRun = run;
  await run;
}

export function startOutboxDispatcher() {
  if (dispatcherTimer || !config.OUTBOX_DISPATCH_ENABLED || !config.REALTIME_SYNC_ENABLED) {
    return false;
  }

  const generation = ++dispatcherGeneration;
  dispatcherTimer = setInterval(() => {
    void runDispatcherTick(generation);
  }, config.OUTBOX_DISPATCH_INTERVAL_MS);
  dispatcherTimer.unref?.();
  return true;
}

export async function stopOutboxDispatcher() {
  const timer = dispatcherTimer;
  const activeRun = dispatcherRun;
  const wasRunning = Boolean(timer || activeRun);
  ++dispatcherGeneration;
  if (timer) {
    clearInterval(timer);
    dispatcherTimer = null;
  }
  await activeRun;
  return wasRunning;
}

registerDatabaseShutdownHook('outbox-dispatcher', async () => {
  await stopOutboxDispatcher();
});

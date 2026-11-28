import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

const {
  emitScreensRefreshRequiredMock,
  isJobsInitializedMock,
  queuePlaybackRefreshDispatchMock,
} = vi.hoisted(() => ({
  emitScreensRefreshRequiredMock: vi.fn(),
  isJobsInitializedMock: vi.fn(),
  queuePlaybackRefreshDispatchMock: vi.fn(),
}));

vi.mock('@/realtime/screens-namespace', () => ({
  emitScreensRefreshRequired: emitScreensRefreshRequiredMock,
}));

vi.mock('@/jobs', () => ({
  isJobsInitialized: isJobsInitializedMock,
  queuePlaybackRefreshDispatch: queuePlaybackRefreshDispatchMock,
}));

import { closeDatabase, getDatabase, getDatabasePool, initializeDatabase, schema } from '@/db';
import { createDeviceCommandsInTransaction } from '@/services/command-lifecycle-service';
import {
  PLAYBACK_REFRESH_JOB_CHUNK_SIZE,
  dispatchPlaybackRefresh,
} from '@/services/playback-refresh-dispatch';

describe('playback refresh dispatch', () => {
  const fastify = {} as FastifyInstance;

  beforeAll(async () => {
    await initializeDatabase();
  });

  beforeEach(async () => {
    isJobsInitializedMock.mockReset();
    queuePlaybackRefreshDispatchMock.mockReset();
    emitScreensRefreshRequiredMock.mockReset();
    const db = getDatabase();
    await db.delete(schema.commandOutbox);
    await db.delete(schema.deviceDesiredStateHistory);
    await db.delete(schema.deviceDesiredState);
    await db.delete(schema.deviceCommandStatusHistory);
    await db.delete(schema.deviceCommands);
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it('rolls back earlier command chunks and all delivery evidence when a later chunk fails', async () => {
    const db = getDatabase();
    const screenIds = Array.from({ length: 101 }, () => randomUUID()).sort();
    await expect(db.transaction(async tx => {
      await createDeviceCommandsInTransaction(tx, screenIds.map((screenId, index) => ({
        screenId, type: index === 100 ? 'INVALID_COMMAND' : 'REFRESH', createdBy: randomUUID(),
        desiredSnapshotId: null, payload: { reason: 'TAKE_DOWN' },
      })));
    })).rejects.toThrow();
    for (const table of [schema.deviceCommands, schema.deviceCommandStatusHistory,
      schema.deviceDesiredState, schema.deviceDesiredStateHistory, schema.commandOutbox]) {
      expect(await db.select().from(table)).toHaveLength(0);
    }
  });

  it('preserves caller result order across sorted chunks and retained idempotency conflicts', async () => {
    const db = getDatabase();
    const screenIds = Array.from({ length: 101 }, () => randomUUID()).sort().reverse();
    const inputs = screenIds.map(screenId => ({ screenId, type: 'REFRESH', createdBy: randomUUID(),
      idempotencyKey: 'chunk-order', payload: { reason: 'TAKE_DOWN' } }));
    await db.transaction(tx => createDeviceCommandsInTransaction(tx, [inputs[50]]));
    const inserted = await db.transaction(tx => createDeviceCommandsInTransaction(tx, inputs, { ignoreIdempotencyConflicts: true }));
    expect(inserted.map(command => command.screen_id)).toEqual(screenIds.filter((_, index) => index !== 50));
  });

  it('preserves same-screen desired-state input order across chunk boundaries', async () => {
    const db = getDatabase();
    const screenId = randomUUID();
    const snapshots = Array.from({ length: 101 }, () => randomUUID());
    const inserted = await db.transaction(tx => createDeviceCommandsInTransaction(tx,
      snapshots.map((snapshot, index) => ({ screenId, type: 'REFRESH', createdBy: randomUUID(),
        idempotencyKey: String(101 - index).padStart(3, '0'), desiredSnapshotId: snapshot }))));
    expect(inserted.map(command => command.desired_snapshot_id)).toEqual(snapshots);
    const [state] = await db.select().from(schema.deviceDesiredState).where(eq(schema.deviceDesiredState.screen_id, screenId));
    expect(state.snapshot_id).toBe(snapshots[100]);
    expect(state.command_version).toBe(101);
  });

  it('avoids cross-chunk unique-key/desired-state deadlock for opposite same-screen inputs', async () => {
    const db = getDatabase(), screenId = randomUUID(), application = `td-chunks-${randomUUID()}`;
    let firstInserted!: () => void, releaseFirst!: () => void;
    const inserted = new Promise<void>(resolve => { firstInserted = resolve; });
    const release = new Promise<void>(resolve => { releaseFirst = resolve; });
    const input = (key: string) => ({ screenId, type: 'REFRESH', createdBy: randomUUID(), idempotencyKey: key });
    let didPause = false;
    const first = db.transaction(async tx => {
      // Only a deterministic I/O barrier: all statements still use the real
      // transaction and real PostgreSQL unique/row locking behavior.
      const gated = new Proxy(tx, { get(target, property) {
        if (property !== 'insert') { const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value; }
        return (table: unknown) => {
          const builder = tx.insert(table as any), values = builder.values.bind(builder);
          builder.values = ((rows: any) => {
            const query = values(rows), returning = query.returning.bind(query);
            if (table === schema.deviceCommands) query.returning = ((...args: any[]) => returning(...args).then(async records => {
              if (!didPause) { didPause = true; firstInserted(); await release; }
              return records;
            })) as any;
            return query;
          }) as any;
          return builder;
        };
      } });
      return createDeviceCommandsInTransaction(gated, [...Array.from({ length: 100 }, (_, i) => input(`z${String(i).padStart(3, '0')}`)), input('a000')], { ignoreIdempotencyConflicts: true });
    });
    await inserted;
    const second = db.transaction(async tx => {
      await tx.execute(sql`SELECT set_config('application_name', ${application}, true)`);
      return createDeviceCommandsInTransaction(tx, [...Array.from({ length: 100 }, (_, i) => input(`a${String(i).padStart(3, '0')}`)), input('z000')], { ignoreIdempotencyConflicts: true });
    });
    // Attach failure observers while waiting so an actual deadlock never
    // becomes an unhandled rejection or leaves the other transaction paused.
    const completed = Promise.all([first, second]);
    void completed.catch(() => undefined);
    try {
      const deadline = Date.now() + 3000;
      let waiting = false;
      while (Date.now() < deadline) {
        const state = await getDatabasePool()!.query('SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type=$2', [application, 'Lock']);
        if (state.rowCount) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
    } finally { releaseFirst(); }
    await completed;
    expect(await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id, screenId))).toHaveLength(200);
  }, 15_000);

  it('queues chunked refresh-dispatch jobs when the job runtime is available', async () => {
    isJobsInitializedMock.mockReturnValue(true);
    queuePlaybackRefreshDispatchMock.mockResolvedValue('job-id');

    const screenIds = Array.from(
      { length: PLAYBACK_REFRESH_JOB_CHUNK_SIZE * 2 + 5 },
      () => randomUUID()
    );

    const result = await dispatchPlaybackRefresh(fastify, {
      reason: 'PUBLISH',
      screenIds,
      createdBy: randomUUID(),
      publishId: randomUUID(),
      snapshotId: randomUUID(),
    });

    expect(result.commandsCreated).toBe(0);
    expect(queuePlaybackRefreshDispatchMock).toHaveBeenCalledTimes(3);
    expect(
      queuePlaybackRefreshDispatchMock.mock.calls.map(([job]) => job.screenIds.length)
    ).toEqual([PLAYBACK_REFRESH_JOB_CHUNK_SIZE, PLAYBACK_REFRESH_JOB_CHUNK_SIZE, 5]);
    expect(queuePlaybackRefreshDispatchMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        singletonKey: expect.any(String),
        singletonSeconds: 60,
      })
    );
    expect(emitScreensRefreshRequiredMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        reason: 'PUBLISH',
        screen_ids: screenIds,
        group_ids: [],
      })
    );

    const db = getDatabase();
    const commands = await db
      .select()
      .from(schema.deviceCommands)
      .where(inArray(schema.deviceCommands.screen_id, screenIds as string[]));

    expect(commands).toHaveLength(0);
  });

  it('creates default-media refresh commands inline when the job client is initialized', async () => {
    isJobsInitializedMock.mockReturnValue(true);
    queuePlaybackRefreshDispatchMock.mockResolvedValue('job-id');

    const screenIds = [randomUUID(), randomUUID()];
    const result = await dispatchPlaybackRefresh(fastify, {
      reason: 'DEFAULT_MEDIA',
      screenIds,
      createdBy: randomUUID(),
    });

    expect(result.commandsCreated).toBe(2);
    expect(queuePlaybackRefreshDispatchMock).not.toHaveBeenCalled();

    const db = getDatabase();
    const commands = await db
      .select()
      .from(schema.deviceCommands)
      .where(inArray(schema.deviceCommands.screen_id, screenIds as string[]));

    expect(commands).toHaveLength(2);
    expect(commands.every((command) => command.type === 'REFRESH')).toBe(true);
    expect(commands.every((command) => (command.payload as { reason?: string } | null)?.reason === 'DEFAULT_MEDIA')).toBe(true);
    expect(commands.every((command) => command.desired_default_media_version !== null)).toBe(true);

    const desiredStates = await db
      .select()
      .from(schema.deviceDesiredState)
      .where(inArray(schema.deviceDesiredState.screen_id, screenIds as string[]));

    expect(desiredStates).toHaveLength(2);
    expect(desiredStates.every((state) => state.default_media_version !== null)).toBe(true);
    expect(desiredStates.every((state) => state.last_changed_reason === 'DEFAULT_MEDIA')).toBe(true);

    const outboxRows = await db
      .select()
      .from(schema.commandOutbox)
      .where(inArray(schema.commandOutbox.command_id, commands.map((command) => command.id)));

    expect(outboxRows).toHaveLength(2);
    expect(outboxRows.every((row) => row.event_type === 'COMMAND_AVAILABLE' && row.status === 'PENDING')).toBe(true);
  });

  it('creates lifecycle side effects for a fleet default-media refresh in one robust path', async () => {
    isJobsInitializedMock.mockReturnValue(true);
    queuePlaybackRefreshDispatchMock.mockResolvedValue('job-id');

    // TD-18: 4,682 recipients exceeds PostgreSQL's parameter budget when
    // command/desired-state/history inserts are materialized as one statement.
    const screenIds = Array.from({ length: 4682 }, () => randomUUID());
    const result = await dispatchPlaybackRefresh(fastify, {
      reason: 'DEFAULT_MEDIA',
      screenIds,
      createdBy: randomUUID(),
    });

    expect(result.commandsCreated).toBe(screenIds.length);
    expect(queuePlaybackRefreshDispatchMock).not.toHaveBeenCalled();

    const db = getDatabase();
    const commands = await db
      .select()
      .from(schema.deviceCommands)
      .where(inArray(schema.deviceCommands.screen_id, screenIds as string[]));

    expect(commands).toHaveLength(screenIds.length);

    const commandIds = commands.map((command) => command.id);
    const [history, desiredStates, desiredStateHistory, outboxRows] = await Promise.all([
      db
        .select()
        .from(schema.deviceCommandStatusHistory)
        .where(inArray(schema.deviceCommandStatusHistory.command_id, commandIds)),
      db
        .select()
        .from(schema.deviceDesiredState)
        .where(inArray(schema.deviceDesiredState.screen_id, screenIds as string[])),
      db
        .select()
        .from(schema.deviceDesiredStateHistory)
        .where(inArray(schema.deviceDesiredStateHistory.command_id, commandIds)),
      db
        .select()
        .from(schema.commandOutbox)
        .where(inArray(schema.commandOutbox.command_id, commandIds)),
    ]);

    expect(history).toHaveLength(screenIds.length);
    expect(desiredStates).toHaveLength(screenIds.length);
    expect(desiredStateHistory).toHaveLength(screenIds.length);
    expect(outboxRows).toHaveLength(screenIds.length);
    expect(
      desiredStates.every(
        (state) => state.default_media_version !== null && state.last_changed_reason === 'DEFAULT_MEDIA'
      )
    ).toBe(true);
    expect(outboxRows.every((row) => row.event_type === 'COMMAND_AVAILABLE' && row.status === 'PENDING')).toBe(true);
  }, 30_000);

  it('preserves existing desired snapshot state when default media refreshes are batched', async () => {
    isJobsInitializedMock.mockReturnValue(false);

    const screenId = randomUUID();
    const snapshotId = randomUUID();
    const createdBy = randomUUID();

    await dispatchPlaybackRefresh(fastify, {
      reason: 'PUBLISH',
      screenIds: [screenId],
      createdBy,
      publishId: randomUUID(),
      snapshotId,
    });

    await dispatchPlaybackRefresh(fastify, {
      reason: 'DEFAULT_MEDIA',
      screenIds: [screenId],
      createdBy,
    });

    const db = getDatabase();
    const [desiredState] = await db
      .select()
      .from(schema.deviceDesiredState)
      .where(inArray(schema.deviceDesiredState.screen_id, [screenId]));

    expect(desiredState?.snapshot_id).toBe(snapshotId);
    expect(desiredState?.default_media_version).not.toBeNull();
    expect(desiredState?.last_changed_reason).toBe('DEFAULT_MEDIA');
    expect(desiredState?.command_version).toBe(2);
    expect(desiredState?.state_version).toBe(2);
  });

  it('falls back to inline command creation when queueing fails', async () => {
    isJobsInitializedMock.mockReturnValue(true);
    queuePlaybackRefreshDispatchMock.mockRejectedValue(new Error('pg-boss unavailable'));

    const screenIds = [randomUUID(), randomUUID()];
    const result = await dispatchPlaybackRefresh(fastify, {
      reason: 'EMERGENCY',
      screenIds,
      createdBy: randomUUID(),
    });

    expect(queuePlaybackRefreshDispatchMock).toHaveBeenCalledTimes(1);
    expect(result.commandsCreated).toBe(2);

    const db = getDatabase();
    const commands = await db
      .select()
      .from(schema.deviceCommands)
      .where(inArray(schema.deviceCommands.screen_id, screenIds as string[]));

    expect(commands).toHaveLength(2);
    expect(commands.every((command) => command.type === 'REFRESH' && command.status === 'PENDING')).toBe(true);
    expect(commands.every((command) => (command.payload as { reason?: string } | null)?.reason === 'EMERGENCY')).toBe(true);

    const history = await db
      .select()
      .from(schema.deviceCommandStatusHistory)
      .where(inArray(schema.deviceCommandStatusHistory.command_id, commands.map((command) => command.id)));

    expect(history).toHaveLength(2);
    expect(history.every((entry) => entry.new_status === 'PENDING' && entry.reason === 'created')).toBe(true);

    const desiredStates = await db
      .select()
      .from(schema.deviceDesiredState)
      .where(inArray(schema.deviceDesiredState.screen_id, screenIds as string[]));
    expect(desiredStates).toHaveLength(2);
    expect(desiredStates.every((state) => state.emergency_version !== null)).toBe(true);
    expect(desiredStates.every((state) => state.last_command_reason === 'EMERGENCY')).toBe(true);

    const outboxRows = await db
      .select()
      .from(schema.commandOutbox)
      .where(inArray(schema.commandOutbox.command_id, commands.map((command) => command.id)));
    expect(outboxRows).toHaveLength(2);
    expect(outboxRows.every((row) => row.event_type === 'COMMAND_AVAILABLE' && row.status === 'PENDING')).toBe(true);
  });
});

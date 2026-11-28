import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
vi.mock('@/realtime/device-gateway', () => ({ sendDeviceNotification: vi.fn() }));
import { closeDatabase, getDatabase, initializeDatabase, schema } from '@/db';
import { sendDeviceNotification } from '@/realtime/device-gateway';
import { dispatchPendingCommandOutboxBatch, OUTBOX_DISPATCH_CONCURRENCY } from './outbox-dispatcher';

describe.runIf(process.env.TAKE_DOWN_OUTBOX_SQL_TEST === '1')('outbox SQL claim waves and ownership', () => {
  beforeAll(initializeDatabase);
  afterAll(closeDatabase);
  beforeEach(async () => {
    await getDatabase().delete(schema.commandOutbox);
    vi.mocked(sendDeviceNotification).mockReset();
  });
  it('claims bounded waves once per batch and persists independent outcomes', async () => {
    const db = getDatabase();
    const ids = Array.from({ length: 19 }, () => randomUUID());
    await db.insert(schema.commandOutbox).values(ids.map((id, index) => ({ id, screen_id: randomUUID(), event_type: 'COMMAND_AVAILABLE', reason: String(index) })));
    let active = 0, maximum = 0;
    let release: () => void = () => undefined;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(sendDeviceNotification).mockImplementation(async () => {
      active++; maximum = Math.max(maximum, active);
      await barrier;
      active--;
      return 1;
    });
    const running = dispatchPendingCommandOutboxBatch({ force: true, batchSize: 19 });
    let outcome: Awaited<ReturnType<typeof dispatchPendingCommandOutboxBatch>> | undefined;
    try {
      await vi.waitFor(() => expect(active).toBe(OUTBOX_DISPATCH_CONCURRENCY));
    } finally { release(); outcome = await running; }
    expect(outcome).toMatchObject({ claimed: 19, dispatched: 19, deferred: 0, failed: 0 });
    expect(maximum).toBe(OUTBOX_DISPATCH_CONCURRENCY);
    const rows = await db.select().from(schema.commandOutbox);
    expect(rows.every(row => row.status === 'DISPATCHED' && row.attempt_count === 1)).toBe(true);
  });
  it('does not overwrite a reclaimed row or count a stale success as dispatched', async () => {
    const db = getDatabase(), id = randomUUID();
    await db.insert(schema.commandOutbox).values({ id, screen_id: randomUUID(), event_type: 'COMMAND_AVAILABLE' });
    vi.mocked(sendDeviceNotification).mockImplementation(async () => {
      await db.update(schema.commandOutbox).set({ updated_at: new Date(Date.now() + 60_000), last_error: 'new owner' }).where(eq(schema.commandOutbox.id, id));
      return 1;
    });
    expect(await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })).toMatchObject({ dispatched: 0 });
    const [row] = await db.select().from(schema.commandOutbox).where(eq(schema.commandOutbox.id, id));
    expect(row).toMatchObject({ status: 'DISPATCHING', last_error: 'new owner', attempt_count: 0 });
  });

  it('keeps unavailable recipients retryable and counts exhausted work separately', async () => {
    const db = getDatabase();
    await db.insert(schema.commandOutbox).values([1, 5].map(max_attempts => ({
      screen_id: randomUUID(), event_type: 'COMMAND_AVAILABLE', max_attempts,
    })));
    vi.mocked(sendDeviceNotification).mockRejectedValue(new Error('routing unavailable'));
    expect(await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 10 }))
      .toMatchObject({ claimed: 2, dispatched: 0, deferred: 1, failed: 1 });
    const rows = await db.select().from(schema.commandOutbox);
    expect(rows.map(row => row.status).sort()).toEqual(['FAILED', 'PENDING']);
    expect(rows.every(row => row.attempt_count === 1)).toBe(true);
  });

  it('uses an available worker for recipients beyond the first eight while the first send is blocked', async () => {
    const db = getDatabase();
    const screenIds = Array.from({ length: 12 }, () => randomUUID());
    await db.insert(schema.commandOutbox).values(screenIds.map((screen_id, index) => ({
      screen_id, event_type: 'COMMAND_AVAILABLE', priority: 100 - index,
    })));
    let release: () => void = () => undefined;
    const blocked = new Promise<number>(resolve => { release = () => resolve(0); });
    const delivered = new Set<string>();
    vi.mocked(sendDeviceNotification).mockImplementation(async id => {
      if (id === screenIds[0]) return blocked;
      delivered.add(id);
      return 1;
    });
    const running = dispatchPendingCommandOutboxBatch({ force: true, batchSize: 12 });
    try {
      await vi.waitFor(() => expect(delivered.has(screenIds[11])).toBe(true), { timeout: 500 });
    } finally {
      release();
      await running;
    }
  });
});

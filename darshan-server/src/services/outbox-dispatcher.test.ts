vi.mock('@/services/database-time-health',()=>({assertDatabaseTimeHealthy:vi.fn(async()=>{})}));
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  transaction: vi.fn(),
  registerDatabaseShutdownHook: vi.fn(),
  warn: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
}));

vi.mock('@/config', () => ({
  config: {
    OUTBOX_DISPATCH_ENABLED: true,
    REALTIME_SYNC_ENABLED: true,
    OUTBOX_DISPATCH_INTERVAL_MS: 10,
    OUTBOX_DISPATCH_LEASE_MS: 60_000,
    OUTBOX_DISPATCH_BATCH_SIZE: 10,
  },
}));

vi.mock('@/db', () => ({
  getDatabase: () => ({ transaction: mocks.transaction, update: mocks.update }),
  registerDatabaseShutdownHook: mocks.registerDatabaseShutdownHook,
  schema: {
    commandOutbox: {
      id: 'id',
      status: 'status',
      attempt_count: 'attempt_count',
      max_attempts: 'max_attempts',
      payload: 'payload',
      screen_id: 'screen_id',
      updated_at: 'updated_at',
    },
  },
}));

vi.mock('@/observability/metrics', () => ({ recordOutboxDispatch: vi.fn() }));
vi.mock('@/realtime/device-gateway', () => ({ sendDeviceNotification: vi.fn() }));
vi.mock('@/utils/logger', () => ({ createLogger: () => ({ warn: mocks.warn }) }));

import { dispatchPendingCommandOutboxBatch, OUTBOX_DISPATCH_CONCURRENCY, startOutboxDispatcher, stopOutboxDispatcher } from './outbox-dispatcher';
import { sendDeviceNotification } from '@/realtime/device-gateway';

describe('outbox dispatcher lifecycle', () => {
  afterEach(async () => {
    await stopOutboxDispatcher();
    vi.useRealTimers();
    mocks.execute.mockReset();
    mocks.transaction.mockReset();
    mocks.warn.mockReset();
    mocks.update.mockReset();
    mocks.set.mockReset();
    mocks.where.mockReset();
    vi.mocked(sendDeviceNotification).mockReset();
  });

  it('serializes ticks and waits for the active database operation during shutdown', async () => {
    vi.useFakeTimers();
    let resolveClaim: ((value: { rows: [] }) => void) | undefined;
    const claim = new Promise<{ rows: [] }>((resolve) => {
      resolveClaim = resolve;
    });
    mocks.execute.mockReturnValue(claim);
    mocks.transaction.mockImplementation(async (callback: (tx: { execute: typeof mocks.execute }) => unknown) =>
      callback({ execute: mocks.execute })
    );

    try {
      expect(startOutboxDispatcher()).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      expect(mocks.transaction).toHaveBeenCalledTimes(OUTBOX_DISPATCH_CONCURRENCY);
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.transaction).toHaveBeenCalledTimes(OUTBOX_DISPATCH_CONCURRENCY);
      let stopped = false;
      const stopping = stopOutboxDispatcher().then(() => { stopped = true; });
      await Promise.resolve();
      expect(stopped).toBe(false);
      resolveClaim?.({ rows: [] });
      await stopping;
      expect(stopped).toBe(true);
    } finally {
      // Failed assertions must not strand the real drain behind our barrier.
      resolveClaim?.({ rows: [] });
      await stopOutboxDispatcher();
    }
  });

  it('registers its drain function with the database lifecycle', () => {
    expect(mocks.registerDatabaseShutdownHook).toHaveBeenCalledWith(
      'outbox-dispatcher',
      expect.any(Function)
    );
  });

  it('dispatches healthy recipients while an earlier recipient is blocked (TD-49)', async () => {
    let release: () => void = () => undefined;
    const blocked = new Promise<number>(resolve => { release = () => resolve(0); });
    const rows = ['offline', 'healthy'].map((id) => ({ id, screen_id: id,
      event_type: 'COMMAND_AVAILABLE', payload: {}, attempt_count: 0, max_attempts: 5, updated_at: new Date() }));
    mocks.transaction.mockImplementation(async callback => callback({ execute: mocks.execute }));
    mocks.execute.mockResolvedValueOnce({ rows: [rows[0]] }).mockResolvedValueOnce({ rows: [rows[1]] }).mockResolvedValue({ rows: [] });
    mocks.update.mockReturnValue({ set: mocks.set });
    mocks.set.mockReturnValue({ where: mocks.where });
    mocks.where.mockReturnValue({ returning: async () => [{ id: 'updated' }] });
    vi.mocked(sendDeviceNotification).mockImplementation(async (id) => id === 'offline' ? blocked : 1);
    const dispatch = dispatchPendingCommandOutboxBatch();
    try {
      await vi.waitFor(() => expect(sendDeviceNotification).toHaveBeenCalledWith('healthy', 'COMMAND_AVAILABLE', expect.anything()), { timeout: 100 });
    } finally {
      release();
      await dispatch;
    }
  });

  it('bounds a stuck send and ignores its late success', async () => {
    vi.useFakeTimers();
    const row = { id: 'stuck', screen_id: 'stuck', event_type: 'COMMAND_AVAILABLE', payload: {}, attempt_count: 0, max_attempts: 5, updated_at: new Date() };
    mocks.transaction.mockImplementation(async callback => callback({ execute: mocks.execute }));
    mocks.execute.mockResolvedValueOnce({ rows: [row] }).mockResolvedValue({ rows: [] });
    mocks.update.mockReturnValue({ set: mocks.set });
    mocks.set.mockReturnValue({ where: mocks.where });
    mocks.where.mockReturnValue({ returning: async () => [{ id: 'updated' }] });
    let release: (value: number) => void = () => undefined;
    vi.mocked(sendDeviceNotification).mockReturnValue(new Promise(resolve => { release = resolve; }));
    const dispatch = dispatchPendingCommandOutboxBatch();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await dispatch).toMatchObject({ claimed: 1, dispatched: 0, deferred: 1, failed: 0 });
    expect(mocks.set).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'PENDING', last_error: 'Realtime delivery deadline exceeded' }));
    release(1);
    await Promise.resolve();
    expect(mocks.set).toHaveBeenCalledTimes(1);
  });
});

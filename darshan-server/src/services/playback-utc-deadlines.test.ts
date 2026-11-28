import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { initializeDatabase, getDatabase, closeDatabase, schema } from '@/db';
vi.mock('@/config', async (original) => {
  const actual = await original<typeof import('@/config')>();
  const secondary = process.env.TAKE_DOWN_UTC_DATABASE_URL;
  if (process.env.TAKE_DOWN_UTC_SQL_TEST === '1') {
    if (!secondary)
      throw new Error(
        'TAKE_DOWN_UTC_DATABASE_URL must select a separate dedicated test database for the forked TZ suite'
      );
    const { assertDedicatedTestDatabase } = await import('@/db/test-database-safety');
    assertDedicatedTestDatabase(secondary, 'UTC deadline test');
    const primary = new URL(actual.config.DATABASE_URL),
      dedicated = new URL(secondary);
    if (
      `${primary.hostname}:${primary.port || 5432}${primary.pathname}` ===
      `${dedicated.hostname}:${dedicated.port || 5432}${dedicated.pathname}`
    )
      throw new Error('Forked UTC deadline tests require a database separate from DATABASE_URL');
  }
  return {
    ...actual,
    config: {
      ...actual.config,
      DATABASE_URL: secondary ?? actual.config.DATABASE_URL,
      OUTBOX_DISPATCH_LEASE_MS: 2000,
      OUTBOX_DISPATCH_INTERVAL_MS: 2000,
    },
  };
});
vi.mock('@/realtime/device-gateway', () => ({ sendDeviceNotification: vi.fn() }));
vi.mock('./ordinary-authority-epoch', () => ({
  ordinaryAuthorityEnabled: () => true,
  assertOrdinaryAuthorityReady: async () => ({
    deployment_id: 'utc-test',
    generation: '1',
    epoch: '11111111-1111-4111-8111-111111111168',
  }),
}));
vi.mock('./playback-control', () => ({
  capturePlaybackControlInTransaction: vi.fn(async () => {
    throw new Error('injected failure after lease claim');
  }),
  resolveDefaultMediaControl: vi.fn(),
}));
import { sendDeviceNotification } from '@/realtime/device-gateway';
import { capturePlaybackControlInTransaction } from './playback-control';
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';
import { dispatchPendingCommandOutboxBatch } from './outbox-dispatcher';

const originalTimezone = process.env.TZ;
for (const timezone of ['UTC', 'Asia/Kolkata']) {
  describe.runIf(process.env.TAKE_DOWN_UTC_SQL_TEST === '1')(
    `UTC lease and retry deadlines (same process ${timezone})`,
    () => {
      afterAll(async () => {
        await closeDatabase();
        if (originalTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimezone;
      });
      beforeEach(async () => {
        process.env.TZ = timezone;
        expect(new Date().getTimezoneOffset()).toBe(timezone === 'UTC' ? 0 : -330);
        await initializeDatabase();
        await getDatabase().execute(sql`DELETE FROM playback_authority`);
        await getDatabase().delete(schema.commandOutbox);
        vi.mocked(sendDeviceNotification).mockReset();
        vi.mocked(capturePlaybackControlInTransaction).mockClear();
      });
      const outbox = async (status = 'PENDING') => {
        const id = randomUUID();
        await getDatabase().execute(sql`INSERT INTO command_outbox(id,screen_id,event_type,status)
    VALUES(${id},${randomUUID()},'COMMAND_AVAILABLE',${status})`);
        return id;
      };
      it('stores a30-second recoverable authority lease rather than local wall time', async () => {
        const id = randomUUID();
        await getDatabase().execute(
          sql`INSERT INTO screens(id,name) VALUES(${id},'UTC lease fixture')`
        );
        expect(await reconcilePlaybackAuthorityBatch(1, id)).toMatchObject({ checked: 0 });
        const row = (
          await getDatabase()
            .execute(sql`SELECT extract(epoch FROM reconciliation_lease_until-(now() AT TIME ZONE 'UTC')) remaining
      FROM playback_authority WHERE screen_id=${id}`)
        ).rows[0];
        expect(Number(row.remaining)).toBeGreaterThan(25);
        expect(Number(row.remaining)).toBeLessThanOrEqual(31);
      });
      it('reclaims an authority lease only after the actual database wall clock crosses it', async () => {
        const id = randomUUID();
        await getDatabase().execute(
          sql`INSERT INTO screens(id,name) VALUES(${id},'UTC reclaim fixture')`
        );
        await getDatabase().execute(
          sql`UPDATE playback_authority SET reconciliation_lease_until=(now() AT TIME ZONE 'UTC')+interval '300 milliseconds' WHERE screen_id=${id}`
        );
        await reconcilePlaybackAuthorityBatch(1, id);
        expect(capturePlaybackControlInTransaction).not.toHaveBeenCalled();
        await getDatabase().execute(sql`SELECT pg_sleep(0.35)`);
        await reconcilePlaybackAuthorityBatch(1, id);
        expect(capturePlaybackControlInTransaction).toHaveBeenCalledTimes(1);
      });
      it('does not dispatch a future available_at before its actual deadline', async () => {
        const id = await outbox();
        await getDatabase().execute(
          sql`UPDATE command_outbox SET available_at=(now() AT TIME ZONE 'UTC')+interval '2 seconds' WHERE id=${id}`
        );
        vi.mocked(sendDeviceNotification).mockResolvedValue(1);
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 0 });
        expect(sendDeviceNotification).not.toHaveBeenCalled();
        await getDatabase().execute(sql`SELECT pg_sleep(2.1)`);
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 1, dispatched: 1 });
      });
      it('preserves a real deferred next_attempt deadline across dispatcher batches', async () => {
        await outbox();
        vi.mocked(sendDeviceNotification).mockResolvedValue(0);
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 1, deferred: 1 });
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 0 });
        await getDatabase().execute(sql`SELECT pg_sleep(2.1)`);
        vi.mocked(sendDeviceNotification).mockResolvedValue(1);
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 1, dispatched: 1 });
      });
      it('stores claim timestamps in UTC and completes their CAS after the SQL round trip', async () => {
        const id = await outbox();
        let drift = Infinity;
        vi.mocked(sendDeviceNotification).mockImplementation(async () => {
          const row = (
            await getDatabase().execute(
              sql`SELECT abs(extract(epoch FROM updated_at-(now() AT TIME ZONE 'UTC'))) drift FROM command_outbox WHERE id=${id}`
            )
          ).rows[0];
          drift = Number(row.drift);
          return 1;
        });
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 1, dispatched: 1 });
        expect(drift).toBeLessThan(2);
        expect(
          (
            await getDatabase().execute(
              sql`SELECT status,attempt_count FROM command_outbox WHERE id=${id}`
            )
          ).rows[0]
        ).toMatchObject({ status: 'DISPATCHED', attempt_count: 1 });
      });
      it('does not prematurely reclaim an outbox claim and recovers after real lease expiry', async () => {
        const id = await outbox('DISPATCHING');
        await getDatabase().execute(
          sql`UPDATE command_outbox SET updated_at=(now() AT TIME ZONE 'UTC')-interval '500 milliseconds' WHERE id=${id}`
        );
        vi.mocked(sendDeviceNotification).mockResolvedValue(1);
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 0 });
        await getDatabase().execute(sql`SELECT pg_sleep(1.6)`);
        expect(
          await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
        ).toMatchObject({ claimed: 1, dispatched: 1 });
      });
      it('fences outcomes using the exact DB claim identity even if a driver decodes timestamp as a shifted Date', async () => {
        const id = await outbox(),
          db = getDatabase(),
          original = db.transaction.bind(db);
        const transaction = vi.spyOn(db, 'transaction').mockImplementation((async (callback: any) =>
          original(async (tx) => {
            const execute = tx.execute.bind(tx);
            tx.execute = (async (query: any) => {
              const result = await execute(query);
              for (const row of result.rows) if (row.id === id) row.updated_at = new Date(0);
              return result;
            }) as typeof tx.execute;
            return callback(tx);
          })) as typeof db.transaction);
        vi.mocked(sendDeviceNotification).mockResolvedValue(1);
        try {
          expect(
            await dispatchPendingCommandOutboxBatch({ force: true, batchSize: 1 })
          ).toMatchObject({ claimed: 1, dispatched: 1 });
        } finally {
          transaction.mockRestore();
        }
        expect(
          (await db.execute(sql`SELECT status FROM command_outbox WHERE id=${id}`)).rows[0].status
        ).toBe('DISPATCHED');
      });
    }
  );
}

import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, initializeDatabase, schema } from '@/db';
import { config } from '@/config';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { acknowledgeDeviceCommand, claimDeviceCommands } from './command-lifecycle-service';

const originalTimezone = process.env.TZ;
for (const timezone of ['UTC', 'Asia/Kolkata', 'Etc/GMT+8'])
  describe.runIf(process.env.TAKE_DOWN_COMMAND_UTC_TEST === '1')(
    `real command lifecycle UTC boundaries (${timezone})`,
    () => {
      beforeEach(async () => {
        process.env.TZ = timezone;
        expect(new Date().getTimezoneOffset()).toBe(
          timezone === 'UTC' ? 0 : timezone === 'Asia/Kolkata' ? -330 : 480
        );
        assertDedicatedTestDatabase(config.DATABASE_URL, 'Command UTC fixture');
        await initializeDatabase();
      });
      afterAll(async () => {
        await closeDatabase();
        if (originalTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimezone;
      });
      async function fixture(overrides: Partial<typeof schema.deviceCommands.$inferInsert> = {}) {
        const db = getDatabase(),
          screen = randomUUID(),
          id = randomUUID();
        await db.insert(schema.screens).values({ id: screen, name: 'command UTC fixture' });
        await db
          .insert(schema.deviceCommands)
          .values({
            id,
            screen_id: screen,
            type: 'REFRESH',
            created_by: randomUUID(),
            expires_at: new Date(Date.now() + 3600_000),
            ...overrides,
          });
        return {
          db,
          screen,
          id,
          row: async () =>
            (
              await db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.id, id))
            )[0],
        };
      }
      async function waitUntilDatabase(instant: Date) {
        // Wait for actual UTC database wall time, not an inflated fake deadline.
        const limit = Date.now() + 2000;
        while (Date.now() < limit) {
          const r = await getDatabase().execute(
            sql`SELECT (clock_timestamp() >= ${instant.toISOString()}::timestamptz) AS elapsed`
          );
          if (r.rows[0].elapsed) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('Dedicated DB clock did not reach fixture deadline within2s');
      }
      it('claims a genuinely future command and preserves UTC expiry/lease on the typed return', async () => {
        const expiry = new Date(Date.now() + 60_000),
          f = await fixture({ expires_at: expiry }),
          start = Date.now();
        const claimed = await claimDeviceCommands(f.screen);
        expect(claimed).toHaveLength(1);
        expect(claimed[0].expiresAt?.toISOString()).toBe(expiry.toISOString());
        expect(claimed[0].leaseExpiresAt!.getTime()).toBeGreaterThanOrEqual(
          start + config.COMMAND_LEASE_MS
        );
        expect(claimed[0].leaseExpiresAt!.getTime()).toBeLessThanOrEqual(
          Date.now() + config.COMMAND_LEASE_MS
        );
        expect(await f.row()).toMatchObject({ status: 'SENT', attempt_count: 1 });
      });
      it('expires a genuinely elapsed command without delivery', async () => {
        const f = await fixture({ expires_at: new Date(Date.now() - 60_000) });
        expect(await claimDeviceCommands(f.screen)).toEqual([]);
        expect((await f.row()).status).toBe('EXPIRED');
      });
      it('does not revoke an active lease or its valid ACK token', async () => {
        const token = randomUUID(),
          f = await fixture({
            status: 'SENT',
            delivery_token: token,
            claimed_at: new Date(),
            lease_expires_at: new Date(Date.now() + 30_000),
          });
        expect(await claimDeviceCommands(f.screen)).toEqual([]);
        expect((await f.row()).status).toBe('SENT');
        expect(
          await acknowledgeDeviceCommand(f.screen, f.id, { delivery_token: token, success: true })
        ).toMatchObject({ status: 'COMPLETED' });
      });
      it('reclaims only after real lease expiry and fences old ACK while accepting the replacement token', async () => {
        const token = randomUUID(),
          deadline = new Date(Date.now() + 350),
          f = await fixture({
            status: 'SENT',
            delivery_token: token,
            claimed_at: new Date(),
            lease_expires_at: deadline,
            expires_at: new Date(Date.now() + 24 * 3600_000),
          });
        expect(await claimDeviceCommands(f.screen)).toEqual([]);
        await waitUntilDatabase(deadline);
        const [claimed] = await claimDeviceCommands(f.screen);
        expect(claimed).toBeDefined();
        expect(claimed.deliveryToken).not.toBe(token);
        await expect(
          acknowledgeDeviceCommand(f.screen, f.id, { delivery_token: token })
        ).rejects.toMatchObject({ statusCode: 404 });
        expect(
          await acknowledgeDeviceCommand(f.screen, f.id, {
            delivery_token: claimed.deliveryToken!,
            success: true,
          })
        ).toMatchObject({ status: 'COMPLETED' });
      });
      it('uses UTC for legacy claimed_at fallback and never steals an unelapsed legacy lease', async () => {
        const deadline = new Date(Date.now() + 350),
          f = await fixture({
            status: 'SENT',
            delivery_token: randomUUID(),
            claimed_at: new Date(deadline.getTime() - config.COMMAND_LEASE_MS),
            lease_expires_at: null,
            expires_at: new Date(Date.now() + 24 * 3600_000),
          });
        expect(await claimDeviceCommands(f.screen)).toEqual([]);
        await waitUntilDatabase(deadline);
        expect(await claimDeviceCommands(f.screen)).toHaveLength(1);
      });
      it('reclaims an elapsed lease while keeping its genuinely future command eligible', async () => {
        const f = await fixture({
          status: 'SENT',
          delivery_token: randomUUID(),
          claimed_at: new Date(Date.now() - 60_000),
          lease_expires_at: new Date(Date.now() - 1000),
        });
        expect(await claimDeviceCommands(f.screen)).toHaveLength(1);
        expect((await f.row()).status).toBe('SENT');
      });
    }
  );

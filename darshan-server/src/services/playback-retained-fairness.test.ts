import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, initializeDatabase } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { seedTestData } from '@/test/helpers';

// Isolate the supported legacy retained-repair path, not the selector, writer,
// retry policy or database. No protected-witness/renderer claim is made here.
vi.mock('./ordinary-authority-epoch', () => ({ ordinaryAuthorityEnabled: () => false,
  assertOrdinaryAuthorityReady: async () => { throw new Error('Unexpected authority channel in fairness fixture'); } }));
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';

describe.runIf(process.env.TAKE_DOWN_RETAINED_FAIRNESS_TEST === '1')('bounded retained repair fairness (TD59)', () => {
  beforeAll(async () => {
    assertDedicatedTestDatabase(process.env.DATABASE_URL!, 'Retained fairness fixture');
    await initializeDatabase(); await seedTestData();
  });
  afterAll(closeDatabase);

  it('backs off an oldest failing target, repairs later healthy work, and skips the capped target without false confirmation', async () => {
    const db = getDatabase(), screen = randomUUID(), failing = randomUUID(), healthy = randomUUID(), later = randomUUID();
    const operations = [failing, healthy, later], prefix = `retained-fairness:${randomUUID()}:`;
    const name = `qa_fairness_${screen.replaceAll('-', '')}`;
    const nowText = async () => String((await db.execute(sql`SELECT (clock_timestamp() AT TIME ZONE 'UTC')::text AS value`)).rows[0].value);
    const state = async (operation: string) => (await db.execute(sql`SELECT attempts,status,command_id,generation,required_revision::text,
      provenance,is_current_generation FROM playback_transition_targets WHERE operation_id=${operation} AND screen_id=${screen} AND generation=0`)).rows[0];
    const commandRows = async () => (await db.execute(sql`SELECT id,status,payload,desired_snapshot_id FROM device_commands WHERE screen_id=${screen} ORDER BY created_at,id`)).rows;
    try {
      await db.execute(sql`INSERT INTO screens(id,name) VALUES(${screen},'Owned retained fairness fixture')`);
      for (const [index, operation] of operations.entries()) {
        await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,reason,committed_at)
          VALUES(${operation},${prefix+index},ARRAY[${randomUUID()}::uuid],${randomUUID()},'Immutable fairness audit',
            (now() AT TIME ZONE 'UTC')-interval '10 days')`);
        await db.execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance,next_attempt_at)
          SELECT ${operation},${screen},0,revision,'["owned fairness fixture"]'::jsonb,
            (now() AT TIME ZONE 'UTC')+(${index === 0 ? -2 : index === 1 ? -1 : 1}*interval '1 day')
          FROM playback_authority WHERE screen_id=${screen}`);
      }
      const audit = (await db.execute(sql`SELECT * FROM playback_transitions WHERE id=ANY(${sql.param(operations)}::uuid[]) ORDER BY id`)).rows;
      // A database fault in one actual command INSERT, not a fake worker or
      // network outage. Healthy writes still execute the complete real writer.
      await db.execute(sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.payload->>'operation_id'='${failing}' THEN RAISE EXCEPTION 'owned target-specific command write fault'; END IF;
        RETURN NEW; END $$`));
      await db.execute(sql.raw(`CREATE TRIGGER ${name} BEFORE INSERT ON device_commands FOR EACH ROW EXECUTE FUNCTION ${name}()`));

      const assertAttempt = async (attempt: number) => {
        const before = await nowText();
        expect(await reconcilePlaybackAuthorityBatch(1, screen)).toMatchObject({ repaired: 0 });
        const after = await nowText(), seconds = Math.min(300, 30 * 2 ** (attempt - 1));
        expect(await state(failing)).toMatchObject({ attempts: attempt, status: 'PENDING', command_id: null, generation: 0, is_current_generation: true });
        const timing = (await db.execute(sql`SELECT next_attempt_at > (clock_timestamp() AT TIME ZONE 'UTC') AS future,
          next_attempt_at >= ${before}::timestamp + (${seconds} * interval '1 second')
          AND next_attempt_at <= ${after}::timestamp + (${seconds} * interval '1 second') AS exact_backoff
          FROM playback_transition_targets WHERE operation_id=${failing} AND screen_id=${screen}`)).rows[0];
        expect(timing).toMatchObject({ future: true, exact_backoff: true });
      };
      // LIMIT1 plus distinct due dates proves the oldest target really failed
      // first. Its committed claim/backoff survives its writer's rollback.
      await assertAttempt(1);
      expect(await state(healthy)).toMatchObject({ attempts: 0, status: 'PENDING', command_id: null });
      expect(await commandRows()).toHaveLength(0);
      expect((await db.execute(sql`SELECT count(*)::int AS count FROM device_desired_state WHERE screen_id=${screen}`)).rows[0].count).toBe(0);

      expect(await reconcilePlaybackAuthorityBatch(1, screen)).toMatchObject({ repaired: 1 });
      expect(await state(failing)).toMatchObject({ attempts: 1, status: 'PENDING', command_id: null });
      const healthyTarget = await state(healthy);
      expect(healthyTarget).toMatchObject({ attempts: 1, status: 'PENDING', command_id: expect.any(String) });
      let commands = await commandRows();
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({ id: healthyTarget.command_id, status: 'PENDING', desired_snapshot_id: null,
        payload: { operation_id: healthy, generation: 0, reason: 'AUTHORITY_RECONCILIATION' } });
      expect((await db.execute(sql`SELECT status FROM command_outbox WHERE command_id=${healthyTarget.command_id}`)).rows).toEqual([{ status: 'PENDING' }]);
      expect(await reconcilePlaybackAuthorityBatch(2, screen)).toMatchObject({ repaired: 0 });
      expect((await state(failing)).attempts).toBe(1); // No immediate backoff bypass.
      expect(await commandRows()).toEqual(commands);

      // Test-controlled eligibility resets exercise the fixed five-attempt cap
      // without sleeping or claiming a long-running outage/soak qualification.
      for (let attempt = 2; attempt <= 5; attempt++) {
        await db.execute(sql`UPDATE playback_transition_targets SET next_attempt_at=(now() AT TIME ZONE 'UTC')-interval '2 days'
          WHERE operation_id=${failing} AND screen_id=${screen}`);
        await assertAttempt(attempt);
      }
      await db.execute(sql`UPDATE playback_transition_targets SET next_attempt_at=(now() AT TIME ZONE 'UTC')-interval '2 days'
        WHERE operation_id=${failing} AND screen_id=${screen}`);
      await db.execute(sql`UPDATE playback_transition_targets SET next_attempt_at=(now() AT TIME ZONE 'UTC')-interval '1 day'
        WHERE operation_id=${later} AND screen_id=${screen}`);
      expect(await reconcilePlaybackAuthorityBatch(1, screen)).toMatchObject({ repaired: 1 });
      expect(await state(failing)).toMatchObject({ attempts: 5, status: 'PENDING', command_id: null });
      expect(await state(later)).toMatchObject({ attempts: 1, status: 'PENDING', command_id: expect.any(String) });
      commands = await commandRows();
      expect(commands).toHaveLength(2);
      expect(commands.map(command => (command.payload as any).operation_id).sort()).toEqual([healthy, later].sort());
      expect(commands.every(command => command.status === 'PENDING' && command.desired_snapshot_id === null)).toBe(true);
      expect((await db.execute(sql`SELECT count(*)::int AS count FROM command_outbox WHERE screen_id=${screen}`)).rows[0].count).toBe(2);
      expect((await db.execute(sql`SELECT count(*)::int AS count FROM playback_transition_receipts WHERE operation_id=ANY(${sql.param(operations)}::uuid[])`)).rows[0].count).toBe(0);
      expect((await db.execute(sql`SELECT * FROM playback_transitions WHERE id=ANY(${sql.param(operations)}::uuid[]) ORDER BY id`)).rows).toEqual(audit);
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${name} ON device_commands`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${name}()`));
      // Only this dedicated fixture's namespace/Screen is removed. This is not
      // a history-retention or compaction policy for application data.
      await db.transaction(async tx => {
        await tx.execute(sql`DELETE FROM playback_transition_targets WHERE operation_id=ANY(${sql.param(operations)}::uuid[])`);
        await tx.execute(sql`DELETE FROM playback_transitions WHERE id=ANY(${sql.param(operations)}::uuid[])`);
        await tx.execute(sql`DELETE FROM command_outbox WHERE screen_id=${screen}`);
        await tx.execute(sql`DELETE FROM device_command_status_history WHERE command_id IN(SELECT id FROM device_commands WHERE screen_id=${screen})`);
        await tx.execute(sql`DELETE FROM device_commands WHERE screen_id=${screen}`);
        await tx.execute(sql`DELETE FROM device_desired_state WHERE screen_id=${screen}`);
        await tx.execute(sql`DELETE FROM playback_authority WHERE screen_id=${screen}`);
        await tx.execute(sql`DELETE FROM screens WHERE id=${screen}`);
      });
    }
  }, 15000);
});

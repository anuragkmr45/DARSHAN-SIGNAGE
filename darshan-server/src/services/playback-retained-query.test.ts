import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, getDatabasePool, initializeDatabase } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { seedTestData } from '@/test/helpers';

// Only the authority-channel mode is isolated. The target SQL, PostgreSQL
// planner, command writer and retained repair path are production code.
vi.mock('./ordinary-authority-epoch', () => ({ ordinaryAuthorityEnabled: () => false,
  assertOrdinaryAuthorityReady: async () => { throw new Error('Unexpected authority channel in retained-query fixture'); } }));
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';

describe.runIf(process.env.TAKE_DOWN_RETAINED_QUERY_TEST === '1')('retained current-target query work (TD59)', () => {
  beforeAll(async () => {
    assertDedicatedTestDatabase(process.env.DATABASE_URL!, 'Retained-query fixture');
    await initializeDatabase(); await seedTestData();
  });
  afterAll(closeDatabase);

  it('claims a current CONTROL_ACCEPTED target without walking superseded pending generations', async () => {
    const db = getDatabase(), pool = getDatabasePool()!, screen = randomUUID(), prefix = `retained-query:${randomUUID()}:`;
    try {
    await db.execute(sql`INSERT INTO screens(id,name) VALUES(${screen},'Owned retained-query fixture')`);
    await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,reason,committed_at,latest_generation)
      SELECT gen_random_uuid(),${prefix}||n,ARRAY[gen_random_uuid()],gen_random_uuid(),
        'Retained query audit',(now() AT TIME ZONE 'UTC')-interval '30 days',5
      FROM generate_series(1,1000) n`);
    const operations = (await db.execute(sql`SELECT id FROM playback_transitions WHERE operation_key LIKE ${prefix+'%'} ORDER BY operation_key`)).rows;
    const active = String(operations[0].id);
    await db.execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance,status,next_attempt_at)
      SELECT operation.id,${screen}::uuid,generation,0,'["owned retained-query fixture"]'::jsonb,
        CASE WHEN generation<5 THEN 'PENDING' WHEN operation.id=${active} THEN 'CONTROL_ACCEPTED' ELSE 'RENDERER_APPLIED' END,
        CASE WHEN generation<5 THEN (now() AT TIME ZONE 'UTC')-interval '30 days' ELSE (now() AT TIME ZONE 'UTC')+interval '1 day' END
      FROM playback_transitions operation CROSS JOIN generate_series(0,5) generation WHERE operation.operation_key LIKE ${prefix+'%'}`);
    await db.execute(sql`ANALYZE playback_transitions`); await db.execute(sql`ANALYZE playback_transition_targets`);

    let captured: { text: string; values: unknown[] } | undefined;
    const original = pg.Client.prototype.query;
    const observer = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: any, ...args: any[]) {
      const query = args[0], text = typeof query === 'string' ? query : query?.text;
      if (text?.includes('UPDATE playback_transition_targets target SET next_attempt_at') && text.includes('FOR UPDATE OF target SKIP LOCKED')) {
        captured = { text, values: [...(typeof query === 'string' ? args[1] ?? [] : query.values ?? args[1] ?? [])] };
      }
      return (original as any).apply(this, args);
    } as any);
    try {
      // Capture the actual worker claim, not a hand-maintained copy of SQL.
      expect(await reconcilePlaybackAuthorityBatch(1)).toMatchObject({ repaired: 0 });
    } finally { observer.mockRestore(); }
    expect(captured, 'production target claim must have executed').toBeDefined();
    await db.execute(sql`UPDATE playback_transition_targets SET next_attempt_at=(now() AT TIME ZONE 'UTC')-interval '1 second'
      WHERE operation_id=${active} AND generation=5`);

    const client = await pool.connect();
    let plan: any;
    try {
      await client.query('BEGIN');
      const explained = await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+captured!.text, captured!.values);
      plan = explained.rows[0]['QUERY PLAN'][0];
    } finally { await client.query('ROLLBACK'); client.release(); }
    const targetScans: any[] = [];
    const visit = (node: any) => {
      if (node['Relation Name'] === 'playback_transition_targets' && /Scan/.test(node['Node Type'])) targetScans.push(node);
      for (const child of node.Plans ?? []) visit(child);
    };
    visit(plan.Plan);
    const targetVisits = targetScans.reduce((sum, node) => sum +
      ((node['Actual Rows'] ?? 0)+(node['Rows Removed by Filter'] ?? 0)+(node['Rows Removed by Index Recheck'] ?? 0))*(node['Actual Loops'] ?? 1), 0);
    const summary = { historical_pending: 5000, current_due: 1, target_row_visits: targetVisits,
      execution_ms: plan['Execution Time'], shared_hit_blocks: plan.Plan['Shared Hit Blocks'],
      target_scans: targetScans.map(node => ({ type: node['Node Type'], index: node['Index Name'], rows: node['Actual Rows'], removed: node['Rows Removed by Filter'] })) };
    console.info('RETAINED_QUERY_EVIDENCE '+JSON.stringify(summary));
    expect(plan.Plan['Actual Rows']).toBe(1);
    // Algorithmic row-work bound for this one-eligible-target fixture, not a
    // latency/capacity SLO or a substituted representative-site load profile.
    // One candidate read plus the claimed row's UPDATE lookup is sufficient.
    expect(targetVisits, JSON.stringify(summary)).toBeLessThanOrEqual(2);
    expect(await reconcilePlaybackAuthorityBatch(1)).toMatchObject({ repaired: 1 });
    expect((await db.execute(sql`SELECT count(*)::int AS count FROM playback_transition_targets target
      JOIN playback_transitions operation ON operation.id=target.operation_id WHERE operation.operation_key LIKE ${prefix+'%'}
      AND target.generation<5 AND (target.status<>'PENDING' OR target.attempts<>0)`)).rows[0].count).toBe(0);
    expect((await db.execute(sql`SELECT attempts,status FROM playback_transition_targets WHERE operation_id=${active} AND generation=5`)).rows[0])
      .toMatchObject({ attempts: 1, status: 'CONTROL_ACCEPTED' });
    } finally {
      // Remove only this disposable fixture, including after the baseline RED.
      // This is not production command/ledger retention tooling.
      await db.transaction(async tx => {
        await tx.execute(sql`DELETE FROM command_outbox WHERE command_id IN (SELECT id FROM device_commands WHERE screen_id=${screen})`);
        await tx.execute(sql`DELETE FROM device_command_status_history WHERE command_id IN (SELECT id FROM device_commands WHERE screen_id=${screen})`);
        await tx.execute(sql`DELETE FROM device_commands WHERE screen_id=${screen}`);
        await tx.execute(sql`DELETE FROM playback_transition_targets WHERE operation_id IN
          (SELECT id FROM playback_transitions WHERE operation_key LIKE ${prefix+'%'})`);
        await tx.execute(sql`DELETE FROM playback_transitions WHERE operation_key LIKE ${prefix+'%'}`);
        await tx.execute(sql`DELETE FROM playback_authority WHERE screen_id=${screen}`);
        await tx.execute(sql`DELETE FROM screens WHERE id=${screen}`);
      });
    }
  }, 30000);
});

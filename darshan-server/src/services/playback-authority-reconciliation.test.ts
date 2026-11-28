import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, getDatabasePool, initializeDatabase } from '@/db';
import { acceptPlaybackReceipt } from './playback-control-receipts';

const fixture = vi.hoisted(() => ({ failCommand: false, enabled: true, readyReads: 0 }));
vi.mock('./ordinary-authority-epoch', () => ({
  ordinaryAuthorityEnabled: () => fixture.enabled,
  assertOrdinaryAuthorityReady: async () => { fixture.readyReads++; return { deployment_id: 'worker-test', generation: '1', epoch: '11111111-1111-4111-8111-111111111168' }; },
}));
vi.mock('./command-lifecycle-service', async importOriginal => {
  const actual = await importOriginal<typeof import('./command-lifecycle-service')>();
  return { ...actual, createDeviceCommandsInTransaction: (...args: Parameters<typeof actual.createDeviceCommandsInTransaction>) => {
    if (fixture.failCommand) throw new Error('injected durable wake failure');
    return actual.createDeviceCommandsInTransaction(...args);
  } };
});
import { capturePlaybackControl } from './playback-control';
import { reconcilePlaybackAuthorityBatch, requestRetainedPlaybackRepair, SYSTEM_AUTHORITY_ACTOR } from './playback-authority-reconciliation';

describe.runIf(process.env.TAKE_DOWN_AUTHORITY_SQL_TEST === '1')('authority boundary and retained-target worker (real PostgreSQL)', () => {
  afterAll(closeDatabase);
  beforeEach(async () => {
    await initializeDatabase();
    // This suite is opt-in on our disposable dedicated DB, never an app DB.
    await getDatabase().execute(sql`DELETE FROM playback_authority`);
    await getDatabase().execute(sql`UPDATE playback_transition_targets SET next_attempt_at=now()+interval '1 day'`);
    fixture.failCommand = false;
    fixture.enabled = true; fixture.readyReads = 0;
  });
  const screen = async () => {
    const id = randomUUID();
    await getDatabase().execute(sql`INSERT INTO screens(id,name) VALUES(${id},'authority worker fixture')`);
    return id;
  };
  const commandCount = async (id: string) => Number((await getDatabase().execute(sql`SELECT count(*) FROM device_commands WHERE screen_id=${id}`)).rows[0].count);
  it.each([true, false])('marks a deleted current target MISSING without repair retry or authority capability (%s)', async (enabled) => {
    fixture.enabled = enabled;
    const id = await screen(), operation = randomUUID(), actor = randomUUID(), db = getDatabase();
    await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,reason,committed_at,latest_generation)
      VALUES(${operation},${operation},ARRAY[${randomUUID()}::uuid],${actor},'original deletion audit',now() AT TIME ZONE 'UTC',1)`);
    await db.execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance,status,attempts,next_attempt_at)
      VALUES(${operation},${id},0,1,'["historical"]'::jsonb,'PENDING',0,now() AT TIME ZONE 'UTC'),
        (${operation},${id},1,2,'["current"]'::jsonb,'CONTROL_ACCEPTED',5,(now() AT TIME ZONE 'UTC')+interval '1 day')`);
    const audit = (await db.execute(sql`SELECT * FROM playback_transitions WHERE id=${operation}`)).rows[0];
    await expect(db.transaction(async tx => {
      await tx.execute(sql`DELETE FROM screens WHERE id=${id}`);
      expect((await tx.execute(sql`SELECT status FROM playback_transition_targets
        WHERE operation_id=${operation} AND generation=1`)).rows[0].status).toBe('MISSING');
      throw new Error('rollback admitted Screen deletion');
    })).rejects.toThrow('rollback admitted Screen deletion');
    expect((await db.execute(sql`SELECT id FROM screens WHERE id=${id}`)).rows).toHaveLength(1);
    expect((await db.execute(sql`SELECT status FROM playback_transition_targets
      WHERE operation_id=${operation} AND generation=1`)).rows[0].status).toBe('CONTROL_ACCEPTED');
    await db.execute(sql`DELETE FROM screens WHERE id=${id}`);
    await reconcilePlaybackAuthorityBatch(1, id);
    const rows = (await db.execute(sql`SELECT generation,status,attempts,required_revision::text AS revision,provenance
      FROM playback_transition_targets WHERE operation_id=${operation} ORDER BY generation`)).rows;
    expect(rows).toEqual([
      { generation: 0, status: 'PENDING', attempts: 0, revision: '1', provenance: ['historical'] },
      { generation: 1, status: 'MISSING', attempts: 5, revision: '2', provenance: ['current'] },
    ]);
    expect((await db.execute(sql`SELECT * FROM playback_transitions WHERE id=${operation}`)).rows[0]).toEqual(audit);
    expect(await commandCount(id)).toBe(0);
    expect((await db.execute(sql`SELECT id FROM screens WHERE id=${id}`)).rows).toHaveLength(0);
  });
  it('accepts target evidence while an unrelated operation row lock is held (actual receipt FK)', async () => {
    const id = await screen(), operation = randomUUID(), actor = randomUUID(), db = getDatabase();
    const frame = await capturePlaybackControl(id);
    await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,committed_at)
      VALUES(${operation},${operation},ARRAY[${randomUUID()}::uuid],${actor},now() AT TIME ZONE 'UTC')`);
    await db.execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance)
      VALUES(${operation},${id},0,${frame!.control.revision}::bigint,'["receipt lock review"]'::jsonb)`);
    const references = (await db.execute(sql`SELECT confrelid::regclass::text AS relation FROM pg_constraint
      WHERE conrelid='playback_transition_receipts'::regclass AND contype='f'`)).rows;
    expect(references).toContainEqual({ relation: 'playback_transition_targets' });
    const holder = await getDatabasePool().connect(), runtime = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let receipt: ReturnType<typeof acceptPlaybackReceipt> | undefined;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM playback_transitions WHERE id=$1 FOR UPDATE', [operation]);
      receipt = acceptPlaybackReceipt(id, runtime, { control: frame!.control, phase: 'RENDERER_APPLIED',
        runtime_session_id: runtime, content_epoch: randomUUID(), selection: { kind: 'empty' } });
      expect(await Promise.race([receipt, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Receipt unexpectedly waited for the operation row')), 1000);
      })])).toEqual({ accepted: true, updated_targets: 1 });
    } finally {
      if (timer) clearTimeout(timer);
      await holder.query('ROLLBACK'); holder.release();
      if (receipt) await receipt;
    }
  });
  it('persists a wake even when an earlier HTTP capture already consumed the fingerprint change', async () => {
    const id = await screen();
    const control = await capturePlaybackControl(id);
    expect(control?.control.selection).toEqual({ kind: 'empty' });
    expect(await commandCount(id)).toBe(0);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ checked: 1, refreshed: 1 });
    const rows = (await getDatabase().execute(sql`SELECT command.*, outbox.id AS outbox_id FROM device_commands command
      JOIN command_outbox outbox ON outbox.command_id=command.id WHERE command.screen_id=${id}`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'REFRESH', created_by: SYSTEM_AUTHORITY_ACTOR });
    await getDatabase().execute(sql`UPDATE playback_authority SET next_check_at=now()-interval '1 second' WHERE screen_id=${id}`);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ checked: 1, refreshed: 0 });
    expect(await commandCount(id)).toBe(1);
  });
  it('rolls back the boundary fingerprint/checkpoint when its durable command fails', async () => {
    const id = await screen();
    fixture.failCommand = true;
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ checked: 0, refreshed: 0 });
    const state = (await getDatabase().execute(sql`SELECT selection_fingerprint,last_notified_revision::text AS checkpoint FROM playback_authority WHERE screen_id=${id}`)).rows[0];
    expect(state).toMatchObject({ selection_fingerprint: null, checkpoint: '0' });
    expect(await commandCount(id)).toBe(0);
    fixture.failCommand = false;
    await getDatabase().execute(sql`UPDATE playback_authority SET reconciliation_lease_until=now()-interval '1 second' WHERE screen_id=${id}`);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ refreshed: 1 });
  });
  it('wakes a legacy screen after emergency expiry even when no emergency command history exists', async () => {
    const id = await screen(), emergency = randomUUID();
    await getDatabase().execute(sql`INSERT INTO emergencies(id,message,screen_ids,expires_at)
      VALUES(${emergency},'expiry fixture',${JSON.stringify([id])}::jsonb,now()+interval '2 seconds')`);
    const before = await capturePlaybackControl(id);
    expect(before?.control.selection.kind).toBe('emergency');
    await getDatabase().execute(sql`UPDATE playback_authority SET last_notified_revision=revision WHERE screen_id=${id}`);
    // Cross the real PostgreSQL wall-clock boundary without any write/trigger.
    await getDatabase().execute(sql`SELECT pg_sleep(2.1)`);
    expect(await commandCount(id)).toBe(0);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ refreshed: 1 });
    const after = await capturePlaybackControl(id);
    expect(after?.control.selection).toEqual({ kind: 'empty' });
    expect(BigInt(after!.control.revision)).toBeGreaterThan(BigInt(before!.control.revision));
    const desired = (await getDatabase().execute(sql`SELECT emergency_version FROM device_desired_state WHERE screen_id=${id}`)).rows[0];
    expect(desired.emergency_version).toBeNull();
  });
  it('repairs a retained target with current empty authority, preserves its audit, and caps command growth', async () => {
    const id = await screen(), operation = randomUUID(), actor = randomUUID(), withdrawn = randomUUID();
    await capturePlaybackControl(id);
    await getDatabase().execute(sql`UPDATE playback_authority SET last_notified_revision=revision WHERE screen_id=${id}`);
    await getDatabase().execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,committed_at)
      VALUES(${operation},${operation},ARRAY[${withdrawn}::uuid],${actor},now())`);
    await getDatabase().execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance)
      SELECT ${operation},${id},0,revision,'["fixture"]'::jsonb FROM playback_authority WHERE screen_id=${id}`);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ repaired: 1 });
    const commands = (await getDatabase().execute(sql`SELECT * FROM device_commands WHERE screen_id=${id}`)).rows;
    expect(commands).toHaveLength(1);
    expect(commands[0].payload).toMatchObject({ operation_id: operation, generation: 0, actor_kind: 'SYSTEM_BOUNDARY_RECONCILIATION' });
    expect(commands[0].payload).not.toHaveProperty('snapshot_id');
    const desired = (await getDatabase().execute(sql`SELECT snapshot_id FROM device_desired_state WHERE screen_id=${id}`)).rows[0];
    expect(desired.snapshot_id).toBeNull();
    const audit = (await getDatabase().execute(sql`SELECT actor_id,latest_generation,publish_ids FROM playback_transitions WHERE id=${operation}`)).rows[0];
    expect(audit).toMatchObject({ actor_id: actor, latest_generation: 0, publish_ids: [withdrawn] });
    await getDatabase().execute(sql`UPDATE playback_transition_targets SET next_attempt_at=now()-interval '1 second' WHERE operation_id=${operation}`);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ repaired: 0 });
    expect(await commandCount(id)).toBe(1); // Allow a fresh active command to run.
    await getDatabase().execute(sql`UPDATE device_commands SET status='FAILED' WHERE id=${commands[0].id}`);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ repaired: 1 });
    expect(await commandCount(id)).toBe(2);
    await getDatabase().execute(sql`UPDATE playback_transition_targets SET attempts=5,next_attempt_at=now()-interval '1 second' WHERE operation_id=${operation}`);
    expect(await reconcilePlaybackAuthorityBatch()).toMatchObject({ repaired: 0 });
    expect(await commandCount(id)).toBe(2);
  });
  it('repairs legacy rejected A with current B without witness/control and respects backoff/cap', async () => {
    fixture.enabled = false;
    const id = await screen(), operation = randomUUID(), actor = randomUUID(), role = randomUUID(), withdrawn = randomUUID();
    const schedule = randomUUID(), snapshot = randomUUID(), publication = randomUUID();
    const db = getDatabase();
    await db.execute(sql`INSERT INTO roles(id,name) VALUES(${role},${role})`);
    await db.execute(sql`INSERT INTO users(id,email,password_hash,role_id) VALUES(${actor},${actor+'@fixture.test'},'fixture-not-login',${role})`);
    await db.execute(sql`INSERT INTO schedules(id,name,start_at,end_at,created_by) VALUES(${schedule},'current B',now()-interval '1 hour',now()+interval '1 hour',${actor})`);
    const payload = { schedule: { id: schedule, items: [{ id: randomUUID(), start_at: new Date(Date.now()-3600_000).toISOString(),
      end_at: new Date(Date.now()+3600_000).toISOString(), screen_ids: [id], screen_group_ids: [] }] } };
    await db.execute(sql`INSERT INTO schedule_snapshots(id,schedule_id,payload) VALUES(${snapshot},${schedule},${JSON.stringify(payload)}::jsonb)`);
    await db.execute(sql`INSERT INTO publishes(id,schedule_id,snapshot_id,published_by) VALUES(${publication},${schedule},${snapshot},${actor})`);
    await db.execute(sql`INSERT INTO publish_targets(publish_id,screen_id) VALUES(${publication},${id})`);
    await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,committed_at)
      VALUES(${operation},${operation},ARRAY[${withdrawn}::uuid],${actor},now())`);
    await db.execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance)
      SELECT ${operation},${id},0,revision,'["legacy fixture"]'::jsonb FROM playback_authority WHERE screen_id=${id}`);
    expect(await reconcilePlaybackAuthorityBatch()).toEqual({ checked: 0, refreshed: 0, repaired: 1 });
    const [command] = (await db.execute(sql`SELECT * FROM device_commands WHERE screen_id=${id}`)).rows;
    expect(command.desired_snapshot_id).toBe(snapshot);
    expect(command.payload).toMatchObject({ operation_id: operation, authority_epoch: null });
    expect(fixture.readyReads).toBe(0);
    await requestRetainedPlaybackRepair(id);
    expect(await commandCount(id)).toBe(1); // Repeated stale heartbeats cannot bypass backoff.
    await db.execute(sql`UPDATE playback_transition_targets SET attempts=5,next_attempt_at=now()-interval '1 second' WHERE operation_id=${operation}`);
    await requestRetainedPlaybackRepair(id);
    expect(await commandCount(id)).toBe(1);
    expect((await db.execute(sql`SELECT latest_generation,actor_id FROM playback_transitions WHERE id=${operation}`)).rows[0])
      .toMatchObject({ latest_generation: 0, actor_id: actor });
  });
});

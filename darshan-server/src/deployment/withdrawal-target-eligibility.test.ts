import { createHash, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyDatabaseMigrations, loadMigrationManifest } from './migration-ledger';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';

describe.runIf(process.env.TAKE_DOWN_TARGET_ELIGIBILITY_MIGRATION_TEST === '1')('current withdrawal eligibility managed upgrade', () => {
  const database = `darshan_eligibility_${randomUUID().replaceAll('-', '').slice(0,10)}_test`;
  let admin: Pool, pool: Pool, client: PoolClient, created = false;
  beforeAll(async () => {
    assertDedicatedTestDatabase(process.env.DATABASE_URL!, 'Eligibility migration parent fixture');
    const url = new URL(process.env.DATABASE_URL!); url.pathname = '/postgres';
    admin = new Pool({ connectionString: url.toString() });
    await admin.query(`CREATE DATABASE "${database}"`); created = true;
    url.pathname = '/'+database; assertDedicatedTestDatabase(url.toString());
    pool = new Pool({ connectionString: url.toString() }); client = await pool.connect();
  });
  afterAll(async () => {
    client?.release(); await pool?.end();
    try { if (created) await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`); }
    finally { await admin?.end(); }
  });

  it('applies the complete current manifest to a fresh dedicated database and repeats without pending work', async () => {
    const fresh = database.replace('_test','_fresh_test');
    const url = new URL(process.env.DATABASE_URL!); url.pathname='/'+fresh;
    assertDedicatedTestDatabase(url.toString());
    await admin.query(`CREATE DATABASE "${fresh}"`);
    const freshPool = new Pool({connectionString:url.toString()});
    try {
      const connection = await freshPool.connect();
      try {
        const manifest = await loadMigrationManifest();
        expect((await applyDatabaseMigrations(connection,manifest,'owned-eligibility-fresh')).pending).toEqual([]);
        expect((await connection.query('SELECT count(*)::int AS n FROM darshan_schema_migrations')).rows[0].n).toBe(manifest.length);
        expect((await connection.query(`SELECT indexname FROM pg_indexes WHERE indexname='playback_transition_targets_eligible_idx'`)).rows).toHaveLength(1);
        expect((await applyDatabaseMigrations(connection,manifest,'owned-eligibility-fresh-repeat')).pending).toEqual([]);
      } finally {connection.release();}
    } finally {await freshPool.end();await admin.query(`DROP DATABASE "${fresh}" WITH (FORCE)`);}
  },30000);

  it('rolls back a failed upgrade, backfills without rewriting audit and serializes old SQL generation writers', async () => {
    const manifest = await loadMigrationManifest(), id = '0074_current_withdrawal_target_eligibility.sql';
    const added = manifest.find(row => row.id === id)!;
    expect(added).toBeDefined();
    const previous = manifest.filter(row => row.id !== id);
    const old = await applyDatabaseMigrations(client, previous, 'owned-eligibility-before');
    expect(old.pending).toEqual([]);
    const operation = randomUUID(), screen = randomUUID(), actor = randomUUID(), publication = randomUUID();
    await client.query('INSERT INTO screens(id,name) VALUES($1,$2)', [screen,'Owned eligibility migration fixture']);
    await client.query(`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,reason,committed_at,latest_generation)
      VALUES($1::uuid,$1::text,ARRAY[$2::uuid],$3::uuid,'original retained audit','2026-01-01T00:00:00Z',1)`, [operation,publication,actor]);
    await client.query(`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance,status,attempts)
      VALUES($1,$2,0,3,'["historical"]','PENDING',3),($1,$2,1,4,'["current"]','CONTROL_ACCEPTED',2)`, [operation,screen]);
    const beforeOperation = (await client.query('SELECT * FROM playback_transitions WHERE id=$1',[operation])).rows[0];
    const beforeTargets = (await client.query('SELECT * FROM playback_transition_targets WHERE operation_id=$1 ORDER BY generation',[operation])).rows;

    const brokenSql = added.sql+'\nSELECT missing_owned_eligibility_upgrade_function();';
    await expect(applyDatabaseMigrations(client,[...previous,{...added,sql:brokenSql,
      checksum:createHash('sha256').update(brokenSql).digest('hex')}],'owned-eligibility-failure')).rejects.toThrow();
    expect((await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name='playback_transition_targets'
      AND column_name='is_current_generation'`)).rows).toHaveLength(0);
    expect((await client.query('SELECT count(*)::int AS n FROM darshan_schema_migrations')).rows[0].n).toBe(previous.length);

    const applied = await applyDatabaseMigrations(client,manifest,'owned-eligibility-upgrade');
    expect(applied.pending).toEqual([]);
    expect((await client.query('SELECT * FROM playback_transitions WHERE id=$1',[operation])).rows[0]).toEqual(beforeOperation);
    const after = (await client.query('SELECT * FROM playback_transition_targets WHERE operation_id=$1 ORDER BY generation',[operation])).rows;
    expect(after.map(row => row.is_current_generation)).toEqual([false,true]);
    expect(after.map(({is_current_generation: _derived,...row}) => row)).toEqual(beforeTargets);
    expect((await applyDatabaseMigrations(client,manifest,'owned-eligibility-repeat')).pending).toEqual([]);

    // Ignore forged flags and activate repair targets inserted before the parent
    // generation changes, without rewriting their historical delivery outcomes.
    await client.query(`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance,is_current_generation)
      VALUES($1,$2,2,5,'["future repair"]',true)`,[operation,screen]);
    await client.query('UPDATE playback_transition_targets SET is_current_generation=true WHERE operation_id=$1 AND generation=0',[operation]);
    expect((await client.query('SELECT generation,is_current_generation FROM playback_transition_targets WHERE operation_id=$1 ORDER BY generation',[operation])).rows)
      .toEqual([{generation:0,is_current_generation:false},{generation:1,is_current_generation:true},{generation:2,is_current_generation:false}]);
    await client.query('UPDATE playback_transitions SET latest_generation=2 WHERE id=$1',[operation]);
    await client.query('BEGIN');
    try {
      await client.query('UPDATE playback_transitions SET latest_generation=3 WHERE id=$1',[operation]);
      expect((await client.query('SELECT generation FROM playback_transition_targets WHERE operation_id=$1 AND is_current_generation',[operation])).rows).toEqual([]);
    } finally { await client.query('ROLLBACK'); }
    expect((await client.query('SELECT generation FROM playback_transition_targets WHERE operation_id=$1 AND is_current_generation',[operation])).rows).toEqual([{generation:2}]);

    for (const order of ['generation-first','insert-first']) {
      const one = await pool.connect(), two = await pool.connect(); let pending: Promise<unknown>|undefined;
      const generation = Number((await client.query('SELECT latest_generation FROM playback_transitions WHERE id=$1',[operation])).rows[0].latest_generation)+1;
      try {
        await one.query('BEGIN'); await two.query('BEGIN');
        const first = Number((await one.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        const second = Number((await two.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        const insert = (connection: PoolClient) => connection.query(`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance)
          VALUES($1,$2,$3,6,'["old SQL writer"]')`,[operation,screen,generation]);
        const flip = (connection: PoolClient) => connection.query('UPDATE playback_transitions SET latest_generation=$2 WHERE id=$1',[operation,generation]);
        await (order==='generation-first'?flip(one):insert(one));
        pending = order==='generation-first'?insert(two):flip(two);
        const outcome = pending.then(value=>({value}),error=>({error}));
        let blocked = false; const deadline = Date.now()+3000;
        while (Date.now()<deadline) {
          if ((await client.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked',[first,second])).rows[0].blocked) {blocked=true;break;}
          await new Promise(resolve=>setTimeout(resolve,10));
        }
        expect(blocked,order+' must serialize on the actual canonical lock').toBe(true);
        await one.query('COMMIT'); const result = await outcome; if ('error' in result) throw result.error;
        await two.query('COMMIT');
        expect((await client.query('SELECT generation FROM playback_transition_targets WHERE operation_id=$1 AND is_current_generation',[operation])).rows).toEqual([{generation}]);
      } finally {
        await one.query('ROLLBACK'); await two.query('ROLLBACK'); await pending?.catch(()=>undefined); one.release();two.release();
      }
    }

    // Receipt/status/attempt writes must not introduce target->canonical order.
    const holder = await pool.connect(), writer = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtext('darshan_screen_target_references_v1'))`);
      await writer.query('BEGIN'); await writer.query(`SET LOCAL lock_timeout='250ms'`);
      await writer.query(`UPDATE playback_transition_targets SET status='CONTROL_ACCEPTED',attempts=attempts+1
        WHERE operation_id=$1 AND is_current_generation`,[operation]);
      await writer.query('COMMIT');
    } finally {await holder.query('ROLLBACK');await writer.query('ROLLBACK');holder.release();writer.release();}
    expect((await client.query('SELECT actor_id,reason,committed_at FROM playback_transitions WHERE id=$1',[operation])).rows[0])
      .toEqual({actor_id:beforeOperation.actor_id,reason:beforeOperation.reason,committed_at:beforeOperation.committed_at});
  },30000);
});

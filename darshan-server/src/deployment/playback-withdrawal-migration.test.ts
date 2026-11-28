import { randomUUID, createHash } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { config } from '@/config';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { applyDatabaseMigrations, loadMigrationManifest } from './migration-ledger';

describe('withdrawal ledger expand migration', () => {
  it('preserves populated publication history, rolls failed DDL back, then upgrades and repeats (TD-56)', async () => {
    assertDedicatedTestDatabase(config.DATABASE_URL);
    const name = `darshan_withdrawal_${randomUUID().replace(/-/g, '')}_test`;
    const url = new URL(config.DATABASE_URL); url.pathname = `/${name}`;
    assertDedicatedTestDatabase(url.toString());
    const admin = new Pool({ connectionString: config.DATABASE_URL });
    const owned = new Pool({ connectionString: url.toString() });
    let created = false;
    try {
      await admin.query(`CREATE DATABASE "${name}"`); created = true;
      const client = await owned.connect();
      try {
        const manifest = await loadMigrationManifest();
        const migration = manifest.find(row => row.id === '0066_playback_withdrawal_ledger.sql')!;
        expect(migration).toBeTruthy();
        await applyDatabaseMigrations(client, manifest.filter(row => row.id !== migration.id), 'withdrawal-before');
        const role = randomUUID(), user = randomUUID(), schedule = randomUUID(), snapshot = randomUUID(), publication = randomUUID();
        await client.query('INSERT INTO roles(id,name,permissions) VALUES($1,$2,$3)', [role, `fixture-${role}`, { grants: [] }]);
        await client.query('INSERT INTO users(id,email,password_hash,role_id) VALUES($1,$2,$3,$4)', [user, `${user}@example.test`, 'unused-test-hash', role]);
        await client.query(`INSERT INTO schedules(id,name,start_at,end_at,created_by) VALUES($1,'Migration fixture','2035-01-01T00:00:00Z','2035-01-01T01:00:00Z',$2)`, [schedule, user]);
        await client.query(`INSERT INTO schedule_snapshots(id,schedule_id,payload) VALUES($1,$2,'{}')`, [snapshot, schedule]);
        await client.query(`INSERT INTO publishes(id,schedule_id,snapshot_id,published_by,status,taken_down_at,taken_down_by,takedown_reason)
          VALUES($1,$2,$3,$4,'TAKEN_DOWN','2030-01-01T00:00:00Z',$4,'original audit')`, [publication, schedule, snapshot, user]);
        const before = (await client.query('SELECT to_jsonb(p) AS row FROM publishes p WHERE id=$1', [publication])).rows[0].row;
        const injectedSql = `${migration.sql}\nSELECT 1 / 0;`;
        const broken = { ...migration, sql: injectedSql, checksum: createHash('sha256').update(injectedSql).digest('hex') };
        await expect(applyDatabaseMigrations(client, [...manifest.filter(row => row.id !== migration.id), broken], 'withdrawal-injected-failure')).rejects.toBeTruthy();
        expect((await client.query("SELECT to_regclass('playback_transitions') AS name")).rows[0].name).toBeNull();
        expect((await client.query('SELECT to_jsonb(p) AS row FROM publishes p WHERE id=$1', [publication])).rows[0].row).toEqual(before);
        expect((await client.query('SELECT 1 FROM darshan_schema_migrations WHERE migration_id=$1', [migration.id])).rowCount).toBe(0);
        const applied = await applyDatabaseMigrations(client, manifest, 'withdrawal-upgrade');
        expect(applied.pending).toEqual([]);
        expect((await client.query('SELECT to_jsonb(p) AS row FROM publishes p WHERE id=$1', [publication])).rows[0].row)
          .toEqual({ ...before, schedule_request_id: null });
        const index = (await client.query("SELECT indexdef FROM pg_indexes WHERE indexname='playback_transitions_publications_idx'")).rows[0].indexdef;
        expect(index).toContain('USING gin (publish_ids)');
        expect((await applyDatabaseMigrations(client, manifest, 'withdrawal-repeat')).pending).toEqual([]);
        expect((await client.query('SELECT checksum_sha256 FROM darshan_schema_migrations WHERE migration_id=$1', [migration.id])).rows[0].checksum_sha256).toBe(migration.checksum);
      } finally { client.release(); }
    } finally {
      await owned.end();
      if (created) await admin.query(`DROP DATABASE "${name}"`);
      await admin.end();
    }
  }, 30_000);
});

import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, symlinkSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, initializeDatabase } from '@/db';
import { OrdinaryAuthorityEpochGuard, readProtectedOrdinaryWitness } from './ordinary-authority-epoch';

const witness = { version: 1 as const, deployment_id: 'isolated-fixture', generation: '9007199254740993', epoch: randomUUID() };
const reader = () => ({ bytes: Buffer.from(JSON.stringify(witness)), identity: 'fixture-identity' });
describe('ordinary authority witness', () => {
  it('preserves bigint precision and rejects invalid identity fields', () => {
    expect(new OrdinaryAuthorityEpochGuard('/fixture', reader).current().generation).toBe('9007199254740993');
    for (const generation of ['01', '-1', '1.1', '9223372036854775808']) {
      expect(() => new OrdinaryAuthorityEpochGuard('/fixture', () => ({ ...reader(), bytes: Buffer.from(JSON.stringify({ ...witness, generation })) }))).toThrow();
    }
  });
  it('fails sticky after replacement even if the old file returns', () => {
    let identity = 'original';
    const guard = new OrdinaryAuthorityEpochGuard('/fixture', () => ({ ...reader(), identity }));
    identity = 'replacement';
    expect(() => guard.current()).toThrow('changed');
    identity = 'original';
    expect(() => guard.current()).toThrow('changed');
  });
  it('rejects replacement during the database read and remains unavailable afterward', async () => {
    let identity = 'original';
    const guard = new OrdinaryAuthorityEpochGuard('/fixture', () => ({ ...reader(), identity }));
    await expect(guard.assertReady({ execute: async () => {
      identity = 'replacement';
      return { rows: [{ deployment_id: witness.deployment_id, generation: witness.generation, epoch: witness.epoch }] };
    } } as any)).rejects.toMatchObject({ statusCode: 503 });
    identity = 'original';
    expect(() => guard.current()).toThrow('changed');
  });
  it('rejects symlinks, writable files and oversized files using the production reader', () => {
    const root = mkdtempSync(join(tmpdir(), 'darshan-authority-policy-'));
    try {
      const file = join(root, 'witness'), link = join(root, 'link');
      writeFileSync(file, JSON.stringify(witness), { mode: 0o600 });
      symlinkSync(file, link);
      expect(() => readProtectedOrdinaryWitness(link)).toThrow();
      chmodSync(file, 0o666);
      expect(() => readProtectedOrdinaryWitness(file)).toThrow();
      chmodSync(file, 0o600);
      writeFileSync(file, 'x'.repeat(4097));
      expect(() => readProtectedOrdinaryWitness(file)).toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe.runIf(process.env.TAKE_DOWN_AUTHORITY_SQL_TEST === '1')('ordinary epoch and revision SQL', () => {
  afterAll(closeDatabase);
  it('requires exact shared epoch/generation and rechecks the file after the DB read', async () => {
    await initializeDatabase();
    const db = getDatabase();
    await db.execute(sql`DELETE FROM playback_authority_epochs`);
    const guard = new OrdinaryAuthorityEpochGuard('/fixture', reader);
    await expect(guard.assertReady(db)).rejects.toMatchObject({ statusCode: 503 });
    await db.execute(sql`INSERT INTO playback_authority_epochs(singleton,deployment_id,generation,epoch)
      VALUES(true,${witness.deployment_id},${witness.generation}::bigint,${witness.epoch}::uuid)`);
    await expect(guard.assertReady(db)).resolves.toMatchObject({ generation: witness.generation });
    await db.execute(sql`UPDATE playback_authority_epochs SET generation = generation + 1`);
    await expect(guard.assertReady(db)).rejects.toMatchObject({ statusCode: 503 });
  });
  it('increments only affected target authority and rolls back revision with mutation', async () => {
    await initializeDatabase();
    const db = getDatabase(), a = randomUUID(), b = randomUUID(), schedule = randomUUID(), snapshot = randomUUID(), publication = randomUUID(), actor = randomUUID(), role = randomUUID();
    await db.execute(sql`INSERT INTO roles(id,name) VALUES(${role},${role})`);
    await db.execute(sql`INSERT INTO users(id,email,password_hash,role_id) VALUES(${actor},${actor+'@fixture.test'},'fixture-not-login',${role})`);
    await db.execute(sql`INSERT INTO screens(id,name) VALUES(${a},'authority-a'),(${b},'authority-b')`);
    await db.execute(sql`INSERT INTO schedules(id,name,start_at,end_at,created_by) VALUES(${schedule},'authority schedule',now(),now()+interval '1 hour',${actor})`);
    await db.execute(sql`INSERT INTO schedule_snapshots(id,schedule_id,payload) VALUES(${snapshot},${schedule},'{}'::jsonb)`);
    await db.execute(sql`INSERT INTO publishes(id,schedule_id,snapshot_id,published_by) VALUES(${publication},${schedule},${snapshot},${actor})`);
    await db.execute(sql`INSERT INTO publish_targets(publish_id,screen_id) VALUES(${publication},${a})`);
    const revision = async (id: string) => (await db.execute(sql`SELECT revision::text FROM playback_authority WHERE screen_id=${id}`)).rows[0].revision;
    const media = randomUUID();
    await db.execute(sql`INSERT INTO media(id,name,type,status,created_by) VALUES(${media},'authority media','IMAGE','READY',${actor})`);
    await db.execute(sql`UPDATE schedule_snapshots SET payload=${JSON.stringify({schedule:{items:[{presentation:{items:[{media_id:media}]}}]}})}::jsonb WHERE id=${snapshot}`);
    const mediaBefore = String(await revision(a)), unrelatedBefore = String(await revision(b));
    await db.execute(sql`UPDATE media SET status='FAILED',updated_at=now() WHERE id=${media}`);
    expect(BigInt(String(await revision(a)))).toBeGreaterThan(BigInt(mediaBefore));
    expect(String(await revision(b))).toBe(unrelatedBefore);
    const aBefore = String(await revision(a)), bBefore = String(await revision(b));
    await db.execute(sql`UPDATE publish_targets SET status='APPLIED',applied_at=now() WHERE publish_id=${publication}`);
    expect(String(await revision(a))).toBe(aBefore);
    await expect(db.transaction(async tx => {
      await tx.execute(sql`UPDATE publishes SET status='TAKEN_DOWN' WHERE id=${publication}`);
      throw new Error('injected rollback');
    })).rejects.toThrow('injected rollback');
    expect(String(await revision(a))).toBe(aBefore);
    await db.execute(sql`UPDATE publishes SET status='TAKEN_DOWN' WHERE id=${publication}`);
    expect(BigInt(String(await revision(a)))).toBeGreaterThan(BigInt(aBefore));
    expect(String(await revision(b))).toBe(bBefore);
  });
});

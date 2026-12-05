import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, getDatabasePool, schema } from '@/db';
import { createPresentationRepository } from './presentation';
import { createMediaRepository } from './media';
import { hasActiveOrUnconfirmedSnapshotReference } from '@/services/media-authority-references';

const suite = process.env.DARSHAN_PRESENTATION_DELETE_TESTS === '1' ? describe : describe.skip;
suite('Presentation reference cleanup and authoritative deletion fences', () => {
  let userId: string;
  const presentations = createPresentationRepository(), media = createMediaRepository();
  beforeAll(async () => {
    await initializeDatabase();
    const [role] = await getDatabase().select().from(schema.roles).where(eq(schema.roles.name, 'SUPER_ADMIN'));
    userId = randomUUID();
    await getDatabase().insert(schema.users).values({ id: userId, email: `${userId}@example.invalid`,
      password_hash: 'owned-fixture-no-password-login', role_id: role.id, is_active: true });
  });
  afterAll(async () => { await closeDatabase(); });
  async function fixture() {
    const db = getDatabase(), id = randomUUID(), other = randomUUID(), mediaId = randomUUID();
    await db.insert(schema.media).values({ id: mediaId, name: 'Owned reference fixture', type: 'IMAGE', status: 'READY', created_by: userId });
    await db.insert(schema.presentations).values([{ id, name: 'Owned deletion fixture', created_by: userId }, { id: other, name: 'Retained sibling fixture', created_by: userId }]);
    await db.insert(schema.presentationItems).values([{ presentation_id: id, media_id: mediaId, order: 0 }, { presentation_id: other, media_id: mediaId, order: 0 }]);
    await db.insert(schema.presentationSlotItems).values({ presentation_id: id, slot_id: 'main', media_id: mediaId, order: 0 });
    return { db, id, other, mediaId };
  }
  it('atomically removes only deleted-parent playlist and slot children, preserving other references', async () => {
    const f = await fixture();
    expect((await media.getUsageSummary(f.mediaId)).references).toContain('presentations');
    await presentations.delete(f.id);
    expect(await presentations.findById(f.id)).toBeNull();
    expect(await f.db.select().from(schema.presentationItems).where(eq(schema.presentationItems.presentation_id, f.id))).toHaveLength(0);
    expect(await f.db.select().from(schema.presentationSlotItems).where(eq(schema.presentationSlotItems.presentation_id, f.id))).toHaveLength(0);
    expect(await presentations.findById(f.other)).not.toBeNull();
    expect((await media.getUsageSummary(f.mediaId)).inUse).toBe(true);
    await presentations.delete(f.other);
    expect((await media.getUsageSummary(f.mediaId)).inUse).toBe(false);
  });
  it('rolls back children and parent together if the surrounding mutation fails', async () => {
    const f = await fixture();
    await expect(f.db.transaction(async tx => { await presentations.delete(f.id, tx); throw Error('owned rollback'); })).rejects.toThrow('owned rollback');
    expect(await presentations.findById(f.id)).not.toBeNull();
    expect(await f.db.select().from(schema.presentationItems).where(eq(schema.presentationItems.presentation_id, f.id))).toHaveLength(1);
    expect(await f.db.select().from(schema.presentationSlotItems).where(eq(schema.presentationSlotItems.presentation_id, f.id))).toHaveLength(1);
  });
  it('preserves an authored schedule reference and never cleans its presentation children', async () => {
    const f = await fixture(), scheduleId = randomUUID();
    const start = new Date(Date.now() - 3600_000), end = new Date(Date.now() - 1000);
    await f.db.insert(schema.schedules).values({ id: scheduleId, name: 'Owned retained authoring', start_at: start, end_at: end, created_by: userId });
    await f.db.insert(schema.scheduleItems).values({ schedule_id: scheduleId, presentation_id: f.id, start_at: start, end_at: end });
    await expect(presentations.delete(f.id)).rejects.toMatchObject({ statusCode: 409, code: 'PRESENTATION_IN_USE' });
    expect(await presentations.findById(f.id)).not.toBeNull();
    expect((await media.getUsageSummary(f.mediaId)).references).toContain('presentations');
  });
  it('fences frozen active/future publications and unresolved Take Down even without mutable parent references', async () => {
    const f = await fixture(), snapshotId = randomUUID(), publicationId = randomUUID(), scheduleId = randomUUID();
    const payload = (end: Date) => ({ schedule: { items: [{ end_at: end.toISOString(), presentation: { id: f.id, items: [{ media_id: f.mediaId }] } }] } });
    await f.db.insert(schema.scheduleSnapshots).values({ id: snapshotId, schedule_id: scheduleId, payload: payload(new Date(Date.now() + 3600_000)) });
    await f.db.insert(schema.publishes).values({ id: publicationId, schedule_id: scheduleId, snapshot_id: snapshotId, published_by: userId });
    await expect(presentations.delete(f.id)).rejects.toMatchObject({ code: 'PRESENTATION_IN_USE' });
    expect((await media.getUsageSummary(f.mediaId)).references).toContain('publications');
    // A missing mutable parent is not evidence that frozen playback ended.
    await f.db.delete(schema.presentationItems).where(eq(schema.presentationItems.presentation_id, f.id));
    await f.db.delete(schema.presentationSlotItems).where(eq(schema.presentationSlotItems.presentation_id, f.id));
    expect(await hasActiveOrUnconfirmedSnapshotReference(f.mediaId, f.db)).toBe(true);
    await f.db.update(schema.scheduleSnapshots).set({ payload: payload(new Date(Date.now() - 1000)) }).where(eq(schema.scheduleSnapshots.id, snapshotId));
    expect(await hasActiveOrUnconfirmedSnapshotReference(f.mediaId, f.db)).toBe(false);
    const op = randomUUID(), screen = randomUUID();
    await f.db.insert(schema.playbackTransitions).values({ id: op, operation_key: `owned-${op}`, publish_ids: [publicationId], actor_id: userId, committed_at: new Date(), latest_generation: 1 });
    await f.db.insert(schema.playbackTransitionTargets).values({ operation_id: op, screen_id: screen, generation: 1, required_revision: 1n, provenance: {}, status: 'MISSING' });
    expect(await hasActiveOrUnconfirmedSnapshotReference(f.mediaId, f.db)).toBe(true);
    await f.db.update(schema.playbackTransitionTargets).set({ status: 'RENDERER_APPLIED' }).where(eq(schema.playbackTransitionTargets.operation_id, op));
    expect(await hasActiveOrUnconfirmedSnapshotReference(f.mediaId, f.db)).toBe(false);
  });

  it('applies/rolls back migration0076, retains legacy orphans and fences concurrent parent/reference SQL', async () => {
    const pool = getDatabasePool()!, name = `owned_presentation_fk_${randomUUID().replace(/-/g, '')}`;
    const a = await pool.connect(), b = await pool.connect();
    const migration = readFileSync(new URL('../../../drizzle/migrations/0076_presentation_reference_integrity.sql', import.meta.url), 'utf8');
    try {
      await a.query(`CREATE SCHEMA "${name}"`);
      for (const c of [a, b]) await c.query(`SET search_path TO "${name}"`);
      await a.query(`CREATE TABLE presentations(id uuid PRIMARY KEY);
        CREATE TABLE presentation_items(id uuid PRIMARY KEY,presentation_id uuid NOT NULL);
        CREATE TABLE presentation_slot_items(id uuid PRIMARY KEY,presentation_id uuid NOT NULL);
        CREATE TABLE schedule_items(id uuid PRIMARY KEY,presentation_id uuid NOT NULL)`);
      const orphan = randomUUID();
      await a.query('INSERT INTO presentation_items VALUES($1,$2)', [randomUUID(), orphan]);
      await a.query('BEGIN'); await a.query(migration);
      expect((await a.query('SELECT convalidated FROM pg_constraint WHERE connamespace=$1::regnamespace', [name])).rows.map(r => r.convalidated)).toEqual(expect.arrayContaining([false, false, false]));
      await a.query('ROLLBACK');
      expect((await a.query('SELECT count(*)::int AS n FROM pg_constraint WHERE connamespace=$1::regnamespace AND contype=\'f\'', [name])).rows[0].n).toBe(0);
      await a.query(migration); await a.query(migration); // Idempotent adoption.
      expect((await a.query('SELECT count(*)::int AS n FROM presentation_items WHERE presentation_id=$1', [orphan])).rows[0].n).toBe(1);
      const parent = randomUUID(), unrelated = randomUUID();
      await a.query('INSERT INTO presentations VALUES($1),($2)', [parent, unrelated]);
      await a.query('INSERT INTO presentation_items VALUES($1,$2)', [randomUUID(), parent]);
      await a.query('INSERT INTO presentation_slot_items VALUES($1,$2)', [randomUUID(), parent]);
      await a.query('DELETE FROM presentations WHERE id=$1', [parent]);
      expect((await a.query('SELECT count(*)::int AS n FROM presentation_items WHERE presentation_id=$1', [parent])).rows[0].n).toBe(0);
      expect((await a.query('SELECT count(*)::int AS n FROM presentation_slot_items WHERE presentation_id=$1', [parent])).rows[0].n).toBe(0);
      expect((await a.query('SELECT count(*)::int AS n FROM presentations WHERE id=$1', [unrelated])).rows[0].n).toBe(1);
      const waitBlocked = async (pid: number) => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          if ((await pool.query('SELECT cardinality(pg_blocking_pids($1))>0 AS blocked', [pid])).rows[0].blocked) return;
          await new Promise(resolve => setTimeout(resolve, 15));
        }
        throw Error('Expected owned transaction was not blocked');
      };
      // Insert wins first: RESTRICT must protect its parent after commit.
      const first = randomUUID(); await a.query('INSERT INTO presentations VALUES($1)', [first]);
      await a.query('BEGIN'); await b.query('BEGIN');
      await a.query('INSERT INTO schedule_items VALUES($1,$2)', [randomUUID(), first]);
      const bp = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const deleting = b.query('DELETE FROM presentations WHERE id=$1', [first]).then(() => null, error => error.code);
      await waitBlocked(bp); await a.query('COMMIT');
      expect(await deleting).toBe('23503'); await b.query('ROLLBACK');
      // Delete wins first: a racing older/direct writer must fail, not orphan.
      const second = randomUUID(); await a.query('INSERT INTO presentations VALUES($1)', [second]);
      await a.query('BEGIN'); await b.query('BEGIN');
      await a.query('DELETE FROM presentations WHERE id=$1', [second]);
      const inserting = b.query('INSERT INTO schedule_items VALUES($1,$2)', [randomUUID(), second]).then(() => null, error => error.code);
      await waitBlocked(bp); await a.query('COMMIT');
      expect(await inserting).toBe('23503'); await b.query('ROLLBACK');
      expect((await a.query('SELECT count(*)::int AS n FROM schedule_items s LEFT JOIN presentations p ON p.id=s.presentation_id WHERE p.id IS NULL')).rows[0].n).toBe(0);
    } finally {
      await a.query('ROLLBACK'); await b.query('ROLLBACK');
      for (const c of [a, b]) await c.query('SET search_path TO public');
      await a.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
      a.release(); b.release();
    }
  }, 15_000);
});

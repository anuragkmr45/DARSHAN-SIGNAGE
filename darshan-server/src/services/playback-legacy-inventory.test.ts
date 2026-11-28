import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, getDatabasePool } from '@/db';
import { seedTestData, testUser } from '@/test/helpers';
import { collectPlaybackLegacyInventory } from './playback-legacy-inventory';

describe.runIf(process.env.TAKE_DOWN_APPLIED_REPORTS_TEST === '1')(
  'bounded read-only playback inventory (real PostgreSQL)',
  () => {
    beforeAll(async () => {
      await initializeDatabase();
      await seedTestData();
    });
    afterAll(async()=>{
      // Remove only this suite's deterministic cursor fixtures, so reruns on
      // the dedicated database do not collide with its retained random rows.
      await getDatabase().execute(sql`DELETE FROM playback_transition_targets WHERE operation_id='00000000-0000-4000-8000-000000000200'::uuid`);
      await getDatabase().execute(sql`DELETE FROM playback_transitions WHERE id='00000000-0000-4000-8000-000000000200'::uuid`);
      await getDatabase().execute(sql`DELETE FROM publishes WHERE id IN ('00000000-0000-4000-8000-000000000101'::uuid,'00000000-0000-4000-8000-000000000102'::uuid,'00000000-0000-4000-8000-000000000103'::uuid)`);
      await closeDatabase();
    });
    const collect = async (
      kind: Parameters<typeof collectPlaybackLegacyInventory>[1]['kind'],
      limit = 100,
      cursor?: string
    ) => {
      const client = await getDatabasePool()!.connect();
      try {
        return await collectPlaybackLegacyInventory(client, { kind, limit, cursor });
      } finally {
        client.release();
      }
    };
    async function publication(id = randomUUID()) {
      const schedule = randomUUID(),
        snapshot = randomUUID(),
        db = getDatabase();
      await db.execute(
        sql`INSERT INTO schedules(id,name,start_at,end_at,created_by) VALUES(${schedule},'inventory fixture',now(),now()+interval '1 hour',${testUser.id})`
      );
      await db.execute(
        sql`INSERT INTO schedule_snapshots(id,schedule_id,payload) VALUES(${snapshot},${schedule},'{}'::jsonb)`
      );
      await db.execute(
        sql`INSERT INTO publishes(id,schedule_id,snapshot_id,published_by) VALUES(${id},${schedule},${snapshot},${testUser.id})`
      );
      return { id, schedule, snapshot };
    }
    it('paginates candidate publication IDs deterministically without inventing request ownership', async () => {
      const ids = [
        '00000000-0000-4000-8000-000000000101',
        '00000000-0000-4000-8000-000000000102',
        '00000000-0000-4000-8000-000000000103',
      ];
      for (const id of ids) await publication(id);
      const first = await collect('publications', 2);
      expect(first.items.map((row) => row.id)).toEqual(ids.slice(0, 2));
      expect(first.next_cursor).toEqual(expect.any(String));
      const second = await collect('publications', 2, first.next_cursor!);
      expect(second.items[0].id).toBe(ids[2]);
      expect(
        first.items.every(
          (row) => row.flags.includes('DIRECT_OR_UNLINKED_REQUEST_OWNER') && row.owners.length === 0
        )
      ).toBe(true);
    });
    it('detects conflicting proven owners rather than inferring a same-schedule owner', async () => {
      const f = await publication(),
        a = randomUUID(),
        b = randomUUID(),
        db = getDatabase();
      await db.execute(sql`INSERT INTO schedule_requests(id,schedule_id,schedule_payload,requested_by,status) VALUES
      (${a},${f.schedule},'{}'::jsonb,${testUser.id},'APPROVED'),(${b},${f.schedule},'{}'::jsonb,${testUser.id},'APPROVED')`);
      await db.execute(sql`UPDATE publishes SET schedule_request_id=${a} WHERE id=${f.id}`);
      await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,schedule_request_id,actor_id,committed_at)
      VALUES(${randomUUID()},${randomUUID()},ARRAY[${f.id}::uuid],${b},${testUser.id},now())`);
      const result = await collect('publications', 1000),
        row = result.items.find((item) => item.id === f.id);
      expect(row).toMatchObject({
        owners: [a, b].sort(),
        flags: ['AMBIGUOUS_PROVEN_REQUEST_OWNER'],
      });
      const requests = await collect('requests', 1000);
      expect(requests.items.find((item) => item.id === a)?.flags).toContain(
        'REGRESSED_PUBLISHED_REQUEST_STATUS'
      );
    });
    it('pages current target generation before LIMIT so historical siblings cannot hide missing current work', async () => {
      const db = getDatabase(),
        operation = '00000000-0000-4000-8000-000000000200';
      const screens = [
        '00000000-0000-4000-8000-000000000201',
        '00000000-0000-4000-8000-000000000202',
      ];
      await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,committed_at,latest_generation)
      VALUES(${operation},${operation},'{}'::uuid[],${testUser.id},now(),3)`);
      for (const screen of screens)
        for (const generation of [0, 3])
          await db.execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance)
      VALUES(${operation},${screen},${generation},0,'[]'::jsonb)`);
      const first = await collect('targets', 1);
      expect(first.items[0]).toMatchObject({
        operation_id: operation,
        screen_id: screens[0],
        generation: 3,
      });
      const next = await collect('targets', 1, first.next_cursor!);
      expect(next.items[0]).toMatchObject({
        operation_id: operation,
        screen_id: screens[1],
        generation: 3,
      });
      expect(next.items[0].flags).toEqual(
        expect.arrayContaining(['HISTORICAL_SCREEN_MISSING', 'COMMAND_MISSING', 'OUTBOX_MISSING'])
      );
    });
    it('enforces actual PostgreSQL READ ONLY and fails unavailable instead of returning healthy empty evidence', async () => {
      const client = await getDatabasePool()!.connect(),
        key = `inventory-readonly-${randomUUID()}`;
      let checked = false;
      try {
        const wrapper = {
          query: async (text: string, values?: unknown[]) => {
            if (text.startsWith('WITH page')) {
              expect(
                (await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only
              ).toBe('on');
              await expect(
                client.query('INSERT INTO settings(key,value) VALUES($1,$2)', [key, {}])
              ).rejects.toMatchObject({ code: '25006' });
              checked = true;
              throw new Error('readonly probe complete');
            }
            return client.query(text, values);
          },
        };
        await expect(
          collectPlaybackLegacyInventory(wrapper as any, { kind: 'publications' })
        ).rejects.toThrow('readonly probe complete');
        expect(checked).toBe(true);
        expect((await client.query('SELECT 1 FROM settings WHERE key=$1', [key])).rowCount).toBe(0);
      } finally {
        client.release();
      }
    });
    it.each([
      'COMPLETED',
      'FAILED',
      'ACKED_SUCCESS',
      'ACKED_FAILURE',
      'EXPIRED',
      'DEAD_LETTER',
      'CANCELLED',
      'ACKNOWLEDGED',
    ] as const)(
      'flags terminal generic %s without inventing renderer confirmation',
      async (status) => {
        const db = getDatabase(),
          operation = randomUUID(),
          screen = randomUUID(),
          command = randomUUID();
        await db.execute(
          sql`INSERT INTO screens(id,name) VALUES(${screen},'terminal inventory fixture')`
        );
        await db.execute(
          sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,committed_at) VALUES(${operation},${operation},'{}'::uuid[],${testUser.id},now())`
        );
        await db.execute(
          sql`INSERT INTO device_commands(id,screen_id,type,status,created_by) VALUES(${command},${screen},'REFRESH',${status},${testUser.id})`
        );
        await db.execute(
          sql`INSERT INTO command_outbox(screen_id,command_id,event_type,status) VALUES(${screen},${command},'COMMAND_AVAILABLE','DISPATCHED')`
        );
        await db.execute(sql`INSERT INTO playback_transition_targets(operation_id,screen_id,generation,required_revision,provenance,command_id)
        VALUES(${operation},${screen},0,0,'[]'::jsonb,${command})`);
        // Other suites deliberately materialize4,682 targets. Start at this
        // owned operation instead of assuming it falls in the first page.
        const cursor=Buffer.from(JSON.stringify({v:1,kind:'targets',key:[operation,'00000000-0000-0000-0000-000000000000']})).toString('base64url');
        const result = await collect('targets', 1,cursor);
        expect(result.items.find((row) => row.operation_id === operation)?.flags).toContain(
          status === 'ACKNOWLEDGED' ? 'LEGACY_ACK_WITHOUT_RENDERER' : 'DELIVERY_TERMINAL'
        );
        expect(
          (
            await db.execute(
              sql`SELECT status FROM playback_transition_targets WHERE operation_id=${operation}`
            )
          ).rows[0].status
        ).toBe('PENDING');
      }
    );
    it('decodes report UTC inventory timestamps exactly under a non-UTC client process', async () => {
      const f = await publication(),
        screen = randomUUID(),
        certificate = randomUUID(),
        db = getDatabase();
      await db.execute(sql`UPDATE publishes SET status='TAKEN_DOWN' WHERE id=${f.id}`);
      await db.execute(sql`INSERT INTO playback_applied_reports(publish_id,snapshot_id,screen_id,first_received_at,last_received_at,first_certificate_id,last_certificate_id)
      VALUES(${f.id},${f.snapshot},${screen},'2026-01-02 03:04:05.123'::timestamp,'2026-01-02 03:04:05.123'::timestamp,${certificate},${certificate})`);
      const result = await collect('reports', 1000),
        row = result.items.find((item) => item.publish_id === f.id);
      expect(row.first_received_at).toBe('2026-01-02T03:04:05.123Z');
    });
    it('identifies withdrawn report provenance without inventing an operation or missing delivery target', async () => {
      const f = await publication(),
        screen = randomUUID(),
        certificate = randomUUID(),
        db = getDatabase();
      await db.execute(sql`UPDATE publishes SET status='TAKEN_DOWN' WHERE id=${f.id}`);
      await db.execute(sql`INSERT INTO playback_applied_reports(publish_id,snapshot_id,screen_id,first_received_at,last_received_at,first_certificate_id,last_certificate_id)
      VALUES(${f.id},${f.snapshot},${screen},now() AT TIME ZONE 'UTC',now() AT TIME ZONE 'UTC',${certificate},${certificate})`);
      let result = await collect('reports', 1000);
      expect(result.items.find((row) => row.publish_id === f.id)?.flags).toContain(
        'WITHDRAWN_REPORT_WITHOUT_OPERATION'
      );
      const operation = randomUUID();
      await db.execute(sql`INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,committed_at)
      VALUES(${operation},${operation},ARRAY[${f.id}::uuid],${testUser.id},now())`);
      result = await collect('reports', 1000);
      expect(result.items.find((row) => row.publish_id === f.id)?.flags).toContain(
        'WITHDRAWN_REPORT_TARGET_MISSING'
      );
      expect(
        (
          await db.execute(
            sql`SELECT count(*) FROM playback_transition_targets WHERE operation_id=${operation}`
          )
        ).rows[0].count
      ).toBe('0');
    });
    it('rejects mismatched/unbounded cursors and page sizes before opening a transaction', async () => {
      const client = {
        query: async () => {
          throw new Error('must not query');
        },
      } as any;
      for (const limit of [0, 1001, NaN])
        await expect(
          collectPlaybackLegacyInventory(client, { kind: 'reports', limit })
        ).rejects.toThrow('limit');
      const cursor = Buffer.from(
        JSON.stringify({ v: 1, kind: 'targets', key: [randomUUID(), randomUUID()] })
      ).toString('base64url');
      await expect(
        collectPlaybackLegacyInventory(client, { kind: 'reports', cursor })
      ).rejects.toThrow('cursor');
    });
  }
);

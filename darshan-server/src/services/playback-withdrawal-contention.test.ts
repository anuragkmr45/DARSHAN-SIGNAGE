import { AsyncLocalStorage } from 'node:async_hooks';
import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, getDatabasePool, initializeDatabase, schema } from '@/db';
import { config } from '@/config';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { seedTestData, testUser, generateTestToken } from '@/test/helpers';
import { createServer } from '@/server';
import { initializeJobs, stopJobs } from '@/jobs';
import { assertOrdinaryAuthorityReady } from './ordinary-authority-epoch';
import { createScheduleReservationService } from './scheduling/reservation-service';
import { buildDeviceRequestSignaturePayload } from '@/utils/device-request-auth';
import { clearQueuedScreenStateRefreshes } from './screen-state-refresh';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const outcome = <T>(promise: Promise<T>) => promise.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));

describe.runIf(process.env.TAKE_DOWN_CONTENTION_TEST === '1')('bounded actual HTTP/5000-target withdrawal overlap (TD18)', () => {
  beforeAll(async () => {
    assertDedicatedTestDatabase(config.DATABASE_URL, 'Withdrawal contention fixture');
    if (!config.DARSHAN_PLAYBACK_AUTHORITY_FILE) throw new Error('A real protected witness matching the dedicated database is required');
    await initializeDatabase(); await assertOrdinaryAuthorityReady(); await seedTestData();
  });
  afterAll(closeDatabase);

  it('retains exact intent while signed device reads, an authorized operator and a scrape overlap the real transaction', async () => {
    const db = getDatabase(), pool = getDatabasePool()!, prefix = `owned-contention:${randomUUID()}`;
    const schedule = randomUUID(), snapshot = randomUUID(), publication = randomUUID(), group = randomUUID();
    expect((await db.execute(sql`SELECT count(*)::int AS count FROM playback_transitions`)).rows[0].count, 'Use a fresh dedicated DB for global metric cardinality').toBe(0);
    const seedStarted = performance.now();
    const screens = (await db.execute(sql`INSERT INTO screens(id,name)
      SELECT gen_random_uuid(),${prefix} FROM generate_series(1,5000) RETURNING id`)).rows.map(row => String(row.id));
    expect(screens).toHaveLength(5000);
    const screen = screens[0], serial = `contention-${randomUUID()}`, runtime = randomUUID();
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    await db.insert(schema.deviceCertificates).values({ screen_id: screen, serial, certificate_pem: 'owned synthetic RSA certificate',
      public_key_pem: keys.publicKey, auth_version: 'signature_v1', expires_at: new Date(Date.now() + 3600_000) });
    await db.insert(schema.screenGroups).values({ id: group, name: prefix });
    await db.insert(schema.screenGroupMembers).values({ group_id: group, screen_id: screen });
    const start = new Date(Date.now() - 1000), end = new Date(Date.now() + 3600_000);
    await db.insert(schema.schedules).values({ id: schedule, name: prefix, created_by: testUser.id, start_at: start, end_at: end });
    // Legacy ordinary items with no per-item selector apply to the actual
    // publication targets; keep the snapshot small while seeding5000 recipients.
    await db.insert(schema.scheduleSnapshots).values({ id: snapshot, schedule_id: schedule, payload: { schedule: { id: schedule,
      items: [{ id: randomUUID(), start_at: start.toISOString(), end_at: end.toISOString(), screen_ids: [], presentation: { items: [] } }] } } });
    await db.insert(schema.publishes).values({ id: publication, snapshot_id: snapshot, schedule_id: schedule, published_by: testUser.id });
    await db.execute(sql`INSERT INTO publish_targets(publish_id,screen_id)
      SELECT ${publication},id FROM screens WHERE id=ANY(${sql.param(screens)}::uuid[])`);
    const [publishedAudit] = await db.select().from(schema.publishes).where(eq(schema.publishes.id, publication));
    const admin = await generateTestToken(testUser.id, 'ADMIN');
    const seedMs = performance.now() - seedStarted;
    const context = new AsyncLocalStorage<string>();
    const ready = deferred(), release = deferred();
    let firstPid = 0, lockAt = 0, releaseAt = 0, committedAt = 0, restoreObserver: (() => void) | undefined;
    let writer: ReturnType<typeof outcome> | undefined;
    let api: Awaited<ReturnType<typeof createServer>> | undefined;
    const requests: Array<ReturnType<typeof outcome>> = [];
    const pendingQueries = new Map<number, { label: string; token: symbol }>();
    const latency: Record<string, number> = {}, blockedAt: Record<string, number> = {};
    let heapPeak = process.memoryUsage().heapUsed, waitingPeak = pool.waitingCount, connectionsPeak = pool.totalCount;
    let sampler: NodeJS.Timeout | undefined;
    try {
      await initializeJobs(); // Real heartbeat queue, with no registered workers.
      api = await createServer({ startOutboxDispatcher: false, startAuthorityReconciliation: false, startAvailabilityMonitor: false });
      api.addHook('onRequest', (request, _reply, done) => {
        context.run(String(request.headers['x-owned-probe'] ?? ''), done);
      });
      await api.listen({ host: '127.0.0.1', port: 0 });
      const base = `http://127.0.0.1:${(api.server.address() as { port: number }).port}`;
      const request = async (label: string, method: string, path: string, body?: object, headers: Record<string, string> = {}) => {
        const started = performance.now();
        try {
          const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-owned-probe': label, ...headers },
            body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
          const text = await response.text();
          expect(response.status, `${label}: ${text.slice(0, 400)}`).toBe(200);
          return { text, data: label.startsWith('scrape') ? null : JSON.parse(text) };
        } finally { latency[label] = performance.now() - started; }
      };
      const signed = (label: string, method: string, path: string, body?: object) => {
        const timestamp = Date.now().toString(), signer = createSign('RSA-SHA256');
        signer.update(buildDeviceRequestSignaturePayload({ method, url: path, deviceId: screen, timestamp })); signer.end();
        return request(label, method, path, body, { 'x-device-serial': serial, 'x-device-auth-version': 'v1', 'x-device-timestamp': timestamp,
          'x-device-signature': signer.sign(keys.privateKey, 'base64') });
      };
      expect((await signed('baseline', 'GET', `/api/v1/device/${screen}/snapshot?include_urls=false`)).data.playback_control.selection)
        .toEqual({ kind: 'scheduled', publish_id: publication, snapshot_id: snapshot });

      const prototype = Client.prototype as any, original = prototype.query;
      let paused = false;
      const observer = vi.spyOn(prototype, 'query').mockImplementation(function (this: any, ...args: any[]) {
        const result = original.apply(this, args), label = context.getStore(), pid = Number(this.processID);
        const text = typeof args[0] === 'string' ? args[0] : args[0]?.text, token = Symbol();
        if (label && result?.then) pendingQueries.set(pid, { label, token });
        if (!result?.then) return result;
        return result.then(async (value: unknown) => {
          if (!paused && pid === firstPid && typeof text === 'string'
            && text.includes("pg_advisory_xact_lock(hashtext('darshan_screen_target_references_v1'))")) {
            paused = true; lockAt = performance.now(); ready.resolve(); await release.promise;
          }
          return value;
        }).finally(() => { if (pendingQueries.get(pid)?.token === token) pendingQueries.delete(pid); });
      });
      restoreObserver = () => observer.mockRestore();
      const heapBefore = process.memoryUsage().heapUsed, cpuBefore = process.cpuUsage(), transactionAt = performance.now();
      heapPeak = heapBefore; waitingPeak = pool.waitingCount; connectionsPeak = pool.totalCount;
      sampler = setInterval(() => {
        heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
        waitingPeak = Math.max(waitingPeak, pool.waitingCount);
        connectionsPeak = Math.max(connectionsPeak, pool.totalCount);
      }, 5);
      writer = outcome(db.transaction(async tx => {
        firstPid = Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
        return createScheduleReservationService().takeDownPublish({ publishId: publication, takenDownBy: testUser.id, takedownReason: prefix }, tx);
      }).then(value => { committedAt = performance.now(); return value; }));
      await Promise.race([ready.promise, writer.then(result => { throw new Error(`Writer finished before lock barrier: ${result.ok ? 'committed' : String(result.error)}`); })]);
      const heartbeat = outcome(signed('heartbeat', 'POST', '/api/v1/device/heartbeat', {
        device_id: screen, status: 'ONLINE', uptime: 1, cpu_usage: 0, memory_usage: 0, runtime_session_id: runtime,
      }));
      const snapshotRead = outcome(signed('snapshot', 'GET', `/api/v1/device/${screen}/snapshot?include_urls=false`));
      const operator = outcome(request('operator', 'PATCH', `/api/v1/screen-groups/${group}`, { screen_ids: [screen, screens[1]] }, { authorization: `Bearer ${admin}` }));
      const scrape = outcome(request('scrape', 'GET', '/metrics'));
      requests.push(heartbeat, snapshotRead, operator, scrape);
      const until = performance.now() + 6000;
      while (performance.now() < until && ['heartbeat', 'snapshot', 'operator'].some(label => blockedAt[label] === undefined)) {
        const graph = await pool.query('SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1::int=ANY(pg_blocking_pids(pid))', [firstPid]);
        for (const row of graph.rows) {
          const label = pendingQueries.get(Number(row.pid))?.label;
          if (label && blockedAt[label] === undefined) blockedAt[label] = performance.now();
        }
        if (['heartbeat', 'snapshot', 'operator'].every(label => blockedAt[label] !== undefined)) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(Object.keys(blockedAt).sort()).toEqual(['heartbeat', 'operator', 'snapshot']);
      // The actual collector must complete while the writer still holds its
      // lock. A fast successful scrape is measured, never assumed from startup.
      const scraped = await scrape;
      if (!scraped.ok) throw scraped.error;
      expect(scraped.value.text).toContain('darshan_server_observability_collector_available{collector="playback_transitions"} 1');
      expect(releaseAt).toBe(0);
      releaseAt = performance.now(); release.resolve();
      const writeScrape = outcome(request('scrape-write', 'GET', '/metrics'));
      requests.push(writeScrape);
      const written = await writer;
      if (!written.ok) throw written.error;
      const secondScrape = await writeScrape;
      if (!secondScrape.ok) throw secondScrape.error;
      expect(secondScrape.value.text).toContain('darshan_server_observability_collector_available{collector="playback_transitions"} 1');
      const results = await Promise.all([heartbeat, snapshotRead, operator]);
      for (const result of results) if (!result.ok) throw result.error;
      const [heartbeatResult, snapshotResult, operatorResult] = results;
      if (!heartbeatResult.ok || !snapshotResult.ok || !operatorResult.ok) throw new Error('Unreachable failed HTTP request');
      expect(heartbeatResult.value.data.playback_control.selection).toEqual({ kind: 'empty' });
      expect(snapshotResult.value.data.playback_control.selection).toEqual({ kind: 'empty' });
      expect(operatorResult.value.data.screen_ids.sort()).toEqual([screen, screens[1]].sort());
      const postcommitScrape = await request('scrape-postcommit', 'GET', '/metrics');
      expect(postcommitScrape.text).toContain('darshan_server_observability_collector_available{collector="playback_transitions"} 1');
      const phaseSamples = [...postcommitScrape.text.matchAll(/^darshan_server_playback_transition_targets\{([^}]+)\} ([^\s]+)$/gm)];
      expect(phaseSamples.filter(sample => sample[1].includes('phase="PENDING"')).reduce((sum, sample) => sum + Number(sample[2]), 0)).toBe(5000);
      const operation = (written.value as { operationId: string }).operationId;
      const exact = (await db.execute(sql`SELECT count(*)::int AS targets,count(DISTINCT target.screen_id)::int AS screens,
        count(DISTINCT target.command_id)::int AS commands,
        bool_and(target.generation=0 AND target.status='PENDING' AND target.command_id IS NOT NULL
          AND command.screen_id=target.screen_id AND command.payload->>'operation_id'=${operation}
          AND command.desired_snapshot_id IS NULL AND desired.snapshot_id IS NULL) AS exact
        FROM playback_transition_targets target JOIN device_commands command ON command.id=target.command_id
        JOIN device_desired_state desired ON desired.screen_id=target.screen_id WHERE target.operation_id=${operation}`)).rows[0];
      expect(exact).toEqual({ targets: 5000, screens: 5000, commands: 5000, exact: true });
      const cardinality = (await db.execute(sql`SELECT count(*)::int AS count FROM command_outbox outbox
        JOIN playback_transition_targets target ON target.command_id=outbox.command_id WHERE target.operation_id=${operation}`)).rows[0];
      expect(cardinality.count).toBe(5000);
      expect((await db.select().from(schema.publishes).where(eq(schema.publishes.id, publication)))[0])
        .toEqual({ ...publishedAudit, status: 'TAKEN_DOWN', taken_down_at: expect.any(Date), taken_down_by: testUser.id, takedown_reason: prefix });
      expect((await db.execute(sql`SELECT count(*)::int AS count FROM playback_transition_receipts WHERE operation_id=${operation}`)).rows[0].count).toBe(0);
      const cpu = process.cpuUsage(cpuBefore), heapAfter = process.memoryUsage().heapUsed;
      const measurements = { targets: 5000, seed_ms: seedMs, transaction_ms: committedAt - transactionAt,
        canonical_lock_observed_ms: committedAt - lockAt, deliberate_barrier_ms: releaseAt - lockAt,
        http_latency_ms: latency, scrape_during_barrier: true, second_scrape_started_before_commit: releaseAt < committedAt,
        barrier_wait_lower_bound_ms: Object.fromEntries(Object.entries(blockedAt).map(([label, at]) => [label, releaseAt - at])),
        sample_interval_ms: 5, application_pool_max: pool.options.max, sampled_application_pool_waiting_peak: waitingPeak, sampled_application_pool_connections_peak: connectionsPeak,
        heap_before_bytes: heapBefore, heap_after_bytes: heapAfter, sampled_heap_peak_bytes: Math.max(heapPeak, heapAfter),
        process_cpu_user_us: cpu.user, process_cpu_system_us: cpu.system,
        resource_measurement_window_ms: performance.now() - transactionAt,
        scope: 'resources include overlap plus verification; single-process loopback HTTP; one capped PostgreSQL; descriptive overlap, not fleet/soak/capacity approval' };
      console.info('WITHDRAWAL_CONTENTION_EVIDENCE ' + JSON.stringify(measurements));
    } finally {
      release.resolve();
      if (writer) await writer;
      await Promise.allSettled(requests);
      if (sampler) clearInterval(sampler);
      restoreObserver?.();
      clearQueuedScreenStateRefreshes();
      await api?.close();
      await stopJobs();
      // Fixtures are retained only in the lead-owned disposable contention DB;
      // lead drops that whole DB/container after evidence, not application data.
    }
  }, 60000);
});

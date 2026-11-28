import { fork, type ChildProcess } from 'node:child_process';
import { createSign, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { sql } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase } from '@/db';
import { buildDeviceSocketSignaturePayload } from './device-socket-auth';
import { ValkeyCommandClient } from './valkey-resp-client';

const valkey = process.env.TAKE_DOWN_TEST_VALKEY_URL;
type Api = { child: ChildProcess; port: number; rpc: (action: string, args?: Record<string, unknown>) => Promise<any> };
async function startApi(nodeId: string, namespace: string): Promise<Api> {
  const child = fork(fileURLToPath(new URL('../../test/fixtures/two-api-process.fixture.ts', import.meta.url)), [], {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, NODE_ENV: 'test', DARSHAN_PLAYBACK_AUTHORITY_FILE: '', REALTIME_BUS_PROVIDER: 'valkey', VALKEY_URL: valkey,
      VALKEY_NAMESPACE: namespace, VALKEY_PUBSUB_ENABLED: 'true', REALTIME_NODE_ID: nodeId, DARSHAN_REALTIME_SYNC_ENABLED: 'true',
      OUTBOX_DISPATCH_ENABLED: 'true',
      REALTIME_VALKEY_RECONNECT_MIN_MS: '10', REALTIME_VALKEY_RECONNECT_MAX_MS: '50', REALTIME_VALKEY_PUBLISH_TIMEOUT_MS: '500', LOG_LEVEL: 'error' },
  });
  let logs = '';
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', data => { logs = (logs + data).slice(-4000); });
  const port = await new Promise<number>((resolve, reject) => {
    const deadline = setTimeout(() => { child.kill(); reject(new Error(`API startup timeout: ${logs}`)); }, 30_000);
    child.on('message', (message: any) => { if (message.ready) { clearTimeout(deadline); resolve(message.port); } });
    child.once('exit', code => { clearTimeout(deadline); reject(new Error(`API exited ${code}: ${logs}`)); });
  });
  return { child, port, rpc: (action, args = {}) => new Promise((resolve, reject) => {
    const id = randomUUID();
    const deadline = setTimeout(() => { child.off('message', receive); reject(new Error(`API ${action} timeout: ${logs}`)); }, 10_000);
    const receive = (message: any) => { if (message.id === id) { clearTimeout(deadline); child.off('message', receive); message.error ? reject(new Error(message.error)) : resolve(message.result); } };
    child.on('message', receive); child.send({ id, action, ...args });
  }) };
}

describe.runIf(Boolean(valkey) && process.env.TAKE_DOWN_TWO_API_TEST === '1')('two actual API processes with Valkey and durable SQL', () => {
  afterAll(closeDatabase);
  it('routes nodeA withdrawal to signed player on nodeB, restores both subscriptions and recovers an omitted wake', async () => {
    await initializeDatabase();
    const db = getDatabase(), screen = randomUUID(), actor = randomUUID(), role = randomUUID(), schedule = randomUUID(), snapshot = randomUUID(), publication = randomUUID();
    const serial = `topology-${randomUUID()}`, namespace = `two-api:${randomUUID()}`;
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    await db.execute(sql`INSERT INTO roles(id,name) VALUES(${role},${role})`);
    await db.execute(sql`INSERT INTO users(id,email,password_hash,role_id) VALUES(${actor},${actor+'@fixture.test'},'fixture-not-login',${role})`);
    await db.execute(sql`INSERT INTO screens(id,name) VALUES(${screen},'two API topology')`);
    await db.execute(sql`INSERT INTO device_certificates(screen_id,serial,certificate_pem,public_key_pem,auth_version,expires_at)
      VALUES(${screen},${serial},'fixture',${keys.publicKey},'signature_v1',now()+interval '1 hour')`);
    await db.execute(sql`INSERT INTO schedules(id,name,start_at,end_at,created_by) VALUES(${schedule},'topology schedule',now(),now()+interval '1 hour',${actor})`);
    await db.execute(sql`INSERT INTO schedule_snapshots(id,schedule_id,payload) VALUES(${snapshot},${schedule},'{}'::jsonb)`);
    await db.execute(sql`INSERT INTO publishes(id,schedule_id,snapshot_id,published_by) VALUES(${publication},${schedule},${snapshot},${actor})`);
    await db.execute(sql`INSERT INTO publish_targets(publish_id,screen_id) VALUES(${publication},${screen})`);
    const apis: Api[] = []; let socket: Socket | undefined;
    const admin = new ValkeyCommandClient({ url: valkey, commandTimeoutMs: 500 });
    try {
      apis.push(await startApi('node-a', namespace)); apis.push(await startApi('node-b', namespace));
      const [a,b] = apis;
      const timestamp = Date.now().toString(), nonce = randomBytes(16).toString('hex');
      const signer = createSign('RSA-SHA256'); signer.update(buildDeviceSocketSignaturePayload({ deviceId: screen, serial, timestamp, nonce })); signer.end();
      socket = io(`http://127.0.0.1:${b.port}/device`, { transports: ['websocket'], reconnection: false, forceNew: true,
        auth: { device_id: screen, device_serial: serial, auth_version: 'v1', auth_timestamp: timestamp, auth_nonce: nonce, auth_signature: signer.sign(keys.privateKey,'base64') } });
      await new Promise<void>((resolve,reject) => { socket!.once('connect',resolve); socket!.once('connect_error',reject); });
      const hello = await new Promise<any>((resolve,reject) => socket!.timeout(5000).emit('HELLO', {
        device_id: screen, protocol_version: '1.0', session_id: 'two-api-fixture', app: { version: 'fixture' }, platform: { family: 'electron' },
      }, (error: Error | null, ack: unknown) => error ? reject(error) : resolve(ack)));
      expect(hello).toMatchObject({ type: 'HELLO_ACK', device_id: screen });
      const broadcasts: any[] = [], wakes: any[] = [];
      socket.on('RESYNC_REQUIRED', message => broadcasts.push(message)); socket.on('COMMAND_AVAILABLE',message => wakes.push(message));
      await vi.waitFor(async () => { await a.rpc('broadcast',{screenId:screen,marker:'initial'}); expect(broadcasts.length).toBeGreaterThan(0); });
      const withdrawal = await a.rpc('withdraw',{publishId:publication,actor});
      expect(withdrawal.operationId).toEqual(expect.any(String));
      await a.rpc('dispatch');
      await vi.waitFor(() => expect(wakes.length).toBeGreaterThan(0));
      const target = (await db.execute(sql`SELECT command_id FROM playback_transition_targets WHERE operation_id=${withdrawal.operationId}`)).rows[0];
      expect(target.command_id).toEqual(expect.any(String));
      await admin.command(['CLIENT','KILL','TYPE','PUBSUB']);
      const broadcastBefore = broadcasts.length, wakeBefore = wakes.length;
      await vi.waitFor(async () => { await a.rpc('broadcast',{screenId:screen,marker:'reconnected'}); expect(broadcasts.length).toBeGreaterThan(broadcastBefore); });
      await vi.waitFor(async () => { expect(await a.rpc('wake',{screenId:screen,marker:'reconnected'})).toMatchObject({status:'published',nodeId:'node-b'}); expect(wakes.length).toBeGreaterThan(wakeBefore); });
      socket.disconnect(); // Deliberately never dispatch this next wake.
      const command = await a.rpc('enqueue',{screenId:screen,actor});
      const claimed = await b.rpc('claim',{screenId:screen});
      expect(claimed.map((row: any) => row.id)).toContain(command.id);
      expect((await db.execute(sql`SELECT status FROM publishes WHERE id=${publication}`)).rows[0].status).toBe('TAKEN_DOWN');
    } finally {
      socket?.disconnect(); await admin.close();
      for (const api of apis) { try { await api.rpc('shutdown'); } finally { if (api.child.exitCode === null) api.child.kill(); } }
    }
  }, 90_000);
});

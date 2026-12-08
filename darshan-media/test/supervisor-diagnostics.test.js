import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { constants, openSync, closeSync, readSync, writeSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHostReadinessDiagnosticWriter, supervise } from '../src/supervisor.js';
import { temporaryTmpfs } from './fixtures/tmpfs-directory.mjs';

const diagnostic = { cause: 'LEASE_READ_FAILED', read_stage: 'OPEN', errno: 'EACCES', local_clock_ms: 100, check_gap_ms: 10, progress_age_ms: 20 };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function fixture(t, diagnosticWriter, extraEnv = {}) {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve));
  const runtime = await supervise({ sfuCommand: [process.execPath, fileURLToPath(new URL('./fixtures/sfu-child.mjs', import.meta.url)), String(port)],
    gatewayEntry: fileURLToPath(new URL('./fixtures/controller-child.mjs', import.meta.url)),
    env: { ...process.env, DARSHAN_MEDIA_SFU_URL: `http://127.0.0.1:${port}`, ...extraEnv }, diagnosticWriter });
  t.after(() => runtime.stop('TEST_CLEANUP')); return runtime;
}
test('writer is one-shot and bounded, with fixed fields, clamped numbers and drop telemetry', () => {
  const writes = [], callbacks = [];
  const writer = createHostReadinessDiagnosticWriter({ write: (_fd, bytes, callback) => { writes.push(bytes.toString()); callbacks.push(() => callback(null, bytes.length)); } });
  assert.equal(writer.submit('controller', { ...diagnostic, check_gap_ms: Infinity, progress_age_ms: 2 ** 40, local_clock_ms: -10, path: '/private/secret', message: 'secret', errno: 'untrusted text' }), true);
  const value = JSON.parse(writes[0]); assert.equal(value.check_gap_ms, null); assert.equal(value.progress_age_ms, 2 ** 31 - 1); assert.equal(value.local_clock_ms, 0); assert.equal(value.errno, 'OTHER');
  assert.equal(writes[0].includes('secret'), false); assert.ok(writes[0].length < 512);
  assert.equal(writer.submit('controller', diagnostic), false); assert.equal(writer.submit('supervisor', diagnostic), true);
  assert.equal(writer.submit('supervisor', diagnostic), false); assert.equal(writer.submit('untrusted role', diagnostic), false);
  assert.equal(writer.stats().in_flight, 2); assert.equal(writer.stats().accepted_events_total, 2); assert.equal(writer.stats().dropped_events_total, 3);
  callbacks.forEach(done => done()); assert.equal(writer.stats().in_flight, 0);
});
test('writer drops throwing diagnostics and write errors without throwing', () => {
  const writer = createHostReadinessDiagnosticWriter({ write: () => { throw Error('sink failed'); } });
  assert.equal(writer.submit('controller', diagnostic), false);
  assert.equal(writer.submit('supervisor', Object.defineProperty({}, 'cause', { get() { throw Error('bad diagnostic'); } })), false);
  assert.equal(writer.stats().in_flight, 0); assert.equal(writer.stats().dropped_events_total, 2);
});
test('a diagnostic throw or drop cannot prevent the existing SFU kill and stop', async t => {
  for (const behavior of ['throw', 'drop']) {
    const order = [], runtime = await fixture(t, { submit() { order.push('diagnostic'); if (behavior === 'throw') throw Error('sink failed'); return false; } });
    const kill = runtime.sfu.kill.bind(runtime.sfu); runtime.sfu.kill = signal => { order.push('SFU_KILL'); return kill(signal); };
    await runtime.stop('HOST_READINESS_LOST', diagnostic);
    assert.deepEqual(order.slice(0, 2), ['SFU_KILL', 'diagnostic']); assert.equal(runtime.sfu.signalCode, 'SIGKILL');
    assert.throws(() => process.kill(runtime.sfu.pid, 0), error => error.code === 'ESRCH');
  }
});
test('existing controller isolation IPC forwards only safe readiness diagnostics after SFU kill', async t => {
  const order = []; let received;
  const reported = new Promise(resolve => { received = resolve; });
  const writer = createHostReadinessDiagnosticWriter({ write: (_fd, bytes, callback) => {
    order.push('diagnostic'); received(JSON.parse(bytes.toString())); callback(null, bytes.length);
  } });
  const runtime = await fixture(t, writer, { TEST_HOST_READINESS_DIAGNOSTIC: '1' });
  const kill = runtime.sfu.kill.bind(runtime.sfu); runtime.sfu.kill = signal => { order.push('SFU_KILL'); return kill(signal); };
  const value = await Promise.race([reported, pause(2000).then(() => { throw Error('isolation diagnostic missing'); })]);
  assert.deepEqual(order.slice(0, 2), ['SFU_KILL', 'diagnostic']);
  assert.equal(value.role, 'controller'); assert.equal(value.cause, 'LEASE_READ_FAILED'); assert.equal(value.read_stage, 'OPEN'); assert.equal(value.errno, 'EACCES');
  assert.equal(JSON.stringify(value).includes('private'), false);
  await runtime.stop('TEST_CLEANUP'); assert.equal(runtime.sfu.signalCode, 'SIGKILL');
});
test('a full real OS FIFO cannot delay SFU death or require diagnostic flush/join', async t => {
  const directory = await temporaryTmpfs('darshan-diagnostic-pipe-'), fifo = path.join(directory, 'blocked.fifo');
  execFileSync('mkfifo', [fifo]);
  const reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK), filler = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK), sink = openSync(fifo, constants.O_WRONLY);
  const buffer = Buffer.alloc(4096, 120);
  try { while (true) writeSync(filler, buffer); } catch (error) { assert.equal(error.code, 'EAGAIN'); }
  const writer = createHostReadinessDiagnosticWriter({ fd: sink }), runtime = await fixture(t, writer);
  const began = performance.now();
  try {
    await Promise.race([runtime.stop('HOST_READINESS_LOST', diagnostic), pause(1500).then(() => { throw Error('SFU stop waited for diagnostic output'); })]);
    assert.equal(runtime.sfu.signalCode, 'SIGKILL'); assert.ok(performance.now() - began < 1500);
    assert.equal(writer.stats().in_flight, 1, 'the actual write remains blocked while enforcement has completed');
  } finally {
    try { while (readSync(reader, buffer, 0, buffer.length, null) > 0) {} } catch (error) { assert.equal(error.code, 'EAGAIN'); }
    await pause(30); closeSync(sink); closeSync(filler); closeSync(reader); await rm(directory, { recursive: true, force: true });
  }
});

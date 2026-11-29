import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { LiveKitAdapter } from '../src/livekit-adapter.js';

// Explicit bounded RPC integration. This deliberately does not impersonate
// WebRTC clients or count absent participants as real media/physical evidence.
test('owned real SFU enforces RPC credentials and idempotent absent removal without deleting its room', {
  skip: process.env.DARSHAN_REAL_SFU_TEST !== '1', timeout: 12000,
}, async () => {
  const target = new URL(process.env.DARSHAN_REAL_SFU_URL);
  assert.equal(target.protocol, 'http:'); assert.equal(target.hostname, '127.0.0.1');
  assert.ok(Number(target.port) >= 1024); assert.equal(target.pathname, '/');
  assert.equal(target.username + target.password + target.search + target.hash, '');
  const apiKey = process.env.DARSHAN_REAL_SFU_KEY, apiSecret = process.env.DARSHAN_REAL_SFU_SECRET;
  assert.match(apiKey ?? '', /^owned-/); assert.ok((apiSecret?.length ?? 0) >= 32);
  const adapter = new LiveKitAdapter({ url: target.origin, apiKey, apiSecret, timeoutMs: 2000 });
  const room = `owned-backend-followon-${randomUUID()}`;
  try {
    await adapter.rooms.createRoom({ name: room, emptyTimeout: 30, maxParticipants: 3 });
    assert.equal((await adapter.rooms.listRooms([room])).length, 1);
    assert.deepEqual(await adapter.rooms.listParticipants(room), []);
    await adapter.removeParticipant(room, 'owned-old-absent-admission');
    await adapter.removeParticipant(room, 'owned-old-absent-admission');
    assert.equal((await adapter.rooms.listRooms([room]))[0].name, room);
    const diagnostics = [];
    const denied = new LiveKitAdapter({ url: target.origin, apiKey, apiSecret: 'owned-intentionally-wrong-secret-at-least32',
      timeoutMs: 2000, onDiagnostic: code => diagnostics.push(code) });
    await assert.rejects(denied.removeParticipant(room, 'owned-absent'));
    assert.ok(diagnostics.includes('SFU_REMOVE_AUTH'));
    console.info('REAL_SFU_ADAPTER_EVIDENCE ' + JSON.stringify({ real_room_api: true, joined_participants: 0,
      exact_absent_removal_idempotent: true, room_preserved: true, wrong_credentials_rejected: true,
      scope: 'loopback real SFU RPC only; no WebRTC/RTP/physical receiver, TLS deployment or fleet qualification' }));
  } finally {
    await adapter.rooms.deleteRoom(room);
  }
});

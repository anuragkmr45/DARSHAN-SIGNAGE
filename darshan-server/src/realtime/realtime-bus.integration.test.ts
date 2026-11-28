import { describe, expect, it, vi } from 'vitest';
import { ValkeyRealtimeBus } from './realtime-bus';
import { ValkeyCommandClient } from './valkey-resp-client';

// Explicit opt-in URL for a disposable service: this suite kills Pub/Sub
// connections and must never inherit the application's ordinary VALKEY_URL.
const url = process.env.TAKE_DOWN_TEST_VALKEY_URL;
describe.runIf(Boolean(url))('independent Valkey realtime subscriptions (TD-48)', () => {
  it.each(['node-first', 'broadcast-first'])('retains both channels and restores them after disconnect: %s', async (order) => {
    const options = { url, namespace: `td48:${crypto.randomUUID()}`, tlsEnabled: false,
      publishTimeoutMs: 500, reconnectMinMs: 10, reconnectMaxMs: 50, pubsubEnabled: true };
    const receiver = new ValkeyRealtimeBus(options);
    const sender = new ValkeyRealtimeBus(options);
    const admin = new ValkeyCommandClient({ url, commandTimeoutMs: 500 });
    const node: unknown[] = [], broadcast: unknown[] = [];
    try {
      const subscribeNode = () => receiver.subscribeNode('a', message => { node.push(message); });
      const subscribeBroadcast = () => receiver.subscribeBroadcast(message => { broadcast.push(message); });
      if (order === 'node-first') { await subscribeNode(); await subscribeBroadcast(); }
      else { await subscribeBroadcast(); await subscribeNode(); }
      await sender.publishToNode('a', { type: 'COMMAND_AVAILABLE', marker: 'initial' });
      await sender.publishBroadcast({ type: 'RESYNC_REQUIRED', marker: 'initial' });
      await vi.waitFor(() => expect([node.length, broadcast.length]).toEqual([1, 1]));
      // This Valkey is an isolated test service; killing its Pub/Sub clients
      // exercises actual reconnect/resubscription rather than mocked callbacks.
      await admin.command(['CLIENT', 'KILL', 'TYPE', 'PUBSUB']);
      await vi.waitFor(async () => {
        await sender.publishToNode('a', { type: 'COMMAND_AVAILABLE', marker: 'reconnected' });
        await sender.publishBroadcast({ type: 'RESYNC_REQUIRED', marker: 'reconnected' });
        expect([node.length > 1, broadcast.length > 1]).toEqual([true, true]);
      });
    } finally {
      await Promise.all([receiver.close(), sender.close(), admin.close()]);
    }
  });
});

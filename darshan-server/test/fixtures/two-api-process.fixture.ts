// Real API process used only by the explicitly opted-in isolated topology test.
// Kept outside src so production API/CLI builds cannot include this IPC harness.
import { initializeDatabase, closeDatabase, getDatabase } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { createServer } from '@/server';
import { withdrawPlayback } from '@/services/playback-withdrawal';
import { claimDeviceCommands, createDeviceCommand } from '@/services/command-lifecycle-service';
import { dispatchPendingCommandOutboxBatch } from '@/services/outbox-dispatcher';
import { getRealtimeFanoutState, publishWakeToDevice } from '@/realtime/realtime-fanout';

if (!process.send || !process.env.TAKE_DOWN_TEST_VALKEY_URL) throw new Error('Disposable IPC topology fixture only');
assertDedicatedTestDatabase(process.env.DATABASE_URL!, 'Two-node API topology test');
await initializeDatabase();
const server = await createServer({ startOutboxDispatcher: false, startAvailabilityMonitor: false, startAuthorityReconciliation: false });
await server.listen({ host: '127.0.0.1', port: 0 });
const address = server.server.address() as { port: number };
process.send({ ready: true, port: address.port });
process.on('message', async (request: any) => {
  try {
    let result: unknown;
    switch (request.action) {
      case 'withdraw': result = await getDatabase().transaction(tx => withdrawPlayback(tx, { publishId: request.publishId, takenDownBy: request.actor })); break;
      case 'dispatch': result = await dispatchPendingCommandOutboxBatch(); break;
      case 'broadcast': result = await getRealtimeFanoutState().bus.publishBroadcast({ type: 'RESYNC_REQUIRED', device_id: request.screenId, marker: request.marker }); break;
      case 'wake': result = await publishWakeToDevice(request.screenId, { type: 'COMMAND_AVAILABLE', device_id: request.screenId, marker: request.marker }); break;
      case 'enqueue': result = await createDeviceCommand({ screenId: request.screenId, type: 'REFRESH', createdBy: request.actor }); break;
      case 'claim': result = await claimDeviceCommands(request.screenId); break;
      case 'shutdown': await server.close(); await closeDatabase(); process.send?.({ id: request.id, result: true }); process.disconnect(); return;
      default: throw new Error('Unknown fixture action');
    }
    process.send?.({ id: request.id, result });
  } catch (error) { process.send?.({ id: request.id, error: error instanceof Error ? error.message : String(error) }); }
});

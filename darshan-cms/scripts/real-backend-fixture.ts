// Run with the server's tsx/tsconfig. Never reads a developer .env file.
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createTestServer, generateTestToken, testUser } from '../../darshan-server/src/test/helpers';
import { getDatabase, schema } from '../../darshan-server/src/db';

const database = new URL(process.env.DATABASE_URL!);
if (database.hostname !== '127.0.0.1' || database.port !== '32769' || !/^\/darshan_cms_real_[a-f0-9]+_test$/.test(database.pathname)) throw new Error('Owned local test database required');
const server = await createTestServer();
const db = getDatabase();
const screenId = randomUUID(), scheduleId = randomUUID(), snapshotId = randomUUID(), publishId = randomUUID(), requestId = randomUUID();
const start = new Date(Date.now() + 3600_000), end = new Date(Date.now() + 7200_000);
const name = `Real backend withdrawal ${requestId.slice(0, 8)}`;
await db.insert(schema.screens).values({ id: screenId, name: 'Real backend pending player' });
await db.insert(schema.schedules).values({ id: scheduleId, name, start_at: start, end_at: end, created_by: testUser.id, owner_scope: 'ORGANIZATION' });
await db.insert(schema.scheduleSnapshots).values({ id: snapshotId, schedule_id: scheduleId, payload: { schedule: { id: scheduleId, items: [] } } });
await db.insert(schema.scheduleRequests).values({ id: requestId, schedule_id: scheduleId, schedule_payload: {}, requested_by: testUser.id, status: 'PUBLISHED' });
await db.insert(schema.publishes).values({ id: publishId, schedule_id: scheduleId, snapshot_id: snapshotId, schedule_request_id: requestId, published_by: testUser.id });
await db.insert(schema.publishTargets).values({ publish_id: publishId, screen_id: screenId, resolved_screen_ids: [screenId] });
const legacyScheduleId = randomUUID(), legacyRequestId = randomUUID();
const legacyName = `Legacy withdrawal ${legacyRequestId.slice(0, 8)}`;
await db.insert(schema.schedules).values({ id: legacyScheduleId, name: legacyName, start_at: start, end_at: end, created_by: testUser.id, owner_scope: 'ORGANIZATION' });
await db.insert(schema.scheduleRequests).values({ id: legacyRequestId, schedule_id: legacyScheduleId, schedule_payload: {}, requested_by: testUser.id, status: 'TAKEN_DOWN', taken_down_by: testUser.id, taken_down_at: new Date() });
const token = await generateTestToken(testUser.id);
await server.listen({ host: '127.0.0.1', port: Number(process.env.PORT) });
await writeFile(process.env.CMS_REAL_FIXTURE!, JSON.stringify({ token, requestId, publishId, screenId, name, legacyName }));
console.log('CMS_REAL_API_READY');
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void server.close().then(() => process.exit()); });

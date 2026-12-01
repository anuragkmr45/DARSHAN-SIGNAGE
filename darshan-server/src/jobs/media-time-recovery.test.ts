import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest';
import { eq,sql } from 'drizzle-orm';
vi.mock('@/services/site-time-health', () => { throw new Error('Unexpected protected time dependency'); });
import { config } from '@/config';
import { initializeDatabase,closeDatabase,getDatabase,schema } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { seedTestData,testUser } from '@/test/helpers';
import { initializeJobs,stopJobs,reconcilePendingMediaProcessing,queueDocumentConvert } from './index';
import { handleMediaProcessingFailure } from './media-transient-failure';
describe.runIf(process.env.SITE_TIME_PAIRING_PG_TEST==='1')('actual PostgreSQL processing intent recovery without protected time admission',()=>{
 beforeAll(async()=>{assertDedicatedTestDatabase(config.DATABASE_URL);await initializeDatabase();await seedTestData();await initializeJobs();});afterAll(async()=>{await stopJobs();await closeDatabase();});
 it('keeps transient PROCESSING state, deduplicates pg-boss intent without a collector and recovers a terminal-job fixture',async()=>{
  const db=getDatabase(),id=randomUUID(),object=randomUUID(),jobTable=sql`${sql.identifier(config.PG_BOSS_SCHEMA)}.job`;
  await db.insert(schema.storageObjects).values({id:object,bucket:'owned-no-transfer',object_key:object,sha256:'a'.repeat(64),size:64,content_type:'application/pdf'});
  await db.insert(schema.media).values({id,name:'owned transient processing fixture',type:'DOCUMENT',status:'PROCESSING',source_object_id:object,created_by:testUser.id});
  const temporary=Object.assign(new Error('Owned storage fault'),{code:'ECONNRESET'});await expect(handleMediaProcessingFailure({mediaId:id,error:temporary,statusReason:'DOCUMENT_CONVERSION_FAILED'})).rejects.toBe(temporary);
  expect((await db.select().from(schema.media).where(eq(schema.media.id,id)))[0]).toMatchObject({status:'PROCESSING',status_reason:'MEDIA_PROCESSING_RETRY_WAIT'});expect(await reconcilePendingMediaProcessing(1)).toEqual({queued:1,waiting:false});
  const jobs=async()=>(await db.execute(sql`SELECT id,state::text,retry_limit,retry_delay,retry_backoff,data FROM ${jobTable} WHERE name='document:convert' AND data->>'mediaId'=${id} ORDER BY created_on`)).rows;
  expect(await jobs()).toHaveLength(1);expect((await jobs())[0].data).toEqual({mediaId:id,sourceObjectId:object});expect((await jobs())[0].retry_limit).toBe(2);expect((await jobs())[0].retry_delay).toBeGreaterThanOrEqual(30);expect((await jobs())[0].retry_delay).toBeLessThanOrEqual(36);expect((await jobs())[0].retry_backoff).toBe(true);
  expect(await reconcilePendingMediaProcessing(1)).toEqual({queued:0,waiting:false});expect(await queueDocumentConvert({mediaId:id,sourceObjectId:object})).toBeNull();expect(await jobs()).toHaveLength(1);
  // Scoped old terminal fixture; this does not claim real elapsed retry budget.
  await db.execute(sql`UPDATE ${jobTable} SET state='failed',completed_on=now(),singleton_on=(now()-interval '2 minutes') AT TIME ZONE 'UTC' WHERE name='document:convert' AND data->>'mediaId'=${id}`);
  expect(await reconcilePendingMediaProcessing(1)).toEqual({queued:1,waiting:false});expect(await jobs()).toHaveLength(2);
  expect((await db.select().from(schema.media).where(eq(schema.media.id,id)))[0].status).toBe('PROCESSING');
  await db.update(schema.media).set({status:'FAILED',status_reason:'OWNED_FIXTURE_TERMINAL'}).where(eq(schema.media.id,id));
 });
});

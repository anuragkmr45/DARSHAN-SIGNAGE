import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, initializeDatabase, schema } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { seedTestData, testUser } from '@/test/helpers';

const stages=['begin','operation','authority','command','history','desired','desired-history','outbox','target','commit-before','commit-after'];
describe.runIf(process.env.TAKE_DOWN_CRASH_TEST==='1')('actual process-kill withdrawal durability (TD03)',()=>{
  beforeAll(async()=>{assertDedicatedTestDatabase(process.env.DATABASE_URL!);await initializeDatabase();await seedTestData();});
  afterAll(closeDatabase);
  async function fixture(){
    const db=getDatabase(),screen=randomUUID(),schedule=randomUUID(),snapshot=randomUUID(),publication=randomUUID();
    await db.insert(schema.screens).values({id:screen,name:'crash process fixture'});
    await db.insert(schema.schedules).values({id:schedule,name:'crash schedule',created_by:testUser.id,start_at:new Date(),end_at:new Date(Date.now()+3600_000)});
    await db.insert(schema.scheduleSnapshots).values({id:snapshot,schedule_id:schedule,payload:{}});
    await db.insert(schema.publishes).values({id:publication,schedule_id:schedule,snapshot_id:snapshot,published_by:testUser.id});
    await db.insert(schema.publishTargets).values({publish_id:publication,screen_id:screen});
    return {screen,publication};
  }
  async function run(f:Awaited<ReturnType<typeof fixture>>,phase:string,kill:boolean){
    const child=fork(fileURLToPath(new URL('../../test/fixtures/withdrawal-crash.fixture.ts',import.meta.url)),[f.publication,testUser.id,f.screen,phase],{
      execArgv:['--import','tsx'],stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,NODE_ENV:'test',DARSHAN_PLAYBACK_AUTHORITY_FILE:'',LOG_LEVEL:'fatal'}});
    let logs='',message:any;for(const stream of [child.stdout,child.stderr])stream?.on('data',chunk=>{logs=(logs+chunk).slice(-4000);});
    return new Promise<any>((resolve,reject)=>{
      const timeout=setTimeout(()=>{child.kill('SIGKILL');reject(new Error(`Child ${phase} timeout: ${logs}`));},15000);
      child.on('message',(value:any)=>{message=value;if(value.paused&&kill)child.kill('SIGKILL');});
      child.once('exit',(code,signal)=>{clearTimeout(timeout);if(kill&&signal==='SIGKILL'&&message?.paused===phase)resolve(message);else if(!kill&&code===0&&message?.result)resolve(message);else reject(new Error(`Unexpected child ${phase} exit ${code}/${signal}: ${JSON.stringify(message)} ${logs}`));});
    });
  }
  async function state(f:Awaited<ReturnType<typeof fixture>>){
    const db=getDatabase(),[publication]=await db.select().from(schema.publishes).where(eq(schema.publishes.id,f.publication));
    const counts=(await db.execute(sql`SELECT
      (SELECT count(*)::int FROM playback_transitions WHERE publish_ids @> ARRAY[${f.publication}::uuid]) operations,
      (SELECT count(*)::int FROM device_commands WHERE screen_id=${f.screen}) commands,
      (SELECT count(*)::int FROM device_desired_state WHERE screen_id=${f.screen}) desired,
      (SELECT count(*)::int FROM device_desired_state_history WHERE screen_id=${f.screen}) desired_history,
      (SELECT count(*)::int FROM device_command_status_history WHERE screen_id=${f.screen}) history,
      (SELECT count(*)::int FROM command_outbox WHERE screen_id=${f.screen}) outbox,
      (SELECT count(*)::int FROM playback_transition_targets WHERE screen_id=${f.screen}) targets`)).rows[0];
    return {publication,counts};
  }
  it.each(stages)('kills the actual writer at %s and resumes through a fresh process without duplicate intent',async phase=>{
    const f=await fixture();await run(f,phase,true);const killed=await state(f),committed=phase==='commit-after';
    expect(killed.publication.status).toBe(committed?'TAKEN_DOWN':'ACTIVE');
    expect(killed.counts).toEqual({operations:+committed,commands:+committed,desired:+committed,desired_history:+committed,history:+committed,outbox:+committed,targets:+committed});
    const restarted=await run(f,'none',false),after=await state(f);
    expect(after.publication.status).toBe('TAKEN_DOWN');expect(after.publication.takedown_reason).toBe('original-crash-audit');
    expect(after.counts).toEqual({operations:1,commands:1,desired:1,desired_history:1,history:2,outbox:1,targets:1});
    expect(restarted.claimed).toHaveLength(1);expect(restarted.claimed[0].token).toEqual(expect.any(String));
    if(committed){expect(after.publication.taken_down_at).toEqual(killed.publication.taken_down_at);expect(restarted.result.alreadyTakenDown).toBe(true);}
  },30000);
});

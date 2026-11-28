import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, getDatabasePool, initializeDatabase, schema } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { config } from '@/config';
import { seedTestData, testUser } from '@/test/helpers';
import { createScheduleReservationService } from './reservation-service';

describe.runIf(process.env.TAKE_DOWN_LIFECYCLE_RACE_TEST==='1')('two-connection ordinary publish/review serialization (TD12/15)',()=>{
  beforeAll(async()=>{assertDedicatedTestDatabase(config.DATABASE_URL);await initializeDatabase();await seedTestData();});
  afterAll(closeDatabase);
  it.each(['approve','reject'] as const)('a queued stale %s observes the actual publishing transaction commit and preserves its audit/ownership',async action=>{
    const db=getDatabase(),service=createScheduleReservationService(),screen=randomUUID(),schedule=randomUUID(),request=randomUUID(),presentation=randomUUID(),item=randomUUID(),snapshot=randomUUID(),publication=randomUUID(),reviewer=randomUUID();
    const start=new Date(Date.now()+3600_000),end=new Date(Date.now()+7200_000);
    await db.insert(schema.users).values({id:reviewer,email:`${reviewer}@owned.test`,password_hash:'unused fixture hash',role_id:testUser.role_id});
    await db.insert(schema.screens).values({id:screen,name:'owned two-connection lifecycle'});
    await db.insert(schema.presentations).values({id:presentation,name:'owned concurrent presentation',created_by:testUser.id});
    await db.insert(schema.schedules).values({id:schedule,name:'owned concurrent schedule',created_by:testUser.id,start_at:start,end_at:end});
    await db.insert(schema.scheduleItems).values({id:item,schedule_id:schedule,presentation_id:presentation,start_at:start,end_at:end,screen_ids:[screen]});
    await db.insert(schema.scheduleRequests).values({id:request,schedule_id:schedule,requested_by:testUser.id,status:'PENDING',schedule_payload:{}});
    await service.acquireHoldsForRequest({scheduleRequestId:request,scheduleId:schedule,ownerUserId:testUser.id,allowPrivateRefs:true});
    await service.promoteRequestHold({scheduleRequestId:request,reviewerId:testUser.id,reviewNotes:'original review'});
    let published!:()=>void,release!:()=>void,waiterStarted!:()=>void;
    const didPublish=new Promise<void>(resolve=>{published=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;}),didWaiterStart=new Promise<void>(resolve=>{waiterStarted=resolve;});
    let writerPid=0,waiterPid=0,expected:any;
    const writer=db.transaction(async tx=>{
      writerPid=Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
      await tx.insert(schema.scheduleSnapshots).values({id:snapshot,schedule_id:schedule,payload:{}});
      await tx.insert(schema.publishes).values({id:publication,schedule_id:schedule,snapshot_id:snapshot,published_by:testUser.id});
      await service.finalizeRequestPublish({scheduleRequestId:request,publishId:publication},tx);
      expected=(await tx.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id,request)))[0];
      published();await gate;
    });
    let review:Promise<unknown>|undefined;
    try{
      await didPublish;
      review=db.transaction(async tx=>{
        waiterPid=Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0].pid);waiterStarted();
        if(action==='approve')return service.promoteRequestHold({scheduleRequestId:request,reviewerId:reviewer,reviewNotes:'stale different actor'},tx);
        return service.releaseRequestReservations({scheduleRequestId:request,nextStatus:'REJECTED',releaseState:'RELEASED',releaseReason:'stale concurrent reject',reviewedBy:reviewer},tx);
      }).then(value=>({value}),error=>({error}));
      await didWaiterStart;expect(waiterPid).not.toBe(writerPid);
      // Observe the actual PostgreSQL lock graph, not an arbitrary sleep that
      // could pass before the second actor reaches its production predicate.
      let blocked=false;const deadline=Date.now()+3000;
      while(Date.now()<deadline){
        const row=await getDatabasePool()!.query('SELECT $1::int=ANY(pg_blocking_pids($2::int)) AS blocked',[writerPid,waiterPid]);
        if(row.rows[0].blocked){blocked=true;break;}
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      expect(blocked,'review must be serialized behind the actual uncommitted publisher').toBe(true);
      release();await writer;
      expect(await review).toMatchObject({error:{statusCode:409}});
      expect((await db.select().from(schema.scheduleRequests).where(eq(schema.scheduleRequests.id,request)))[0]).toEqual(expected);
      const reservations=await db.select().from(schema.scheduleReservations).where(and(eq(schema.scheduleReservations.schedule_request_id,request),eq(schema.scheduleReservations.state,'PUBLISHED')));
      expect(reservations).toHaveLength(1);expect(reservations[0].publish_id).toBe(publication);
      expect((await db.select().from(schema.publishes).where(eq(schema.publishes.id,publication)))[0].status).toBe('ACTIVE');
    }finally{release();await writer;await review;}
  },15000);
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, schema } from '@/db';
import { createServer } from '@/server';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import { SYSTEM_ROLE_DEFAULTS } from '@/rbac/system-roles';

/** Real route transactions on a newly created, normally migrated *_test DB.
 * Only owned UUID fixtures; no Screen, device, publication, or storage writes. */
describe('Explicit narrow schedule authoring', () => {
  let app: FastifyInstance;
  const actors: Record<string, { id: string; token: string }> = {};
  let deptA: string, deptB: string;
  const start = new Date(Date.now()+3600000).toISOString(), end = new Date(Date.now()+7200000).toISOString();
  const auth = (who: string) => ({ authorization: `Bearer ${actors[who].token}` });
  const post = (url: string, who: string, payload: unknown) => app.inject({ method: 'POST', url, headers: auth(who), payload });
  async function content(scope: 'ORGANIZATION'|'DEPARTMENT'|'RESTRICTED', dept: string|null = null) {
    const id=randomUUID(), media=randomUUID();
    await getDatabase().insert(schema.layouts).values({id,name:`Owned ${scope} layout`,aspect_ratio:'16:9',spec:{slots:[{id:'main',x:0,y:0,w:1,h:1}]},created_by:actors.super.id,owner_scope:scope,owner_department_id:dept});
    await getDatabase().insert(schema.media).values({id:media,name:`Owned ${scope} image`,type:'IMAGE',status:'READY',source_content_type:'image/png',created_by:actors.super.id,owner_scope:scope,owner_department_id:dept});
    return {id,media};
  }
  beforeAll(async()=>{
    await initializeDatabase();
    await getDatabase().insert(schema.roles).values(Object.entries(SYSTEM_ROLE_DEFAULTS).map(([name,permissions])=>({id:randomUUID(),name,permissions,is_system:true}))).onConflictDoNothing();
    const roles=await getDatabase().select().from(schema.roles);
    const departments=await getDatabase().insert(schema.departments).values([{name:`Authoring A ${randomUUID()}`},{name:`Authoring B ${randomUUID()}`}]).returning();deptA=departments[0].id;deptB=departments[1].id;
    for(const [label,roleName,department] of [['super','SUPER_ADMIN',null],['admin','ADMIN',null],['reviewer','ADMIN',null],['operator','OPERATOR',deptA],['outside','OPERATOR',deptB]] as const){
      const role=roles.find(x=>x.name===roleName)!;const id=randomUUID(),email=`${id}@example.invalid`;
      await getDatabase().insert(schema.users).values({id,email,password_hash:'no-password-login-fixture',role_id:role.id,department_id:department,is_active:true});
      const access=await generateAccessToken(id,email,role.id,role.name,department??undefined);
      await createSessionRepository().create({user_id:id,access_jti:access.jti,expires_at:access.expiresAt});actors[label]={id,token:access.token};
    }
    app=await createServer({startOutboxDispatcher:false,startAvailabilityMonitor:false,startAuthorityReconciliation:false});
  });
  afterAll(async()=>{if(app)await app.close();await closeDatabase();});

  for(const scope of ['DEPARTMENT','RESTRICTED'] as const)it(`ADMIN authors complete ${scope} presentation and schedule without broadening children`,async()=>{
    const child=await content(scope,scope==='DEPARTMENT'?deptA:null);
    const ordinary=await post('/api/v1/presentations','admin',{name:'Ordinary remains broad',layout_id:child.id});
    expect(ordinary.statusCode).toBe(400);
    const created=await post('/api/v1/presentations','admin',{name:'Scoped authoring',layout_id:child.id,scope_to_layout:true,owner_scope:'ORGANIZATION',created_by:actors.super.id});
    expect(created.statusCode,created.body).toBe(201);const presentation=created.json();expect(presentation.ownership.scope).toBe(scope);
    const [stored]=await getDatabase().select().from(schema.presentations).where(eq(schema.presentations.id,presentation.id));expect(stored.created_by).toBe(actors.admin.id);
    const slots=await app.inject({method:'PUT',url:`/api/v1/presentations/${presentation.id}/slots`,headers:auth('admin'),payload:{items:[{slot_id:'main',media_id:child.media}]}});
    expect(slots.statusCode,slots.body).toBe(200);
    const broad=await post('/api/v1/schedules','admin',{name:'Ordinary schedule',start_at:start,end_at:end});expect(broad.statusCode).toBe(201);expect(broad.json().ownership.scope).toBe('ORGANIZATION');
    expect((await post(`/api/v1/schedules/${broad.json().id}/items`,'admin',{presentation_id:presentation.id,start_at:start,end_at:end})).statusCode).toBe(400);
    const schedule=await post('/api/v1/schedules','admin',{name:'Scoped schedule',start_at:start,end_at:end,scope_to_presentation_id:presentation.id});
    expect(schedule.statusCode,schedule.body).toBe(201);expect(schedule.json().ownership.scope).toBe(scope);
    const item=await post(`/api/v1/schedules/${schedule.json().id}/items`,'admin',{presentation_id:presentation.id,start_at:start,end_at:end});expect(item.statusCode,item.body).toBe(201);
    expect((await app.inject({url:`/api/v1/schedules/${schedule.json().id}`,headers:auth('admin')})).statusCode).toBe(200);
    expect((await app.inject({url:`/api/v1/schedules/${schedule.json().id}`,headers:auth('reviewer')})).statusCode).toBe(200);
    expect((await app.inject({url:`/api/v1/schedules/${schedule.json().id}`,headers:auth('operator')})).statusCode).toBe(scope==='DEPARTMENT'?200:403);
    const [layout]=await getDatabase().select().from(schema.layouts).where(eq(schema.layouts.id,child.id));expect(layout.owner_scope).toBe(scope);expect(layout.created_by).toBe(actors.super.id);
  });

  it('keeps the operator department scope and writable draft for organization content',async()=>{
    const child=await content('ORGANIZATION');const created=await post('/api/v1/presentations','operator',{name:'Operator draft',layout_id:child.id,scope_to_layout:true});
    expect(created.statusCode,created.body).toBe(201);const presentation=created.json();expect(presentation.ownership).toMatchObject({scope:'DEPARTMENT',department_id:deptA});
    const slots=await app.inject({method:'PUT',url:`/api/v1/presentations/${presentation.id}/slots`,headers:auth('operator'),payload:{items:[{slot_id:'main',media_id:child.media}]}});expect(slots.statusCode,slots.body).toBe(200);
    expect((await app.inject({method:'PATCH',url:`/api/v1/presentations/${presentation.id}`,headers:auth('operator'),payload:{name:'Operator still edits own draft'}})).statusCode).toBe(200);
    const schedule=await post('/api/v1/schedules','operator',{name:'Operator schedule',start_at:start,end_at:end,scope_to_presentation_id:presentation.id});expect(schedule.statusCode,schedule.body).toBe(201);expect(schedule.json().ownership).toMatchObject({scope:'DEPARTMENT',department_id:deptA});
    expect((await post(`/api/v1/schedules/${schedule.json().id}/items`,'operator',{presentation_id:presentation.id,start_at:start,end_at:end})).statusCode).toBe(201);
    expect((await app.inject({url:`/api/v1/schedules/${schedule.json().id}`,headers:auth('outside')})).statusCode).toBe(403);
  });
  it('denies unreadable foreign layout and presentation before deriving any scope',async()=>{
    const child=await content('DEPARTMENT',deptB);
    expect((await post('/api/v1/presentations','operator',{name:'Denied foreign layout',layout_id:child.id,scope_to_layout:true})).statusCode).toBe(403);
    const foreign=await post('/api/v1/presentations','outside',{name:'Other department draft',layout_id:child.id,scope_to_layout:true});expect(foreign.statusCode,foreign.body).toBe(201);
    expect((await post('/api/v1/schedules','operator',{name:'Denied foreign presentation',start_at:start,end_at:end,scope_to_presentation_id:foreign.json().id})).statusCode).toBe(403);
  });
  it('enforces record-scoped custom grants on the exact authoring references and new parent',async()=>{
    const [role]=await getDatabase().insert(schema.roles).values({id:randomUUID(),name:`AUTHOR_SCOPE_${randomUUID()}`,is_system:false,permissions:{grants:[
      {action:'read',subject:'Layout',conditions:{owner_department_id:deptA}}, {action:'manage',subject:'Layout',conditions:{owner_department_id:deptA}},
      {action:'create',subject:'Presentation',conditions:{owner_department_id:deptA}}, {action:'manage',subject:'Presentation',conditions:{owner_department_id:deptA}},
      {action:'read',subject:'Presentation',conditions:{owner_department_id:deptA}}, {action:'create',subject:'Schedule'}, {action:'manage',subject:'Schedule'}
    ]}}).returning();
    const id=randomUUID(),email=`${id}@example.invalid`;await getDatabase().insert(schema.users).values({id,email,password_hash:'no-password-login-fixture',role_id:role.id,department_id:deptA,is_active:true});
    const access=await generateAccessToken(id,email,role.id,role.name,deptA);await createSessionRepository().create({user_id:id,access_jti:access.jti,expires_at:access.expiresAt});actors.scoped={id,token:access.token};
    const own=await content('DEPARTMENT',deptA),foreign=await content('DEPARTMENT',deptB);
    expect((await post('/api/v1/presentations','scoped',{name:'Scoped own source',layout_id:own.id,scope_to_layout:true})).statusCode).toBe(201);
    expect((await post('/api/v1/presentations','scoped',{name:'Denied conditional foreign source',layout_id:foreign.id,scope_to_layout:true})).statusCode).toBe(403);
    const foreignPresentation=await post('/api/v1/presentations','outside',{name:'Foreign conditional schedule source',layout_id:foreign.id,scope_to_layout:true});expect(foreignPresentation.statusCode).toBe(201);
    expect((await post('/api/v1/schedules','scoped',{name:'Denied conditional schedule',start_at:start,end_at:end,scope_to_presentation_id:foreignPresentation.json().id})).statusCode).toBe(403);
  });
  it('preserves ordinary ADMIN organization defaults without opt-in',async()=>{
    const child=await content('ORGANIZATION');const result=await post('/api/v1/presentations','admin',{name:'Unchanged normal create',layout_id:child.id});expect(result.statusCode,result.body).toBe(201);expect(result.json().ownership.scope).toBe('ORGANIZATION');
  });
});

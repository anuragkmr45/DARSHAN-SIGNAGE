"""Read-only proof for explicitly approved completion of the new release.

This module cannot apply migrations, restore a database, or write object data.
The JavaScript probe uses the migration verifier already present in the signed
Backend image. It holds its migration lock in a read-only transaction.
"""
from deployment.contract.site import ContractError, canonical_sha256


def require(condition, reason):
    if not condition:
        raise ContractError(reason)


def validate_strategy(value, *, descriptor, transaction_id, from_release, execution_sha256):
    fields = {'schema_version', 'strategy', 'site', 'environment', 'transaction_id', 'from_release',
              'to_release', 'descriptor_sha256', 'execution_sha256', 'migration_manifest_sha256',
              'schema_fingerprint_sha256', 'complete_schema_sha256', 'object_bounds', 'probe_deadline_ms'}
    require(isinstance(value, dict) and set(value) == fields and type(value['schema_version']) is int and
            value['schema_version'] == 1 and value['strategy'] == 'COMPLETE_VERIFIED_NEW_RELEASE',
            'SIGNED_FORWARD_RECOVERY_STRATEGY_REQUIRED')
    expected = {'site': descriptor['site'], 'environment': descriptor['environment'],
                'transaction_id': transaction_id, 'from_release': from_release,
                'to_release': descriptor['release'], 'descriptor_sha256': canonical_sha256(descriptor),
                'execution_sha256': execution_sha256}
    require(all(value[key] == item for key, item in expected.items()), 'FORWARD_RECOVERY_STRATEGY_BINDING_CHANGED')
    import re
    require(all(isinstance(value[key], str) and re.fullmatch('[a-f0-9]{64}', value[key]) for key in
                ('migration_manifest_sha256', 'schema_fingerprint_sha256','complete_schema_sha256')), 'FORWARD_RECOVERY_FINGERPRINT_PINS_REQUIRED')
    require(type(value['probe_deadline_ms']) is int and 0 < value['probe_deadline_ms'] <= 2147483647,
            'EXPLICIT_FORWARD_PROBE_DEADLINE_REQUIRED')
    bounds = value['object_bounds']
    require(isinstance(bounds, dict) and set(bounds) == {'max_buckets', 'max_objects', 'max_payload_bytes'} and
            all(type(item) is int and 0 < item <= 9007199254740991 for item in bounds.values()),
            'EXPLICIT_FORWARD_OBJECT_OBSERVATION_BOUNDS_REQUIRED')
    return value


def validate_observation(value, strategy, original_database):
    require(isinstance(value, dict) and value.get('status') == 'PASS' and
            value.get('transaction_read_only') is True and value.get('postgres_tls') is True and
            value.get('migration_lock_acquired') is True and value.get('other_active_sessions') == 0,
            'READ_ONLY_NO_INFLIGHT_MIGRATION_PROOF_REQUIRED')
    require(value.get('database') == original_database, 'FORWARD_DATABASE_IDENTITY_CHANGED')
    run=value.get('deployment_run')
    require(isinstance(run,dict) and run.get('release_id')==strategy['to_release'] and
            run.get('site_name')==strategy['site'] and run.get('mode')=='UPGRADE' and
            ((run.get('status')=='RUNNING' and run.get('last_step') in ('MAINTENANCE_STARTED','MIGRATIONS_APPLIED')) or
             (run.get('status')=='COMPLETE' and run.get('last_step')=='BACKEND_READY')) and
            value.get('ledger_execution_states_verified') is True,'CANONICAL_UPGRADE_RUN_NOT_FORWARD_RECOVERABLE')
    plan = value.get('migration_plan')
    require(isinstance(plan, dict) and plan.get('ledgerPresent') is True and plan.get('adoptionRequired') is False and
            plan.get('pending') == [] and plan.get('unmanagedObjects') == [] and isinstance(plan.get('applied'), list) and
            bool(plan['applied']) and plan.get('manifestFingerprint') == strategy['migration_manifest_sha256'] and
            plan.get('databaseFingerprint') == strategy['schema_fingerprint_sha256'],
            'NEW_RELEASE_MIGRATION_NOT_PROVEN_COMPLETE')
    validate_objects(value.get('objects'),strategy['object_bounds'])
    return value


def validate_objects(inventory,bounds):
    require(isinstance(inventory, dict) and set(inventory) == {'buckets', 'objects'} and
            isinstance(inventory['buckets'], list) and inventory['buckets'] == sorted(set(inventory['buckets'])) and
            len(inventory['buckets']) <= bounds['max_buckets'] and isinstance(inventory['objects'], list) and
            len(inventory['objects']) <= bounds['max_objects'], 'COMPLETE_BOUNDED_OBJECT_OBSERVATION_REQUIRED')
    import re
    seen = set(); total = 0
    for item in inventory['objects']:
        require(isinstance(item, dict) and set(item) == {'bucket', 'key', 'bytes', 'sha256'} and
                item['bucket'] in inventory['buckets'] and isinstance(item['key'], str) and bool(item['key']) and
                type(item['bytes']) is int and item['bytes'] >= 0 and isinstance(item['sha256'], str) and
                re.fullmatch('[a-f0-9]{64}', item['sha256']), 'COMPLETE_OBJECT_CONTENT_HASH_REQUIRED')
        identity = (item['bucket'], item['key'])
        require(identity not in seen, 'DUPLICATE_FORWARD_OBJECT_OBSERVATION')
        seen.add(identity); total += item['bytes']
    require(total <= bounds['max_payload_bytes'], 'FORWARD_OBJECT_OBSERVATION_BOUND_EXCEEDED')
    return inventory


def require_objects_preserved(before, after):
    require(set(before['buckets']) <= set(after['buckets']), 'FORWARD_EXISTING_BUCKET_REMOVED')
    found = {(item['bucket'], item['key']): item for item in after['objects']}
    require(all(found.get((item['bucket'], item['key'])) == item for item in before['objects']),
            'FORWARD_EXISTING_OBJECT_CHANGED_OR_REMOVED')


def validate_complete_fingerprint(value,strategy,original,plan):
    """Require the complete PG catalog pin and retain every historical ledger row.

    The separate read-only PG15 fingerprint adapter validates all supported
    catalog kinds and rejects unknown objects before this comparison is called.
    """
    require(value.get('status')=='PASS' and value.get('database')==original.get('database') and
            value.get('schema_sha256')==strategy['complete_schema_sha256'],'FORWARD_COMPLETE_DATABASE_CATALOG_PIN_MISMATCH')
    rows=value.get('ledger');old=original.get('ledger')
    require(isinstance(rows,list) and bool(rows) and isinstance(old,list) and bool(old),'FORWARD_COMPLETE_LEDGER_REQUIRED')
    found={row['migration_id']:row for row in rows};previous={row['migration_id']:row for row in old}
    require(len(found)==len(rows) and len(previous)==len(old) and all(found.get(key)==row for key,row in previous.items()),
            'FORWARD_HISTORICAL_MIGRATION_LEDGER_CHANGED')
    planned={row['migration_id']:row for row in plan['applied']}
    require(set(planned)==set(found) and all(all(found[key][field]==row[field] for field in
                ('checksum_sha256','release_id','applied_method')) for key,row in planned.items()) and
            all(row['release_id']==strategy['to_release'] and row['applied_method']=='APPLIED' and row['execution_state']=='SUCCEEDED'
                for key,row in found.items() if key not in previous),'FORWARD_NEW_MIGRATION_LEDGER_BINDING_CHANGED')
    return value


# Shared verbatim by the real host and the isolated native integration. No
# supplied SQL, URLs, executable paths or scripts are evaluated by this library.
PROBE_LIBRARY = r'''
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const ledger = require('/app/dist-cli/src/deployment/migration-ledger.js');
const {ListBucketsCommand,ListObjectsV2Command,GetObjectCommand} = require('@aws-sdk/client-s3');
async function observeObjects(s3,bounds,abort,onBody) {
  const buckets=((await s3.send(new ListBucketsCommand({}),{abortSignal:abort.signal})).Buckets||[]).map(b=>b.Name).sort();
  assert(buckets.length<=bounds.max_buckets);assert.equal(new Set(buckets).size,buckets.length);
  let objects=[],total=0;
  for(const bucket of buckets) {
    let token,seen=new Set();
    do {
      const page=await s3.send(new ListObjectsV2Command({Bucket:bucket,ContinuationToken:token}),{abortSignal:abort.signal});
      for(const item of page.Contents||[]) {
        assert(typeof item.Key==='string' && item.Key.length>0);assert(Number.isSafeInteger(item.Size) && item.Size>=0);
        assert(objects.length<bounds.max_objects && total+item.Size<=bounds.max_payload_bytes);
        const response=await s3.send(new GetObjectCommand({Bucket:bucket,Key:item.Key}),{abortSignal:abort.signal});onBody(response.Body);
        let bytes=0;const hash=crypto.createHash('sha256');
        for await (const block of response.Body) {bytes+=block.length;assert(bytes<=item.Size && total+bytes<=bounds.max_payload_bytes);hash.update(block);}
        onBody(undefined);assert.equal(bytes,item.Size);total+=bytes;
        objects.push({bucket,key:item.Key,bytes,sha256:hash.digest('hex')});
      }
      const next=page.NextContinuationToken;
      if(page.IsTruncated){assert(typeof next==='string' && next && !seen.has(next));seen.add(next);token=next;}
      else token=undefined;
    }while(token);
  }
  objects.sort((a,b)=>a.bucket<b.bucket?-1:a.bucket>b.bucket?1:a.key<b.key?-1:a.key>b.key?1:0);
  return {buckets,objects};
}
async function observeObjectsBounded(s3,bounds,deadlineMs) {
  assert(Number.isInteger(deadlineMs) && deadlineMs>0 && deadlineMs<=2147483647);
  const abort=new AbortController();let expired=false,activeBody;
  const timer=setTimeout(()=>{expired=true;abort.abort();activeBody?.destroy(new Error('Object observation deadline'));s3.destroy();},deadlineMs);
  try{const objects=await observeObjects(s3,bounds,abort,body=>activeBody=body);assert.equal(expired,false);return {status:'PASS',object_tls:true,objects};}
  finally{clearTimeout(timer);}
}
async function observeForward(client,s3,bounds,target,deadlineMs) {
  assert(Number.isInteger(deadlineMs) && deadlineMs>0 && deadlineMs<=2147483647);
  const abort=new AbortController();let expired=false,activeBody;
  const timer=setTimeout(()=>{expired=true;abort.abort();activeBody?.destroy(new Error('Forward observation deadline'));
    s3.destroy();client.end().catch(()=>{});},deadlineMs);
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SELECT set_config('statement_timeout',$1,true)",[String(deadlineMs)]);
    const ro = (await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only;
    assert.equal(ro,'on');
    const tls=(await client.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0].ssl;
    assert.equal(tls,true);
    const lock=(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('darshan:production-migration-ledger')) AS acquired")).rows[0].acquired;
    assert.equal(lock,true,'Migration runner is still active');
    const active=(await client.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid() AND state IS DISTINCT FROM 'idle'")).rows[0].n;
    assert.equal(active,0,'Another application transaction is still active');
    const database=(await client.query("SELECT datname AS name,oid::bigint::text AS oid,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()")).rows[0];
    database.oid=Number(database.oid);assert(Number.isSafeInteger(database.oid));
    const plan=await ledger.planDatabaseMigrations(client,await ledger.loadMigrationManifest());
    const settings=(await client.query("SELECT current_setting('search_path') AS path,current_setting('TimeZone') AS timezone")).rows[0];
    await client.query("SELECT set_config('search_path','pg_catalog',true),set_config('TimeZone','UTC',true)");
    let complete;
    try{complete=(await client.query(COMPLETE_CATALOG_SQL)).rows;}
    finally{if(!expired)await client.query("SELECT set_config('search_path',$1,true),set_config('TimeZone',$2,true)",[settings.path,settings.timezone]);}
    assert.equal(complete.length,1);assert.equal(Object.keys(complete[0]).length,1);
    const executions=(await client.query("SELECT count(*)::int n FROM darshan_schema_migrations WHERE execution_state IS DISTINCT FROM CASE applied_method WHEN 'APPLIED' THEN 'SUCCEEDED' WHEN 'BASELINED' THEN 'BASELINED' WHEN 'ADOPTED' THEN 'ADOPTED' END OR applied_method NOT IN ('APPLIED','BASELINED','ADOPTED')")).rows[0].n;
    assert.equal(executions,0,'Noncanonical migration execution metadata');
    const runs=(await client.query('SELECT release_id,site_name,role_manifest_sha256,mode,status,last_step FROM darshan_deployment_runs WHERE release_id=$1',[target.release])).rows;
    assert.equal(runs.length,1);const run=runs[0];
    assert.equal(run.site_name,target.site);assert.equal(run.role_manifest_sha256,target.role_manifest_sha256);assert.equal(run.mode,'UPGRADE');
    const objects=await observeObjects(s3,bounds,abort,body=>activeBody=body);
    const result={status:'PASS',transaction_read_only:true,postgres_tls:true,migration_lock_acquired:true,
      other_active_sessions:active,database,migration_plan:plan,objects};
    result.deployment_run=run;result.ledger_execution_states_verified=true;
    result.complete_catalog_raw=Object.values(complete[0])[0];return result;
  } finally {
    try{if(!expired)await client.query('ROLLBACK');}finally{clearTimeout(timer);}
    assert.equal(expired,false,'Forward observation deadline exceeded');
  }
}
'''


def production_probe_source(bounds, target, deadline_monotonic_ns):
    import json
    from database_fingerprint import SQL
    return PROBE_LIBRARY + '\nconst COMPLETE_CATALOG_SQL='+json.dumps(SQL)+';\nconst PROBE_PARAMETERS='+json.dumps(
        {'bounds':bounds,'target':target,'deadline_ns':str(deadline_monotonic_ns)})+';\n'+r'''
const {Pool}=require('pg');
const {config}=require('/app/dist-cli/src/config/index.js');
const {createDatabasePoolConfig}=require('/app/dist-cli/src/db/index.js');
const {S3Client}=require('@aws-sdk/client-s3');
(async()=>{
  assert.equal(config.DATABASE_TLS_ENABLED,true);assert.equal(config.MINIO_USE_SSL,true);
  const remaining=()=>{const ns=BigInt(PROBE_PARAMETERS.deadline_ns)-process.hrtime.bigint();assert(ns>0n,'Forward deadline exceeded before connection');return Math.max(1,Number(ns/1000000n));};
  const pool=new Pool({...createDatabasePoolConfig({connectionString:config.DATABASE_URL,tlsEnabled:true,caCertPath:config.DATABASE_CA_CERT_PATH}),connectionTimeoutMillis:remaining()});
  const s3=new S3Client({endpoint:'https://'+config.MINIO_ENDPOINT+':'+config.MINIO_PORT,region:config.MINIO_REGION,
    forcePathStyle:true,credentials:{accessKeyId:config.MINIO_ACCESS_KEY,secretAccessKey:config.MINIO_SECRET_KEY}});
  const client=await pool.connect();
  try{const observed=await observeForward(client,s3,PROBE_PARAMETERS.bounds,PROBE_PARAMETERS.target,remaining());console.log(JSON.stringify(observed));}finally{client.release();await pool.end();s3.destroy();}
})().catch(()=>{console.error('FORWARD_READ_ONLY_PROOF_FAILED');process.exitCode=1;});
'''


def production_object_source(bounds,deadline_monotonic_ns):
    import json
    return PROBE_LIBRARY+'\nconst OBJECT_PARAMETERS='+json.dumps({'bounds':bounds,'deadline_ns':str(deadline_monotonic_ns)})+';\n'+r'''
const {config}=require('/app/dist-cli/src/config/index.js');const {S3Client}=require('@aws-sdk/client-s3');
(async()=>{
 assert.equal(config.MINIO_USE_SSL,true);
 const ns=BigInt(OBJECT_PARAMETERS.deadline_ns)-process.hrtime.bigint();assert(ns>0n);
 const s3=new S3Client({endpoint:'https://'+config.MINIO_ENDPOINT+':'+config.MINIO_PORT,region:config.MINIO_REGION,
   forcePathStyle:true,credentials:{accessKeyId:config.MINIO_ACCESS_KEY,secretAccessKey:config.MINIO_SECRET_KEY}});
 try{const observed=await observeObjectsBounded(s3,OBJECT_PARAMETERS.bounds,Math.max(1,Number(ns/1000000n)));console.log(JSON.stringify(observed));}finally{s3.destroy();}
})().catch(()=>{console.error('PRE_SQL_OBJECT_OBSERVATION_FAILED');process.exitCode=1;});
'''

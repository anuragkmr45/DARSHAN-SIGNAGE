#!/usr/bin/env python3
"""Actual bounded PostgreSQL/object forward proof; no target qualification."""
import datetime
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT))
from deployment.contract.site import ContractError, canonical_sha256
from deployment.recovery.forward import PROBE_LIBRARY,validate_strategy,validate_observation,validate_objects,validate_complete_fingerprint,require_objects_preserved
sys.path.insert(0,str(ROOT/'scripts/single-vm'))
from database_fingerprint import SQL,readonly_sql,validate_and_fingerprint

PG='postgres:15-alpine'
APP='darshan-server:2026-12-11-a2e5305-staging'
MINIO='darshan-minio:RELEASE.2025-10-15T17-29-55Z'
LABEL='com.darshan.owned-forward-recovery-fixture'


def main():
    run='forward-native-'+uuid.uuid4().hex[:16];password=secrets.token_hex(32);events=[];owned=[];pg=None
    output=ROOT/'outputs/unified-deployment-20261211/update-forward'/run;output.mkdir(parents=True)
    result={'schema_version':1,'run':run,'status':'FAIL','scope':'Actual isolated PostgreSQL migration and read-only object preservation proof',
        'predecessor':'Synthetic canonical baseline omits final migration; not actual installed r1 inventory',
        'fault_trigger':'INTENTIONAL_FIXTURE_EXIT_17; actual child termination after actual committed migration SQL',
        'canonical_role_upgrade_sh':'NOT RUN; canonical migration library and deployment-run library executed',
        'host_canonical_six_role_activation':'SIMULATED IN SEPARATE HOST TESTS','actual_site_target_acceptance':'NOT RUN',
        'qualified_restore_attestation':'NOT CLAIMED','strategy':'COMPLETE_VERIFIED_NEW_RELEASE',
        'source_sha256':{name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in
            ('deployment/linux.py','deployment/recovery/forward.py','deployment/recovery/tests/native_forward.py','scripts/single-vm/database_fingerprint.py')}}
    def command(args,check=True,timeout=180,stdin=None):
        value=subprocess.run(list(map(str,args)),text=True,capture_output=True,timeout=timeout,input=stdin)
        events.append({'argv':list(map(str,args)),'exit':value.returncode,'stdout':value.stdout.replace(password,'[REDACTED]'),
            'stderr':value.stderr.replace(password,'[REDACTED]'),**({'stdin_sha256':hashlib.sha256(stdin.encode()).hexdigest()} if stdin is not None else {})})
        if check and value.returncode:raise RuntimeError('Owned native command failed: '+value.stderr.replace(password,'[REDACTED]')[:600])
        return value
    def inspect(cid):
        row=json.loads(command(['docker','inspect',cid]).stdout)[0]
        if row['Config'].get('Labels',{}).get(LABEL)!=run:raise RuntimeError('Exact owned container label required')
        return row
    try:
      result['images']={tag:command(['docker','image','inspect',tag,'--format','{{.Id}}']).stdout.strip() for tag in (PG,APP,MINIO)}
      with tempfile.TemporaryDirectory(prefix=run+'-',dir='/dev/shm') as name:
        private=Path(name);private.chmod(0o700)
        (private/'password').write_text(password);(private/'password').chmod(0o600)
        command(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',private/'server.key','-out',private/'server.crt',
            '-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-addext','basicConstraints=critical,CA:TRUE'])
        (private/'server.key').chmod(0o600);shutil.copyfile(private/'server.crt',private/'ca.crt')
        pg=command(['docker','run','--pull=never','-d','--name',run+'-pg','--label',LABEL+'='+run,'--network','none',
            '--memory','384m','--memory-swap','384m','--pids-limit','96','--tmpfs','/var/lib/postgresql/data:rw,nosuid,nodev,size=192m',
            '--tmpfs','/run/fixture:rw,nosuid,nodev,size=16m','--mount','type=bind,src='+name+',dst=/input,readonly',
            '-e','POSTGRES_USER=fixture_admin','-e','POSTGRES_PASSWORD_FILE=/run/fixture/password',
            '-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256','--entrypoint','sh',PG,'-ec',
            'cp /input/password /input/server.crt /input/server.key /input/ca.crt /run/fixture/; '
            'chown -R postgres:postgres /run/fixture; chmod 700 /run/fixture; chmod 600 /run/fixture/password /run/fixture/server.key; '
            'exec docker-entrypoint.sh postgres -c listen_addresses=127.0.0.1 -c ssl=on -c ssl_cert_file=/run/fixture/server.crt '
            '-c ssl_key_file=/run/fixture/server.key -c ssl_ca_file=/run/fixture/ca.crt -c shared_buffers=48MB -c max_connections=12']).stdout.strip()
        owned.append(pg);pgrow=inspect(pg)
        assert pgrow['HostConfig']['NetworkMode']=='none' and not pgrow['HostConfig'].get('PortBindings')
        assert all(m['Type']!='volume' for m in pgrow['Mounts'])
        minio=command(['docker','run','--pull=never','-d','--name',run+'-objects','--label',LABEL+'='+run,'--network','container:'+pg,
            '--memory','256m','--memory-swap','256m','--pids-limit','64','--read-only',
            '--tmpfs','/data:rw,nosuid,nodev,size=64m','--tmpfs','/run/fixture:rw,nosuid,nodev,size=16m',
            '--mount','type=bind,src='+name+',dst=/input,readonly','-e','MINIO_ROOT_USER=ownedfixture',
            '-e','MINIO_ROOT_PASSWORD_FILE=/input/password','--entrypoint','sh',MINIO,'-ec',
            'mkdir /run/fixture/certs; cp /input/server.crt /run/fixture/certs/public.crt; cp /input/server.key /run/fixture/certs/private.key; '
            'chmod 600 /run/fixture/certs/private.key; exec /usr/bin/minio server /data --address 127.0.0.1:9000 '
            '--console-address 127.0.0.1:9001 --certs-dir /run/fixture/certs']).stdout.strip()
        owned.append(minio);mrow=inspect(minio)
        assert mrow['HostConfig']['NetworkMode']=='container:'+pg and not mrow['HostConfig'].get('PortBindings')
        assert all(m['Type'] in ('tmpfs','bind') and (m['Type']!='bind' or m['RW'] is False) for m in mrow['Mounts'])
        for _ in range(60):
            if command(['docker','exec',pg,'pg_isready','-h','127.0.0.1','-U','fixture_admin'],check=False).returncode==0:break
            time.sleep(0.2)
        else:raise RuntimeError('Isolated PostgreSQL readiness timed out')
        command(['docker','exec',pg,'sh','-ec','export PGPASSWORD="$(cat /run/fixture/password)"; exec psql -X -v ON_ERROR_STOP=1 '
            '"host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname=postgres sslmode=verify-full sslrootcert=/run/fixture/ca.crt" '
            '-c "CREATE DATABASE fixture_app"'])
        prefix=r'''
const fs=require('node:fs');const {Client}=require('pg');
const {S3Client,CreateBucketCommand,PutObjectCommand}=require('@aws-sdk/client-s3');
const migration=require('/app/dist-cli/src/deployment/migration-ledger.js');
const runs=require('/app/dist-cli/src/deployment/deployment-run-state.js');
const cfg={host:'127.0.0.1',port:5432,user:'fixture_admin',database:'fixture_app',password:fs.readFileSync('/input/password','utf8'),
 ssl:{ca:fs.readFileSync('/input/ca.crt','utf8'),rejectUnauthorized:true,servername:'localhost'}};
const target={site:'owned-forward',release:'owned-forward-new',role_manifest_sha256:'a'.repeat(64)};
const s3=new S3Client({endpoint:'https://localhost:9000',region:'us-east-1',forcePathStyle:true,maxAttempts:2,
 credentials:{accessKeyId:'ownedfixture',secretAccessKey:fs.readFileSync('/input/password','utf8')}});
const identity={releaseId:target.release,siteName:target.site,manifestSha256:target.role_manifest_sha256};
'''+'\nconst COMPLETE_CATALOG_SQL='+json.dumps(SQL)+';\n'
        def node(source,check=True):
            cidname=run+'-client-'+uuid.uuid4().hex[:8]
            completed=command(['docker','run','--pull=never','--name',cidname,'--label',LABEL+'='+run,'--network','container:'+pg,
                '--memory','512m','--memory-swap','512m','--pids-limit','96','--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=16m',
                '--mount','type=bind,src='+name+',dst=/input,readonly','-e','NODE_EXTRA_CA_CERTS=/input/ca.crt',
                '--entrypoint','node',APP,'--max-old-space-size=320','-e',prefix+source],check=False)
            row=inspect(cidname);assert row['HostConfig']['NetworkMode']=='container:'+pg
            command(['docker','rm',row['Id']])
            if check and completed.returncode:raise RuntimeError('Owned Node probe failed: '+completed.stderr[:500])
            return completed
        def fingerprint():
            text=command(['docker','exec','-i',pg,'sh','-ec','export PGPASSWORD="$(cat /run/fixture/password)"; exec psql -XqAt -v ON_ERROR_STOP=1 '
                '"host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname=fixture_app sslmode=verify-full sslrootcert=/run/fixture/ca.crt"'],stdin=readonly_sql()).stdout
            rows=[json.loads(line) for line in text.splitlines() if line.startswith('{')]
            assert len(rows)==1
            value=validate_and_fingerprint(rows[0],expected_database='fixture_app',expected_owner='fixture_admin')
            if value['status']!='PASS':raise RuntimeError('Actual full catalog fingerprint refused: '+value.get('reason','unknown'))
            return value
        init=node(r'''
(async()=>{const c=new Client(cfg);await c.connect();try{
 const m=await migration.loadMigrationManifest();await migration.applyDatabaseMigrations(c,m.slice(0,-1),'owned-forward-old');
 await c.query('INSERT INTO settings(key,value) VALUES ($1,$2)',['owned-forward-sentinel',JSON.stringify({keep:'preexisting-row'})]);
 await runs.beginDeploymentRun(c,{...identity,mode:'UPGRADE'});await runs.markDeploymentStep(c,{...identity,step:'MAINTENANCE_STARTED'});
 for(const Bucket of ['owned-data','owned-empty','unrelated-keep'])await s3.send(new CreateBucketCommand({Bucket}));
 for(const [Bucket,Key,Body] of [['owned-data','original.bin',Buffer.from([0,1,255])],['unrelated-keep','do-not-touch.txt',Buffer.from('unrelated retained')]])
   await s3.send(new PutObjectCommand({Bucket,Key,Body}));
 console.log(JSON.stringify({status:'PASS',old_manifest_count:m.length-1}));
}finally{await c.end();s3.destroy();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''')
        bounds={'max_buckets':10,'max_objects':20,'max_payload_bytes':1024*1024}
        probe=PROBE_LIBRARY+'\n(async()=>{const c=new Client(cfg);await c.connect();try{console.log(JSON.stringify(await observeForward(c,s3,'+json.dumps(bounds)+',target,10000)));}finally{await c.end();s3.destroy();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});'
        predecessor=json.loads(node(probe).stdout)
        original=fingerprint()
        assert predecessor['migration_plan']['pending']
        pre_sql=json.loads(node(PROBE_LIBRARY+r'''
(async()=>{try{console.log(JSON.stringify(await observeObjectsBounded(s3,{max_buckets:10,max_objects:20,max_payload_bytes:1048576},10000)));}
finally{s3.destroy();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''').stdout)
        assert pre_sql['status']=='PASS' and pre_sql['object_tls'] is True
        validate_objects(pre_sql['objects'],bounds);require_objects_preserved(predecessor['objects'],pre_sql['objects'])
        baseline_record={'schema_version':1,'kind':'PRE_SQL_OBJECT_INVENTORY','transaction_id':run,
            'database_fingerprint_sha256':canonical_sha256(original),'objects':pre_sql['objects']}
        baseline_record['sha256']=canonical_sha256(baseline_record)
        baseline_path=private/'pre-sql-objects.json';baseline_path.write_text(json.dumps(baseline_record));baseline_path.chmod(0o600)
        # The real migration child commits all new migrations, then deliberately
        # exits before any candidate activation. This is not an uncertain kill.
        fault=node(r'''
(async()=>{const c=new Client(cfg);await c.connect();try{const m=await migration.loadMigrationManifest();
 const p=await migration.applyDatabaseMigrations(c,m,target.release);if(p.pending.length)throw Error('Pending migrations');
 console.log(JSON.stringify({fault:'POST_SQL_PRE_START',committed:true}));
}finally{await c.end();s3.destroy();}process.exitCode=17;})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''',check=False)
        assert fault.returncode==17 and json.loads(fault.stdout)['committed'] is True
        ready=json.loads(node(probe).stdout)
        require_objects_preserved(pre_sql['objects'],ready['objects'])
        complete=fingerprint()
        descriptor={'site':'owned-forward','environment':'qa','release':'owned-forward-new'}
        strategy={'schema_version':1,'strategy':'COMPLETE_VERIFIED_NEW_RELEASE',**{key:descriptor[key] for key in ('site','environment')},
            'transaction_id':run,'from_release':'owned-forward-old','to_release':descriptor['release'],
            'descriptor_sha256':canonical_sha256(descriptor),'execution_sha256':'b'*64,
            'migration_manifest_sha256':ready['migration_plan']['manifestFingerprint'],
            'schema_fingerprint_sha256':ready['migration_plan']['databaseFingerprint'],'complete_schema_sha256':complete['schema_sha256'],
            'object_bounds':bounds,'probe_deadline_ms':10000}
        validate_strategy(strategy,descriptor=descriptor,transaction_id=run,from_release='owned-forward-old',execution_sha256='b'*64)
        validate_observation(ready,strategy,ready['database'])
        validate_complete_fingerprint(complete,strategy,original,ready['migration_plan'])
        try:validate_observation(predecessor,strategy,ready['database'])
        except ContractError:pass
        else:raise AssertionError('Actually pending predecessor was admitted')
        # Reuse the existing canonical state transitions, without calling apply
        # again. A fresh new-image process reads the existing application row.
        activated=json.loads(node(r'''
(async()=>{const c=new Client(cfg);await c.connect();try{
 const before=(await c.query('SELECT id::text,key,value FROM settings WHERE key=$1',['owned-forward-sentinel'])).rows;
 const ledgerBefore=(await c.query('SELECT * FROM darshan_schema_migrations ORDER BY migration_id')).rows;
 await runs.markDeploymentStep(c,{...identity,step:'MIGRATIONS_APPLIED'});
 if(before.length!==1 || before[0].value.keep!=='preexisting-row')throw Error('Existing row changed');
 await runs.markDeploymentStep(c,{...identity,step:'BACKEND_READY',complete:true});
 const after=(await c.query('SELECT id::text,key,value FROM settings WHERE key=$1',['owned-forward-sentinel'])).rows;
 const ledgerAfter=(await c.query('SELECT * FROM darshan_schema_migrations ORDER BY migration_id')).rows;
 require('node:assert/strict').deepEqual(after,before);require('node:assert/strict').deepEqual(ledgerAfter,ledgerBefore);
 console.log(JSON.stringify({status:'PASS',fresh_new_image_process:true,original_row_preserved:true,migration_ledger_unchanged:true}));
}finally{await c.end();s3.destroy();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''').stdout)
        final=json.loads(node(probe).stdout);validate_observation(final,strategy,ready['database'])
        final_complete=fingerprint();validate_complete_fingerprint(final_complete,strategy,original,final['migration_plan'])
        assert complete==final_complete
        require_objects_preserved(predecessor['objects'],final['objects']);assert final['objects']==ready['objects']
        require_objects_preserved(pre_sql['objects'],final['objects'])
        assert final['deployment_run']['status']=='COMPLETE'
        lock_check=json.loads(node(PROBE_LIBRARY+r'''
(async()=>{const holder=new Client(cfg),c=new Client(cfg);await holder.connect();await c.connect();
 try{await holder.query("SELECT pg_advisory_lock(hashtext('darshan:production-migration-ledger'))");
 let denied=false;try{await observeForward(c,s3,{max_buckets:10,max_objects:20,max_payload_bytes:1048576},target,1000);}catch(e){denied=true;}
 assert(denied,'Active canonical migration owner was accepted');console.log(JSON.stringify({active_migration_owner_denied:true}));
 }finally{await holder.query("SELECT pg_advisory_unlock(hashtext('darshan:production-migration-ledger'))");await c.end();await holder.end();s3.destroy();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''').stdout)
        deadline_check=json.loads(node(PROBE_LIBRARY+r'''
(async()=>{const c=new Client(cfg);c.on('error',()=>{});await c.connect();const started=Date.now();
 try{let denied=false;try{await observeForward(c,s3,{max_buckets:10,max_objects:20,max_payload_bytes:1048576},target,1);}catch(e){denied=true;}
 assert(denied,'Expired read-only probe returned PASS');assert(Date.now()-started<2000);
 console.log(JSON.stringify({explicit_deadline_denied:true,connection_closed:true,elapsed_ms:Date.now()-started}));
 }finally{await c.end();s3.destroy();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''').stdout)
        # A real object overwrite must be detected by the exact production
        # comparison; the test does not erase or conceal the failed state.
        node(r'''(async()=>{await s3.send(new PutObjectCommand({Bucket:'owned-data',Key:'original.bin',Body:Buffer.from('changed fixture bytes')}));s3.destroy();})().catch(e=>{console.error(e.stack);process.exitCode=1;});''')
        changed=json.loads(node(probe).stdout)
        try:require_objects_preserved(pre_sql['objects'],changed['objects'])
        except ContractError:pass
        else:raise AssertionError('Actually changed original object was admitted')
        result.update(status='PASS',postgres_tls=True,object_tls=True,fault='ACTUAL_TERMINAL_EXIT_17_AFTER_COMMITTED_SQL_BEFORE_START',
            pending_predecessor_denied=True,canonical_new_release_plan_verified=True,original_database_oid_preserved=True,
            canonical_deployment_state_completed_without_migration_replay=True,application_row_and_ledger_preserved=activated,
            original_and_unrelated_objects_and_empty_bucket_preserved=True,actual_changed_object_denied=True,
            actual_pre_sql_s3_only_snapshot=True,pre_sql_object_inventory_sha256=canonical_sha256(pre_sql['objects']),
            pre_sql_inventory_record_sha256=baseline_record['sha256'],historical_snapshot_backfilled=False,
            actual_active_migration_lock_denied=lock_check,actual_probe_deadline_denied=deadline_check,
            probe_library_sha256=hashlib.sha256(PROBE_LIBRARY.encode()).hexdigest(),migration_count=len(ready['migration_plan']['applied']),
            migration_manifest_sha256=strategy['migration_manifest_sha256'],schema_fingerprint_sha256=strategy['schema_fingerprint_sha256'],
            complete_schema_sha256=strategy['complete_schema_sha256'],historical_full_ledger_rows_preserved=True,
            inventory_sha256=canonical_sha256(ready['objects']),containers={'postgres':pg,'objects':minio},
            network='One owned network=none namespace; MinIO and bounded clients join that namespace; no ports/routes',
            peak_declared_container_memory_mib=1152,fixture_tls='Ephemeral localhost self-signed CA only; no existing site keys read')
    except Exception as error:result['error']=str(error).replace(password,'[REDACTED]')
    finally:
        cleanup=[]
        # Include any client left by a timeout, but only this exact random label.
        pending=command(['docker','ps','-aq','--filter','label='+LABEL+'='+run],check=False).stdout.split()
        for cid in pending:
            try:
                row=inspect(cid);command(['docker','rm','-f',row['Id']]);cleanup.append({'id':row['Id'],'status':'PASS'})
            except Exception as error:cleanup.append({'id':cid,'status':'FAIL','error':str(error)})
        result['cleanup']=cleanup;result['completed_utc']=datetime.datetime.now(datetime.timezone.utc).isoformat()
        if any(item['status']!='PASS' for item in cleanup):result['status']='FAIL'
        (output/'commands.json').write_text(json.dumps(events,indent=2)+'\n');(output/'result.json').write_text(json.dumps(result,indent=2)+'\n')
        print(json.dumps(result,indent=2));print('evidence_directory='+str(output))
    return 0 if result['status']=='PASS' else 1


if __name__=='__main__':raise SystemExit(main())

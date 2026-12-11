#!/usr/bin/env python3
"""Owned, network-isolated PostgreSQL migration/restore rehearsal; no target access."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[3]
OUTPUT = ROOT/'outputs/unified-deployment-20261211/recovery-native'
OUTPUT.mkdir(parents=True,exist_ok=True)
DATA_TLS = None  # Supplied only by native_data.py using ephemeral fixture TLS.
PG_IMAGE = 'postgres:15-alpine'
APP_IMAGE = 'darshan-server:2026-12-11-a2e5305-staging'
RUN = 'migration-recovery-' + uuid.uuid4().hex[:16]
LABEL = 'com.darshan.owned-migration-rehearsal'
PASSWORD = secrets.token_hex(32)
EVENTS = []
NODE_CONTAINERS = []
PG_ID = None

def utc():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()

def sanitize(value):
    return value.replace(PASSWORD, '[REDACTED]')

def normalize_constant_array_casts(sql):
    # pg_restore reparses varchar[] -> text[] casts as per-element casts.
    # Normalize ONLY literal varchar arrays observed in the preserved first run.
    literal = r"'(?:''|[^'])*'::character varying"
    pattern = r"\(ARRAY\[((?:"+literal+r")(?:, (?:"+literal+r"))*)\]\)::text\[\]"
    return re.sub(pattern,lambda m:'ARRAY['+', '.join('('+x+')::text' for x in re.findall(literal,m[1]))+']',sql)

def normalize_state(state):
    if isinstance(state,str):return normalize_constant_array_casts(state)
    if isinstance(state,list):return [normalize_state(x) for x in state]
    if isinstance(state,dict):return {k:normalize_state(v) for k,v in state.items()}
    return state

def command(args, step, timeout=180, record=True):
    result = subprocess.run(args, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    if record:
        EVENTS.append({'utc': utc(), 'step': step, 'command': args, 'exit': result.returncode,
                       'stdout': sanitize(result.stdout), 'stderr': sanitize(result.stderr)})
    if result.returncode:
        raise RuntimeError(f'{step}: exit {result.returncode}: {sanitize(result.stderr)[:1500]}')
    return result.stdout

def inspect_owned(name):
    value = json.loads(command(['docker', 'inspect', name], 'inspect owned container', record=False))[0]
    if value['Config'].get('Labels', {}).get(LABEL) != RUN:
        raise RuntimeError('Refusing cleanup of a container without this exact ownership label')
    return value

def exec_sql(database, sql):
    return command(['docker', 'exec', PG_ID, 'sh', '-ec',
        'export PGPASSWORD="$(cat /run/fixture/password)"; exec psql -X -v ON_ERROR_STOP=1 -At '
        '"host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname='+database+
        ' sslmode=verify-full sslrootcert=/run/fixture/ca.crt" -c "$1"', 'sql', sql], 'strict TLS SQL '+database)

def node(source, step, password_path):
    name = RUN + '-node-' + uuid.uuid4().hex[:6]
    NODE_CONTAINERS.append(name)
    args = ['docker', 'run', '--pull=never', '--name', name, '--label', LABEL+'='+RUN,
            '--network', 'container:'+PG_ID, '--memory', '512m', '--memory-swap', '512m',
            '--pids-limit', '128', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=32m',
            '--mount', 'type=bind,src='+str(password_path)+',dst=/fixture/password,readonly',
            '--mount', 'type=bind,src='+str(DATA_TLS/'postgres-ca.crt')+',dst=/fixture/ca.crt,readonly',
            '--entrypoint', 'node', APP_IMAGE, '--max-old-space-size=320', '-e', source]
    result = command(args, step)
    owned = inspect_owned(name)
    command(['docker', 'rm', owned['Id']], 'remove owned node container')
    NODE_CONTAINERS.remove(name)
    return json.loads(result)

NODE_PREFIX = r'''
const fs=require('fs'); const assert=require('assert/strict');
const {Client}=require('pg');
const ledger=require('/app/dist-cli/src/deployment/migration-ledger.js');
const cfg={host:'127.0.0.1',port:5432,user:'fixture_admin',database:'fixture_app',
  password:fs.readFileSync('/fixture/password','utf8'),
  ssl:{ca:fs.readFileSync('/fixture/ca.crt','utf8'),rejectUnauthorized:true,servername:'localhost'}};
async function connect(database='fixture_app'){const c=new Client({...cfg,database});await c.connect();
 const ssl=await c.query('SELECT ssl,version,cipher FROM pg_stat_ssl WHERE pid=pg_backend_pid()');
 assert.equal(ssl.rows[0].ssl,true);return c;}
async function snapshot(c){return {
  settings:(await c.query("SELECT id::text,key,value FROM settings WHERE key='owned-migration-rehearsal' ORDER BY id")).rows,
  ledger:(await c.query('SELECT migration_id,checksum_sha256,release_id,applied_method,applied_at::text FROM darshan_schema_migrations ORDER BY migration_id')).rows,
  constraints:(await c.query("SELECT conname,pg_get_constraintdef(oid) definition,convalidated FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY conname,definition")).rows
 };}
'''

def backup(database, filename):
    command(['docker', 'exec', PG_ID, 'sh', '-ec',
        'export PGPASSWORD="$(cat /run/fixture/password)"; exec pg_dump '
        '"host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname='+database+
        ' sslmode=verify-full sslrootcert=/run/fixture/ca.crt" --format=custom --no-owner --no-privileges '
        '--file=/run/fixture/'+filename], 'pg_dump '+database)
    return command(['docker','exec',PG_ID,'sha256sum','/run/fixture/'+filename], 'hash backup '+filename).split()[0]

def restore(database, filename):
    exec_sql('postgres', 'CREATE DATABASE '+database)
    command(['docker', 'exec', PG_ID, 'sh', '-ec',
        'export PGPASSWORD="$(cat /run/fixture/password)"; exec pg_restore --exit-on-error --no-owner --no-privileges '
        '--dbname="host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname='+database+
        ' sslmode=verify-full sslrootcert=/run/fixture/ca.crt" /run/fixture/'+filename], 'pg_restore '+database)

def schema_hash(database):
    sql = command(['docker', 'exec', PG_ID, 'sh', '-ec',
        'export PGPASSWORD="$(cat /run/fixture/password)"; exec pg_dump '
        '"host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname='+database+
        ' sslmode=verify-full sslrootcert=/run/fixture/ca.crt" --schema-only --no-owner --no-privileges'],
        'schema dump '+database, record=False)
    # Newer PostgreSQL maintenance releases add an unpredictable psql restriction nonce.
    sql='\n'.join(x for x in sql.splitlines() if not x.startswith(('\\restrict ', '\\unrestrict ')))
    raw=hashlib.sha256(sql.encode()).hexdigest()
    normalized=normalize_constant_array_casts(sql)
    value=hashlib.sha256(normalized.encode()).hexdigest()
    EVENTS.append({'utc':utc(),'step':'canonical schema hash '+database,'sha256':value,'raw_sha256':raw,
                   'normalization':'restriction nonce lines and literal varchar-array to text-array cast distribution only',
                   'constant_cast_reparse_normalized':normalized!=sql})
    return value

def main():
    global PG_ID
    result={'run':RUN,'started_utc':utc(),'status':'FAIL',
            'scope':'Actual isolated PostgreSQL canonical migration and dump/restore; synthetic predecessor omits last migration, not actual installed r1 inventory',
            'target_upgrade_qualification':'NOT RUN','signed_full_site_recovery_attestation':'NOT RUN'}
    private_root=None
    try:
        for name in ('postgres.crt','postgres.key','postgres-ca.crt'):
            p=DATA_TLS/name
            if not p.is_file() or p.is_symlink():raise RuntimeError('Missing/linked protected TLS input: '+name)
        cert=command(['openssl','x509','-in',str(DATA_TLS/'postgres.crt'),'-noout','-fingerprint','-sha256','-ext','subjectAltName'], 'inspect public certificate')
        if 'DNS:localhost' not in cert:raise RuntimeError('Certificate must authenticate localhost for this isolated fixture')
        command(['openssl','verify','-CAfile',str(DATA_TLS/'postgres-ca.crt'),str(DATA_TLS/'postgres.crt')], 'verify public certificate chain')
        result['public_certificate']=cert
        result['images']={i:command(['docker','image','inspect',i,'--format','{{.Id}}'],'inspect image '+i).strip() for i in (PG_IMAGE,APP_IMAGE)}
        private_base=Path('/home/hexmon/.local/share/darshan-owned-migration-rehearsals')
        private_base.mkdir(mode=0o700,exist_ok=True)
        if private_base.is_symlink() or private_base.stat().st_mode & 0o077:raise RuntimeError('Private fixture root permissions are unsafe')
        private_root=Path(tempfile.mkdtemp(prefix=RUN+'-',dir=private_base));private_root.chmod(0o700)
        password_path=private_root/'password';password_path.write_text(PASSWORD);password_path.chmod(0o600)
        args=['docker','run','--pull=never','-d','--name',RUN+'-pg','--label',LABEL+'='+RUN,'--network','none',
            '--memory','512m','--memory-swap','512m','--pids-limit','128',
            '--tmpfs','/var/lib/postgresql/data:rw,nosuid,nodev,size=256m',
            '--tmpfs','/run/fixture:rw,nosuid,nodev,size=64m',
            '--mount','type=bind,src='+str(password_path)+',dst=/input/password,readonly']
        for source,dest in [('postgres.crt','server.crt'),('postgres.key','server.key'),('postgres-ca.crt','ca.crt')]:
            args+=['--mount','type=bind,src='+str(DATA_TLS/source)+',dst=/input/'+dest+',readonly']
        args+=['--env','POSTGRES_USER=fixture_admin','--env','POSTGRES_PASSWORD_FILE=/run/fixture/password',
            '--env','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256','--entrypoint','sh',PG_IMAGE,'-ec',
            'cp /input/password /input/server.crt /input/server.key /input/ca.crt /run/fixture/; '
            'chown -R postgres:postgres /run/fixture; chmod 700 /run/fixture; chmod 600 /run/fixture/password /run/fixture/server.key; '
            'exec docker-entrypoint.sh postgres -c listen_addresses=127.0.0.1 -c ssl=on '
            '-c ssl_cert_file=/run/fixture/server.crt -c ssl_key_file=/run/fixture/server.key '
            '-c ssl_ca_file=/run/fixture/ca.crt -c shared_buffers=64MB -c max_connections=20']
        PG_ID=command(args,'start owned PostgreSQL').strip();owned=inspect_owned(PG_ID)
        if owned['HostConfig']['NetworkMode']!='none' or owned['HostConfig'].get('PortBindings'):raise RuntimeError('Fixture isolation failed')
        if any(x.get('Type')=='volume' for x in owned['Mounts']):raise RuntimeError('Persistent volume unexpectedly created')
        result['pg_container_id']=PG_ID
        for _ in range(60):
            ready=subprocess.run(['docker','exec',PG_ID,'pg_isready','-h','127.0.0.1','-U','fixture_admin'],capture_output=True)
            if ready.returncode==0:break
            time.sleep(0.5)
        else:raise RuntimeError('Owned PostgreSQL readiness timed out')
        result['strict_tls']=exec_sql('postgres',"SELECT ssl,version,cipher FROM pg_stat_ssl WHERE pid=pg_backend_pid()")
        exec_sql('postgres','CREATE DATABASE fixture_app')
        old=node(NODE_PREFIX+r'''
(async()=>{const m=await ledger.loadMigrationManifest();const old=m.slice(0,-1);
 const b=await ledger.loadProductionBaseline(undefined,old);assert(!b.migrationIds.includes(m.at(-1).id));
 const c=await connect();try{const plan=await ledger.applyDatabaseMigrations(c,old,'owned-fixture-predecessor');assert.equal(plan.pending.length,0);
 await c.query('INSERT INTO settings (key,value) VALUES ($1,$2)', ['owned-migration-rehearsal',JSON.stringify({marker:'preserve-existing-row',kind:'disposable'})]);
 console.log(JSON.stringify({status:'PASS',omitted:m.at(-1).id,manifest_count:m.length,old_count:old.length,baseline:b.id,state:await snapshot(c)}));
 }finally{await c.end();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''','canonical predecessor migration and sentinel',password_path)
        before_schema=schema_hash('fixture_app');before_hash=backup('fixture_app','before.dump')
        current=node(NODE_PREFIX+r'''
(async()=>{const m=await ledger.loadMigrationManifest();const c=await connect();try{const before=await snapshot(c);
 const plan=await ledger.applyDatabaseMigrations(c,m,'owned-fixture-current');assert.equal(plan.pending.length,0);
 const after=await snapshot(c);assert.deepEqual(after.settings,before.settings);assert.deepEqual(after.ledger.slice(0,-1),before.ledger);
 assert.equal(after.ledger.at(-1).migration_id,m.at(-1).id);
 const retry=await ledger.applyDatabaseMigrations(c,m,'owned-fixture-current');assert.equal(retry.pending.length,0);assert.deepEqual(await snapshot(c),after);
 // Exercise the canonical transaction owner using a deliberately failing fixture migration.
 const sql='ALTER TABLE settings ADD COLUMN owned_failure_probe integer; SELECT 1/0;';
 const fault={id:'9999_owned_failure.sql',sql,checksum:require('crypto').createHash('sha256').update(sql).digest('hex')};
 let rejected=false;try{await ledger.applyDatabaseMigrations(c,[...m,fault],'owned-fixture-fault');}catch(e){if(e.code!=='22012')throw e;rejected=true;}assert(rejected);
 assert.equal((await c.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='public' AND table_name='settings' AND column_name='owned_failure_probe'")).rows[0].n,0);
 assert.deepEqual(await snapshot(c),after);
 console.log(JSON.stringify({status:'PASS',state:after,pending:plan.pending,idempotent_retry:'PASS',fault_injection:'SIMULATED',actual_transaction_rollback:'PASS'}));
 }finally{await c.end();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
''','canonical current upgrade preservation retry and transaction rollback',password_path)
        after_schema=schema_hash('fixture_app');after_hash=backup('fixture_app','after.dump')
        for database,filename,state,expected_schema in [('fixture_restore_old','before.dump',old['state'],before_schema),('fixture_restore_current','after.dump',current['state'],after_schema)]:
            restore(database,filename)
            restored=node(NODE_PREFIX+"\n(async()=>{const c=await connect('"+database+"');try{console.log(JSON.stringify(await snapshot(c)));}finally{await c.end();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});",'verify restored rows ledger constraints '+database,password_path)
            if normalize_state(restored)!=normalize_state(state):raise RuntimeError('Restored settings/ledger/constraint state mismatch: '+database)
            if schema_hash(database)!=expected_schema:raise RuntimeError('Restored full schema mismatch: '+database)
        result.update(status='PASS',canonical_manifest_count=old['manifest_count'],predecessor_manifest_count=old['old_count'],omitted_migration=old['omitted'],
            baseline=old['baseline'],preexisting_row_preservation='PASS',ledger_preservation='PASS',idempotent_retry='PASS',
            injected_failure='SIMULATED',actual_transaction_rollback='PASS',strict_tls_pg_dump_restore='PASS',
            restored_old_and_current_rows_schema_ledger='PASS',backup_sha256={'before':before_hash,'after':after_hash},
            schema_sha256={'before':before_schema,'after':after_schema})
    except Exception as error:
        result['error']=sanitize(str(error))
    finally:
        cleanup=[]
        for name in list(NODE_CONTAINERS)+([PG_ID] if PG_ID else []):
            try:
                value=inspect_owned(name)
                if name==PG_ID:
                    logs=subprocess.run(['docker','logs',value['Id']],capture_output=True,text=True)
                    (OUTPUT/(RUN+'-postgres.log')).write_text(sanitize(logs.stdout+logs.stderr))
                command(['docker','rm','-f',value['Id']],'cleanup exact owned container')
                cleanup.append({'id':value['Id'],'status':'PASS'})
            except Exception as error:cleanup.append({'container':name,'status':'FAIL','error':sanitize(str(error))})
        if private_root:
            password=private_root/'password'
            if password.exists():password.unlink()
            private_root.rmdir()
        result['cleanup']=cleanup;result['finished_utc']=utc()
        (OUTPUT/(RUN+'-commands.json')).write_text(json.dumps(EVENTS,indent=2)+'\n')
        (OUTPUT/(RUN+'-result.json')).write_text(json.dumps(result,indent=2)+'\n')
        print(json.dumps(result,indent=2))
    return 0 if result['status']=='PASS' and all(x['status']=='PASS' for x in result['cleanup']) else 1

if __name__=='__main__':raise SystemExit('Run native_data.py; no production TLS inputs are accepted.')

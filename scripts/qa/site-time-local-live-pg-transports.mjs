#!/usr/bin/env node
// Actual task-database TCP transport inventory; no server flags are inferred.
import {readFile,writeFile} from 'node:fs/promises';import {resolve,dirname} from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';
if(process.argv[2]!=='--verify-owned-all-pg-tls')throw Error('Explicit owned PostgreSQL transport check required');
const site='/etc/darshan/sites/owned-local-live-20261129',fixture='/tmp/darshan-native-windows-qa-iwh7n1i3';
const env=JSON.parse(await readFile(fixture+'/environment.json','utf8')),m=JSON.parse(await readFile(fixture+'/manifest.json','utf8'));
const url=new URL(env.DATABASE_URL);if(url.hostname!=='127.0.0.1'||url.port!=='32777'||decodeURIComponent(url.pathname.slice(1))!==m.database||!m.database.endsWith('_test'))throw Error('Exact owned task database required');
const require=createRequire(resolve(dirname(fileURLToPath(import.meta.url)),'../../darshan-server/package.json')),{Client}=require('pg');const c=new Client({connectionString:env.DATABASE_URL,ssl:{ca:await readFile(env.CA_CERT_PATH),rejectUnauthorized:true}});
try{await c.connect();const rows=(await c.query('SELECT s.ssl,s.version,s.cipher,a.application_name,count(*)::int AS connections FROM pg_stat_ssl s JOIN pg_stat_activity a ON a.pid=s.pid WHERE a.datname=current_database() AND a.client_addr IS NOT NULL AND a.pid<>pg_backend_pid() GROUP BY s.ssl,s.version,s.cipher,a.application_name ORDER BY a.application_name,s.ssl')).rows;
 const pgboss=rows.filter(r=>r.application_name==='pgboss').reduce((n,r)=>n+r.connections,0),all=rows.length>0&&rows.every(r=>r.ssl===true),proof={at:new Date().toISOString(),scope:'Actual current owned database TCP clients excluding this verified TLS observer; local Unix socket administrative sessions excluded',all_tcp_connections_tls:all,pgboss_connections:pgboss,rows,status:all&&pgboss>0?'PASS':'FAIL'};
 await writeFile(site+'/all-pg-clients-tls-proof.json',JSON.stringify(proof,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(proof));if(proof.status!=='PASS')process.exitCode=1;
}finally{await c.end();}

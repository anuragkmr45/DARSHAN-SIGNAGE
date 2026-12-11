"""Pure tests plus opt-in actual isolated PG15/TLS tests; target NOT RUN.

Native tests reuse the existing network-none/tmpfs retirement fixture lifecycle.
Run with DARSHAN_NATIVE_PG_FINGERPRINT=1. No image is downloaded, host port exposed,
persistent database volume created, or deployment VM contacted.
"""
from copy import deepcopy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import sys
import unittest
from unittest.mock import patch
import uuid

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('owned_database_fingerprint', ROOT / 'scripts/single-vm/database_fingerprint.py')
fingerprint = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fingerprint)


def sample():
    return {'comparison_version': fingerprint.COMPARISON_VERSION, 'read_only': True,
        'database': {'oid': 123, 'name': 'darshan', 'owner': 'postgres', 'server_version': '15.15',
                     'server_version_num': 150015, 'encoding': 'UTF8', 'collation': 'C', 'ctype': 'C', 'locale_provider': 'c'},
        'transport': {'ssl': True, 'version': 'TLSv1.3'},
        'schema': [{'kind': 'relation', 'identity': 'public.darshan_schema_migrations', 'definition': {'kind': 'r'}},
                   {'kind': 'namespace', 'identity': 'public', 'definition': {'owner': 'postgres'}}],
        'ledger_shape': {'columns': [{'name': name, 'type': kind, 'not_null': name != 'approval_ticket'}
                                    for name, kind in zip(fingerprint.LEDGER_FIELDS, fingerprint.LEDGER_TYPES)], 'primary_key': ['migration_id']},
        'ledger': [{'migration_id': '0001_initial.sql', 'checksum_sha256': 'a' * 64, 'release_id': 'release-01',
                    'applied_method': 'APPLIED', 'approval_ticket': None, 'execution_state': 'SUCCEEDED',
                    'duration_ms': 10, 'applied_at': '2026-12-11T00:00:00.000000'}], 'unsupported_objects': []}


class FingerprintValidation(unittest.TestCase):
    def test_complete_snapshot_is_canonical_without_mutating_input(self):
        raw = sample(); saved = deepcopy(raw)
        first = fingerprint.validate_and_fingerprint(raw)
        raw['schema'].reverse()
        second = fingerprint.validate_and_fingerprint(raw)
        self.assertEqual(first['status'], 'PASS')
        self.assertEqual(first['fingerprint_sha256'], second['fingerprint_sha256'])
        self.assertEqual(saved['schema'], list(reversed(raw['schema'])))
        self.assertFalse(first['runtime_operations_performed'])

    def test_identity_tls_readonly_missing_schema_or_ledger_fail_closed(self):
        for mutate in [lambda v: v.update(read_only=False), lambda v: v.update(ledger=[]),
                       lambda v: v.update(schema=[]), lambda v: v['transport'].update(ssl=False),
                       lambda v: v.update(unsupported_objects=['foreign-table:public.external']),
                       lambda v: v['ledger_shape'].update(primary_key=[]),
                       lambda v: v['database'].update(oid=456),
                       lambda v: v['ledger'][0].update(execution_state='RUNNING')]:
            raw = sample(); mutate(raw)
            with self.subTest(snapshot=raw):
                self.assertEqual(fingerprint.validate_and_fingerprint(raw, expected_oid=123)['status'], 'BLOCKED')

    def test_complete_ledger_and_every_schema_field_bind_hashes(self):
        baseline = fingerprint.validate_and_fingerprint(sample())
        for field, value in [('migration_id','0002_changed.sql'),('checksum_sha256','b'*64),('release_id','release-02'),
                             ('applied_method','ADOPTED'),('approval_ticket','CHG-123'),('duration_ms',11),
                             ('applied_at','2026-12-12T00:00:00.000000')]:
            raw = sample(); raw['ledger'][0][field] = value
            if field=='applied_method':raw['ledger'][0]['execution_state']='ADOPTED'
            result = fingerprint.validate_and_fingerprint(raw)
            with self.subTest(field=field):
                self.assertEqual(result['status'], 'PASS')
                self.assertNotEqual(result['ledger_sha256'], baseline['ledger_sha256'])
                self.assertNotEqual(result['fingerprint_sha256'], baseline['fingerprint_sha256'])
        raw = sample(); raw['schema'][0]['definition']['new_structure_field'] = True
        self.assertNotEqual(fingerprint.validate_and_fingerprint(raw)['schema_sha256'], baseline['schema_sha256'])

    def test_exact_canonical_method_state_pairs_preserve_raw_ledger_and_refuse_crossed_states(self):
        allowed={'APPLIED':'SUCCEEDED','ADOPTED':'ADOPTED','BASELINED':'BASELINED'}
        for method in allowed:
            for state in ('SUCCEEDED','ADOPTED','BASELINED','RUNNING','FAILED'):
                raw=sample();raw['ledger'][0].update(applied_method=method,execution_state=state)
                saved=deepcopy(raw)
                with self.subTest(method=method,state=state):
                    observed=fingerprint.validate_and_fingerprint(raw)
                    self.assertEqual(observed['status'],'PASS' if state==allowed[method] else 'BLOCKED')
                    self.assertEqual(raw,saved)
                    if observed['status']=='PASS':self.assertEqual(observed['ledger'],saved['ledger'])

    def test_duplicates_and_query_failure_are_blocked_without_exposing_errors(self):
        for field in ('schema','ledger'):
            raw = sample(); raw[field] *= 2
            self.assertEqual(fingerprint.validate_and_fingerprint(raw)['status'], 'BLOCKED')
        def missing(_):
            raise RuntimeError('private connection details must not escape')
        result = fingerprint.capture_fingerprint(missing)
        self.assertEqual(result['status'], 'BLOCKED')
        self.assertNotIn('private connection', str(result))

    def test_extension_semantics_bind_hash_and_previous_comparison_is_not_silently_adopted(self):
        raw=sample();raw['schema'].append({'kind':'extension-opfamily','identity':'public.gist_int4_ops USING gist',
            'definition':{'extension':'btree_gist','operators':[{'strategy':1,'operator':'<(integer,integer)'}],'support_functions':[]}})
        baseline=fingerprint.validate_and_fingerprint(raw);self.assertEqual(baseline['status'],'PASS')
        raw['schema'][-1]['definition']['operators'][0]['strategy']=2
        self.assertNotEqual(baseline['schema_sha256'],fingerprint.validate_and_fingerprint(raw)['schema_sha256'])
        raw['comparison_version']=1
        self.assertEqual(fingerprint.validate_and_fingerprint(raw)['reason'],'UNKNOWN_DATABASE_COMPARISON_VERSION')

    def test_both_exact_canonical_ledger_column_orders_are_accepted_and_remain_distinct(self):
        raw=sample();first=fingerprint.validate_and_fingerprint(raw)
        columns={item['name']:item for item in raw['ledger_shape']['columns']}
        raw['ledger_shape']['columns']=[columns[name] for name in fingerprint.LEDGER_COLUMN_ORDERS[1]]
        second=fingerprint.validate_and_fingerprint(raw)
        self.assertEqual(second['status'],'PASS');self.assertNotEqual(first['schema_sha256'],second['schema_sha256'])
        self.assertEqual(first['ledger_sha256'],second['ledger_sha256'])
        raw['ledger_shape']['columns'][0],raw['ledger_shape']['columns'][1]=raw['ledger_shape']['columns'][1],raw['ledger_shape']['columns'][0]
        self.assertEqual(fingerprint.validate_and_fingerprint(raw)['reason'],'AUTHORITATIVE_MIGRATION_LEDGER_SHAPE_REQUIRED')


@unittest.skipUnless(os.environ.get('DARSHAN_NATIVE_PG_FINGERPRINT') == '1', 'Set DARSHAN_NATIVE_PG_FINGERPRINT=1 for actual owned PG15 TLS fixture')
class NativeFingerprint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Reuse the existing qualified fixture's exact ownership checks, TLS
        # connection, network-none/tmpfs limits, readiness and scoped cleanup.
        inspected = subprocess.run(['docker','image','inspect','postgres:15-alpine'], capture_output=True)
        if inspected.returncode:
            raise unittest.SkipTest('BLOCKED: local approved PG15 fixture image is missing; no pull attempted')
        path = ROOT / 'scripts/single-vm/reinitialize-database.test.py'
        spec = importlib.util.spec_from_file_location('owned_pg_fingerprint_harness', path)
        cls.harness = importlib.util.module_from_spec(spec); spec.loader.exec_module(cls.harness)
        cls.harness.RUN = 'schema-ledger-fingerprint-' + uuid.uuid4().hex[:16]
        cls.harness.LABEL = 'com.darshan.owned-schema-ledger-fingerprint'
        cls.ephemeral_tls=tempfile.TemporaryDirectory(prefix=cls.harness.RUN+'-',dir='/dev/shm')
        tls=Path(cls.ephemeral_tls.name);tls.chmod(0o700)
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(tls/'postgres.key'),
            '-out',str(tls/'postgres.crt'),'-days','1','-subj','/CN=localhost',
            '-addext','subjectAltName=DNS:localhost','-addext','basicConstraints=critical,CA:TRUE'],check=True,capture_output=True)
        (tls/'postgres.key').chmod(0o600)
        (tls/'postgres-ca.crt').write_bytes((tls/'postgres.crt').read_bytes())
        cls.harness.TLS=tls
        original = cls.harness.command
        def offline_command(args, **kwargs):
            if list(args[:2]) == ['docker','run']:
                args = ['docker','run','--pull=never',*args[2:]]
                for flag in ('--memory','--memory-swap'):args[args.index(flag)+1]='384m'
            return original(args, **kwargs)
        cls.harness.command = offline_command
        try:cls.harness.NativeRetirement.setUpClass.__func__(cls)
        except BaseException:
            cls.ephemeral_tls.cleanup();raise

    @classmethod
    def inspect(cls): return cls.harness.NativeRetirement.inspect.__func__(cls)
    @classmethod
    def psql(cls, database, extra=()): return cls.harness.NativeRetirement.psql.__func__(cls, database, ('-q', *extra))
    @classmethod
    def sql(cls, database, text, check=True): return cls.harness.NativeRetirement.sql.__func__(cls, database, text, check)
    @classmethod
    def cleanup(cls): return cls.harness.NativeRetirement.cleanup.__func__(cls)
    @classmethod
    def tearDownClass(cls):
        try:cls.harness.NativeRetirement.tearDownClass.__func__(cls)
        finally:cls.ephemeral_tls.cleanup()

    def setUp(self):
        self.database = 'fingerprint_' + uuid.uuid4().hex[:16]
        self.sql('postgres','CREATE DATABASE ' + self.database)

    def ledger(self, baseline_order=False):
        ending=("applied_at timestamp NOT NULL DEFAULT now(), execution_state varchar(16) NOT NULL DEFAULT 'SUCCEEDED', duration_ms integer NOT NULL DEFAULT 0" if baseline_order else
                "execution_state varchar(16) NOT NULL DEFAULT 'SUCCEEDED', duration_ms integer NOT NULL DEFAULT 0, applied_at timestamp NOT NULL DEFAULT now()")
        self.sql(self.database,"""CREATE TABLE public.darshan_schema_migrations (
          migration_id varchar(255) PRIMARY KEY NOT NULL, checksum_sha256 varchar(64) NOT NULL,
          release_id varchar(128) NOT NULL, applied_method varchar(16) NOT NULL DEFAULT 'APPLIED',
          approval_ticket varchar(128), """+ending+""");
          INSERT INTO public.darshan_schema_migrations(migration_id,checksum_sha256,release_id,applied_method,approval_ticket,execution_state,duration_ms,applied_at) VALUES
          ('0002_second.sql',repeat('b',64),'release-01','ADOPTED','CHG-123','ADOPTED',20,'2026-12-11 01:02:03.123456'),
          ('0001_first.sql',repeat('a',64),'release-01','APPLIED',NULL,'SUCCEEDED',10,'2026-12-10 01:02:03.123456');
          CREATE TYPE public.fixture_status AS ENUM ('new','done');
          CREATE TABLE public.sentinel(id integer PRIMARY KEY, value text DEFAULT 'schema-literal-must-stay-hashed', status public.fixture_status);
          INSERT INTO public.sentinel VALUES (1,'application-row-secret-must-not-return','new');
          CREATE VIEW public.sentinel_view AS SELECT id FROM public.sentinel;
          CREATE FUNCTION public.fixture_function() RETURNS text LANGUAGE sql AS $$ SELECT 'function-literal-must-stay-hashed'::text $$;
        """)

    def observe(self):
        result = self.sql(self.database, fingerprint.readonly_sql(), check=False)
        if result.returncode:
            return {'status':'BLOCKED','reason':'DATABASE_SCHEMA_OR_LEDGER_QUERY_FAILED'}, result
        raw = json.loads(result.stdout.strip())
        return fingerprint.validate_and_fingerprint(raw, expected_database=self.database, expected_owner='fixture_admin'), result

    def test_actual_catalog_ledger_tls_and_application_row_exclusion(self):
        self.ledger()
        first, process = self.observe()
        self.assertEqual(first['status'],'PASS',process.stderr)
        self.assertEqual([r['migration_id'] for r in first['ledger']],['0001_first.sql','0002_second.sql'])
        for secret in ('application-row-secret-must-not-return','schema-literal-must-stay-hashed','function-literal-must-stay-hashed'):
            self.assertNotIn(secret,process.stdout)
        self.sql(self.database,"UPDATE public.sentinel SET value='changed-application-row';")
        second, _ = self.observe()
        self.assertEqual(first['fingerprint_sha256'],second['fingerprint_sha256'])
        self.sql(self.database,'ALTER TABLE public.sentinel ADD COLUMN revision integer NOT NULL DEFAULT 1;')
        third, _ = self.observe()
        self.assertNotEqual(first['schema_sha256'],third['schema_sha256'])
        self.assertEqual(first['ledger_sha256'],third['ledger_sha256'])
        oid = first['database']['oid']
        self.assertEqual(self.sql('postgres',"SELECT oid FROM pg_database WHERE datname='"+self.database+"'").stdout.strip(),str(oid))

    def test_actual_full_ledger_metadata_changes_and_expected_identity(self):
        self.ledger(); first, process = self.observe(); self.assertEqual(first['status'],'PASS',process.stderr)
        self.sql(self.database,"UPDATE public.darshan_schema_migrations SET approval_ticket='CHG-999',duration_ms=123,applied_at='2026-12-12 01:02:03.123456' WHERE migration_id='0001_first.sql';")
        second, _ = self.observe()
        self.assertNotEqual(first['ledger_sha256'],second['ledger_sha256'])
        self.assertEqual(first['schema_sha256'],second['schema_sha256'])
        raw = json.loads(self.sql(self.database,fingerprint.readonly_sql()).stdout)
        self.assertEqual(fingerprint.validate_and_fingerprint(raw,expected_database=self.database,expected_owner='wrong_owner')['status'],'BLOCKED')
        self.assertEqual(fingerprint.validate_and_fingerprint(raw,expected_database=self.database,expected_owner='fixture_admin',expected_oid=1)['status'],'BLOCKED')
        self.sql(self.database,"UPDATE public.darshan_schema_migrations SET execution_state='RUNNING' WHERE migration_id='0001_first.sql';")
        self.assertEqual(self.observe()[0]['status'],'BLOCKED')

    def test_native_both_canonical_ledger_physical_orders_preserve_their_actual_schema(self):
        self.ledger();first,process=self.observe();self.assertEqual(first['status'],'PASS',process.stderr)
        original=self.database;self.database='baseline_'+uuid.uuid4().hex[:16]
        self.sql('postgres','CREATE DATABASE '+self.database);self.ledger(baseline_order=True)
        second,process=self.observe();self.assertEqual(second['status'],'PASS',process.stderr)
        self.assertEqual([item['name'] for item in second['ledger_shape']['columns']],list(fingerprint.LEDGER_COLUMN_ORDERS[1]))
        self.assertNotEqual(first['schema_sha256'],second['schema_sha256']);self.assertEqual(first['ledger_sha256'],second['ledger_sha256'])
        self.database=original

    def test_missing_or_incomplete_ledger_and_nonreadonly_connection_block(self):
        missing, _ = self.observe(); self.assertEqual(missing['status'],'BLOCKED')
        self.sql(self.database,'CREATE TABLE public.darshan_schema_migrations(migration_id text,checksum_sha256 text);')
        incomplete, _ = self.observe(); self.assertEqual(incomplete['status'],'BLOCKED')
        self.sql(self.database,'DROP TABLE public.darshan_schema_migrations;'); self.ledger()
        raw = json.loads(self.sql(self.database,fingerprint.SQL).stdout)
        self.assertEqual(fingerprint.validate_and_fingerprint(raw,expected_database=self.database,expected_owner='fixture_admin')['reason'],'READ_ONLY_TRANSACTION_REQUIRED')
        refused = self.sql(self.database,'BEGIN READ ONLY; INSERT INTO public.sentinel(id) VALUES (2); COMMIT;',check=False)
        self.assertNotEqual(refused.returncode,0)
        self.assertEqual(self.sql(self.database,'SELECT count(*) FROM public.sentinel;').stdout.strip(),'1')

    def test_unsupported_user_schema_object_is_reported_not_ignored(self):
        self.ledger()
        self.sql(self.database,"CREATE COLLATION public.fixture_collation(provider=libc,locale='C');")
        observed, _ = self.observe()
        self.assertEqual(observed['status'],'BLOCKED')
        self.assertEqual(observed['reason'],'UNSUPPORTED_APPLICATION_SCHEMA_OBJECTS')

    def test_extension_complete_catalog_drift_and_logical_restore_without_oid_hashes(self):
        self.ledger();self.sql(self.database,'CREATE EXTENSION btree_gist;')
        baseline,process=self.observe();self.assertEqual(baseline['status'],'PASS',process.stderr)
        kinds={item['kind'] for item in baseline['schema']}
        self.assertTrue({'extension-type','extension-operator','extension-opclass','extension-opfamily'}<=kinds)
        before_oid=self.sql(self.database,"SELECT 'public.gbtreekey4'::regtype::oid").stdout.strip()
        role='extension_owner_'+uuid.uuid4().hex[:12];self.sql(self.database,'CREATE ROLE '+role)
        for kind,identity in [('TYPE','public.gbtreekey4'),('OPERATOR','public.<->(integer,integer)'),
                ('OPERATOR CLASS','public.gist_int4_ops USING gist'),('OPERATOR FAMILY','public.gist_int4_ops USING gist')]:
            with self.subTest(kind=kind):
                self.sql(self.database,'ALTER '+kind+' '+identity+' OWNER TO '+role)
                changed,_=self.observe();self.assertEqual(changed['status'],'PASS')
                self.assertNotEqual(changed['schema_sha256'],baseline['schema_sha256'])
                self.sql(self.database,'ALTER '+kind+' '+identity+' OWNER TO fixture_admin')
                self.assertEqual(self.observe()[0]['schema_sha256'],baseline['schema_sha256'])
        strategy=int(self.sql(self.database,"SELECT a.amopstrategy FROM pg_catalog.pg_amop a JOIN pg_catalog.pg_opfamily f ON f.oid=a.amopfamily JOIN pg_catalog.pg_namespace n ON n.oid=f.opfnamespace JOIN pg_catalog.pg_am m ON m.oid=f.opfmethod WHERE n.nspname='public' AND f.opfname='gist_int4_ops' AND m.amname='gist' AND a.amoplefttype='integer'::regtype AND a.amoprighttype='integer'::regtype AND a.amopopr='=(integer,integer)'::regoperator;").stdout.strip())
        self.sql(self.database,'ALTER OPERATOR FAMILY public.gist_int4_ops USING gist DROP OPERATOR '+str(strategy)+' (integer,integer);')
        changed,_=self.observe();self.assertEqual(changed['status'],'PASS')
        self.assertNotEqual(changed['schema_sha256'],baseline['schema_sha256'])
        self.sql(self.database,'ALTER OPERATOR FAMILY public.gist_int4_ops USING gist ADD OPERATOR '+str(strategy)+' =(integer,integer);')
        self.assertEqual(self.observe()[0]['schema_sha256'],baseline['schema_sha256'])
        self.sql(self.database,'GRANT EXECUTE ON FUNCTION public.fixture_function() TO '+role)
        changed,_=self.observe();self.assertEqual(changed['status'],'PASS')
        self.assertNotEqual(changed['schema_sha256'],baseline['schema_sha256'])
        baseline=changed
        restored='restored_'+uuid.uuid4().hex[:16];self.sql('postgres','CREATE DATABASE '+restored)
        script='export PGPASSWORD="$(cat /run/fixture/password)"; exec "$@"'
        connection=lambda name:'host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname='+name+' sslmode=verify-full sslrootcert=/run/fixture/ca.crt'
        self.harness.command(['docker','exec',self.container,'sh','-ec',script,'owned-dump','pg_dump','-Fc','-f','/run/fixture/catalog.dump',connection(self.database)])
        self.harness.command(['docker','exec',self.container,'sh','-ec',script,'owned-restore','pg_restore','--exit-on-error','-d',connection(restored),'/run/fixture/catalog.dump'])
        raw=json.loads(self.sql(restored,fingerprint.readonly_sql()).stdout)
        after=fingerprint.validate_and_fingerprint(raw,expected_database=restored,expected_owner='fixture_admin')
        self.assertEqual(after['status'],'PASS');self.assertEqual(after['schema_sha256'],baseline['schema_sha256'])
        self.assertEqual(after['ledger_sha256'],baseline['ledger_sha256'])
        self.assertNotEqual(before_oid,self.sql(restored,"SELECT 'public.gbtreekey4'::regtype::oid").stdout.strip())
        # User objects in newly supported categories still fail closed unless
        # exact extension membership provides a completely hashed definition.
        self.sql(self.database,'ALTER EXTENSION btree_gist DROP TYPE public.gbtreekey4;')
        self.assertEqual(self.observe()[0]['reason'],'UNSUPPORTED_APPLICATION_SCHEMA_OBJECTS')
        self.sql(self.database,'ALTER EXTENSION btree_gist ADD TYPE public.gbtreekey4;')
        self.assertEqual(self.observe()[0]['schema_sha256'],baseline['schema_sha256'])
        self.sql(self.database,'CREATE OPERATOR public.===(LEFTARG=integer,RIGHTARG=integer,FUNCTION=int4eq);')
        self.assertEqual(self.observe()[0]['reason'],'UNSUPPORTED_APPLICATION_SCHEMA_OBJECTS')

    def test_event_triggers_fail_closed_even_when_disabled(self):
        self.ledger()
        self.sql(self.database,"""CREATE FUNCTION public.fixture_event_trigger_handler()
          RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;""")
        baseline, process = self.observe()
        self.assertEqual(baseline['status'],'PASS',process.stderr)
        self.sql(self.database,"""CREATE EVENT TRIGGER fixture_event_trigger
          ON ddl_command_end EXECUTE FUNCTION public.fixture_event_trigger_handler();""")
        for disabled in (False, True):
            if disabled:
                self.sql(self.database,'ALTER EVENT TRIGGER fixture_event_trigger DISABLE;')
            raw = json.loads(self.sql(self.database,fingerprint.readonly_sql()).stdout)
            with self.subTest(disabled=disabled):
                self.assertIn('event-trigger:fixture_event_trigger',raw['unsupported_objects'])
                observed = fingerprint.validate_and_fingerprint(raw,expected_database=self.database,expected_owner='fixture_admin')
                self.assertEqual(observed['status'],'BLOCKED')
                self.assertEqual(observed['reason'],'UNSUPPORTED_APPLICATION_SCHEMA_OBJECTS')
        self.sql(self.database,'DROP EVENT TRIGGER fixture_event_trigger;')
        restored, process = self.observe()
        self.assertEqual(restored['status'],'PASS',process.stderr)
        self.assertEqual(restored['fingerprint_sha256'],baseline['fingerprint_sha256'])
        self.assertEqual(self.sql(self.database,'SELECT count(*) FROM public.sentinel;').stdout.strip(),'1')

    def test_native_ended_barrier_reads_public_tables_with_catalog_only_search_path(self):
        def sibling(name,filename):
            selected=importlib.util.spec_from_file_location(name,ROOT/'scripts/single-vm'/filename)
            module=importlib.util.module_from_spec(selected);selected.loader.exec_module(module);return module
        # Load the actual engine's trusted sibling sources only within this test;
        # the native connection is injected because the owned harness has its own
        # disposable user/TLS paths. No installed proof files are read or changed.
        preservation=sibling('owned_barrier_preservation','preservation.py')
        with patch.dict(sys.modules,{'preservation':preservation,'database_fingerprint':fingerprint}):
            actuation=sibling('owned_barrier_actuation','replacement_actuation.py')
            with patch.dict(sys.modules,{'replacement_actuation':actuation}):
                host=sibling('owned_barrier_host','replacement_host.py')
        managed='0e972444-ffca-4d3f-8a6e-b0fda660c2d0';node='c3a70363-b514-4798-9431-0a032000c8da'
        epoch='40fb31ed-39ea-4976-abb2-30d0e30ddb28';witness='17fbeb3e-9f42-4f9e-8514-3e7a6222cd7d'
        run='71250e8c-4072-4d42-9dc0-9353a3b2b6ad'
        raw=json.dumps({'managed_instance_id':managed,'node_instance_id':node,'authority_epoch':epoch,'witness_id':witness}).encode()
        checksum=hashlib.sha256(raw).hexdigest()
        expected={'managed_instance_id':managed,'node_instance_id':node,'authority_epoch':epoch,
                  'witness_id':witness,'proof_body_sha256':checksum,'status':'PASS'}
        ack={'witness_id':witness,'body_sha256':checksum}
        self.sql(self.database,f"""CREATE TABLE public.live_media_death_witnesses(id uuid PRIMARY KEY,body_sha256 text);
          CREATE TABLE public.live_media_nodes(id uuid PRIMARY KEY,managed_instance_id uuid,authority_epoch uuid,
            death_witness_id uuid,observed_dead_at timestamp,accepting_new_runs boolean);
          CREATE TABLE public.live_runs(id uuid PRIMARY KEY,node_instance_id uuid,teardown_confirmed_at timestamp);
          CREATE TABLE public.live_admissions(run_id uuid,teardown_confirmed_at timestamp);
          INSERT INTO public.live_media_death_witnesses VALUES ('{witness}','{checksum}');
          INSERT INTO public.live_media_nodes VALUES ('{node}','{managed}','{epoch}','{witness}',now(),false);""")
        hidden=self.sql(self.database,'BEGIN READ ONLY; SET LOCAL search_path=pg_catalog; SELECT count(*) FROM live_runs; COMMIT;',check=False)
        self.assertNotEqual(hidden.returncode,0)
        self.assertIn('does not exist',hidden.stderr)
        adapter=host.LinuxReplacementHost('/owned-native-barrier-fixture','a'*64)
        adapter.contract={'expected_media_proof':expected,'expected_ended_media':{'container_id':'f'*64,'image_id':'sha256:'+'c'*64}}
        adapter.containers=[{'id':'f'*64,'role':'media','service':'media','status':'exited','exit_code':137,'image_id':'sha256:'+'c'*64}]
        queries=[]
        def native_query(sql):
            queries.append(sql)
            source="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog; SET LOCAL TIME ZONE 'UTC';\n"+sql+'\nCOMMIT;'
            return json.loads(self.sql(self.database,source).stdout)
        def read_proof(path,**kwargs):
            return json.dumps(ack).encode() if str(path).endswith('.ack') else raw
        with patch.object(host,'read',side_effect=read_proof),patch.object(adapter,'_pg_readonly',side_effect=native_query):
            self.assertEqual(adapter._ended_barrier(),expected)
            self.sql(self.database,f"INSERT INTO public.live_runs VALUES ('{run}','{node}',NULL);")
            with self.assertRaisesRegex(host.HostRefused,'ACTUAL_DATABASE_MEDIA_DEATH_OR_PENDING_TEARDOWN_FAILED'):
                adapter._ended_barrier()
            self.sql(self.database,f"UPDATE public.live_runs SET teardown_confirmed_at=now(); INSERT INTO public.live_admissions VALUES ('{run}',NULL);")
            with self.assertRaisesRegex(host.HostRefused,'ACTUAL_DATABASE_MEDIA_DEATH_OR_PENDING_TEARDOWN_FAILED'):
                adapter._ended_barrier()
            self.sql(self.database,'UPDATE public.live_admissions SET teardown_confirmed_at=now();')
            self.assertEqual(adapter._ended_barrier(),expected)
        self.assertEqual(len(queries),4)


if __name__ == '__main__':
    unittest.main()

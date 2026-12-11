#!/usr/bin/env python3
"""Actual isolated TLS PostgreSQL fixtures; never connects to the deployment VM.

Only a uniquely labelled, network-none disposable container is started/removed.
The existing protected TLS key is mounted read-only and copied inside tmpfs only.
"""
import datetime
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import unittest
import uuid

ROOT = Path('/home/hexmon/Desktop/DARSHAN-SIGNAGE')
SQL = Path(__file__).with_name('reinitialize-application-database.sql')
RESTORE_SQL = Path(__file__).with_name('restore-retired-application-database.sql')
TLS = ROOT / 'outputs/single-vm-handoff-20261211/bundles/pxe-drdo-single/2026-12-11-a2e5305-single-vm/production/data/tls'
OUTPUT = ROOT / 'outputs/single-vm-replacement-20261211'
RUN = 'database-retirement-' + uuid.uuid4().hex[:16]
LABEL = 'com.darshan.owned-db-retirement-rehearsal'
EVENTS = []


def command(args, *, stdin=None, check=True):
    p = subprocess.run(args, input=stdin, text=True, capture_output=True, timeout=90)
    EVENTS.append({'command': args, 'exit': p.returncode, 'stdout': p.stdout, 'stderr': p.stderr})
    if check and p.returncode:
        raise RuntimeError('Owned fixture command failed: ' + p.stderr[:1500])
    return p


class NativeRetirement(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.container = None
        cls.private = None
        cls.result = {'scope': 'Actual isolated PG15 TLS logical database retirement; target NOT RUN',
                      'run': RUN, 'status': 'FAIL', 'sql_sha256': hashlib.sha256(SQL.read_bytes()).hexdigest(),
                      'restore_sql_sha256': hashlib.sha256(RESTORE_SQL.read_bytes()).hexdigest()}
        try:
            private_base = Path('/home/hexmon/.local/share/darshan-owned-migration-rehearsals')
            private_base.mkdir(mode=0o700, exist_ok=True)
            if private_base.is_symlink() or private_base.stat().st_mode & 0o077:
                raise RuntimeError('Unsafe private fixture directory')
            cls.private = Path(tempfile.mkdtemp(prefix=RUN + '-', dir=private_base))
            password = cls.private / 'password'
            password.write_text(secrets.token_hex(32))
            password.chmod(0o600)
            args = ['docker', 'run', '-d', '--name', RUN, '--label', LABEL + '=' + RUN,
                    '--network', 'none', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128',
                    '--tmpfs', '/var/lib/postgresql/data:rw,nosuid,nodev,size=256m',
                    '--tmpfs', '/run/fixture:rw,nosuid,nodev,size=64m',
                    '--mount', 'type=bind,src=' + str(password) + ',dst=/input/password,readonly']
            for src, dest in [('postgres.crt', 'server.crt'), ('postgres.key', 'server.key'), ('postgres-ca.crt', 'ca.crt')]:
                if not (TLS / src).is_file() or (TLS / src).is_symlink():
                    raise RuntimeError('Missing/linked protected fixture TLS input')
                args += ['--mount', 'type=bind,src=' + str(TLS / src) + ',dst=/input/' + dest + ',readonly']
            args += ['--env', 'POSTGRES_USER=fixture_admin', '--env', 'POSTGRES_PASSWORD_FILE=/run/fixture/password',
                     '--env', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256', '--entrypoint', 'sh', 'postgres:15-alpine', '-ec',
                     'cp /input/password /input/server.crt /input/server.key /input/ca.crt /run/fixture/; '
                     'chown -R postgres:postgres /run/fixture; chmod 700 /run/fixture; chmod 600 /run/fixture/password /run/fixture/server.key; '
                     'exec docker-entrypoint.sh postgres -c listen_addresses=127.0.0.1 -c ssl=on '
                     '-c ssl_cert_file=/run/fixture/server.crt -c ssl_key_file=/run/fixture/server.key '
                     '-c ssl_ca_file=/run/fixture/ca.crt -c shared_buffers=64MB -c max_connections=20']
            cls.container = command(args).stdout.strip()
            owned = cls.inspect()
            if owned['HostConfig']['NetworkMode'] != 'none' or owned['HostConfig'].get('PortBindings') or any(m['Type'] == 'volume' for m in owned['Mounts']):
                raise RuntimeError('Fixture isolation failed')
            for _ in range(60):
                p = subprocess.run(['docker', 'exec', cls.container, 'pg_isready', '-h', '127.0.0.1', '-U', 'fixture_admin'], capture_output=True)
                if p.returncode == 0:
                    break
                time.sleep(0.5)
            else:
                raise RuntimeError('Fixture readiness timeout')
            cls.result['strict_tls'] = cls.sql('postgres', 'SELECT ssl,version FROM pg_stat_ssl WHERE pid=pg_backend_pid()').stdout.strip()
            cls.sql('postgres', 'CREATE DATABASE unrelated_fixture')
            cls.sql('unrelated_fixture', "CREATE TABLE keep_me(v text); INSERT INTO keep_me VALUES ('unrelated-preserved');")
            cls.unrelated_oid = cls.sql('postgres', "SELECT oid FROM pg_database WHERE datname='unrelated_fixture'").stdout.strip()
        except BaseException:
            cls.cleanup()
            raise

    @classmethod
    def inspect(cls):
        v = json.loads(command(['docker', 'inspect', cls.container]).stdout)[0]
        if v['Config'].get('Labels', {}).get(LABEL) != RUN:
            raise RuntimeError('Refuse cleanup: fixture ownership differs')
        return v

    @classmethod
    def psql(cls, database, extra=()):
        return ['docker', 'exec', '-i', cls.container, 'sh', '-ec',
                'export PGPASSWORD="$(cat /run/fixture/password)"; exec psql -X -v ON_ERROR_STOP=1 -At '
                '"host=localhost hostaddr=127.0.0.1 user=fixture_admin dbname=' + database +
                ' sslmode=verify-full sslrootcert=/run/fixture/ca.crt" "$@"', 'owned-psql', *extra]

    @classmethod
    def sql(cls, database, text, check=True):
        return command(cls.psql(database), stdin=text, check=check)

    @classmethod
    def cleanup(cls):
        if cls.container:
            v = cls.inspect()
            command(['docker', 'rm', '-f', v['Id']])
            cls.container = None
            cls.result['exact_owned_container_cleanup'] = 'PASS'
        if cls.private:
            (cls.private / 'password').unlink()
            cls.private.rmdir()
            cls.private = None

    @classmethod
    def tearDownClass(cls):
        try:
            assert cls.sql('unrelated_fixture', 'SELECT v FROM keep_me').stdout.strip() == 'unrelated-preserved'
            assert cls.sql('postgres', "SELECT oid FROM pg_database WHERE datname='unrelated_fixture'").stdout.strip() == cls.unrelated_oid
            cls.result['unrelated_database_oid_and_rows'] = 'PASS'
        finally:
            cls.cleanup()

    def application(self, name):
        self.sql('postgres', 'CREATE DATABASE ' + name)
        self.sql(name, "CREATE TABLE sentinel(v text); INSERT INTO sentinel VALUES ('old-rows-preserved'); "
                 "CREATE TABLE darshan_schema_migrations(migration_id text, checksum_sha256 text); "
                 "INSERT INTO darshan_schema_migrations VALUES ('fixture-ledger', 'unchanged');")
        return self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + name + "'").stdout.strip()

    def retire(self, name, retired, oid, owner='fixture_admin', source=None):
        return command(self.psql('postgres', ['-v', 'app_db=' + name, '-v', 'retired_db=' + retired,
                   '-v', 'expected_old_oid=' + str(oid), '-v', 'expected_owner=' + owner]),
                   stdin=SQL.read_text() if source is None else source, check=False)

    def test_success_preserves_retired_rows_ledger_locale_and_empty_new_database(self):
        name, retired = 'owned_app', 'owned_app_retired_tx1'
        old_oid = self.application(name)
        before = self.sql('postgres', "SELECT pg_get_userbyid(datdba),encoding,datcollate,datctype,datlocprovider FROM pg_database WHERE datname='owned_app'").stdout.strip()
        p = self.retire(name, retired, old_oid)
        self.assertEqual(p.returncode, 0, p.stderr)
        data = json.loads(next(line for line in p.stdout.splitlines() if line.startswith('{')))
        self.assertNotEqual(data['new_oid'], int(old_oid))
        self.assertEqual(self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + retired + "'").stdout.strip(), old_oid)
        after = self.sql('postgres', "SELECT pg_get_userbyid(datdba),encoding,datcollate,datctype,datlocprovider FROM pg_database WHERE datname='owned_app'").stdout.strip()
        self.assertEqual(before, after)
        self.assertEqual(self.sql(name, "SELECT count(*) FROM pg_tables WHERE schemaname='public'").stdout.strip(), '0')
        # Fixture-only inspection: retired DB stays closed in the production SQL.
        self.sql('postgres', 'ALTER DATABASE ' + retired + ' ALLOW_CONNECTIONS true')
        self.assertEqual(self.sql(retired, 'SELECT v FROM sentinel').stdout.strip(), 'old-rows-preserved')
        self.assertEqual(self.sql(retired, 'SELECT migration_id,checksum_sha256 FROM darshan_schema_migrations').stdout.strip(), 'fixture-ledger|unchanged')
        self.sql('postgres', 'ALTER DATABASE ' + retired + ' ALLOW_CONNECTIONS false')
        self.assertNotEqual(self.retire(name, retired, old_oid).returncode, 0)
        self.result['old_rows_ledger_and_oid_retained_new_database_empty'] = 'PASS'
        self.result['owner_encoding_collation_preserved'] = 'PASS'
        self.result['repeat_refused_without_erasure'] = 'PASS'

    def test_wrong_oid_owner_and_unsafe_names_refused_without_changes(self):
        name = 'owned_reject'
        oid = self.application(name)
        for app, retired, expected, owner in [
            (name, 'owned_reject_retired', '1', 'fixture_admin'),
            (name, 'owned_reject_retired', oid, 'postgres'),
            (name, 'name;injection', oid, 'fixture_admin'),
            ('postgres', 'owned_postgres_retired', oid, 'fixture_admin'),
            ('template0', 'owned_template_retired', oid, 'fixture_admin')]:
            with self.subTest(app=app, retired=retired, owner=owner):
                self.assertNotEqual(self.retire(app, retired, expected, owner).returncode, 0)
                self.assertEqual(self.sql(name, 'SELECT v FROM sentinel').stdout.strip(), 'old-rows-preserved')
        self.result['mismatched_identity_and_unsafe_names'] = 'PASS'

    def test_existing_retired_name_refused(self):
        name = 'owned_conflict'
        oid = self.application(name)
        self.sql('postgres', 'CREATE DATABASE owned_conflict_retired')
        self.assertNotEqual(self.retire(name, 'owned_conflict_retired', oid).returncode, 0)
        self.assertEqual(self.sql(name, 'SELECT v FROM sentinel').stdout.strip(), 'old-rows-preserved')
        self.result['existing_retired_name_refused'] = 'PASS'

    def test_terminates_only_pinned_application_sessions(self):
        name, retired = 'owned_sessions', 'owned_sessions_retired'
        oid = self.application(name)
        processes = []
        try:
            for database, label in ((name, 'owned_retire_app'), ('unrelated_fixture', 'owned_retire_unrelated')):
                processes.append(subprocess.Popen(self.psql(database, ['-c',
                    "SET application_name='" + label + "'; SELECT pg_sleep(30)"]),
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True))
            for _ in range(30):
                count = self.sql('postgres', "SELECT count(*) FROM pg_stat_activity WHERE application_name IN ('owned_retire_app','owned_retire_unrelated')").stdout.strip()
                if count == '2':
                    break
                time.sleep(0.1)
            else:
                self.fail('Owned fixture sessions did not become visible')
            result = self.retire(name, retired, oid)
            self.assertEqual(result.returncode, 0, result.stderr)
            processes[0].communicate(timeout=10)
            self.assertNotEqual(processes[0].returncode, 0)
            self.assertIsNone(processes[1].poll())
            self.assertEqual(self.sql('postgres', "SELECT count(*) FROM pg_stat_activity WHERE application_name='owned_retire_unrelated'").stdout.strip(), '1')
            self.result['only_pinned_application_sessions_terminated'] = 'PASS'
        finally:
            # Dispose only these two owned sleeping fixture sessions.
            self.sql('postgres', "SELECT pg_terminate_backend(pid,5000) FROM pg_stat_activity WHERE application_name IN ('owned_retire_app','owned_retire_unrelated')")
            for process in processes:
                process.communicate(timeout=10)

    def test_failure_after_rename_retains_database_and_partial_retry_refuses(self):
        name, retired = 'owned_partial', 'owned_partial_retired'
        oid = self.application(name)
        source = SQL.read_text().split('-- CREATE FRESH DATABASE:', 1)[0] + '\nSELECT 1/0;\n'
        self.assertNotEqual(self.retire(name, retired, oid, source=source).returncode, 0)
        self.assertEqual(self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + retired + "'").stdout.strip(), oid)
        self.assertEqual(self.sql('postgres', "SELECT count(*) FROM pg_database WHERE datname='" + name + "'").stdout.strip(), '0')
        self.assertNotEqual(self.retire(name, retired, oid).returncode, 0)
        self.result['injected_post_rename_failure'] = 'SIMULATED'
        self.result['actual_retired_oid_preserved_and_partial_retry_refused'] = 'PASS'

    def test_replacement_recovery_preserves_original_and_failed_databases(self):
        app, retired, failed = 'owned_recovery', 'owned_recovery_retired', 'owned_recovery_failed'
        old_oid = self.application(app)
        self.assertEqual(self.retire(app, retired, old_oid).returncode, 0)
        new_oid = self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + app + "'").stdout.strip()
        self.sql(app, "CREATE TABLE new_replacement_rows(v text); INSERT INTO new_replacement_rows VALUES ('retain-new-failed-state');")
        self.sql('postgres', 'CREATE DATABASE owned_recovery_conflict')
        def restore(old=old_oid, new=new_oid, owner='fixture_admin', failed_name=failed):
            return command(self.psql('postgres', ['-v', 'app_db=' + app, '-v', 'retired_db=' + retired,
                '-v', 'failed_db=' + failed_name, '-v', 'expected_old_oid=' + old,
                '-v', 'expected_new_oid=' + new, '-v', 'expected_owner=' + owner]),
                stdin=RESTORE_SQL.read_text(), check=False)
        for kwargs in ({'old': '1'}, {'new': '1'}, {'owner': 'postgres'},
                       {'failed_name': 'postgres'}, {'failed_name': 'owned_recovery_conflict'}):
            self.assertNotEqual(restore(**kwargs).returncode, 0)
            self.assertEqual(self.sql(app, 'SELECT v FROM new_replacement_rows').stdout.strip(), 'retain-new-failed-state')
        result = restore()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + app + "'").stdout.strip(), old_oid)
        self.assertEqual(self.sql(app, 'SELECT v FROM sentinel').stdout.strip(), 'old-rows-preserved')
        self.assertEqual(self.sql(app, 'SELECT migration_id,checksum_sha256 FROM darshan_schema_migrations').stdout.strip(), 'fixture-ledger|unchanged')
        self.assertEqual(self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + failed + "'").stdout.strip(), new_oid)
        self.assertEqual(self.sql('postgres', "SELECT datallowconn FROM pg_database WHERE datname='" + failed + "'").stdout.strip(), 'f')
        # Isolated fixture only: inspect retained replacement rows, then reclose.
        self.sql('postgres', 'ALTER DATABASE ' + failed + ' ALLOW_CONNECTIONS true')
        self.assertEqual(self.sql(failed, 'SELECT v FROM new_replacement_rows').stdout.strip(), 'retain-new-failed-state')
        self.sql('postgres', 'ALTER DATABASE ' + failed + ' ALLOW_CONNECTIONS false')
        self.assertNotEqual(restore().returncode, 0)
        self.result['replacement_recovery_original_oid_rows_ledger'] = 'PASS'
        self.result['replacement_recovery_failed_new_oid_rows_retained'] = 'PASS'
        self.result['replacement_recovery_wrong_identity_and_repeat_refused'] = 'PASS'

    def test_actual_sql_through_replacement_actuator_receipts(self):
        import importlib.util
        spec=importlib.util.spec_from_file_location('native_actuator',SQL.with_name('replacement_actuation.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        native=self
        app,retired,failed='adapter_app','adapter_retired','adapter_failed'
        oid=int(self.application(app));files={}
        class Actuator(module.ReplacementActuation):
            package=SQL.parent
            state=Path('/owned-native-fixture-not-a-target')
            contract={'application_database':app,'retired_database':retired,'failed_database':failed,'expected_database_owner':'fixture_admin'}
            def _required(self,value,reason):native.assertTrue(value,reason)
            def _bound(self):return {'old_database_oid':oid,'containers':[]}
            def _locked_effect(self):return self._bound()
            def _read_protected(self,path,**kwargs):return Path(path).read_bytes()
            def _save_protected(self,path,value):files[str(path)]=value
            def _psql(self,sql,*,database='postgres',variables=None):
                args=[]
                for k,v in (variables or {}).items():args+=['-v',k+'='+str(v)]
                return command(native.psql(database,args),stdin=sql).stdout
        actuator=Actuator();split=actuator.reinitialize_application_database()
        self.assertEqual(split['old_oid'],oid);self.assertNotEqual(split['new_oid'],oid)
        self.assertTrue(actuator.verify_database_split(split))
        self.sql(app,"CREATE TABLE new_rows(v text); INSERT INTO new_rows VALUES ('new retained');")
        receipt=actuator.restore_original_database(split)
        self.assertTrue(actuator.verify_original_database_restoration(receipt))
        self.assertEqual(self.sql(app,'SELECT v FROM sentinel').stdout.strip(),'old-rows-preserved')
        self.result['native_actuator_database_receipt_and_inverse']='PASS'
        self.result['native_actuator_scope']='Actual PG15 TLS operations; host admission and systemd are fixture adapters, not target acceptance'


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(NativeRetirement)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    NativeRetirement.result['status'] = 'PASS' if result.wasSuccessful() else 'FAIL'
    NativeRetirement.result['tests_run'] = result.testsRun
    NativeRetirement.result['completed_utc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    OUTPUT.mkdir(exist_ok=True)
    (OUTPUT / (RUN + '-commands.json')).write_text(json.dumps(EVENTS, indent=2) + '\n')
    (OUTPUT / (RUN + '-result.json')).write_text(json.dumps(NativeRetirement.result, indent=2) + '\n')
    print(json.dumps(NativeRetirement.result, indent=2))
    raise SystemExit(0 if result.wasSuccessful() else 1)

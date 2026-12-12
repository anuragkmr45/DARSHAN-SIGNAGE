"""Security-only transfer; actual native tests are isolated, opt-in PG15/TLS.

No deployment target, shared QA database, API process or external credential is
used. Native fixture mutations are solely disposable tmpfs databases.
"""
from copy import deepcopy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
import uuid

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('owned_security_transfer', Path(__file__).with_name('security_identity_transfer.py'))
transfer = importlib.util.module_from_spec(spec); spec.loader.exec_module(transfer)
BOUNDS = {'max_rows_per_table': 32, 'max_payload_bytes': 4 * 1024 * 1024,
          'statement_timeout_ms': 10000, 'lock_timeout_ms': 2000}
IDS = {name: str(uuid.UUID(int=n)) for n, name in enumerate(
    ('role', 'department', 'admin', 'disabled', 'screen', 'group', 'member', 'certificate',
     'revoked', 'expired', 'pairing', 'completion', 'schedule', 'snapshot', 'negative', 'active',
     'live', 'preparation', 'occurrence', 'node', 'run', 'admission', 'transition'), 1)}


def context(oid=123):
    return {'site': 'owned-security-fixture', 'environment': 'staging',
        'parent_transaction_id': 'owned-retained-parent', 'transaction_id': 'owned-new-replacement',
        'from_release': 'old-release', 'to_release': 'new-release', 'old_database_oid': oid,
        'source_schema_sha256': 'a' * 64, 'new_role_manifest_sha256': 'b' * 64,
        'ordinary_witness': {'deployment_id': 'owned-security-fixture', 'generation': '7',
                             'epoch': str(uuid.UUID(int=1000))}}


def empty_rows():
    return {name: [] for name in transfer.TABLE_COLUMNS}


def fake_row(table, **values):
    row = dict.fromkeys(transfer.TABLE_COLUMNS[table]); row.update(values); return row


def sample_rows():
    rows = empty_rows()
    rows['roles'] = [fake_row('roles', id=IDS['role'], name='SUPER_ADMIN', permissions={'grants': []})]
    rows['users'] = [fake_row('users', id=IDS['admin'], role_id=IDS['role'], is_active=True)]
    rows['production_bootstrap_states'] = [fake_row('production_bootstrap_states', id='production', admin_user_id=IDS['admin'])]
    rows['screens'] = [fake_row('screens', id=IDS['screen'], updated_at='2026-01-01T00:00:00',
        current_schedule_id=IDS['schedule'], current_media_id=IDS['active'], current_scene_id='old-scene',
        active_slots=[{'old': 'business-content'}], device_info={'identity_sessions': {'fence': 'retained'}})]
    rows['playback_authority_epochs'] = [fake_row('playback_authority_epochs', singleton=True,
        deployment_id=context()['site'], generation=7, epoch=context()['ordinary_witness']['epoch'])]
    rows['playback_authority'] = [fake_row('playback_authority', screen_id=IDS['screen'],
        revision=40, last_notified_revision=39, selection_fingerprint='old-positive-selection',
        reconciliation_lease_until='2099-01-01T00:00:00')]
    rows['publishes'] = [fake_row('publishes', id=IDS['negative'], status='TAKEN_DOWN'),
                        fake_row('publishes', id=IDS['active'], status='ACTIVE')]
    rows['device_certificates'] = [fake_row('device_certificates', id=IDS['certificate'], is_revoked=False),
                                  fake_row('device_certificates', id=IDS['revoked'], is_revoked=True)]
    return rows


class PureTransfer(unittest.TestCase):
    def test_routine_projection_reuses_exact_canonical_catalog_query(self):
        spec=importlib.util.spec_from_file_location('owned_canonical_routines',Path(__file__).with_name('database_fingerprint.py'))
        fingerprint=importlib.util.module_from_spec(spec);spec.loader.exec_module(fingerprint)
        expected=next(sql for sql in fingerprint._OBJECTS if sql.startswith("SELECT 'routine'::text"))
        self.assertEqual(transfer.routine_objects_sql(),expected)
    def test_revoked_and_expired_security_not_filtered_while_positive_content_is_removed(self):
        rows = sample_rows(); saved = deepcopy(rows)
        result = transfer.projected_rows(rows, context())
        self.assertEqual(rows, saved)
        self.assertEqual(result['device_certificates'], sorted(rows['device_certificates'], key=transfer.canonical))
        self.assertEqual([r['id'] for r in result['publishes']], [IDS['negative']])
        screen = result['screens'][0]
        self.assertIsNone(screen['current_schedule_id']); self.assertEqual(screen['active_slots'], [])
        self.assertEqual(screen['device_info'], rows['screens'][0]['device_info'])
        authority = result['playback_authority'][0]
        self.assertEqual(authority['revision'], 42)
        self.assertIsNone(authority['selection_fingerprint']); self.assertIsNone(authority['reconciliation_lease_until'])

    def test_witness_or_bootstrap_or_overflow_cannot_be_forged(self):
        for mutate in [lambda r: r['playback_authority_epochs'][0].update(generation=8),
                       lambda r: r['users'][0].update(is_active=False),
                       lambda r: r['playback_authority'][0].update(revision=9223372036854775807)]:
            rows = sample_rows(); mutate(rows)
            with self.assertRaises(transfer.TransferRefused): transfer.projected_rows(rows, context())

    def test_explicit_context_bounds_and_schema_unknowns_refuse(self):
        for value in [dict(context(), environment='production'), dict(context(), extra=True),
                      dict(context(), old_database_oid=True)]:
            with self.assertRaises(transfer.TransferRefused): transfer.validate_context(value)
        for value in [{}, dict(BOUNDS, max_rows_per_table=True), dict(BOUNDS, max_payload_bytes=0)]:
            with self.assertRaises(transfer.TransferRefused): transfer.validate_bounds(value)

    def test_private_packet_no_overwrite_tamper_and_wrong_context(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'packet.json'
            packet = {'private': 'owned-fixture-only'}
            sha = transfer.write_packet(path, packet, BOUNDS)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError): transfer.write_packet(path, packet, BOUNDS)
            path.write_bytes(b'changed')
            with self.assertRaisesRegex(transfer.TransferRefused, 'SHA256_MISMATCH'):
                transfer.read_packet(path, sha, context(), BOUNDS)

    def test_native_payload_marker_and_utf8_byte_bound_refuse(self):
        for raw,bounds in [(b'{"security_snapshot_payload_exceeded":true}',BOUNDS),
                           ('{"large":"'+('é'*30)+'"}',dict(BOUNDS,max_payload_bytes=50))]:
            with self.assertRaisesRegex(transfer.TransferRefused,'PAYLOAD_BOUND'):
                transfer.observe(lambda sql,**kw:raw,'owned_database',bounds)


@unittest.skipUnless(os.environ.get('DARSHAN_NATIVE_SECURITY_TRANSFER') == '1',
                     'Set DARSHAN_NATIVE_SECURITY_TRANSFER=1 for isolated PG15/TLS fixture')
class NativeSecurityTransfer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = ROOT / 'deployment/discovery/tests/test_database_fingerprint.py'
        spec = importlib.util.spec_from_file_location('owned_security_pg_support', path)
        cls.support = importlib.util.module_from_spec(spec); spec.loader.exec_module(cls.support)
        cls.support.NativeFingerprint.setUpClass.__func__(cls)
        isolated = cls.inspect()
        cls.result['security_fixture_isolation'] = {
            'network_mode': isolated['HostConfig']['NetworkMode'],
            'memory_bytes': isolated['HostConfig']['Memory'],
            'published_ports': isolated['HostConfig'].get('PortBindings'),
            'persistent_volume_count': sum(m['Type'] == 'volume' for m in isolated['Mounts']),
            'image_id': isolated['Image']}
        manifest = json.loads((ROOT / 'darshan-server/drizzle/baselines/2026-09-04.json').read_bytes())
        baseline = (ROOT / 'darshan-server/drizzle/baselines/2026-09-04.sql').read_text()
        cls.old_schema = baseline + '\nSET search_path=public;\n'
        for sql in sorted((ROOT / 'darshan-server/drizzle/migrations').glob('*.sql')):
            if sql.name not in manifest['migrationIds'] and sql.name < '0076':
                cls.old_schema += sql.read_text() + '\n'
        cls.new_schema = cls.old_schema + (ROOT / 'darshan-server/drizzle/migrations/0076_presentation_reference_integrity.sql').read_text()
        # The canonical migrations create the control table; this fixture-only
        # row represents the runner's migration boundary, not runner acceptance.
        cls.run_table = """INSERT INTO darshan_deployment_runs
          (release_id,site_name,role_manifest_sha256,mode,status,last_step)
          VALUES('new-release','owned-security-fixture',repeat('b',64),'INSTALL','RUNNING','MIGRATIONS_APPLIED');"""

    @classmethod
    def inspect(cls): return cls.support.NativeFingerprint.inspect.__func__(cls)
    @classmethod
    def psql(cls, database, extra=()): return cls.support.NativeFingerprint.psql.__func__(cls, database, extra)
    @classmethod
    def sql(cls, database, text, check=True): return cls.support.NativeFingerprint.sql.__func__(cls, database, text, check)
    @classmethod
    def cleanup(cls): return cls.support.NativeFingerprint.cleanup.__func__(cls)
    @classmethod
    def tearDownClass(cls): cls.support.NativeFingerprint.tearDownClass.__func__(cls)

    def setUp(self):
        self.old, self.new = 'sec_old_' + uuid.uuid4().hex[:10], 'sec_new_' + uuid.uuid4().hex[:10]
        self.sql('postgres', 'CREATE DATABASE ' + self.old + '; CREATE DATABASE ' + self.new + ';')
        self.addCleanup(self.remove_databases)
        for database, schema in [(self.old, self.old_schema), (self.new, self.new_schema)]:
            result = self.sql(database, schema + '\nSET search_path=public;\n' + self.run_table, check=False)
            self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        self.ctx = context(int(self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + self.old + "'").stdout.strip()))
        self.new_oid = int(self.sql('postgres', "SELECT oid FROM pg_database WHERE datname='" + self.new + "'").stdout.strip())
        self.private = tempfile.TemporaryDirectory(prefix='owned-security-packet-')
        self.packet = Path(self.private.name) / 'packet.json'
        self.seed()

    def remove_databases(self):
        self.sql('postgres', 'DROP DATABASE ' + self.old + '; DROP DATABASE ' + self.new + ';')
        # Bounded tmpfs fixture: release completed WAL before the next pair.
        self.sql('postgres', 'CHECKPOINT;')
        if hasattr(self, 'private'): self.private.cleanup()

    def callback(self, sql, *, database):
        result = self.sql(database, sql, check=False)
        if result.returncode: raise RuntimeError('Owned native SQL failed: ' + result.stderr[-1500:])
        return result.stdout.strip()

    def seed(self):
        q = lambda value: "'" + str(value).replace("'", "''") + "'"
        i = {k: q(v) for k, v in IDS.items()}
        self.sql(self.old, f"""
          BEGIN;
          INSERT INTO roles(id,name,permissions) VALUES({i['role']},'SUPER_ADMIN','{{"grants":[],"inherits":[]}}');
          INSERT INTO departments(id,name) VALUES({i['department']},'OWNED_DEPARTMENT');
          INSERT INTO users(id,email,password_hash,role_id,department_id,is_active) VALUES
            ({i['admin']},'owned-admin@example.invalid','FAKE_UNUSABLE_PASSWORD_HASH',{i['role']},{i['department']},true),
            ({i['disabled']},'owned-disabled@example.invalid','FAKE_DISABLED_HASH',{i['role']},{i['department']},false);
          INSERT INTO sessions(user_id,access_jti,expires_at) VALUES
            ({i['admin']},'OWNED_RETAINED_JTI','2099-01-01'),({i['disabled']},'OWNED_EXPIRED_JTI','2000-01-01');
          INSERT INTO user_additional_departments VALUES({i['admin']},{i['department']},{i['admin']},'2026-01-01');
          INSERT INTO production_bootstrap_states VALUES('production','1',{i['admin']},'old-release','2026-01-01','2026-01-01');
          INSERT INTO screens(id,name,device_info,current_schedule_id,active_slots) VALUES
            ({i['screen']},'OWNED_PAIRED_SCREEN','{{"identity_sessions":{{"schemaVersion":1,"conflict":null,"sessions":[]}}}}',{i['schedule']},'[{{"old_content":true}}]');
          INSERT INTO screen_groups(id,name) VALUES({i['group']},'OWNED_GROUP');
          INSERT INTO screen_group_members(id,group_id,screen_id) VALUES({i['member']},{i['group']},{i['screen']});
          INSERT INTO device_certificates(id,screen_id,serial,certificate_pem,public_key_pem,auth_version,is_revoked,expires_at,revoked_at) VALUES
            ({i['certificate']},{i['screen']},'OWNED_ACTIVE_SERIAL','OWNED_CERT','OWNED_KEY','signature_v1',false,'2099-01-01',NULL),
            ({i['revoked']},{i['screen']},'OWNED_REVOKED_SERIAL','OWNED_CERT','OWNED_KEY','signature_v1',true,'2099-01-01','2026-01-01'),
            ({i['expired']},{i['screen']},'OWNED_EXPIRED_SERIAL','OWNED_CERT','OWNED_KEY','signature_v1',false,'2000-01-01',NULL);
          INSERT INTO device_pairings(id,device_id,pairing_code,used,used_at,retired_reason,expires_at) VALUES
            ({i['pairing']},{i['screen']},'OWNED_CONSUMED_OTP',true,'2026-01-01','COMPLETED','2000-01-01');
          INSERT INTO device_pairing_sessions VALUES({i['screen']},repeat('c',64),8,'2026-01-01','2026-01-01');
          INSERT INTO device_pairing_completions VALUES({i['screen']},{i['completion']},{i['pairing']},repeat('d',64),repeat('e',64),'OWNED_ACTIVE_SERIAL','OWNED_CA','2026-01-01');
          INSERT INTO playback_authority_epochs(singleton,deployment_id,generation,epoch) VALUES
            (true,'owned-security-fixture',7,{q(self.ctx['ordinary_witness']['epoch'])});
          UPDATE playback_authority SET revision=40,last_notified_revision=39,selection_fingerprint='OLD_POSITIVE_AUTHORITY',reconciliation_lease_until='2099-01-01';
          INSERT INTO publishes(id,schedule_id,snapshot_id,published_by,status,taken_down_at) VALUES
            ({i['negative']},{i['schedule']},{i['snapshot']},{i['admin']},'TAKEN_DOWN','2026-01-01'),
            ({i['active']},{i['schedule']},{i['snapshot']},{i['admin']},'ACTIVE',NULL);
          INSERT INTO schedule_snapshots(id,schedule_id,payload) VALUES({i['snapshot']},{i['schedule']},'{{"old_content":true}}');
          INSERT INTO media(id,name,type,status,created_by) VALUES({i['active']},'OWNED_OLD_MEDIA','IMAGE','READY',{i['admin']});
          INSERT INTO settings(key,value) VALUES('default_media_targets',
            {q(json.dumps([{'target_type':'SCREEN','target_id':IDS['screen'],'media_id':IDS['active']}]))});
          INSERT INTO command_outbox(screen_id,event_type,payload) VALUES({i['screen']},'OWNED_OLD_COMMAND','{{"must_not_replay":true}}');
          INSERT INTO playback_transitions(id,operation_key,publish_ids,actor_id,committed_at,latest_generation)
            VALUES({i['transition']},'OWNED_OLD_TRANSITION',ARRAY[{i['active']}]::uuid[],{i['admin']},'2026-01-01',1);
          INSERT INTO playback_transition_targets(operation_id,screen_id,generation,is_current_generation,required_revision,provenance)
            VALUES({i['transition']},{i['screen']},1,true,40,'{{"owned_old_positive":true}}');
          INSERT INTO live_sessions(id,name,presenter_user_id,created_by)
            VALUES({i['live']},'OWNED_OLD_LIVE',{i['admin']},{i['admin']});
          INSERT INTO live_fallback_preparations(id,presentation_id,created_by,state,source_fingerprint,source_graph,manifest)
            VALUES({i['preparation']},{i['schedule']},{i['admin']},'PENDING',repeat('f',64),'{{}}',NULL);
          INSERT INTO storage_objects(id,bucket,object_key) VALUES({i['preparation']},'OWNED_OLD_BUCKET','OWNED_OLD_KEY');
          INSERT INTO live_fallback_preparation_assets(preparation_id,asset_id,media_id,storage_object_id,
            sha256,size,content_type,render_type,source_type,representation)
            VALUES({i['preparation']},{i['active']},{i['active']},{i['preparation']},repeat('f',64),1,
            'image/png','image','IMAGE','original');
          UPDATE live_fallback_preparations SET state='READY',manifest='{{"assets":[{{"owned_old":true}}]}}'
            WHERE id={i['preparation']};
          INSERT INTO live_schedule_occurrences(id,schedule_id,schedule_item_id,reservation_token,schedule_revision,
            owner_user_id,live_session_id,presenter_user_id,policy_revision,preparation_id,approval_fingerprint,
            item_fingerprint,frozen_policy,screen_ids,capacity_slot,start_at,end_at,state,publish_id)
            VALUES({i['occurrence']},{i['schedule']},{i['schedule']},{i['schedule']},1,{i['admin']},{i['live']},
            {i['admin']},1,{i['preparation']},repeat('f',64),repeat('f',64),'{{}}',ARRAY[{i['screen']}]::uuid[],
            1,'2026-01-01','2099-01-01','PUBLISHED',{i['active']});
          INSERT INTO live_occurrence_assets(occurrence_id,asset_id,media_id,storage_object_id,sha256,size,
            content_type,render_type,source_type,representation)
            VALUES({i['occurrence']},{i['active']},{i['active']},{i['preparation']},repeat('f',64),1,
            'image/png','image','IMAGE','original');
          INSERT INTO live_media_nodes(id,managed_instance_id,authority_epoch,endpoint_fingerprint,accepting_new_runs)
            VALUES({i['node']},{i['node']},{q(self.ctx['ordinary_witness']['epoch'])},repeat('f',64),true);
          INSERT INTO live_runs(id,occurrence_id,generation,authority_epoch,node_instance_id,runtime_slot,state,
            presenter_user_id,presenter_session_jti,presenter_runtime_session_id)
            VALUES({i['run']},{i['occurrence']},1,{q(self.ctx['ordinary_witness']['epoch'])},{i['node']},1,
            'RUNNING',{i['admin']},'OWNED_OLD_ACTIVE_LIVE_JTI',{i['run']});
          INSERT INTO live_admissions(id,run_id,generation,role,participant_id,screen_id,certificate_serial,
            runtime_session_id,readiness,state)
            VALUES({i['admission']},{i['run']},1,'receiver','OWNED_OLD_ADMISSION',{i['screen']},
            'OWNED_ACTIVE_SERIAL',{i['admission']},'{{}}','ACTIVE');
          COMMIT;
        """)

    def export(self):
        return transfer.export_security_identity(self.callback, database=self.old, context=self.ctx,
                                                  bounds=BOUNDS, output_path=self.packet)

    def restore(self, receipt):
        return transfer.restore_security_identity(self.callback, database=self.new, expected_new_oid=self.new_oid,
            context=self.ctx, bounds=BOUNDS, packet_path=self.packet, packet_sha256=receipt['packet_sha256'])

    def test_canonical_schema_atomic_transfer_revocation_identity_no_positive_authority(self):
        before = transfer.observe(self.callback, self.old, BOUNDS)
        receipt = self.export()
        transfer.recheck_source_security(self.callback, database=self.old, context=self.ctx, bounds=BOUNDS,
            packet_path=self.packet, packet_sha256=receipt['packet_sha256'])
        result = self.restore(receipt); self.assertFalse(result['idempotent'])
        self.assertTrue(self.restore(receipt)['idempotent'])
        after_source = transfer.observe(self.callback, self.old, BOUNDS)
        self.assertEqual(before, after_source)
        current = transfer.observe(self.callback, self.new, BOUNDS, all_tables=before['all_tables'], target_context=self.ctx)
        self.assertEqual(len(current['rows']['device_certificates']), 3)
        self.assertEqual(current['rows']['users'], before['rows']['users'])
        self.assertEqual(current['rows']['sessions'], before['rows']['sessions'])
        self.assertEqual(current['rows']['device_pairing_sessions'], before['rows']['device_pairing_sessions'])
        self.assertEqual(current['rows']['device_pairing_completions'], before['rows']['device_pairing_completions'])
        self.assertEqual([row['status'] for row in current['rows']['publishes']], ['TAKEN_DOWN'])
        self.assertGreater(current['rows']['playback_authority'][0]['revision'], before['rows']['playback_authority'][0]['revision'])
        self.assertIsNone(current['rows']['playback_authority'][0]['selection_fingerprint'])
        self.assertTrue(all(count == 0 for count in current['nonsecurity_counts'].values()))
        for name in ('live_admissions', 'live_runs', 'live_schedule_occurrences', 'playback_transition_targets',
                     'command_outbox', 'schedule_snapshots', 'settings'):
            self.assertGreater(int(self.sql(self.old, 'SELECT count(*) FROM ' + name).stdout.strip()), 0)
            self.assertEqual(current['nonsecurity_counts'][name], 0)

    def test_target_conflict_and_post_restore_drift_never_overwritten(self):
        receipt = self.export()
        self.sql(self.new, "INSERT INTO departments(name) VALUES('DO_NOT_OVERWRITE');")
        with self.assertRaisesRegex(transfer.TransferRefused, 'PARTIAL_OR_CONFLICTING'):
            self.restore(receipt)
        self.assertEqual(self.sql(self.new, 'SELECT name FROM departments').stdout.strip(), 'DO_NOT_OVERWRITE')

    def test_completed_restore_cannot_repair_later_security_drift(self):
        receipt = self.export(); self.restore(receipt)
        self.sql(self.new, "UPDATE device_certificates SET is_revoked=true WHERE serial='OWNED_ACTIVE_SERIAL';")
        with self.assertRaisesRegex(transfer.TransferRefused, 'PARTIAL_OR_CONFLICTING'):
            self.restore(receipt)
        self.assertEqual(self.sql(self.new, "SELECT is_revoked FROM device_certificates WHERE serial='OWNED_ACTIVE_SERIAL'").stdout.strip(), 't')

    def test_late_failure_rolls_back_entire_security_transaction(self):
        receipt = self.export()
        def fail_before_commit(sql, *, database):
            if 'IN SHARE ROW EXCLUSIVE MODE' in sql:
                sql = sql.replace("SELECT jsonb_build_object('status','PASS'", "DO $$ BEGIN RAISE EXCEPTION 'OWNED_LATE_FAULT'; END $$; SELECT jsonb_build_object('status','PASS'")
            return self.callback(sql, database=database)
        with self.assertRaisesRegex(transfer.TransferRefused, 'ATOMIC_RESTORE_FAILED'):
            transfer.restore_security_identity(fail_before_commit, database=self.new, expected_new_oid=self.new_oid,
                context=self.ctx, bounds=BOUNDS, packet_path=self.packet, packet_sha256=receipt['packet_sha256'])
        rows = transfer.observe(self.callback, self.new, BOUNDS)['rows']
        self.assertTrue(all(not values for values in rows.values()))
        self.assertFalse(self.restore(receipt)['idempotent'])

    def test_wrong_runner_phase_or_extra_native_client_refuses_before_insert(self):
        receipt = self.export()
        self.sql(self.new, "UPDATE darshan_deployment_runs SET last_step='BOOTSTRAP_COMPLETE';")
        with self.assertRaisesRegex(transfer.TransferRefused, 'PRE_BOOTSTRAP'):
            self.restore(receipt)
        self.sql(self.new, "UPDATE darshan_deployment_runs SET last_step='MIGRATIONS_APPLIED';")
        other = subprocess.Popen(self.psql(self.new), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            other.stdin.write('SELECT pg_sleep(4);'); other.stdin.close()
            for unused in range(30):
                clients = self.sql('postgres', "SELECT count(*) FROM pg_stat_activity WHERE datname='" + self.new + "'").stdout.strip()
                if clients == '1': break
                time.sleep(0.05)
            self.assertEqual(clients, '1')
            with self.assertRaisesRegex(transfer.TransferRefused, 'QUIESCENCE'):
                self.restore(receipt)
        finally:
            other.wait(timeout=8)
            other.stdout.close(); other.stderr.close()
        self.assertTrue(all(not values for values in transfer.observe(self.callback, self.new, BOUNDS)['rows'].values()))

    def test_native_guard_split_reads_closed_retired_database_without_reopening(self):
        import sys
        spec=importlib.util.spec_from_file_location('owned_native_security_guard',Path(__file__).with_name('security-identity-guard.py'))
        guard=importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules,{'security_identity_transfer':transfer}):spec.loader.exec_module(guard)
        receipt=self.export();retired='sec_retired_'+uuid.uuid4().hex[:10]
        self.sql('postgres','ALTER DATABASE '+self.old+' RENAME TO '+retired+'; ALTER DATABASE '+retired+' ALLOW_CONNECTIONS false;')
        self.old=retired  # fixture cleanup keeps the exact retained OID closed
        split={'old_oid':self.ctx['old_database_oid'],'new_oid':self.new_oid,
               'retired_database':retired,'new_database':self.new}
        guard.verify_native_split(self.callback,split,{'expected_database_owner':'fixture_admin'},BOUNDS)
        self.assertFalse(self.restore(receipt)['idempotent'])
        guard.verify_native_split(self.callback,split,{'expected_database_owner':'fixture_admin'},BOUNDS)
        self.assertEqual(self.sql('postgres',"SELECT datallowconn FROM pg_database WHERE oid="+str(split['old_oid'])).stdout.strip(),'f')

    def test_native_stdout_is_bounded_before_client_capture(self):
        captured=[]
        def native(sql,*,database):
            raw=self.callback(sql,database=database);captured.append(raw);return raw
        bounds=dict(BOUNDS,max_payload_bytes=4096)
        with self.assertRaisesRegex(transfer.TransferRefused,'PAYLOAD_BOUND'):
            transfer.export_security_identity(native,database=self.old,context=self.ctx,bounds=bounds,output_path=self.packet)
        self.assertEqual(len(captured),1)
        self.assertLess(len(captured[0].encode()),4096)
        self.assertEqual(transfer.parse(captured[0]),{'security_snapshot_payload_exceeded':True})
        self.assertFalse(self.packet.exists())

    def test_public_routine_body_acl_or_source_drift_cannot_be_adopted(self):
        receipt=self.export()
        canonical=self.sql(self.old,"SELECT pg_get_functiondef('public.ordinary_safe_uuid(text)'::regprocedure)").stdout
        self.sql(self.new,"CREATE OR REPLACE FUNCTION public.ordinary_safe_uuid(value text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT NULL::uuid $$;")
        with self.assertRaisesRegex(transfer.TransferRefused,'TARGET_SCHEMA'):
            self.restore(receipt)
        self.sql(self.new,canonical)
        self.sql(self.new,'REVOKE EXECUTE ON FUNCTION public.ordinary_safe_uuid(text) FROM PUBLIC;')
        with self.assertRaisesRegex(transfer.TransferRefused,'TARGET_SCHEMA'):
            self.restore(receipt)
        self.assertTrue(all(not rows for rows in transfer.observe(self.callback,self.new,BOUNDS)['rows'].values()))
        self.sql(self.old,'CREATE FUNCTION public.owned_unapproved_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;')
        with self.assertRaisesRegex(transfer.TransferRefused,'SOURCE_CHANGED'):
            transfer.recheck_source_security(self.callback,database=self.old,context=self.ctx,bounds=BOUNDS,
                packet_path=self.packet,packet_sha256=receipt['packet_sha256'])

    def test_exact_column_drift_or_source_rotation_refuses(self):
        receipt = self.export()
        self.sql(self.old, "UPDATE device_certificates SET is_revoked=true WHERE serial='OWNED_ACTIVE_SERIAL';")
        with self.assertRaisesRegex(transfer.TransferRefused, 'SOURCE_CHANGED'):
            transfer.recheck_source_security(self.callback, database=self.old, context=self.ctx, bounds=BOUNDS,
                packet_path=self.packet, packet_sha256=receipt['packet_sha256'])
        self.sql(self.new, 'ALTER TABLE device_certificates ADD COLUMN unexpected_auth text;')
        with self.assertRaisesRegex(transfer.TransferRefused, 'COLUMN_CONTRACT'):
            self.restore(receipt)


if __name__ == '__main__':
    unittest.main()

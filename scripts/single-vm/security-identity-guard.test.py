"""Guard structural/OS-file tests; simulated records are not lifecycle authority."""
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).parent))
spec=importlib.util.spec_from_file_location('owned_security_guard',Path(__file__).with_name('security-identity-guard.py'))
guard=importlib.util.module_from_spec(spec);spec.loader.exec_module(guard)
transfer=guard.transfer


def sample():
    marker={'schema_version':1,'kind':'DARSHAN_SECURITY_PRESERVATION_REQUIRED','site':guard.SITE,
        'environment':'staging','release':'new-release','from_release':'old-release',
        'transaction_id':'owned-new-tx','parent_transaction_id':'owned-parent-tx','contract_sha256':'c'*64}
    context={'site':guard.SITE,'environment':'staging','from_release':'old-release','to_release':'new-release',
        'transaction_id':'owned-new-tx','parent_transaction_id':'owned-parent-tx','old_database_oid':123,
        'source_schema_sha256':'a'*64,'new_role_manifest_sha256':'b'*64,
        'ordinary_witness':{'deployment_id':guard.SITE,'generation':'7','epoch':'00000000-0000-0000-0000-000000000007'}}
    identity={'transaction_id':'owned-new-tx','site':guard.SITE,'from_release':'old-release',
              'to_release':'new-release','contract_sha256':'c'*64}
    export={'schema_version':1,'kind':'SECURITY_EXPORT_BOUND_TO_REPLACEMENT','identity':identity,
        'context_sha256':transfer.digest(context),'packet_sha256':'d'*64,'rows_sha256':'e'*64,
        'row_counts':dict.fromkeys(transfer.TABLE_COLUMNS,0)}
    current={'schema_version':1,'identity':identity,'phase':'BOOTSTRAP_FRESH_ROLES_STARTED',
        'last_effect':'BOOTSTRAP_FRESH_ROLES','database_mutation_started':True,'metadata_committed':False,
        'database_split':{'old_oid':123,'new_oid':456},'effect_receipts':{'CAPTURE_PAIRING_SECURITY':export},
        'preservation':{'old_database_oid':123,'preservation_sha256':'f'*64}}
    split={'old_oid':123,'new_oid':456,'new_database':'darshan','retired_database':'owned_retired'}
    preservation={'site':guard.SITE,'transaction_id':'owned-new-tx','release':'new-release',
        'from_release':'old-release','old_database_oid':123,'preservation_sha256':'f'*64,
        'database_fingerprint':{'schema_sha256':'a'*64},'live_authority':{'owned':'negative-fixture'}}
    bootstrap={'transaction_id':'owned-new-tx','site':guard.SITE,'release':'new-release','old_oid':123,
        'new_oid':456,'live_authority':{'owned':'negative-fixture'},'manifest_sha256':'1'*64}
    contract={'site':guard.SITE,'environment':'staging','address':guard.ADDRESS,'transaction_id':'owned-new-tx',
        'from_release':'old-release','supersedes_transaction_id':'owned-parent-tx',
        'security_preservation':'retain-existing-security-v1','authorization':{'preserve_pairing_security_records':True},
        'application_database':'darshan','retired_database':'owned_retired',
        'expected_database_owner':'postgres',
        'security_transfer_bounds':{'max_rows_per_table':32,'max_payload_bytes':4*1024*1024,
                                   'statement_timeout_ms':10000,'lock_timeout_ms':2000}}
    return [marker,context,export,current,split,preservation,bootstrap,contract,'b'*64]


class StructuralGuard(unittest.TestCase):
    def test_exact_simulated_postmigration_authority_passes_structural_check_only(self):
        args=sample();self.assertEqual(guard.validate_records(*args),args[3]['identity'])

    def test_marker_unknown_or_production_or_same_release_refused(self):
        for change in ({'extra':True},{'environment':'production'},{'release':'old-release'},
                       {'transaction_id':'../owned'},{'schema_version':True},{'site':'other-site'}):
            args=sample();args[0].update(change)
            with self.subTest(change=change),self.assertRaises(transfer.TransferRefused):guard.validate_records(*args)

    def test_marker_release_and_transaction_limits_match_controller(self):
        marker=sample()[0];marker['release']='r'*128
        self.assertEqual(guard.validate_marker(marker),marker)
        marker['release']='r'*129
        with self.assertRaises(transfer.TransferRefused):guard.validate_marker(marker)
        marker=sample()[0];marker['transaction_id']='t'*102
        with self.assertRaises(transfer.TransferRefused):guard.validate_marker(marker)

    def test_wrong_context_role_source_packet_or_durable_receipt_refused(self):
        mutations=[lambda a:a[1].update(parent_transaction_id='other-parent'),
            lambda a:a[1].update(old_database_oid=999),lambda a:a[1].update(source_schema_sha256='9'*64),
            lambda a:a.__setitem__(8,'9'*64),lambda a:a[2].update(packet_sha256='bad'),
            lambda a:a[3]['effect_receipts'].clear(),lambda a:a[2]['row_counts'].update(unapproved_table=1)]
        for mutate in mutations:
            args=deepcopy(sample());mutate(args)
            with self.subTest(mutation=mutate),self.assertRaises(transfer.TransferRefused):guard.validate_records(*args)

    def test_wrong_phase_recovery_or_split_refused(self):
        for change in ({'phase':'HEALTHY'},{'last_effect':'OTHER'},{'database_mutation_started':False},
                       {'recovery_started':True},{'metadata_committed':True}):
            args=sample();args[3].update(change)
            with self.subTest(change=change),self.assertRaises(transfer.TransferRefused):guard.validate_records(*args)
        args=sample();args[4]['new_oid']=123
        with self.assertRaises(transfer.TransferRefused):guard.validate_records(*args)

    def test_unsigned_security_intent_wrong_bootstrap_or_unbounded_input_refused(self):
        for mutate in (lambda a:a[7]['authorization'].update(preserve_pairing_security_records=False),
                       lambda a:a[7].update(application_database='other'),
                       lambda a:a[7].update(security_transfer_bounds=None),
                       lambda a:a[6].update(manifest_sha256='../arbitrary'),
                       lambda a:a[6].update(new_oid=999)):
            args=sample();mutate(args)
            with self.assertRaises(transfer.TransferRefused):guard.validate_records(*args)

    def test_journal_checksum_schema_and_duplicate_fields_refused(self):
        value=sample()[3];signed=dict(value,sha256=transfer.digest(value))
        self.assertEqual(guard.journal(json.dumps(signed).encode()),value)
        signed['phase']='OTHER'
        with self.assertRaises(transfer.TransferRefused):guard.journal(json.dumps(signed).encode())
        with self.assertRaises(transfer.TransferRefused):guard.journal(b'{"schema_version":1,"schema_version":1}')


class KernelLockContract(unittest.TestCase):
    def info(self,**updates):
        values={'st_mode':stat.S_IFREG|0o600,'st_uid':0,'st_nlink':1,'st_dev':os.makedev(8,1),'st_ino':55}
        values.update(updates);return SimpleNamespace(**values)

    def test_exact_native_inventory_shape_matches_simulated_ancestor_inode(self):
        guard.lock_matches(self.info(),self.info(),123,[456,123],{123:0},'1: FLOCK ADVISORY WRITE 123 08:01:55 0 EOF\n')

    def test_stale_wrong_owner_inode_nonancestor_unlocked_readlock_refused(self):
        for info,fd,pid,ancestors,owners,text in (
            (self.info(),self.info(st_ino=56),123,[123],{123:0},'1: FLOCK ADVISORY WRITE 123 08:01:55 0 EOF'),
            (self.info(),self.info(),123,[124],{123:0},'1: FLOCK ADVISORY WRITE 123 08:01:55 0 EOF'),
            (self.info(st_uid=1000),self.info(),123,[123],{123:0},'1: FLOCK ADVISORY WRITE 123 08:01:55 0 EOF'),
            (self.info(),self.info(),123,[123],{123:1000},'1: FLOCK ADVISORY WRITE 123 08:01:55 0 EOF'),
            (self.info(),self.info(),123,[123],{123:0},''),
            (self.info(),self.info(),123,[123],{123:0},'1: FLOCK ADVISORY READ 123 08:01:55 0 EOF'),
            (self.info(),self.info(),123,[123],{123:0},'1: FLOCK ADVISORY WRITE 999 08:01:55 0 EOF')):
            with self.assertRaises(transfer.TransferRefused):guard.lock_matches(info,fd,pid,ancestors,owners,text)

    def test_missing_descriptor_environment_refuses_before_opening_native_paths(self):
        with patch.dict(os.environ,{},clear=True),self.assertRaisesRegex(transfer.TransferRefused,'INHERITED'):
            guard.require_controller_lock(guard.SITE)


class FileSafety(unittest.TestCase):
    def test_owned_private_file_read_and_unsafe_mode_link_hardlink_refusal(self):
        with tempfile.TemporaryDirectory(prefix='owned-security-guard-',dir=Path.home()) as folder:
            path=Path(folder)/'record';path.write_bytes(b'OWNED_FIXTURE_ONLY');path.chmod(0o600)
            self.assertEqual(guard.protected_read(path,owner=os.geteuid()),b'OWNED_FIXTURE_ONLY')
            path.chmod(0o640)
            with self.assertRaises(transfer.TransferRefused):guard.protected_read(path,owner=os.geteuid())
            path.chmod(0o600);link=Path(folder)/'alias';os.link(path,link)
            with self.assertRaises(transfer.TransferRefused):guard.protected_read(path,owner=os.geteuid())
            link.unlink();link.symlink_to(path)
            with self.assertRaises(OSError):guard.protected_read(link,owner=os.geteuid())

    def test_canonical_manifest_dot_prefix_and_all_guard_files_are_bound(self):
        names={guard.MARKER,'security-identity-guard.py','security_identity_transfer.py','security_identity_transfer.sql'}
        files={name:('OWNED_'+name).encode() for name in names}
        manifest=''.join(guard.sha(raw)+'  ./'+name+'\n' for name,raw in sorted(files.items())).encode()
        def read(path,**kwargs):
            path=Path(path)
            if path.name=='ROLE_MANIFEST.sha256':return manifest
            if path.name in files:return files[path.name]
            return b'OWNED_SIGNATURE_OR_EXTERNAL_TRUST'
        with patch.object(guard,'protected_read',side_effect=read),patch.object(guard,'command',return_value=b''):
            self.assertEqual(guard.authenticate_role(Path('/owned-role')),guard.sha(manifest))
        files['security_identity_transfer.py']=b'DRIFT'
        with patch.object(guard,'protected_read',side_effect=read),patch.object(guard,'command',return_value=b''),self.assertRaises(transfer.TransferRefused):
            guard.authenticate_role(Path('/owned-role'))


class StorageBinding(unittest.TestCase):
    def test_native_split_requires_actual_closed_old_oid_and_distinct_open_new_oid(self):
        args=sample();split,contract=args[4],args[7];actual={
            'old':{'name':'owned_retired','oid':123,'owner':'postgres','allow':False},
            'new':{'name':'darshan','oid':456,'owner':'postgres','allow':True}}
        calls=[]
        def psql(sql,*,database):calls.append((sql,database));return json.dumps(actual)
        guard.verify_native_split(psql,split,contract,contract['security_transfer_bounds'])
        self.assertEqual(calls[0][1],'postgres');self.assertIn('READ ONLY',calls[0][0])
        self.assertNotIn('ALTER DATABASE',calls[0][0])
        for branch,key,value in [('old','allow',True),('old','oid',999),('old','owner','other'),('new','allow',False),('new','oid',123)]:
            saved=deepcopy(actual);actual[branch][key]=value
            with self.assertRaises(transfer.TransferRefused):guard.verify_native_split(psql,split,contract,contract['security_transfer_bounds'])
            actual=saved

    def sample(self):
        name='darshan-'+guard.SITE+'-postgres-data'
        mount={'Type':'volume','Name':name,'Source':'/var/lib/docker/volumes/'+name+'/_data',
               'Destination':'/var/lib/postgresql/data','RW':True}
        volume={'Name':name,'Driver':'local','Mountpoint':mount['Source'],'CreatedAt':'2026-01-01T00:00:00Z',
                'Scope':'local','Labels':{'owned':'fixture'},'Options':None}
        old={'id':'a'*64,'name':'darshan-'+guard.SITE+'-data-postgres-1','image_id':'sha256:'+'b'*64,
             'role':'data','service':'postgres','mounts':[mount,{'Type':'bind','Source':'/old/tls','Destination':'/input/tls'}]}
        preservation={'postgres_container_id':'a'*64,'containers':[old],'volume_objects':[deepcopy(volume)]}
        current={'Id':'c'*64,'Name':'/'+old['name'],'Image':old['image_id'],'State':{'Running':True},
            'Config':{'Labels':{'com.docker.compose.project':'darshan-'+guard.SITE+'-data','com.docker.compose.service':'postgres'}},
            'Mounts':[deepcopy(mount),{'Type':'bind','Source':'/new/tls','Destination':'/input/tls'}]}
        return preservation,{'expected_volume_sources':{name:mount['Source']}},current,volume

    def call(self,preservation,contract,current,volume,*,running=False):
        def native(args,**kwargs):
            if args[:2]==['docker','inspect']:return json.dumps([current]).encode()
            if args[:3]==['docker','volume','inspect']:return json.dumps([volume]).encode()
            if args[:2]==['docker','ps']:return b'unknown-running-service' if running else b''
            raise AssertionError('Unexpected native command')
        with patch.object(guard,'command',side_effect=native):return guard.current_storage(preservation,contract)

    def test_same_qualified_engine_volume_new_container_and_cert_binding_path_are_supported(self):
        args=self.sample();self.assertEqual(self.call(*args),'c'*64)

    def test_foreign_image_mount_volume_or_running_application_refused(self):
        for mutate in (lambda a:a[2].update(Image='sha256:'+'d'*64),
                       lambda a:a[2]['Mounts'][0].update(Source='/other'),
                       lambda a:a[3].update(CreatedAt='2026-02-01T00:00:00Z'),
                       lambda a:a[2]['Config']['Labels'].update({'com.docker.compose.project':'unrelated'})):
            args=self.sample();mutate(args)
            with self.assertRaises(transfer.TransferRefused):self.call(*args)
        with self.assertRaisesRegex(transfer.TransferRefused,'SERVICE_ALREADY_RUNNING'):
            self.call(*self.sample(),running=True)


class OwnedMonitoringPause(unittest.TestCase):
    """Simulated Docker effects + real private durable files; no service runs."""
    def setUp(self):
        self.private=tempfile.TemporaryDirectory(prefix='owned-monitor-guard-',dir=Path.home())
        self.addCleanup(self.private.cleanup);self.state=Path(self.private.name)
        args=sample();self.marker,self.context,self.identity=args[0],args[1],args[3]['identity']
        self.bounds=args[7]['security_transfer_bounds'];self.events=[]
        name=f'darshan-{guard.SITE}-data-postgres-exporter-1'
        self.preservation={'containers':[{'id':'a'*64,'name':name,'image_id':'sha256:'+'b'*64,
                                         'role':'data','service':'postgres-exporter'}]}
        self.current={'Id':'c'*64,'Name':'/'+name,'Image':'sha256:'+'b'*64,
            'Config':{'Labels':{'com.docker.compose.project':f'darshan-{guard.SITE}-data',
                'com.docker.compose.service':'postgres-exporter',
                'com.docker.compose.project.working_dir':'/opt/darshan/new-release/data'}},
            'HostConfig':{'RestartPolicy':{'Name':'no','MaximumRetryCount':0}},
            'State':{'Running':True,'Status':'running','Pid':123,'StartedAt':'2026-01-01T00:00:01Z',
                     'FinishedAt':'0001-01-01T00:00:00Z','ExitCode':0}}
        self.fail_stop=False
        original=guard.protected_read
        self.patchers=[patch.object(guard,'command',side_effect=self.native),
            patch.object(guard,'require_controller_lock',side_effect=lambda site:self.events.append(('LOCK',site))),
            patch.object(guard,'protected_read',side_effect=lambda path,**kw:original(path,owner=os.geteuid(),**kw))]
        for patcher in self.patchers:patcher.start();self.addCleanup(patcher.stop)

    def native(self,args,**kwargs):
        if args[:2]==['docker','inspect']:return json.dumps([self.current]).encode()
        if args[:2]==['docker','stop']:
            self.events.append(('STOP',args[-1]));self.current['State'].update(Running=False,Status='exited',Pid=0,FinishedAt='2026-01-01T00:00:02Z')
            if self.fail_stop:raise transfer.TransferRefused('OWNED_UNCERTAIN_STOP_FAULT')
            return b'c'*64
        if args[:2]==['docker','start']:
            self.events.append(('START',args[-1]));self.current['State'].update(Running=True,Status='running',Pid=456,StartedAt='2026-01-01T00:00:03Z')
            return b'c'*64
        raise AssertionError('Unexpected Docker command')

    def pause(self):return guard.pause_monitor(self.state,self.marker,self.context,self.identity,self.preservation,self.bounds)

    def security_receipt(self):return transfer.write_packet(self.state/'security-restore-receipt.json',{'OWNED_ACTUAL_RESTORE_PLACEHOLDER':True},self.bounds)

    def test_only_same_exporter_is_stopped_then_restored_after_native_proof(self):
        pause=self.pause();receipt_sha=self.security_receipt()
        result=guard.restore_monitor(self.state,self.marker,self.identity,self.preservation,self.bounds,pause,receipt_sha)
        self.assertEqual([v for v in self.events if v[0]!='LOCK'],[('STOP','c'*64),('START','c'*64)])
        self.assertTrue(all((self.state/name).is_file() for name in guard.MONITOR_FILES))
        self.assertEqual(result,guard.sha((self.state/guard.MONITOR_FILES[3]).read_bytes()))
        with self.assertRaisesRegex(transfer.TransferRefused,'ATTEMPT_ALREADY_RECORDED'):self.pause()
        self.assertEqual(len([v for v in self.events if v[0] in ('STOP','START')]),2)

    def test_uncertain_stop_retains_intent_and_never_replays_or_starts(self):
        self.fail_stop=True
        with self.assertRaisesRegex(transfer.TransferRefused,'UNCERTAIN_STOP'):self.pause()
        self.assertTrue((self.state/guard.MONITOR_FILES[0]).exists())
        self.assertFalse((self.state/guard.MONITOR_FILES[1]).exists())
        with self.assertRaisesRegex(transfer.TransferRefused,'ATTEMPT_ALREADY_RECORDED'):self.pause()
        self.assertEqual([v for v in self.events if v[0]!='LOCK'],[('STOP','c'*64)])

    def test_foreign_image_old_workdir_or_restart_policy_refuses_before_stop(self):
        for mutate in (lambda:self.current.update(Image='sha256:'+'d'*64),
                       lambda:self.current['Config']['Labels'].update({'com.docker.compose.project.working_dir':'/opt/darshan/old-release/data'}),
                       lambda:self.current['HostConfig'].update(RestartPolicy={'Name':'always','MaximumRetryCount':0})):
            saved=deepcopy(self.current);mutate()
            with self.assertRaises(transfer.TransferRefused):self.pause()
            self.current=saved
        self.assertFalse((self.state/guard.MONITOR_FILES[0]).exists())
        self.assertFalse(any(v[0] in ('STOP','START') for v in self.events))

    def test_changed_stopped_identity_or_security_proof_never_starts(self):
        pause=self.pause();receipt_sha=self.security_receipt();self.current['Image']='sha256:'+'d'*64
        with self.assertRaises(transfer.TransferRefused):
            guard.restore_monitor(self.state,self.marker,self.identity,self.preservation,self.bounds,pause,receipt_sha)
        self.assertFalse(any(v[0]=='START' for v in self.events))
        self.current['Image']='sha256:'+'b'*64
        (self.state/'security-restore-receipt.json').write_bytes(b'DRIFT')
        with self.assertRaises(transfer.TransferRefused):
            guard.restore_monitor(self.state,self.marker,self.identity,self.preservation,self.bounds,pause,receipt_sha)
        self.assertFalse(any(v[0]=='START' for v in self.events))


if __name__=='__main__':unittest.main()

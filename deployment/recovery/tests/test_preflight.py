"""Mode dispatch/gate tests; ephemeral protocol fixtures, no actual restore claim."""
from copy import deepcopy
import contextlib
import datetime
import io
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

from deployment.recovery.tests import test_sidecar_evidence as fixture
from deployment.recovery.preflight import verify_recovery_preflight, main
from deployment.recovery.crypto import EvidenceRefused


class RecoveryPreflight(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture.SidecarEvidence.setUpClass()

    @classmethod
    def tearDownClass(cls):
        fixture.SidecarEvidence.tearDownClass()

    def setUp(self):
        self.fixture=fixture.SidecarEvidence('runTest');self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        f=self.fixture;root=Path(f.temp.name)
        self.policy=root/'policy.json';self.evidence=root/'evidence.json'
        f.write(self.policy,fixture.encoded(f.signed_policy))
        f.write(self.evidence,fixture.encoded(f.sign(f.prepare()['unsigned_evidence'])))
        self.request={'schema_version':1,'backup_mode':'EXTERNAL_SIDECAR','context':deepcopy(f.context),
            'phase':'before-interruption','evidence_path':str(self.evidence),'recovery_key':str(f.pairs[1][1]),
            'external_sidecar':{'policy_path':str(self.policy),'artifact_root':str(f.artifact),'backup_root':str(f.backup),
                'release_key':str(f.pairs[0][1]),'release_pin':f.pairs[0][2],'policy_sha256':f.policy_hash}}

    def check(self,request=None,now=fixture.NOW):
        return verify_recovery_preflight(request or self.request,now=now)

    def test_raw_signed_sidecar_admission_and_final_revalidation_have_no_actuation_authority(self):
        first=self.check();self.assertEqual(first['status'],'PASS',first)
        final={**self.request,'phase':'before-mutation','prior_checkpoint':first['checkpoint']}
        self.assertEqual(self.check(final)['status'],'PASS')
        self.assertFalse(self.check(final)['runtime_actions_enabled'])
        self.assertEqual(self.check({**final,'prior_checkpoint':{}})['reason'],'FINAL_RECOVERY_POINT_CHANGED_OR_CHECKPOINT_MISSING')
        self.assertEqual(self.check(final,fixture.NOW+datetime.timedelta(days=2))['status'],'BLOCKED')

    def test_summary_raw_tamper_wrong_context_mode_and_unknown_input_fail_closed(self):
        for change in [{'backup_mode':'APPLICATION_OFFHOST'},{'schema_version':2},{'pass':True},
                       {'context':{**self.request['context'],'environment':'production'}}]:
            with self.subTest(change=change):self.assertEqual(self.check({**self.request,**change})['status'],'BLOCKED')
        self.fixture.write(self.fixture.backup/'postgres.dump',b'not original dump')
        self.assertEqual(self.check()['reason'],'SIDECAR_BACKUP_PAYLOAD_TAMPERED')

    def test_even_reapproved_changed_point_is_refused_by_final_checkpoint(self):
        first=self.check();self.assertEqual(first['status'],'PASS')
        f=self.fixture
        f.receipt['run_id']='fixture-run-02'
        for row in f.observations['target_runtime']:row['owned_run_id']='fixture-run-02'
        f.seal();f.write(self.evidence,fixture.encoded(f.sign(f.prepare()['unsigned_evidence'])))
        self.assertEqual(self.check()['status'],'PASS')
        final={**self.request,'phase':'before-mutation','prior_checkpoint':first['checkpoint']}
        self.assertEqual(self.check(final)['reason'],'FINAL_RECOVERY_POINT_CHANGED_OR_CHECKPOINT_MISSING')

    def test_application_mode_uses_released_verifier_and_original_policy_arguments(self):
        f=self.fixture
        f.write(self.evidence,fixture.encoded({'evidence_version':2,'restored_from_run_id':'offhost-run','manifest_sha256':'a'*64}))
        config={'backend_root':str(Path(f.temp.name)),'env_file':'.env.production','destination':'s3://offhost/site-a',
            'endpoint':'https://offhost.invalid','interval_hours':24,'retention_days':30}
        root=Path(f.temp.name);f.write(root/'.env.production',b'fixture');f.write(root/'docker-compose.yml',b'fixture')
        request={k:v for k,v in self.request.items() if k!='external_sidecar'}
        request.update(backup_mode='APPLICATION_OFFHOST',application_offhost=config)
        completed=subprocess.CompletedProcess([],0,stdout=b'{"status":"valid","runId":"offhost-run","targetId":"isolated"}\n',stderr=b'')
        with patch('deployment.recovery.preflight.subprocess.run',return_value=completed) as run:
            first=verify_recovery_preflight(request,now=fixture.NOW)
            self.assertEqual(first['status'],'PASS',first)
            args=run.call_args.args[0]
            self.assertIn('production:verify-restore-evidence',args)
            self.assertEqual(args[args.index('--destination')+1],config['destination'])
            self.assertEqual(args[args.index('--site')+1],'site-a')
            final={**request,'phase':'before-mutation','prior_checkpoint':first['checkpoint']}
            self.assertEqual(verify_recovery_preflight(final,now=fixture.NOW)['status'],'PASS')
        with patch('deployment.recovery.preflight.subprocess.run',return_value=subprocess.CompletedProcess([],1,b'',b'')):
            self.assertEqual(verify_recovery_preflight(request)['reason'],'APPLICATION_OFFHOST_RESTORE_EVIDENCE_REJECTED')

    def test_cli_enforces_independent_current_context_pins_before_verifying_policy(self):
        path=Path(self.fixture.temp.name)/'request.json';path.write_text(json.dumps(self.request))
        output=io.StringIO()
        with contextlib.redirect_stdout(output), patch('deployment.recovery.preflight.verify_recovery_preflight',wraps=self.check) as verify:
            code=main(['--request',str(path),'--expect-environment','production'])
        self.assertEqual(code,2);self.assertEqual(json.loads(output.getvalue())['reason'],'CURRENT_SITE_OPERATION_CONTEXT_MISMATCH')
        verify.assert_not_called()


if __name__=='__main__':unittest.main()

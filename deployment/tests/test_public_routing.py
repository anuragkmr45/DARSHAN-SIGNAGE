"""SIMULATED adapter calls, real public routing; no qualification receipts."""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from deployment import main
from deployment.contract.tests.fixtures import descriptor


class PublicRouting(unittest.TestCase):
    def run_frontend(self, action, blockers, continuation=False):
        with tempfile.TemporaryDirectory() as directory:
            package=Path(directory);(package/'site').mkdir()
            if continuation:(package/'site/continuation.json').write_text('{}')
            model=descriptor()
            argv=['deploy.sh','--package',directory,'--expected-manifest-sha256','a'*64,
                  '--trust-anchor',str(package.parent/'independent-public.pem'),
                  '--trust-anchor-sha256','b'*64,'--operation',action,
                  '--authorization-ref',model['policy']['authorization_refs'][action],
                  '--transaction-id','fixture-routing']
            result={'status':'BLOCKED' if blockers else 'PASS','blockers':blockers,
                    'runtime_actions_enabled':False}
            adapter=lambda **context:{'status':'PASS','scope':'SIMULATED_ADAPTER_CALL_ONLY',
                                      'received_operation':context['intent']['action']}
            output=io.StringIO()
            with patch.object(main.sys,'argv',argv),\
                 patch.object(main,'verify_inputs',return_value=(model,{'status':'PASS'})),\
                 patch.object(main,'collect_inventory',return_value={'classification':'INTERRUPTED'}),\
                 patch.object(main,'plan_operation',return_value=result),\
                 patch.object(main,'get_runtime_adapter',return_value=adapter) as dispatch,\
                 contextlib.redirect_stdout(output):
                code=main.main()
            return code,json.loads(output.getvalue()),dispatch.call_count

    def test_generic_admission_failure_never_dispatches_effects(self):
        code,result,calls=self.run_frontend('fresh',['UNRELATED_OWNERSHIP_DRIFT'])
        self.assertEqual((code,calls),(2,0));self.assertEqual(result['status'],'BLOCKED')
        self.assertIn('UNRELATED_OWNERSHIP_DRIFT',result['blockers'])

    def test_r2_strict_bridge_only_supersedes_its_two_known_missing_v1_fields(self):
        legacy=['ORIGINAL_TRANSACTION_ENVIRONMENT_NOT_VERIFIED',
                'ORIGINAL_SIGNED_TRANSACTION_PACKAGE_NOT_VERIFIED']
        code,result,calls=self.run_frontend('resume',legacy,continuation=True)
        self.assertEqual((code,calls),(0,1));self.assertEqual(result['scope'],'SIMULATED_ADAPTER_CALL_ONLY')
        for blocker in ('FRESH_LIVE_DISCOVERY_REQUIRED','UNSAFE_INSTALLED_FILE','EXACT_VERIFIED_ORIGINAL_TRANSACTION_REQUIRED'):
            with self.subTest(blocker=blocker):
                code,result,calls=self.run_frontend('resume',legacy+[blocker],continuation=True)
                self.assertEqual((code,calls),(2,0));self.assertIn(blocker,result['blockers'])

    def test_admitted_generic_operation_reaches_only_its_explicit_adapter(self):
        code,result,calls=self.run_frontend('fresh',[])
        self.assertEqual((code,calls),(0,1));self.assertEqual(result['received_operation'],'fresh')


if __name__=='__main__':unittest.main()

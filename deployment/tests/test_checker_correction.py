"""Owned journals/locks/metadata; all host/database effects explicitly SIMULATED."""
from pathlib import Path
import copy,hashlib,importlib.util,json,types,unittest
from deployment import checker_correction as c

HERE=Path(__file__).resolve().parents[2]
import sys
sys.path.insert(0,str(HERE/'scripts/single-vm'))
spec=importlib.util.spec_from_file_location('correction_supersession_fixture',HERE/'scripts/single-vm/release-supersession.test.py')
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)

class CheckerCorrection(unittest.TestCase):
    def fixture(self):
        owner=f.Supersession('runTest');owner.setUp();self.addCleanup(owner.tearDown)
        # Keep inherited owned-filesystem cleanup from unittest TestCase.
        self.addCleanup(owner.doCleanups)
        base=owner.child_host
        class ActualTxHost(type(base)):
            def capture_preservation(self):
                r=super().capture_preservation();r['transaction_id']=c.TX;return r
        h=object.__new__(ActualTxHost);h.__dict__.update(base.__dict__)
        owner.child_host=owner.child.host=h
        owner.child.identity=dict(owner.child.identity,transaction_id=c.TX)
        owner.child.publisher=f.owned.metadata.StatePublisher(owner.root,c.TX)
        owner.child_host.fail='preserve'
        with self.assertRaises(RuntimeError):owner.fork()
        self.assertEqual(owner.child._load()['phase'],'SUPERSESSION_PREPARING')
        owner.child_host.fail=None
        return owner

    def test_cached_module_shadowing_is_refused(self):
        with self.assertRaisesRegex(c.CorrectionRefused,'ISOLATED_SIGNED_CORRECTION_ENTRYPOINT_REQUIRED'):
            c.load_original('/not-opened')

    def test_state_refuses_every_effect_uncertainty(self):
        base=dict(phase='SUPERSESSION_PREPARING',database_mutation_started=False,metadata_committed=False,last_effect=None,database_split=None)
        c.require_preparing(base)
        for key,value in [('phase','PREPARED'),('database_mutation_started',True),('metadata_committed',True),('last_effect','UNKNOWN'),('effect_receipts',{'load':{}}),('database_split',{'old_oid':1})]:
            bad=copy.deepcopy(base);bad[key]=value
            with self.subTest(key=key),self.assertRaises(c.CorrectionRefused):c.require_preparing(bad)

    def test_locked_existing_state_reader_preserves_records(self):
        o=self.fixture()
        o.host.package=o.root/'simulated-original-package'
        preservation=o.transaction.path.parent/'preservation.json'
        preservation.write_text(json.dumps(o.baseline));preservation.chmod(0o600)
        config={'original_hashes':{'journal':c.sha(o.transaction.path.read_bytes()),'preservation':c.sha(preservation.read_bytes())}}
        checked=[]
        legacy=types.SimpleNamespace(EXTENSION_NAME=o.extension.name,protected_read=lambda p:Path(p).read_bytes(),
            load_extension=lambda binding,**kw:checked.append(binding))
        before={str(p):p.read_bytes() for p in (o.transaction.path,o.child.path,o.extension,preservation)}
        with o.transaction._locked(),o.host.global_lock(),o.child_host.borrow_global_lock(o.host),o.child._locked():
            self.assertEqual(c.inspect_state(o.transaction,o.child,config,legacy,'d'*64)['phase'],'SUPERSESSION_PREPARING')
        self.assertEqual(checked,[o.binding])
        self.assertEqual(before,{p:Path(p).read_bytes() for p in before})
        sidecar=o.child.path.parent/'database-split.json';sidecar.write_text('{}')
        with self.assertRaisesRegex(c.CorrectionRefused,'UNCERTAIN_CHILD_EFFECT_SIDECAR'):
            c.inspect_state(o.transaction,o.child,config,legacy,'d'*64)

    def test_exact_preparing_continuation_preserves_parent_and_limits_dependency(self):
        o=self.fixture()
        identity=dict(o.child.identity,transaction_id=c.TX)
        # Same fixture cohort, actual successor transaction name, no real host effects.
        o.child.identity=identity
        capture=o.child_host.capture_preservation
        class DependencyHost(type(o.child_host)):
            def capture_preservation(self):
                r=capture();r['transaction_id']=c.TX;return r
            def _sealed_module(self,name,filename):
                self.calls.append('sealed:'+filename)
                if filename=='deployment/image_archive.py':return 'old-checker'
                return 'unrelated-module'
        h=object.__new__(DependencyHost);h.__dict__.update(o.child_host.__dict__);o.child_host=h;o.child.host=h
        h.state=o.root/'owned-checker-state';h.state.mkdir(mode=0o700)
        h.package=o.root/'owned-checker-package';(h.package/'deployment').mkdir(parents=True)
        old=(HERE/'deployment/image_archive.py').read_bytes()
        (h.package/'deployment/image_archive.py').write_bytes(old)
        (h.package/'deployment/image_archive.py').chmod(0o600)
        h.expected_manifest_sha256='e'*64
        policy={'transaction_id':c.TX,'corrected_checker_sha256':c.sha(old),'original_checker_sha256':c.sha(old),'original_nested_manifest_sha256':'e'*64}
        # Real immutable writer; protected host reads are isolated fixture reads.
        import sys
        sys.path.insert(0,str(HERE/'scripts/single-vm'))
        import legacy_import
        legacy=types.SimpleNamespace(protected_read=lambda p:Path(p).read_bytes(),immutable_record=legacy_import.immutable_record)
        adapted=c.corrected_host(h,o.child,policy,'f'*64,old,legacy)
        self.assertEqual(adapted._sealed_module('other','some-other.py'),'unrelated-module')
        self.assertTrue(callable(adapted._sealed_module('checker','deployment/image_archive.py').inspect_image_archive))
        self.assertEqual((h.package/'deployment/image_archive.py').read_bytes(),old)
        # Existing bound parent policy/readmission unchanged; no rewritten extension.
        o.fork()
        self.assertEqual(o.child._load()['phase'],'PREPARED')
        o.child._require_effect_authority(o.child._load())
        receipt=json.loads(next(h.state.glob('image-checker-correction-*.json')).read_text())
        self.assertEqual(json.loads(__import__('base64').b64decode(receipt['preparation_journal_base64']))['phase'],'SUPERSESSION_PREPARING')
        self.assertEqual(receipt['identity']['transaction_id'],c.TX)
        o.originals_unchanged()
        # All runtime calls below are the inherited SIMULATED host adapter.
        result=o.child.apply()
        self.assertEqual(result['phase'],'COMMITTED')
        self.assertFalse(adapted.ended_restarted)
        self.assertEqual(o.journal.read_bytes(),o.original)
        self.assertEqual((h.package/'deployment/image_archive.py').read_bytes(),old)
        (h.package/'deployment/image_archive.py').write_bytes(old+b'\n')
        with self.assertRaisesRegex(c.CorrectionRefused,'ORIGINAL_CHECKER_DEPENDENCY_CHANGED'):
            adapted._sealed_module('checker','deployment/image_archive.py')

if __name__=='__main__':unittest.main()

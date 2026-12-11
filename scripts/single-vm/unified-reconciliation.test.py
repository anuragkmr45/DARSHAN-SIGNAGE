"""Real durable filesystem/process-death tests; service/database effects SIMULATED."""
import importlib.util,json,os
from pathlib import Path
import unittest
from unittest.mock import patch
HERE=Path(__file__).parent
spec=importlib.util.spec_from_file_location('existing_transactions', HERE/'replacement-transaction.test.py')
old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
class Recovery(old.Transactions):
 def test_r2_pre_fence_continuation_preserves_original_journal(self):
  self.transaction.prepare();self.host.fail='revalidate'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  parent=self.journal;original=parent.read_bytes();self.host.fail=None
  self.assertEqual(self.transaction.reconcile()['next_action'],'fork-pre-fence-continuation')
  self.host.verify_pre_fence_no_effects=lambda:self.host.revalidate_prepared()
  child=self.transaction.fork_pre_fence_continuation(self.root/'continuation.json')
  self.assertEqual(parent.read_bytes(),original)
  self.assertEqual(child.status()['phase'],'PRE_FENCE_CONTINUATION_ADMITTED')
  self.journal=child.path
  child.apply()
  self.assertEqual(parent.read_bytes(),original)
  self.assertEqual(child.status()['phase'],'COMMITTED')
  self.assertEqual(self.host.calls.count('database'),1)
 def test_pre_fence_continuation_requires_no_effects_not_only_false_db_flag(self):
  self.transaction.prepare();self.host.fail='stop'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  self.host.verify_pre_fence_no_effects=lambda:True
  with self.assertRaises(old.engine.ReplacementTransactionRefused):self.transaction.fork_pre_fence_continuation(self.root/'bad.json')
  self.assertFalse((self.root/'bad.json').exists())
 def test_orphan_child_after_marker_publish_interruption_finishes_without_replacing_child(self):
  self.transaction.prepare();self.host.fail='revalidate'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  self.host.fail=None;self.host.verify_pre_fence_no_effects=lambda:True
  parent=self.journal;parent_bytes=parent.read_bytes();destination=self.root/'orphan.json'
  original=old.engine.os.replace
  def interrupt(source,target):
   if str(target).endswith('.continuation.json'):raise OSError('lost before atomic authority publish')
   return original(source,target)
  with patch.object(old.engine.os,'replace',side_effect=interrupt):
   with self.assertRaises(OSError):self.transaction.fork_pre_fence_continuation(destination)
  child_bytes=destination.read_bytes();self.assertFalse(self.transaction._continuation_file().exists())
  child=self.transaction.fork_pre_fence_continuation(destination)
  self.assertEqual(destination.read_bytes(),child_bytes);self.assertEqual(parent.read_bytes(),parent_bytes)
  self.assertEqual(child.status()['phase'],'PRE_FENCE_CONTINUATION_ADMITTED')
 def test_continuation_rejects_modified_immutable_parent(self):
  self.transaction.prepare();self.host.fail='revalidate'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  self.host.fail=None;self.host.verify_pre_fence_no_effects=lambda:True
  child=self.transaction.fork_pre_fence_continuation(self.root/'child.json')
  self.journal.write_bytes(self.journal.read_bytes()+b' ')
  with self.assertRaises(old.engine.ReplacementTransactionRefused):child.apply()
  self.assertNotIn('database',self.host.calls)
 @unittest.skipUnless(hasattr(os,'fork'),'Requires POSIX child process')
 def test_hard_exit_after_stop_done_recovers_without_except_handler(self):
  self.transaction.prepare();save=self.transaction._save
  pid=os.fork()
  if pid==0:
   def die(record,phase):
    save(record,phase)
    if phase=='STOP_OLD_NONSTORAGE_DONE':os._exit(91)
   self.transaction._save=die
   try:self.transaction.apply()
   except BaseException:os._exit(99)
   os._exit(0)
  _,status=os.waitpid(pid,0);self.assertEqual(os.waitstatus_to_exitcode(status),91)
  self.assertEqual(self.transaction.status()['phase'],'STOP_OLD_NONSTORAGE_DONE')
  self.assertEqual(self.transaction.reconcile()['next_action'],'recover')
  self.transaction.rollback()
  self.assertEqual(self.transaction.status()['phase'],'ORIGINAL_RESTORED')
  self.assertNotIn('database',self.host.calls);self.assertNotIn('restore-database',self.host.calls)
  self.assertFalse(self.publisher.fence.exists())
 def test_terminal_restoration_with_leftover_fence_is_finalized(self):
  self.transaction.prepare();self.host.fail='bootstrap'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  self.host.fail=None
  with patch.object(self.publisher,'_clear_fence',side_effect=OSError('power-loss-window')):
   with self.assertRaises(OSError):self.transaction.rollback()
  self.assertEqual(self.publisher.status('fixture')['phase'],'REPLACEMENT_RESTORED')
  self.assertTrue(self.publisher.fence.exists())
  self.assertEqual(self.transaction.reconcile()['next_action'],'recover')
  self.transaction.rollback()
  self.assertFalse(self.publisher.fence.exists())
  self.assertEqual(self.host.calls.count('restore-database'),1)
 def test_resume_snapshot_capture_after_durable_intent(self):
  replace=self.publisher._replace
  def fail(path,*args,**kwargs):
   result=replace(path,*args,**kwargs)
   if path.name=='model.old':raise OSError('crash after first snapshot')
   return result
  with patch.object(self.publisher,'_replace',side_effect=fail):
   with self.assertRaises(OSError):self.transaction.prepare()
  self.assertEqual(self.transaction.status()['phase'],'SNAPSHOTTING_METADATA')
  original=(self.publisher.tx/'model.old').read_bytes()
  self.transaction.resume_preparation()
  self.assertEqual(self.transaction.status()['phase'],'PREPARED')
  self.assertEqual((self.publisher.tx/'model.old').read_bytes(),original)
  self.assertNotIn('database',self.host.calls)
 def test_uncertain_database_has_no_retry_route(self):
  self.transaction.prepare();self.host.fail='database'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  result=self.transaction.reconcile()
  self.assertEqual(result['status'],'BLOCKED')
  self.assertFalse(result['runtime_actions_enabled'])
 def test_completed_parent_is_readonly_after_child_commits(self):
  self.transaction.prepare();self.host.fail='revalidate'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  self.host.fail=None;self.host.verify_pre_fence_no_effects=lambda:True
  parent=self.journal;raw=parent.read_bytes();child=self.transaction.fork_pre_fence_continuation(self.root/'child.json')
  self.journal=child.path;child.apply();before=list(self.host.calls)
  with self.assertRaisesRegex(old.engine.ReplacementTransactionRefused,'SUPERSEDED_BY_CONTINUATION'):self.transaction.rollback()
  self.assertEqual(self.host.calls,before);self.assertEqual(parent.read_bytes(),raw)
 def test_terminal_reconciliation_never_suggests_replay(self):
  self.transaction.prepare();self.transaction.apply()
  self.assertEqual(self.transaction.reconcile()['next_action'],'verify')
  self.transaction.rollback();self.assertEqual(self.transaction.reconcile()['next_action'],'verify')
 def test_persisted_inverse_done_consumes_verified_receipt_not_sql_again(self):
  self.transaction.prepare();self.host.fail='bootstrap'
  with self.assertRaises(RuntimeError):self.transaction.apply()
  self.host.fail=None;save=self.transaction._save
  def fail(record,phase):
   save(record,phase)
   if phase=='RESTORE_ORIGINAL_DATABASE_DONE':raise KeyboardInterrupt('hard-kill fixture')
  with patch.object(self.transaction,'_save',side_effect=fail):
   with self.assertRaises(KeyboardInterrupt):self.transaction.rollback()
  # Simulate durable phase left by an uncatchable kill, not the summary written
  # by the in-process exception fixture.
  record=self.transaction._load();self.transaction._save(record,'RESTORE_ORIGINAL_DATABASE_DONE')
  self.transaction.rollback()
  self.assertEqual(self.host.calls.count('restore-database'),1)
  self.assertEqual(self.transaction.status()['phase'],'ORIGINAL_RESTORED')
if __name__=='__main__':unittest.main()

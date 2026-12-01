import contextlib
import errno
import importlib.util
import io
import os
import pathlib
import tempfile
import time
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

spec = importlib.util.spec_from_file_location('watchdog', pathlib.Path(__file__).parents[1] / 'host-watchdog.py')
watchdog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watchdog)
INSTANCE = 'f010e1ec-d9ce-4b75-9cf8-e95f73aaef50'
ID = 'a' * 64


def heartbeat(**changes):
    value = {'schema_version': 1, 'instance_id': INSTANCE, 'supervisor_pid': 1,
             'process_start_ticks': '123', 'sequence': 5, 'boottime_ms': 10_000,
             'boot_id': 'test-boot', 'phase': 'RUNNING'}
    value.update(changes)
    return value


class ImmediateInspection:
    """Deterministic completed worker for monitor clock/fence unit scenarios."""
    def __init__(self):
        self.pending = False
        self.result = None

    def start(self, context, container_id):
        self.pending = True
        try:
            self.result = (watchdog.inspect_container(context, container_id), None, 0)
        except watchdog.WatchdogError as error:
            self.result = (None, error, 0)

    def take(self):
        if self.result is None:
            raise watchdog.queue.Empty()
        result, self.result = self.result, None
        self.pending = False
        return result


class DiagnosticLoggingLifecycleTests(unittest.TestCase):
    def test_full_real_stdout_pipe_cannot_pause_healthy_pinned_monitor(self):
        read_fd, write_fd = os.pipe()
        os.set_blocking(write_fd, False)
        try:
            while True:
                os.write(write_fd, b'x' * 4096)
        except BlockingIOError:
            pass
        os.set_blocking(write_fd, True)
        stream = os.fdopen(write_fd, 'w', buffering=1)
        started = time.monotonic()
        reader = threading.Thread(target=lambda: (time.sleep(1.8), os.read(read_fd, 65536)))
        reader.start()
        pulses = []
        args = SimpleNamespace(docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file='/run/private/lease.json', witness_ready_file='/run/private/witness.json', pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        def fresh(*unused):
            return heartbeat(sequence=max(1, int((time.monotonic() - started) * 1000)), boottime_ms=watchdog.boottime_ms())
        try:
            with contextlib.redirect_stdout(stream), \
                    mock.patch.object(watchdog, 'pidfd_dead', side_effect=lambda unused: time.monotonic() - started > 2.4), \
                    mock.patch.object(watchdog, 'inspect_container', side_effect=watchdog.WatchdogError('DOCKER_OPERATION_UNAVAILABLE')), \
                    mock.patch.object(watchdog, 'read_heartbeat', side_effect=fresh), \
                    mock.patch.object(watchdog, 'HostReadinessLease', return_value=SimpleNamespace(pulse=lambda unused: pulses.append(time.monotonic()))), \
                    mock.patch.object(watchdog, 'enforce', return_value=3) as enforce:
                result = watchdog.monitor_pinned(args, fence, 'test-boot')
            self.assertEqual(result, 0, 'Diagnostic pipe backpressure must not stall the authority monitor')
            enforce.assert_not_called()
            self.assertGreaterEqual(len(pulses), 15)
            self.assertLess(max(b-a for a,b in zip(pulses,pulses[1:])), .5)
        finally:
            reader.join(3)
            watchdog.event_logger.drain(.2)
            stream.close()
            os.close(read_fd)


class BoundedDiagnosticQueueTests(unittest.TestCase):
    def test_stalled_writer_has_bounded_queue_and_reports_drops_when_output_recovers(self):
        import json
        entered, release = threading.Event(), threading.Event()
        output = io.StringIO()
        class BlockedStream:
            def write(self, value):
                entered.set()
                release.wait(2)
                return output.write(value)
            def flush(self):
                pass
        logger = watchdog.BoundedEventLogger(capacity=2)
        self.assertTrue(logger.start())
        target = BlockedStream()
        try:
            logger.submit({'event':'first'}, target)
            self.assertTrue(entered.wait(1))
            began = time.monotonic()
            for count in range(20):
                logger.submit({'event':'queued','count':count}, target)
            self.assertLess(time.monotonic()-began, .5)
            self.assertLessEqual(logger.records.qsize(), 2)
            self.assertGreater(logger.dropped_events, 0)
        finally:
            release.set()
            self.assertTrue(logger.drain(1))
        values = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertTrue(any(value['dropped_events_total'] > 0 for value in values))


class ImmediateEventLogger:
    """Deterministic sink for clock/fence tests; real blocking I/O has its own lifecycle class."""
    def start(self):
        return True

    def submit(self, record, stream):
        import json
        stream.write(json.dumps(record) + '\n')
        stream.flush()


class WatchdogTests(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.object(watchdog, 'event_logger', ImmediateEventLogger())
        patch.start()
        self.addCleanup(patch.stop)

    def check_value(self, value, previous=None):
        return watchdog.validate_heartbeat(value, INSTANCE, '123', 'test-boot', 10_000, previous)

    def test_events_include_correlated_utc_and_elapsed_clocks(self):
        import json
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            watchdog.event('safe_diagnostic', code='FIXED_CODE')
        value = json.loads(output.getvalue())
        self.assertEqual(value['event'], 'safe_diagnostic')
        self.assertEqual(value['code'], 'FIXED_CODE')
        self.assertRegex(value['at_utc'], r'^\d{4}-\d\d-\d\dT.*\+00:00$')
        for clock in ('monotonic_ms', 'boottime_ms'):
            self.assertIs(type(value[clock]), int)
            self.assertGreater(value[clock], 0)

    def test_unexpected_inspection_failure_returns_sanitized_result_and_releases_slot(self):
        worker = watchdog.DockerInspectionWorker()
        with mock.patch.object(watchdog, 'inspect_container', side_effect=RuntimeError('PRIVATE_RESPONSE_MARKER')):
            worker.start('default', ID)
            deadline = time.monotonic() + 1
            while worker.results.empty() and time.monotonic() < deadline:
                time.sleep(.001)
            info, error, elapsed = worker.take()
        self.assertIsNone(info)
        self.assertEqual(str(error), 'DOCKER_INSPECTION_WORKER_FAILED')
        self.assertNotIn('PRIVATE_RESPONSE_MARKER', str(error))
        self.assertFalse(worker.pending)
        self.assertGreaterEqual(elapsed, 0)

    def test_valid_heartbeat_and_unchanged_atomic_file(self):
        value = heartbeat()
        self.assertEqual(self.check_value(value), value)
        self.assertEqual(self.check_value(value, value), value)

    def test_optional_authority_boot_identity_is_validated_and_cannot_change_mid_process(self):
        boot = 'de8362cd-909e-4923-b0ec-077eb3f1ea53'
        value = heartbeat(authority_node_instance_id=boot)
        self.assertEqual(self.check_value(value, value), value)
        for change in ('invalid', True):
            with self.assertRaises(watchdog.WatchdogError):
                self.check_value(heartbeat(authority_node_instance_id=change))
        for following in (heartbeat(), heartbeat(authority_node_instance_id=INSTANCE)):
            with self.assertRaisesRegex(watchdog.WatchdogError, 'AUTHORITY_INSTANCE_CHANGED'):
                self.check_value(following, value)
        with self.assertRaisesRegex(watchdog.WatchdogError, 'AUTHORITY_INSTANCE_CHANGED'):
            self.check_value(value, heartbeat())

    def test_mount_prefix_and_escaped_components_select_the_actual_filesystem(self):
        mounts = ('1 0 8:2 / / rw - ext4 /dev/test rw\n'
                  '2 1 0:28 / /run rw - tmpfs tmpfs rw\n'
                  '3 2 8:3 / /run/disk rw - ext4 /dev/other rw\n'
                  '4 2 0:29 / /run/space\\040name rw - tmpfs tmpfs rw\n')
        self.assertEqual(watchdog.mount_filesystem_type('/run/private', mounts), 'tmpfs')
        self.assertEqual(watchdog.mount_filesystem_type('/run-other/private', mounts), 'ext4')
        self.assertEqual(watchdog.mount_filesystem_type('/run/disk/private', mounts), 'ext4')
        self.assertEqual(watchdog.mount_filesystem_type('/run/space name/private', mounts, '0:29'), 'tmpfs')
        with self.assertRaises(watchdog.WatchdogError):
            watchdog.mount_filesystem_type('/run/private', mounts, '99:99')

    def test_actual_tmpfs_accepts_and_disk_configuration_rejects_before_docker(self):
        for base in dict.fromkeys((tempfile.gettempdir(), '/dev/shm', '/run/user/%d' % os.getuid())):
            try:
                with tempfile.TemporaryDirectory(dir=base) as temporary:
                    watchdog.require_tmpfs(pathlib.Path(temporary))
                    break
            except (OSError, watchdog.WatchdogError):
                continue
        else:
            self.skipTest('No writable existing Linux tmpfs is available')
        root = pathlib.Path(__file__).parents[1]
        with tempfile.TemporaryDirectory(prefix='.heartbeat-disk-test-', dir=root) as temporary:
            parent = pathlib.Path(temporary)
            try:
                watchdog.require_tmpfs(parent)
            except watchdog.WatchdogError as error:
                self.assertEqual(str(error), 'HEARTBEAT_DIRECTORY_REQUIRES_TMPFS')
            else:
                self.skipTest('No separate disk-backed project filesystem is available')
            args = SimpleNamespace(heartbeat=str(parent / 'supervisor.json'))
            output = io.StringIO()
            with mock.patch.object(watchdog, 'validate_local_endpoint') as endpoint, \
                    mock.patch.object(watchdog, 'inspect_container') as inspect, \
                    contextlib.redirect_stdout(output):
                self.assertEqual(watchdog.monitor(args), 2)
                endpoint.assert_not_called()
                inspect.assert_not_called()
            self.assertIn('HEARTBEAT_DIRECTORY_REQUIRES_TMPFS', output.getvalue())

    def test_future_wrong_boot_wrong_instance_pid_and_start_are_denied(self):
        for changes in ({'boottime_ms': 10_051}, {'boot_id': 'different'}, {'instance_id': 'other'},
                        {'supervisor_pid': 42}, {'process_start_ticks': '999'}, {'sequence': True}):
            with self.subTest(changes=changes), self.assertRaises(watchdog.WatchdogError):
                self.check_value(heartbeat(**changes))

    def test_replayed_or_forged_sequence_cannot_extend_liveness(self):
        previous = heartbeat()
        for changes in ({'sequence': 4}, {'boottime_ms': 9999}, {'boottime_ms': 10_001}):
            with self.subTest(changes=changes), self.assertRaises(watchdog.WatchdogError):
                self.check_value(heartbeat(**changes), previous)

    def test_schema_rejects_unknown_fields_and_nonfinite_clock_values(self):
        for value in (heartbeat(secret='do not log'), heartbeat(boottime_ms=float('nan')), heartbeat(phase='READY')):
            with self.assertRaises(watchdog.WatchdogError):
                self.check_value(value)

    def test_file_symlink_hardlink_mode_and_wrong_owner_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            os.chmod(directory, 0o700)
            file = directory / 'supervisor.json'
            file.write_text('{}', encoding='utf8')
            os.chmod(file, 0o600)
            self.assertEqual(watchdog.read_heartbeat(str(file), os.getuid()), {})
            with self.assertRaises(watchdog.WatchdogError):
                watchdog.read_heartbeat(str(file), os.getuid() + 1)
            os.chmod(file, 0o644)
            with self.assertRaises(watchdog.WatchdogError):
                watchdog.read_heartbeat(str(file), os.getuid())
            os.chmod(file, 0o600)
            link = directory / 'linked.json'
            os.link(file, link)
            with self.assertRaises(watchdog.WatchdogError):
                watchdog.read_heartbeat(str(file), os.getuid())
            link.unlink()
            file.unlink()
            file.symlink_to('/dev/null')
            with self.assertRaises((OSError, watchdog.WatchdogError)):
                watchdog.read_heartbeat(str(file), os.getuid())

    def test_atomic_replacement_after_open_can_unlink_the_safe_opened_inode(self):
        import json
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            os.chmod(directory, 0o700)
            file = directory / 'supervisor.json'
            replacement = directory / 'next.json'
            original = heartbeat(sequence=1)
            file.write_text(json.dumps(original), encoding='utf8')
            replacement.write_text(json.dumps(heartbeat(sequence=2)), encoding='utf8')
            os.chmod(file, 0o600)
            os.chmod(replacement, 0o600)
            real_fstat = os.fstat
            observed_links = []

            def replace_before_fstat(fd):
                os.replace(replacement, file)  # Real atomic rename after the reader opened the old inode.
                metadata = real_fstat(fd)
                observed_links.append(metadata.st_nlink)
                return metadata

            with mock.patch.object(watchdog.os, 'fstat', side_effect=replace_before_fstat):
                self.assertEqual(watchdog.read_heartbeat(str(file), os.getuid()), original)
            self.assertEqual(observed_links, [0])
            self.assertEqual(os.lstat(file).st_nlink, 1)

    def test_target_labels_instance_and_mount_fence_are_mandatory(self):
        info = {'Id': ID, 'Config': {'Labels': {watchdog.LABEL_MANAGED: '1', watchdog.LABEL_ROLE: 'media-node', watchdog.LABEL_INSTANCE: INSTANCE},
                'Env': ['DARSHAN_MEDIA_NODE_INSTANCE_ID=' + INSTANCE, 'DARSHAN_MEDIA_SUPERVISOR_STATE_FILE=/run/state/supervisor.json']},
                'HostConfig': {'RestartPolicy': {'Name': 'no'}}, 'State': {'Running': True, 'Pid': os.getpid(), 'StartedAt': 'fixed'}, 'RestartCount': 0,
                'Mounts': [{'Type': 'bind', 'Source': '/private/state', 'Destination': '/run/state', 'RW': True}]}
        with mock.patch.object(watchdog, 'validate_host_pid', return_value='123'):
            self.assertEqual(watchdog.validate_target(info, ID, INSTANCE, '/private/state/supervisor.json')['pid'], os.getpid())
        with self.assertRaises(watchdog.WatchdogError):
            watchdog.validate_target(info, ID, 'wrong', '/private/state/supervisor.json')
        with self.assertRaises(watchdog.WatchdogError):
            watchdog.validate_target(info, ID, INSTANCE, '/another/state/supervisor.json')
        for pid_mode in ('host', 'container:another-container'):
            info['HostConfig']['PidMode'] = pid_mode
            with self.assertRaisesRegex(watchdog.WatchdogError, 'PID_NAMESPACE_NOT_PRIVATE'):
                watchdog.validate_target(info, ID, INSTANCE, '/private/state/supervisor.json')
        info['HostConfig'].pop('PidMode')
        info['Config']['Labels'] = {}
        args = SimpleNamespace(docker_context='default', container_id=ID, instance_id=INSTANCE, heartbeat='/private/state/supervisor.json')
        with mock.patch.object(watchdog, 'validate_local_endpoint', return_value='local'), mock.patch.object(watchdog, 'inspect_container', return_value=info), mock.patch.object(watchdog, 'docker_call') as mutation, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(watchdog.enforce(args, 'stale'), 3)
            mutation.assert_not_called()

    def test_remote_docker_endpoint_is_rejected_before_any_inspect_or_kill(self):
        import json
        for endpoint in ('ssh://media.example.test', 'tcp://192.0.2.9:2375', 'https://media.example.test'):
            with self.subTest(endpoint=endpoint), mock.patch.object(watchdog, 'docker_call', return_value=json.dumps([{'Endpoints': {'docker': {'Host': endpoint}}}]).encode()) as calls:
                with self.assertRaisesRegex(watchdog.WatchdogError, 'MUST_BE_LOCAL_UNIX'):
                    watchdog.validate_local_endpoint('remote')
                self.assertEqual(calls.call_count, 1)
                self.assertEqual(calls.call_args[0][1], ['context', 'inspect', 'remote'])

    def test_wrong_host_cgroup_cannot_borrow_an_unrelated_process_clock(self):
        with self.assertRaisesRegex(watchdog.WatchdogError, 'CGROUP_REJECTED'):
            watchdog.validate_host_pid(os.getpid(), ID)

    def test_monitor_pause_cannot_be_hidden_by_fresh_supervisor_heartbeat(self):
        watchdog.validate_monitor_gap(10_000, 10_100)
        for sample in (11_501, 9999):
            with self.assertRaisesRegex(watchdog.WatchdogError, 'HOST_MONITOR_BOOTTIME_GAP'):
                watchdog.validate_monitor_gap(10_000, sample)
        # The heartbeat itself can be fresh and valid; own-monitor gap still wins.
        self.check_value(heartbeat())
        with self.assertRaises(watchdog.WatchdogError):
            watchdog.validate_monitor_gap(8000, 10_000)

    def test_heartbeat_updated_during_slow_read_uses_post_read_clock(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file=None, witness_ready_file=None, pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        # The heartbeat is newer than the pre-read sample, but valid when the
        # read finishes. An old sample would falsely classify it as future.
        samples = iter([1000, 1100, 1101, 1250])
        ticks = iter([0.0, 0.0, 0.1, 0.2])
        with mock.patch.object(watchdog, 'boottime_ms', side_effect=lambda: next(samples)), \
                mock.patch.object(watchdog.time, 'monotonic', side_effect=lambda: next(ticks)), \
                mock.patch.object(watchdog.time, 'sleep'), \
                mock.patch.object(watchdog, 'pidfd_dead', side_effect=[False, True]), \
                mock.patch.object(watchdog, 'read_heartbeat', return_value=heartbeat(boottime_ms=1250)), \
                mock.patch.object(watchdog, 'enforce') as enforce, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 0)
        enforce.assert_not_called()

    def test_stale_opened_inode_is_rechecked_against_the_current_atomic_pulse(self):
        import json
        with tempfile.TemporaryDirectory() as temporary:
            directory = pathlib.Path(temporary)
            os.chmod(directory, 0o700)
            file, replacement = directory / 'supervisor.json', directory / 'next.json'
            file.write_text(json.dumps(heartbeat(sequence=5, boottime_ms=900)), encoding='utf8')
            replacement.write_text(json.dumps(heartbeat(sequence=6, boottime_ms=2450)), encoding='utf8')
            os.chmod(file, 0o600)
            os.chmod(replacement, 0o600)
            real_fstat = os.fstat
            observed_links = []

            def replace_once_after_open(fd):
                if not observed_links:
                    os.replace(replacement, file)
                metadata = real_fstat(fd)
                observed_links.append(metadata.st_nlink)
                return metadata

            args = SimpleNamespace(
                docker_context='default', container_id=ID, instance_id=INSTANCE,
                heartbeat=str(file), heartbeat_uid=os.getuid(),
                host_lease_file=None, witness_ready_file=None, pidfd=42)
            fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
            output = io.StringIO()
            # Original read takes 1400ms: its unlinked snapshot is stale, while
            # the current file is fresh. Both reads together stay below1500ms.
            with mock.patch.object(watchdog.os, 'fstat', side_effect=replace_once_after_open), \
                    mock.patch.object(watchdog, 'boottime_ms', side_effect=[1000, 1100, 1101, 2500, 2510]), \
                    mock.patch.object(watchdog.time, 'monotonic', return_value=0.0), \
                    mock.patch.object(watchdog.time, 'sleep'), \
                    mock.patch.object(watchdog, 'pidfd_dead', side_effect=[False, True]), \
                    mock.patch.object(watchdog, 'enforce', return_value=3) as enforce, \
                    contextlib.redirect_stdout(output):
                self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 0)
            enforce.assert_not_called()
            self.assertEqual(observed_links, [0, 1])
            self.assertIn('watchdog_heartbeat_snapshot_rechecked', output.getvalue())

    def test_stale_snapshot_reread_preserves_monitor_gap_and_all_heartbeat_fences(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file=None, witness_ready_file=None, pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        stale = heartbeat(sequence=5, boottime_ms=900)
        cases = [
            ('still_stale', stale, 2510, 'SUPERVISOR_HEARTBEAT_STALE'),
            ('combined_read_gap', heartbeat(sequence=6, boottime_ms=2600), 2610, 'HOST_MONITOR_BOOTTIME_GAP'),
            ('sequence_replay', heartbeat(sequence=4, boottime_ms=2450), 2510, 'HEARTBEAT_REPLAY_REJECTED'),
            ('instance_changed', heartbeat(instance_id='0' * 36, sequence=6, boottime_ms=2450), 2510, 'HEARTBEAT_INSTANCE_REJECTED'),
            ('boot_changed', heartbeat(boot_id='another-boot', sequence=6, boottime_ms=2450), 2510, 'HEARTBEAT_CLOCK_DOMAIN_REJECTED'),
            ('future_clock', heartbeat(sequence=6, boottime_ms=2600), 2510, 'HEARTBEAT_FUTURE_OR_INVALID_CLOCK'),
            ('schema_invalid', {**heartbeat(sequence=6, boottime_ms=2450), 'unexpected': True}, 2510, 'HEARTBEAT_SCHEMA_REJECTED'),
            ('phase_invalid', heartbeat(sequence=6, boottime_ms=2450, phase='BAD'), 2510, 'HEARTBEAT_PHASE_REJECTED'),
            ('authority_changed', heartbeat(sequence=6, boottime_ms=2450, authority_node_instance_id=INSTANCE), 2510, 'HEARTBEAT_AUTHORITY_INSTANCE_CHANGED'),
        ]
        for label, current, final_clock, reason in cases:
            with self.subTest(label=label), \
                    mock.patch.object(watchdog, 'boottime_ms', side_effect=[1000, 1100, 1101, 2500, final_clock]), \
                    mock.patch.object(watchdog.time, 'monotonic', return_value=0.0), \
                    mock.patch.object(watchdog.time, 'sleep'), \
                    mock.patch.object(watchdog, 'pidfd_dead', return_value=False), \
                    mock.patch.object(watchdog, 'read_heartbeat', side_effect=[stale, current]) as read, \
                    mock.patch.object(watchdog, 'enforce', return_value=3) as enforce, \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 3)
            self.assertEqual(read.call_count, 2, 'Only one reread is permitted')
            enforce.assert_called_once_with(args, reason)

    def test_monitor_keeps_checking_pins_heartbeat_and_lease_during_docker_outage(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file='/run/private/lease.json', witness_ready_file='/run/private/witness.json',
            pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        pulse = mock.Mock()
        output = io.StringIO()
        monotonic = iter([0.0, 0.6, 0.61, 1.2, 1.21, 1.8, 1.81, 2.4])
        boottime = iter([1000, 1100, 1101, 1102, 1200, 1201, 1202, 1300, 1301, 1302, 1400])
        with mock.patch.object(watchdog, 'DockerInspectionWorker', ImmediateInspection), \
                mock.patch.object(watchdog, 'boottime_ms', side_effect=lambda: next(boottime)), \
                mock.patch.object(watchdog.time, 'monotonic', side_effect=lambda: next(monotonic)), \
                mock.patch.object(watchdog.time, 'sleep'), \
                mock.patch.object(watchdog, 'inspect_container', side_effect=[
                    watchdog.WatchdogError('DOCKER_OPERATION_UNAVAILABLE'),
                    watchdog.WatchdogError('DOCKER_OPERATION_UNAVAILABLE'),
                    watchdog.WatchdogError('DOCKER_OPERATION_UNAVAILABLE'),
                    {'State': {'Running': False}}]), \
                mock.patch.object(watchdog, 'validate_target', return_value=None), \
                mock.patch.object(watchdog, 'pidfd_dead', return_value=False) as pinned, \
                mock.patch.object(watchdog, 'read_heartbeat', return_value=heartbeat(boottime_ms=1301)), \
                mock.patch.object(watchdog, 'validate_heartbeat', return_value=heartbeat(boottime_ms=1301)), \
                mock.patch.object(watchdog, 'HostReadinessLease', return_value=SimpleNamespace(pulse=pulse)), \
                mock.patch.object(watchdog, 'enforce') as enforce, contextlib.redirect_stdout(output):
            self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 0)
        enforce.assert_not_called()
        self.assertEqual(pinned.call_count, 4)
        self.assertEqual(pulse.call_count, 3)
        self.assertIn('watchdog_docker_inspection_degraded', output.getvalue())
        self.assertIn('watchdog_target_stopped', output.getvalue())

    def test_docker_inspection_recovery_revalidates_full_target_fence(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file=None, witness_ready_file=None, pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        output = io.StringIO()
        monotonic = iter([0.0, 0.6, 0.61, 1.2, 1.21, 1.8])
        boottime = iter([1000, 1100, 1101, 1102, 1200, 1201, 1202, 1300])
        running = {'State': {'Running': True}}
        stopped = {'State': {'Running': False}}
        with mock.patch.object(watchdog, 'DockerInspectionWorker', ImmediateInspection), \
                mock.patch.object(watchdog, 'boottime_ms', side_effect=lambda: next(boottime)), \
                mock.patch.object(watchdog.time, 'monotonic', side_effect=lambda: next(monotonic)), \
                mock.patch.object(watchdog.time, 'sleep'), \
                mock.patch.object(watchdog, 'pidfd_dead', return_value=False), \
                mock.patch.object(watchdog, 'inspect_container', side_effect=[
                    watchdog.WatchdogError('DOCKER_OPERATION_UNAVAILABLE'), running, stopped]), \
                mock.patch.object(watchdog, 'validate_target', side_effect=[fence, None]) as validate, \
                mock.patch.object(watchdog, 'read_heartbeat', return_value=heartbeat(boottime_ms=1201)), \
                mock.patch.object(watchdog, 'validate_heartbeat', return_value=heartbeat(boottime_ms=1201)), \
                mock.patch.object(watchdog, 'enforce') as enforce, contextlib.redirect_stdout(output):
            self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 0)
        enforce.assert_not_called()
        self.assertEqual(validate.call_count, 2)
        self.assertIn('watchdog_docker_inspection_recovered', output.getvalue())

    def test_blocked_management_inspection_cannot_pause_live_host_lease(self):
        # Real elapsed time and an independently advancing supervisor heartbeat:
        # management I/O is blocked, not the host monitoring process itself.
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file='/run/private/lease.json', witness_ready_file='/run/private/witness.json',
            pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        started = time.monotonic()
        pulse_times = []
        release = threading.Event()
        workers = []
        def blocked_inspect(*unused):
            workers.append(threading.current_thread())
            release.wait(1.8)  # Includes CLI startup/cleanup outside communicate timeout.
            raise watchdog.WatchdogError('DOCKER_OPERATION_UNAVAILABLE')
        def current_heartbeat(*unused):
            return heartbeat(sequence=max(1, int((time.monotonic() - started) * 1000)),
                             boottime_ms=watchdog.boottime_ms())
        with mock.patch.object(watchdog, 'inspect_container', side_effect=blocked_inspect), \
                mock.patch.object(watchdog, 'pidfd_dead', side_effect=lambda unused: time.monotonic() - started > 2.7), \
                mock.patch.object(watchdog, 'read_heartbeat', side_effect=current_heartbeat), \
                mock.patch.object(watchdog, 'HostReadinessLease', return_value=SimpleNamespace(
                    pulse=lambda unused: pulse_times.append(time.monotonic()))), \
                mock.patch.object(watchdog, 'enforce', return_value=3) as enforce, \
                contextlib.redirect_stdout(io.StringIO()):
            try:
                result = watchdog.monitor_pinned(args, fence, 'test-boot')
            finally:
                release.set()
                for worker in workers:
                    worker.join(.5)
        self.assertEqual(result, 0, 'Optional Docker inspection must not stop live host monitoring')
        enforce.assert_not_called()
        self.assertGreaterEqual(len(pulse_times), 15)
        self.assertLess(max(b - a for a, b in zip(pulse_times, pulse_times[1:])), .5)

    def test_blocked_inspection_cannot_hide_stale_supervisor(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file=None, witness_ready_file=None, pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        stale = heartbeat(boottime_ms=watchdog.boottime_ms())
        release = threading.Event()
        workers = []
        def blocked_inspect(*unused):
            workers.append(threading.current_thread())
            release.wait(3)
            raise watchdog.WatchdogError('DOCKER_OPERATION_UNAVAILABLE')
        with mock.patch.object(watchdog, 'inspect_container', side_effect=blocked_inspect) as inspect, \
                mock.patch.object(watchdog, 'pidfd_dead', return_value=False), \
                mock.patch.object(watchdog, 'read_heartbeat', return_value=stale), \
                mock.patch.object(watchdog, 'enforce', return_value=3) as enforce, \
                contextlib.redirect_stdout(io.StringIO()):
            try:
                self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 3)
            finally:
                release.set()
                for worker in workers:
                    worker.join(.5)
        enforce.assert_called_once_with(args, 'SUPERVISOR_HEARTBEAT_STALE')
        self.assertEqual(inspect.call_count, 1, 'Blocked inspection must not spawn more requests')

    def test_monitor_stall_still_rejects_a_fresh_post_stall_heartbeat(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file=None, witness_ready_file=None, pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        def stalled_read(*unused):
            time.sleep(1.6)
            return heartbeat(boottime_ms=watchdog.boottime_ms())
        with mock.patch.object(watchdog, 'pidfd_dead', return_value=False), \
                mock.patch.object(watchdog, 'read_heartbeat', side_effect=stalled_read), \
                mock.patch.object(watchdog, 'enforce', return_value=3) as enforce, \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 3)
        enforce.assert_called_once_with(args, 'HOST_MONITOR_BOOTTIME_GAP')

    def test_dead_pinned_namespace_exits_without_docker_or_heartbeat_access(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file=None, witness_ready_file=None, pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        output = io.StringIO()
        with mock.patch.object(watchdog, 'boottime_ms', return_value=1000), \
                mock.patch.object(watchdog.time, 'monotonic', return_value=0.0), \
                mock.patch.object(watchdog, 'pidfd_dead', return_value=True), \
                mock.patch.object(watchdog, 'inspect_container') as inspect, \
                mock.patch.object(watchdog, 'read_heartbeat') as read, contextlib.redirect_stdout(output):
            self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 0)
        inspect.assert_not_called()
        read.assert_not_called()
        self.assertIn('watchdog_pinned_namespace_exited', output.getvalue())

    def test_invalid_docker_response_is_not_treated_as_management_outage(self):
        args = SimpleNamespace(
            docker_context='default', container_id=ID, instance_id=INSTANCE,
            heartbeat='/run/private/supervisor.json', heartbeat_uid=os.getuid(),
            host_lease_file=None, witness_ready_file=None, pidfd=42)
        fence = {'pid': 123, 'started_at': 'fixed', 'start_ticks': '123'}
        with mock.patch.object(watchdog, 'DockerInspectionWorker', ImmediateInspection), \
                mock.patch.object(watchdog, 'boottime_ms', side_effect=[1000, 1100]), \
                mock.patch.object(watchdog.time, 'monotonic', side_effect=[0.0, 0.6]), \
                mock.patch.object(watchdog, 'pidfd_dead', return_value=False), \
                mock.patch.object(watchdog, 'inspect_container',
                                  side_effect=watchdog.WatchdogError('INVALID_DOCKER_RESPONSE')), \
                mock.patch.object(watchdog, 'enforce', return_value=3) as enforce:
            self.assertEqual(watchdog.monitor_pinned(args, fence, 'test-boot'), 3)
        enforce.assert_called_once_with(args, 'INVALID_DOCKER_RESPONSE')

    def test_pidfd_fallback_does_not_signal_when_host_fence_is_wrong(self):
        fd = os.pidfd_open(os.getpid())
        try:
            with open('/proc/sys/kernel/random/boot_id', encoding='ascii') as stream:
                boot_id = stream.read().strip()
            args = SimpleNamespace(pidfd=fd, container_id=ID, boot_id=boot_id,
                                   process_fence={'pid': os.getpid(), 'start_ticks': 'original'}, pid_namespace='original')
            with mock.patch.object(watchdog, 'validate_host_pid', side_effect=watchdog.WatchdogError('HOST_PID_CGROUP_REJECTED')), mock.patch.object(watchdog.signal, 'pidfd_send_signal') as send, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(watchdog.enforce_pidfd(args, 'unavailable', watchdog.time.monotonic() + 0.1), 3)
                send.assert_not_called()
        finally:
            os.close(fd)

    def test_dead_held_pidfd_never_reopens_or_signals_a_reused_numeric_pid(self):
        import subprocess
        import sys
        child = subprocess.Popen([sys.executable, '-c', 'import time;time.sleep(10)'])
        fd = os.pidfd_open(child.pid)
        try:
            child.terminate()
            child.wait(timeout=1)
            args = SimpleNamespace(pidfd=fd, container_id=ID)
            with mock.patch.object(watchdog.os, 'pidfd_open', side_effect=AssertionError('must never reopen')), mock.patch.object(watchdog.signal, 'pidfd_send_signal') as send, contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(watchdog.enforce_pidfd(args, 'unavailable', watchdog.time.monotonic() + 0.1), 0)
                send.assert_not_called()
        finally:
            os.close(fd)
            if child.poll() is None:
                child.kill()
                child.wait()

    def test_denied_pidfd_signal_observes_a_concurrent_exit_to_the_same_deadline(self):
        import json
        import subprocess
        import sys
        import threading
        import time
        for exits in (True, False):
            with self.subTest(concurrent_exit=exits):
                child = subprocess.Popen([sys.executable, '-c', 'import time;time.sleep(10)'])
                fd = os.pidfd_open(child.pid)
                timer = threading.Timer(0.06, child.terminate) if exits else None
                try:
                    with open('/proc/sys/kernel/random/boot_id', encoding='ascii') as stream:
                        boot_id = stream.read().strip()
                    ticks = watchdog.process_start_ticks(child.pid)
                    args = SimpleNamespace(pidfd=fd, container_id=ID, boot_id=boot_id,
                                           process_fence={'pid': child.pid, 'start_ticks': ticks},
                                           pid_namespace=os.readlink('/proc/%d/ns/pid' % child.pid))
                    output = io.StringIO()
                    began = time.monotonic()
                    deadline = began + 0.18
                    if timer:
                        timer.start()
                    with mock.patch.object(watchdog, 'validate_host_pid', return_value=ticks), \
                            mock.patch.object(watchdog.signal, 'pidfd_send_signal', side_effect=PermissionError(errno.EACCES, 'denied')), \
                            mock.patch.object(watchdog.os, 'pidfd_open', side_effect=AssertionError('must never reopen')), \
                            contextlib.redirect_stdout(output):
                        self.assertEqual(watchdog.enforce_pidfd(args, 'stale', deadline), 0 if exits else 3)
                    elapsed = time.monotonic() - began
                    events = [json.loads(line)['event'] for line in output.getvalue().splitlines()]
                    self.assertIn('watchdog_pidfd_rejected', events)
                    self.assertNotIn('watchdog_pidfd_enforced', events)
                    if exits:
                        self.assertIn('watchdog_pinned_exit_observed', events)
                        self.assertGreaterEqual(elapsed, 0.04)
                    else:
                        self.assertIn('watchdog_enforcement_unconfirmed', events)
                        self.assertNotIn('watchdog_pinned_exit_observed', events)
                        self.assertGreaterEqual(elapsed, 0.15)
                        self.assertIsNone(child.poll())
                    self.assertLess(elapsed, 0.4)
                finally:
                    if timer:
                        timer.cancel()
                        timer.join()
                    os.close(fd)
                    if child.poll() is None:
                        child.kill()
                    child.wait(timeout=1)


if __name__ == '__main__':
    unittest.main()

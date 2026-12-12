"""Actual canonical generated shell with owned SIMULATED role commands only."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('security_marker_render', Path(__file__).with_name('render-security-identity-marker.py'))
marker = importlib.util.module_from_spec(spec); spec.loader.exec_module(marker)


def contract():
    return {'site': 'pxe-drdo-single', 'environment': 'staging', 'address': '192.168.128.74',
        'from_release': '2026-12-02-3e8604b-single-vm', 'transaction_id': 'replacement-20261212-owned',
        'supersedes_transaction_id': 'replacement-20261211-f3ceb27-r2',
        'security_preservation': 'retain-existing-security-v1',
        'staging_approval_valid_through': '2026-12-18T23:59:59+05:30',
        'authorization': {'preserve_pairing_security_records': True,
            'application_database_reinitialization': True, 'dedicated_valkey_application_cache_reset': True,
            'delete_volume_objects': False, 'reset_pki_trust_or_windows_profiles': False,
            'production_activation': False, 'rotate_authority': False}}


class SecurityInstallBoundary(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='darshan-owned-security-install-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name); self.role = self.root / 'backend'; self.role.mkdir()
        self.policy = self.root / 'contract.json'; self.policy.write_text(json.dumps(contract()))
        source = (ROOT / 'scripts/bundle/assemble-runtime-bundle.sh').read_text()
        function = source[source.index('write_backend_lifecycle_scripts() {'):source.index('\nwrite_stop_script() {')]
        env = dict(os.environ, PLATFORM_ROOT=str(ROOT), SITE_NAME='pxe-drdo-single',
            DARSHAN_RELEASE_ID='owned-new-release', BACKEND_SECURITY_PRESERVATION_CONTRACT=str(self.policy))
        subprocess.run(['bash', '-eu', '-c', function + '\nwrite_backend_lifecycle_scripts "$1" .env.production true',
                        'owned-render', str(self.role)], check=True, capture_output=True, env=env)
        self.generated = (self.role / 'install.sh').read_bytes()
        self.bin = self.root / 'bin'; self.bin.mkdir()
        self.env = dict(os.environ, PATH=str(self.bin) + ':' + os.environ['PATH'], GUARD_EXIT='0')
        (self.role / '.env.production').write_text('DARSHAN_RELEASE_ID=owned-new-release\nINITIAL_ADMIN_EMAIL=owner@example.invalid\n')
        secret = self.role / 'bootstrap-secrets'; secret.mkdir()
        (secret / 'admin-password').write_text('legacy-input-not-a-reset')
        (secret / 'admin-password').chmod(0o600)
        (self.role / 'deployment-control.sh').write_text('acquire_deployment_lock(){ :; }; require_prepared_host(){ :; }\n')
        self.script('deployment-state.sh', '''case "$1" in
begin) [[ -f phase ]] || echo BEGIN > phase ;;
mark) echo "$2" > phase; echo "mark:$2" >> events ;;
status) printf '{"run":{"mode":"INSTALL","status":"RUNNING","last_step":"%s"}}\\n' "$(cat phase)" ;;
esac''')
        for name in ('verify-role.sh', 'load-images.sh', 'wait-dependencies.sh', 'authority-maintenance.sh', 'start.sh', 'acceptance-check.sh'):
            self.script(name, 'echo "' + name + ':$*" >> events')
        self.script('docker', 'echo "docker:$*" >> events', root=self.bin)
        self.script('python3', 'echo guard >> events; exit "$GUARD_EXIT"', root=self.bin)

    def script(self, name, body, root=None):
        path = (root or self.role) / name
        path.write_text('#!/usr/bin/env bash\nset -euo pipefail\n' + body + '\n'); path.chmod(0o700)

    def run_install(self, *args):
        return subprocess.run(['bash', './install.sh', *args], cwd=self.role, env=self.env,
                              capture_output=True, text=True)

    def events(self):
        path = self.role / 'events'
        return path.read_text().splitlines() if path.exists() else []

    def test_generated_migration_boundary_never_bootstraps_or_starts(self):
        result = self.run_install('--prepare-security-import')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.role / 'phase').read_text().strip(), 'MIGRATIONS_APPLIED')
        events = self.events()
        self.assertTrue(any('production:db:migrate' in e for e in events))
        self.assertNotIn('guard', events)
        self.assertFalse(any('production:bootstrap' in e or e.startswith('start.sh:') or
                             e.startswith('authority-maintenance.sh:') for e in events))

    def test_actual_generated_continuation_requires_guard_before_bootstrap(self):
        self.assertEqual(self.run_install('--prepare-security-import').returncode, 0)
        self.env['GUARD_EXIT'] = '2'
        failed = self.run_install()
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual((self.role / 'phase').read_text().strip(), 'MIGRATIONS_APPLIED')
        self.assertFalse(any('production:bootstrap' in e or e.startswith('start.sh:') for e in self.events()))
        self.env['GUARD_EXIT'] = '0'
        result = self.run_install()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        events = self.events(); guard_index = max(i for i, event in enumerate(events) if event == 'guard')
        bootstrap = next(i for i, event in enumerate(events) if 'production:bootstrap' in event)
        self.assertLess(guard_index, bootstrap)
        self.assertLess(bootstrap, next(i for i, event in enumerate(events) if event.startswith('start.sh:')))
        self.assertEqual((self.role / 'install.sh').read_bytes(), self.generated)

    def test_missing_signed_marker_and_unknown_option_refuse_before_effects(self):
        (self.role / 'SECURITY_IDENTITY_REQUIRED.json').unlink()
        self.assertNotEqual(self.run_install('--prepare-security-import').returncode, 0)
        self.assertEqual(self.events(), [])
        self.assertNotEqual(self.run_install('--skip-security').returncode, 0)
        self.assertEqual(self.events(), [])

    def test_marker_cannot_authorize_production_repairing_or_excess_approval(self):
        for mutate in (lambda c: c.update(environment='production'),
                       lambda c: c['authorization'].update(preserve_pairing_security_records=False),
                       lambda c: c.update(staging_approval_valid_through='2099-01-01T00:00:00Z')):
            value = contract(); mutate(value)
            with self.assertRaises(ValueError):
                marker.render(json.dumps(value).encode(), site='pxe-drdo-single', release='owned-new-release')


if __name__ == '__main__':
    unittest.main()

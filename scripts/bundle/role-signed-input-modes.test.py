#!/usr/bin/env python3
"""Exercise the canonical signing/public-input blocks under three caller umasks.

Owned temporary files only; no target, Docker, installer or activation effects.
The optional non-root read is exercised when run in a disposable root container.
"""
from pathlib import Path
import os
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / 'scripts/bundle/assemble-runtime-bundle.sh').read_text()
SIGN = SOURCE[SOURCE.index('sign_role_manifest() {'):SOURCE.index('write_observability_images_readme() {')]
PUBLIC = SOURCE[SOURCE.index('  # These two non-secret Data inputs'):SOURCE.index('  sign_role_manifest "$PROD_DATA_DIR"')]


class SignedInputModes(unittest.TestCase):
    def test_signed_secrets_and_direct_nonroot_public_reads(self):
        with tempfile.TemporaryDirectory(prefix='owned-signed-input-modes-') as temporary:
            root = Path(temporary)
            root.chmod(0o755)
            key = root / 'signer'
            subprocess.run(['openssl', 'genrsa', '-out', key, '2048'], check=True, capture_output=True)
            certificate = root / 'fixture-ca.crt'
            subprocess.run(['openssl', 'req', '-new', '-x509', '-key', key, '-subj', '/CN=owned-mode-fixture',
                            '-days', '1', '-out', certificate], check=True, capture_output=True)
            cases = []
            for mask in ('0002', '0022', '0077'):
                for role in ('data', 'valkey', 'backend', 'cms', 'media', 'observability'):
                    directory = root / (role + '-' + mask)
                    directory.mkdir(mode=0o755)
                    environment = dict(os.environ, RELEASE_SIGNING_PRIVATE_KEY=str(key), PROD_DATA_DIR=str(directory))
                    command = ('umask "$1"; mkdir -p "$2/postgres" "$2/tls/CAs" "$2/secrets"; '
                               'printf dummy > "$2/.env.production"; '
                               'printf public-hba > "$2/postgres/pg_hba.conf"; '
                               'cp "$3" "$2/tls/CAs/transport-ca.crt"; '
                               'printf secret > "$2/secrets/password"; chmod 0640 "$2/secrets/password"; '
                               'printf private > "$2/tls/leaf.key"; chmod 0600 "$2/tls/leaf.key";\n' +
                               PUBLIC + '\n' + SIGN + '\nsign_role_manifest "$2"')
                    subprocess.run(['bash', '-euo', 'pipefail', '-c', command, 'test', mask, str(directory), str(certificate)],
                                   env=environment, check=True, capture_output=True)
                    self.assertEqual((directory / '.env.production').stat().st_mode & 0o777, 0o600)
                    self.assertEqual((directory / 'secrets/password').stat().st_mode & 0o777, 0o640)
                    self.assertEqual((directory / 'tls/leaf.key').stat().st_mode & 0o777, 0o600)
                    for relative in ('postgres/pg_hba.conf', 'tls/CAs/transport-ca.crt'):
                        path = directory / relative
                        self.assertEqual(path.stat().st_mode & 0o777, 0o644)
                        if os.geteuid() == 0:
                            # Permit traversal of fixture directories; production
                            # bind mounts expose the public file at its target.
                            for parent in (directory / 'postgres', directory / 'tls', directory / 'tls/CAs'):
                                parent.chmod(0o755)
                            def reader():
                                os.setgroups([])
                                os.setgid(65534)
                                os.setuid(65534)
                            subprocess.run(['cat', path], preexec_fn=reader, check=True, capture_output=True)
                    subprocess.run(['sha256sum', '-c', 'ROLE_MANIFEST.sha256'], cwd=directory,
                                   check=True, capture_output=True)
                    self.assertEqual((directory / 'ROLE_MANIFEST.sha256').stat().st_mode & 0o777, 0o640)
                    self.assertEqual((directory / 'ROLE_MANIFEST.sig').stat().st_mode & 0o777, 0o640)
                    cases.append((role, mask))
            self.assertEqual(len(cases), 18)


if __name__ == '__main__':
    unittest.main()

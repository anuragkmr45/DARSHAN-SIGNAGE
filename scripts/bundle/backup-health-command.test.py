#!/usr/bin/env python3
"""Execute the generated Compose probe against the supplied backup CLI."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import unittest

class BackupProbeContract(unittest.TestCase):
    def test_generated_probe_accepts_fresh_pointer_and_rejects_stale_or_tampered(self):
        repo = Path(__file__).resolve().parents[2]
        source = (repo / 'scripts/bundle/assemble-runtime-bundle.sh').read_text()
        matches = re.findall(r'test: (\["CMD", "/usr/local/bin/darshan-backup", "[^"]+"\])', source)
        self.assertEqual(len(matches), 1)
        arguments = json.loads(matches[0])[2:]
        with tempfile.TemporaryDirectory(prefix='darshan-backup-probe-') as name:
            root = Path(name)
            backup_name = 'backup-' + datetime.date.today().isoformat()
            backup = root / backup_name
            backup.mkdir()
            (backup / 'minio').mkdir()
            for leaf in ['postgres.dump', 'minio-buckets.txt', 'metadata.env', 'SHA256SUMS']:
                (backup / leaf).write_text('owned fixture\n')
            digest = hashlib.sha256((backup / 'SHA256SUMS').read_bytes()).hexdigest()
            status = root / 'last-success.env'
            def pointer(epoch):
                status.write_text(f'COMPLETED_AT_EPOCH={epoch}\nBACKUP_SET={backup_name}\nMANIFEST_SHA256={digest}\n')
            env = dict(os.environ, BACKUP_ROOT=name, POSTGRES_USER='fixture', POSTGRES_DB='fixture',
                       POSTGRES_PASSWORD='fixture-only', MINIO_ACCESS_KEY='fixture-only', MINIO_SECRET_KEY='fixture-only')
            def run():
                return subprocess.run(['bash', str(repo / 'deploy/production/docker/backup/run-backup.sh'), *arguments],
                                      env=env, capture_output=True, text=True)
            pointer(int(time.time()))
            result = run()
            self.assertEqual(result.returncode, 0, result.stderr)
            pointer(1)
            self.assertNotEqual(run().returncode, 0)
            pointer(int(time.time()))
            (backup / 'SHA256SUMS').write_text('changed\n')
            self.assertNotEqual(run().returncode, 0)

if __name__ == '__main__':
    unittest.main()

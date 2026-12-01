#!/usr/bin/env python3
"""Exercise actual metadata/loader functions across offline Docker stores."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

SOURCE = (Path(__file__).resolve().parents[2] / 'scripts/bundle/assemble-runtime-bundle.sh').read_text()
METADATA = SOURCE[SOURCE.index('write_image_metadata_manifest() {'):SOURCE.index('\nwrite_start_script()')]
LOADER = SOURCE[SOURCE.index('write_load_images_script() {'):SOURCE.index('\nwrite_image_metadata_manifest()')]

class ImageIdentityTests(unittest.TestCase):
    def fixture(self, root, oci=True, invalid=False):
        config = b'{"architecture":"amd64","os":"linux"}'
        config_id = 'sha256:' + hashlib.sha256(config).hexdigest()
        descriptor = b'{"schemaVersion":2,"mediaType":"application/vnd.oci.image.manifest.v1+json"}'
        image_id = 'sha256:' + hashlib.sha256(descriptor).hexdigest()
        index = {'manifests': [{'mediaType': 'application/vnd.oci.image.manifest.v1+json',
            'digest': image_id, 'annotations': {'org.opencontainers.image.ref.name': 'r1'}}]}
        if invalid: index['manifests'][0]['digest'] = 'not-a-digest'
        members = [('index.json', json.dumps(index).encode())] if oci else []
        # A real large tar listing deterministically exposes early grep closure.
        members += [('members/' + str(i) + 'x' * 90, b'') for i in range(4000)]
        members += [('config.json', config), ('manifest.json', json.dumps([
            {'RepoTags': ['owned:r1'], 'Config': 'config.json', 'Layers': []}]).encode())]
        with tarfile.open(root / 'image.tar', 'w') as archive:
            for name, body in members:
                header = tarfile.TarInfo(name); header.size = len(body)
                archive.addfile(header, io.BytesIO(body))
        return image_id, config_id

    def metadata(self, root):
        return subprocess.run(['bash', '-c', 'set -euo pipefail\n' + METADATA +
            '\nwrite_image_metadata_manifest "$1" image.tar owned:r1', 'bash', str(root)],
            capture_output=True, text=True)

    def test_oci_descriptor_survives_large_listing_under_pipefail(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); image, config = self.fixture(root)
            legacy = subprocess.run(['bash', '-c', 'set -o pipefail; tar -tf "$1" | grep -qx index.json',
                                     'bash', str(root / 'image.tar')])
            self.assertEqual(legacy.returncode, 141)
            result = self.metadata(root); self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((root / 'IMAGE_MANIFEST.tsv').read_text().strip().split('\t'),
                             ['image.tar', 'owned:r1', image, 'amd64', 'linux', config])

    def test_classic_archive_uses_config_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); _, config = self.fixture(root, oci=False)
            result = self.metadata(root); self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((root / 'IMAGE_MANIFEST.tsv').read_text().strip().split('\t')[2:],
                             [config, 'amd64', 'linux', config])

    def test_invalid_oci_index_never_falls_back_to_config(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); self.fixture(root, invalid=True)
            self.assertNotEqual(self.metadata(root).returncode, 0)

    def test_loader_accepts_only_signed_store_identity_and_platform(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); images = root / 'images'; images.mkdir()
            image, config = self.fixture(images); self.assertEqual(self.metadata(images).returncode, 0)
            subprocess.run(['bash', '-c', LOADER + '\nwrite_load_images_script "$1"', 'bash',
                            str(root / 'load-images.sh')], check=True)
            (root / 'bin').mkdir(); docker = root / 'bin/docker'
            docker.write_text('''#!/bin/bash
set -eu
if [[ "$1" == version ]]; then echo linux/amd64
elif [[ "$1 $2" == 'image inspect' ]]; then
  if [[ "$4" == '{{.Id}}' ]]; then echo "$FIXTURE_IMAGE_ID"; else echo "${FIXTURE_PLATFORM:-linux/amd64}"; fi
else exit 99; fi
'''); docker.chmod(0o755)
            env = dict(os.environ, PATH=str(root / 'bin') + ':' + os.environ['PATH'])
            for value, platform, expected in [(image, 'linux/amd64', 0), (config, 'linux/amd64', 0),
                    ('sha256:' + '0' * 64, 'linux/amd64', 1), (image, 'linux/arm64', 1)]:
                result = subprocess.run(['bash', './load-images.sh', '--verify-loaded'], cwd=root,
                    env=dict(env, FIXTURE_IMAGE_ID=value, FIXTURE_PLATFORM=platform), capture_output=True)
                self.assertEqual(result.returncode, expected, result.stderr)
            # Existing five-field metadata keeps exact-ID matching.
            file = images / 'IMAGE_MANIFEST.tsv'; file.write_text('\t'.join(file.read_text().strip().split('\t')[:5]) + '\n')
            result = subprocess.run(['bash', './load-images.sh', '--verify-loaded'], cwd=root,
                env=dict(env, FIXTURE_IMAGE_ID=config), capture_output=True)
            self.assertNotEqual(result.returncode, 0)

if __name__ == '__main__':
    unittest.main(verbosity=2)

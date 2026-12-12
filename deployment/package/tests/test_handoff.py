#!/usr/bin/env python3
"""Owned synthetic fixtures only. No DARSHAN runtime, Docker daemon, network or real package; Compose config is read-only."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from types import MappingProxyType

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'deployment/package'))
import handoff as h
from prerequisites import ClosureError, LINUX_CAPABILITIES, WINDOWS_CAPABILITIES, validate_closure


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + '\n' if not isinstance(value, str) else value)
    path.chmod(0o600)
    return path


def command(args, cwd=None):
    return subprocess.check_output(list(map(str, args)), cwd=cwd, stderr=subprocess.DEVNULL)


def sign(path, key):
    command(['openssl', 'dgst', '-sha256', '-sign', key, '-out', str(path) + '.sig', path])


def signed_tree(root, manifest, signature, key):
    sums = ''.join(value + '  ./' + name + '\n' for name, value in h.inventory(root).items()
                   if name not in (manifest, signature))
    write(root / manifest, sums)
    command(['openssl', 'dgst', '-sha256', '-sign', key, '-out', root / signature, root / manifest])


class Fixture:
    """A tiny committed source repo and ephemeral trust authorities, discarded on exit.

    Trusted fixture receipts model successful input verification, never qualification
    of real applications or hosts. The fixture deploy.sh only exits with no effects.
    """
    def __init__(self, root):
        self.root = Path(root)
        self.repo = self.root / 'source'
        self.repo.mkdir()
        for name in ('scripts/bundle/assemble-runtime-bundle.sh', 'scripts/bundle/verify-package-provenance.mjs',
                     'scripts/export/artifact-manifest.mjs', 'scripts/export/file-sha256.mjs',
                     'deployment/package/RECOVERY.md', 'deployment/contract/site.py', 'deployment/contract/trust.py', 'deployment/main.py',
                     'deployment/discovery/inventory.py', 'deployment/discovery/admission.py',
                     'scripts/single-vm/replacement_transaction.py', 'scripts/single-vm/replacement_host.py',
                     'scripts/single-vm/replacement_actuation.py', 'scripts/single-vm/update_metadata.py',
                     'scripts/single-vm/preservation.py', 'deployment/package/handoff.py',
                     'deployment/package/semantic_mapping.py', 'deployment/offline/prerequisites.py',
                     'deployment/windows/src/DeployPlayer.cs', 'deployment/windows/src/DeploymentCore.cs',
                     'deployment/contract/__init__.py', 'deployment/discovery/__init__.py',
                     'deployment/windows/src/OwnedFreshNsis.cs'):
            destination = self.repo / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, destination)
        for name in h.RUNTIME_LINUX_FILES:
            destination = self.repo / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, destination)
        for name in h.RUNTIME_ENGINE_FILES:
            destination = self.repo / 'scripts/single-vm' / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / 'scripts/single-vm' / name, destination)
        for name in h.WINDOWS_BUILD_FILES:
            destination = self.repo / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, destination)
        write(self.repo / 'deployment/deploy.sh', '#!/bin/bash\n# SYNTHETIC TEST ONLY; NO TARGET ACTIONS\nexit 0\n')
        write(self.repo / 'deployment/windows/tests/test-local.cs', 'SYNTHETIC-TEST-LOCAL-SID-AND-PATH-NEVER-SHIP')
        write(self.repo / 'deployment/contract/test-local.py', 'SYNTHETIC-TEST-LOCAL-SID-AND-PATH-NEVER-SHIP')
        write(self.repo / 'deployment/recovery/producer.py', 'SYNTHETIC-PRODUCER-SIGNING-ONLY-NEVER-SHIP')
        write(self.repo / 'deployment/contract/tests/test-local.py', 'SYNTHETIC-TEST-LOCAL-SID-AND-PATH-NEVER-SHIP')
        write(self.repo / 'scripts/export/build-only.sh', 'SYNTHETIC-BUILD-ONLY-NEVER-SHIP')
        command(['git', 'init', '-b', 'release-01', self.repo])
        command(['git', 'add', '.'], self.repo)
        command(['git', '-c', 'user.name=Owned Fixture', '-c', 'user.email=fixture@example.invalid',
                 'commit', '-m', 'Synthetic isolated handoff source'], self.repo)
        self.commit = command(['git', 'rev-parse', 'HEAD'], self.repo).decode().strip()
        self.key = self.root / 'ephemeral-release-private'
        self.pub = self.root / 'ephemeral-release-public'
        self.gate_key = self.root / 'ephemeral-fixture-authority-private'
        self.gate_pub = self.root / 'ephemeral-fixture-authority-public'
        for key, pub in ((self.key, self.pub), (self.gate_key, self.gate_pub)):
            command(['openssl', 'genrsa', '-out', key, '2048'])
            pub.write_bytes(command(['openssl', 'pkey', '-in', key, '-pubout']))
        self.pin, self.gate_pin = h.public_fingerprint(self.pub), h.public_fingerprint(self.gate_pub)
        self.release, self.site = 'fixture-r1', 'owned-fixture-only'
        self.components, self.manifests = {}, {}
        for component in ('server', 'cms', 'media', 'player'):
            directory = self.root / 'inputs' / component
            directory.mkdir(parents=True)
            artifact = directory / ('Full-Player-Setup.exe' if component == 'player' else 'payload.txt')
            artifact.write_bytes(b'MZ SYNTHETIC OWNED FIXTURE ONLY' if component == 'player' else b'SYNTHETIC INPUT ONLY')
            manifest = {'schemaVersion': 1, 'releaseId': self.release,
                        'component': 'electron' if component == 'player' else component,
                        'platform': 'windows' if component == 'player' else 'linux',
                        'architecture': 'x64' if component == 'player' else 'amd64',
                        'sourceCommit': self.commit, 'sourceTreeClean': True,
                        'lockfileSha256': 'a' * 64,
                        'files': [{'path': artifact.name, 'sha256': h.digest(artifact)}]}
            write(directory / 'ARTIFACT_MANIFEST.json', manifest)
            self.components[component] = directory
            self.manifests[component] = manifest
        self.installer = self.components['player'] / 'Full-Player-Setup.exe'
        self.bundle = self.root / 'canonical-bundle-fixture'
        self.bundle.mkdir()
        (self.bundle / 'verify-bundle.sh').write_bytes(h.canonical_verifier_bytes(self.repo))
        provenance = {name: self.manifests[name] for name in ('server', 'cms', 'media')}
        provenance['players'] = [self.manifests['player']]
        write(self.bundle / 'CONFIGURATION_MANIFEST.json', {'siteName': self.site, 'releaseId': self.release,
              'profile': 'production', 'componentProvenance': provenance})
        for role in h.ROLES:
            directory = self.bundle / 'production' / role
            write(directory / 'verify-role.sh', '#!/bin/bash\n# SYNTHETIC FIXTURE ONLY\nexit 0\n')
            write(directory / 'images/fixture.tar', 'SYNTHETIC IMAGE; NOT RUNNABLE\n')
            write(directory / 'images/IMAGE_MANIFEST.tsv', 'fixture.tar\tfixture:only\tsha256:' + 'a' * 64 +
                  '\tamd64\tlinux\tsha256:' + 'b' * 64 + '\n')
            signed_tree(directory, 'ROLE_MANIFEST.sha256', 'ROLE_MANIFEST.sig', self.key)
        self.populate_semantics()
        for role in h.ROLES:
            signed_tree(self.bundle / 'production' / role, 'ROLE_MANIFEST.sha256', 'ROLE_MANIFEST.sig', self.key)
        destination = self.bundle / 'production/electron/installers' / self.installer.name
        destination.parent.mkdir(parents=True)
        shutil.copy2(self.installer, destination)
        transfer = self.bundle / 'transfer'
        transfer.mkdir()
        for role in h.ROLES:
            with tarfile.open(transfer / (role + '.tgz'), 'w:gz') as archive:
                archive.add(self.bundle / 'production' / role, arcname=role)
        write(transfer / 'install-signed-role.sh', '#!/bin/bash\n# FIXTURE; NO EFFECTS\nexit 0\n')
        signed_tree(transfer, 'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig', self.key)
        signed_tree(self.bundle, 'SHA256SUMS.txt', 'BUNDLE_MANIFEST.sig', self.key)
        self.scenario = {'environment': 'staging', 'topology': 'single-vm', 'operations': sorted(h.OPERATIONS)}
        descriptor = write(self.root / 'descriptor.json', {'schema_version': 1, 'site': self.site,
            'release': self.release, 'environment': 'staging',
            'hosts': [{'id': 'linux-fixture', 'platform': 'linux', 'addresses': ['192.0.2.10']},
                      {'id': 'windows-fixture', 'platform': 'windows', 'addresses': ['192.0.2.20']}],
            'endpoints': self.semantic_endpoints,
            'ports': {'cms': 443, 'api': 3000, 'media': 18784, 'object_store': 9000, 'live': 18780},
            'tls': {'mode': 'verify-full', 'ca_sha256': h.digest(self.bundle / 'production/backend/certs/transport-ca.crt'), 'minimum_version': 'TLSv1.2',
                    'server_names': ['192.0.2.10']},
            'compatibility': {'family': 'fixture', 'api_contract': 'fixture-v1',
                              'database_schema': {'minimum': 1, 'maximum': 1}},
            'volumes': ['fixture-volume-' + str(n) for n in range(6)],
            'policy': {'allowed_actions': sorted(h.OPERATIONS), 'valid_from': '2000-01-01T00:00:00Z',
                       'valid_until': '2099-01-01T00:00:00Z',
                       'authorization_refs': {op: 'fixture-only:' + op for op in h.OPERATIONS},
                       'reset_scope': {'database': 'fixture_only', 'cache': {'kind': 'database', 'index': 1},
                                       'preserve_volumes': True, 'preserve_authority': True}}})
        sign(descriptor, self.key)
        self.descriptor_path = descriptor
        self.execution_path = write(self.root / 'execution.json', {'schema_version': 2,
            'runtime_profile': 'STRICT_TLS_SINGLE_VM_PRODUCTION_ROLES',
            'site': self.site, 'environment': 'staging', 'release': self.release,
            'descriptor_sha256': h.canonical_sha256(h.read_json(descriptor)),
            'archives': {r: 'runtime/bundle/transfer/' + r + '.tgz' for r in h.ROLES if r != 'recovery'},
            'installer': 'runtime/bundle/transfer/install-signed-role.sh',
            'manager': 'runtime/scripts/single-vm/manage-single-vm.sh',
            'model': {k: h.read_json(descriptor)[k] for k in ('site', 'environment', 'release', 'volumes')},
            'admin_password_file': None, 'acceptance_password_file': None,
            'backup_mode': 'APPLICATION_OFFHOST', 'recovery_requests': {},
            'cache_snapshot_bounds': {'max_keys': 100, 'max_payload_bytes': 100000},
            'database_compatibility': None, 'legacy': None})
        sign(self.execution_path, self.key)
        self.forward_path = write(self.root / 'update-forward.json', {
            'schema_version':1, 'strategy':'COMPLETE_VERIFIED_NEW_RELEASE',
            'site':self.site, 'environment':'staging', 'transaction_id':'fixture-update',
            'from_release':'fixture-old-release', 'to_release':self.release,
            'descriptor_sha256':h.canonical_sha256(h.read_json(descriptor)),
            'execution_sha256':h.digest(self.execution_path),
            'migration_manifest_sha256':'1'*64, 'schema_fingerprint_sha256':'2'*64,
            'complete_schema_sha256':'3'*64,
            'probe_deadline_ms':10000,
            'object_bounds':{'max_buckets':20,'max_objects':100,'max_payload_bytes':100000}})
        sign(self.forward_path, self.key)
        self.policy = write(self.root / 'site-policy.json', {'schemaVersion': 1, 'siteName': self.site,
            'releaseId': self.release, 'environment': 'staging', 'defaultSensitiveDistribution': 'deny',
            'sensitiveInputs': [{'role': name.split('/')[1], 'path': name, 'sha256': h.digest(path),
                'classification': 'leaf-key' if name.endswith('.key') else 'site-configuration'}
                for name, path in h.files(self.bundle).items() if not name.startswith('transfer/') and
                (name.endswith('.key') or name.endswith('/.env.production'))], 'descriptor': {'path': 'descriptor.json', 'signaturePath': 'descriptor.json.sig',
                                                 'sha256': h.digest(descriptor)}})
        sign(self.policy, self.key)
        self.helper = self.root / 'Deploy-Player.exe'
        self.helper.write_bytes(b'MZ SYNTHETIC NATIVE HELPER; NOT EXECUTABLE')
        self.helper_manifest = write(self.root / 'helper-manifest.json', {'contractSchemaVersion': 1,
            'sourceCommit': self.commit, 'releaseId': self.release, 'architecture': 'x64',
            'targetFramework': '.NETFramework,Version=v4.6.2', 'executableSha256': h.digest(self.helper),
            'installerSha256': h.digest(self.installer), 'embeddedReleasePublicKeySha256': self.pin})
        self.prerequisite, self.qualified = self.make_closure()
        self.prerequisite_path = write(self.root / 'prerequisites.json', self.prerequisite)
        evidence = write(self.root / 'inputs/evidence/scoped-fixture.json', {'status': 'PASS', 'scope': 'isolated fixture only'})
        self.windows_files = {'DARSHAN-Player.exe': 'd' * 64, 'resources/app.asar': 'e' * 64,
                              'resources/native/windows-cache-read-guard.exe': 'f' * 64}
        self.windows_assets = {
            'windows/config.template.json': write(self.root / 'template.json', self.player_config),
            'windows/candidate-uninstaller.exe': write(self.root / 'candidate-uninstaller.exe', 'MZ SYNTHETIC UNINSTALLER ONLY'),
            'windows/retained-setup.exe': write(self.root / 'old-setup.exe', 'MZ SYNTHETIC RETAINED INSTALLER ONLY'),
            'windows/recovery.json': write(self.root / 'recovery.json', {'schema_version': 3,
                'driver': 'owned-user-nsis-v2', 'operation': 'update', 'site': self.site,
                'environment': 'staging', 'to_release': self.release, 'profile_schema': 'fixture-v1',
                'profile_compatibility': 'PRESERVE_WITHOUT_MIGRATION', 'retained_installer': 'windows/retained-setup.exe',
                'from_release': 'fixture-old-release', 'candidate_installer_sha256': h.digest(self.installer),
                'candidate_uninstaller': 'windows/candidate-uninstaller.exe',
                'original_cached_installer_sha256': 'a' * 64, 'original_uninstaller_sha256': 'b' * 64,
                'installed_record_sha256': 'c' * 64, 'preserved_tasks': [], 'managed_tasks': [],
                'profile_preservation':'RETAIN_ORIGINAL_NATIVE_PROFILE',
                'transport_expectations':{'server_release_id':'fixture-server','compatibility_generation':1,'maximum_age_seconds':60},
                'program_root': 'C:\\Users\\Synthetic\\AppData\\Local\\Programs\\darshan-player',
                'profile_root': 'C:\\Users\\Synthetic\\AppData\\Local\\DARSHAN\\Sites\\' + self.site,
                'runtime_files': self.windows_files, 'target_machine': 'SYNTHETIC-WINDOWS',
                'sid': 'S-1-5-21-111-222-333-1000', 'os_version': '10.0.19045'})}
        self.retained_dir = self.root / 'retained-verified-player-export'
        self.retained_dir.mkdir()
        shutil.copy2(self.windows_assets['windows/retained-setup.exe'], self.retained_dir / 'retained-setup.exe')
        self.retained_manifest = write(self.retained_dir / 'ARTIFACT_MANIFEST.json', {
            **self.manifests['player'], 'releaseId': 'fixture-old-release',
            'files': [{'path': 'retained-setup.exe', 'sha256': h.digest(self.retained_dir / 'retained-setup.exe')}]})
        self.windows_descriptor = write(self.root / 'windows-deployment.json', {'schema_version': 1,
            'site_descriptor': 'site/descriptor.json', 'site': self.site, 'environment': 'staging', 'release': self.release,
            'profile': {'schema': 'fixture-v1', 'compatible_from_schemas': ['fixture-v1'],
                        'config_template': 'windows/config.template.json'},
            'runtime': {'installer': 'windows/' + self.installer.name, 'files': self.windows_files,
                        'uninstaller_sha256': h.digest(self.windows_assets['windows/candidate-uninstaller.exe'])},
            'recovery_report': 'windows/recovery.json'})
        self.simulated_capabilities = {'schema_version': 1, 'status': 'SIMULATED',
            'scope': 'SYNTHETIC_SOURCE_ONLY', 'supported_operations': sorted(h.OPERATIONS), 'unsupported_operations': []}
        self.simulated_lifecycle = {'status':'SIMULATED', 'scope':'SYNTHETIC_SOURCE_ONLY', 'unsupported_cases':[]}
        self.bindings = {'sourceCommit': self.commit, 'implementationFiles': h.implementation_inventory(self.repo),
            'runtimeFiles': h.runtime_inventory(h.implementation_inventory(self.repo)),
            'runtimeCapabilities': self.simulated_capabilities,
            'lifecycleCoverage': self.simulated_lifecycle,
            'componentFiles': {name: h.inventory(path) for name, path in self.components.items()},
            'bundleManifestSha256': h.digest(self.bundle / 'SHA256SUMS.txt'), 'sitePolicySha256': h.digest(self.policy),
            'prerequisitesSha256': h.digest(self.prerequisite_path), 'nativeHelperSha256': h.digest(self.helper),
            'nativeHelperManifestSha256': h.digest(self.helper_manifest), 'windowsInstallerSha256': h.digest(self.installer),
            'linuxEntrypointSha256': h.digest(self.repo / 'deployment/deploy.sh'),
            'siteInputs': {'site/execution.json': h.digest(self.execution_path),
                           'site/execution.json.sig': h.digest(Path(str(self.execution_path) + '.sig')),
                           'site/update-forward-recovery.json':h.digest(self.forward_path),
                           'site/update-forward-recovery.json.sig':h.digest(Path(str(self.forward_path)+'.sig'))},
            'semanticMapping': h.verify_mapping(self.bundle, h.read_json(self.bundle / 'CONFIGURATION_MANIFEST.json'),
                h.read_json(descriptor), h.read_json, h.digest, self.player_config),
            'windowsAssets': {**{name: h.digest(path) for name, path in self.windows_assets.items()},
                              'windows/deployment.json': h.digest(self.windows_descriptor),
                              'windows/retained-artifact-manifest.json': h.digest(self.retained_manifest)}}
        self.receipt = {'schemaVersion': 1, 'kind': 'darshan.handoff-gates.v1', 'siteName': self.site,
            'releaseId': self.release, 'scenario': self.scenario, 'bindings': self.bindings,
            'syntheticOnly': False, 'qualifiedTargets': self.qualified, 'gates': []}
        for gid in h.GATES:
            ids = ['windows-fixture'] if gid.startswith('windows-') else ['linux-fixture']
            if gid == 'offline-closure-v1':
                ids = ['linux-fixture', 'windows-fixture']
            self.receipt['gates'].append({'id': gid, 'status': 'PASS', 'evidenceClass': 'actual',
                'executionScope': 'qualified-target', 'targetIds': ids, 'scenario': self.scenario,
                'inputs': [{'path': 'inputs/evidence/scoped-fixture.json', 'sha256': h.digest(evidence),
                            'classification': 'public-scoped-evidence'}]})
        self.receipt_path = self.root / 'gates.json'
        self.save_receipt()
        self.config = {'schemaVersion': 1, 'contractVersion': 1, 'branch': 'release-01',
            'sourceCommit': self.commit, 'siteName': self.site, 'releaseId': self.release,
            'scenario': self.scenario, 'bundleRoot': str(self.bundle),
            'components': {name: str(path) for name, path in self.components.items()},
            'componentSourceCommits': {name: self.commit for name in self.components}, 'sitePolicy': str(self.policy),
            'nativeHelper': {'path': str(self.helper), 'manifestPath': str(self.helper_manifest)},
            'windowsInstaller': {'path': str(self.installer), 'sha256': h.digest(self.installer), 'kind': 'full-nsis'},
            'prerequisites': str(self.prerequisite_path), 'gateReceipt': str(self.receipt_path),
            'linuxExecution': {'path': str(self.execution_path), 'assets': {}},
            'updateForwardRecovery': {'path':str(self.forward_path)},
            'windowsDeployment': {'path': str(self.windows_descriptor),
                                  'retainedArtifact': {'path': str(self.retained_dir), 'sourceCommit': self.commit,
                                                       'releaseId': 'fixture-old-release'},
                                  'assets': {name: str(path) for name, path in self.windows_assets.items()}}}
        self.config_path = write(self.root / 'config.json', self.config)

    def populate_semantics(self):
        tls = self.root / 'ephemeral-semantic-tls-authority'
        tls.mkdir()
        command(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', tls / 'ca-private',
                 '-out', tls / 'ca.crt', '-subj', '/CN=SYNTHETIC-HANDOFF-CA', '-days', '1',
                 '-addext', 'basicConstraints=critical,CA:TRUE'])
        command(['openssl', 'req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', tls / 'leaf-private',
                 '-out', tls / 'leaf.csr', '-subj', '/CN=SYNTHETIC-LEAF'])
        extensions = write(tls / 'extensions', 'basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:192.0.2.10,DNS:backend.' + self.site + ',DNS:minio.' + self.site + '\n'
            'extendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n')
        command(['openssl', 'x509', '-req', '-in', tls / 'leaf.csr', '-CA', tls / 'ca.crt',
                 '-CAkey', tls / 'ca-private', '-CAcreateserial', '-out', tls / 'leaf.crt',
                 '-days', '1', '-extfile', extensions])
        for cert, key in [('backend/certs/server.crt','backend/certs/server.key'),
                          ('cms/tls/tls.crt','cms/tls/tls.key'), ('data/tls/public.crt','data/tls/private.key'),
                          ('media/tls/media.crt','media/tls/media.key')]:
            for source, relative in [(tls / 'leaf.crt', cert), (tls / 'leaf-private', key)]:
                destination = self.bundle / 'production' / relative
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, destination)
                destination.chmod(0o600)
        for relative in ['backend/certs/transport-ca.crt','cms/tls/transport-ca.crt',
                         'data/tls/CAs/transport-ca.crt','electron/transport-ca.crt']:
            destination = self.bundle / 'production' / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(tls / 'ca.crt', destination)
        values = {'BACKUP_MODE':'APPLICATION_OFFHOST','CMS_PUBLIC_HOST':'192.0.2.10','CMS_HTTPS_PORT':'443','BACKEND_PRIVATE_HOST':'192.0.2.10',
            'BACKEND_DEVICE_HOST':'192.0.2.10','API_HOST_PORT':'3000','MEDIA_PRIVATE_HOST':'192.0.2.10',
            'MEDIA_CONTROL_PORT':'18784','MEDIA_SIGNAL_PORT':'18780','DATA_PRIVATE_HOST':'192.0.2.10','MINIO_HOST_PORT':'9000',
            'CMS_BIND_ADDRESS':'192.0.2.10','BACKEND_BIND_ADDRESS':'192.0.2.10',
            'MEDIA_BIND_ADDRESS':'192.0.2.10','DATA_BIND_ADDRESS':'192.0.2.10'}
        self.semantic_endpoints = {'cms':'https://192.0.2.10','api':'https://192.0.2.10:3000',
            'media':'https://192.0.2.10:18784','object_store':'https://192.0.2.10:9000','live':'wss://192.0.2.10:18780'}
        backend_env = {'SERVER_TLS_ENABLED':'true','TLS_CERT_PATH':'/app/certs/server.crt',
            'TLS_KEY_PATH':'/app/certs/server.key','NODE_EXTRA_CA_CERTS':'/app/certs/transport-ca.crt','PORT':'3000',
            'DATABASE_TLS_ENABLED':'true','DATABASE_CA_CERT_PATH':'/app/certs/transport-ca.crt',
            'MINIO_USE_SSL':'true','MINIO_INTERNAL_URL':'https://192.0.2.10:9000'}
        media_env = {'DARSHAN_MEDIA_TLS_CERT_FILE':'/private/media.crt','DARSHAN_MEDIA_TLS_KEY_FILE':'/private/media.key',
            'DARSHAN_MEDIA_BACKEND_CA_FILE':'/private/site-ca.crt','DARSHAN_MEDIA_SIGNAL_URL':self.semantic_endpoints['live'],
            'DARSHAN_MEDIA_CONTROL_PORT':'18784','DARSHAN_MEDIA_SIGNAL_PORT':'18780'}
        for role, service, ports, volumes, extra in [
            ('backend','api',['192.0.2.10:3000:3000'],['./certs:/run/darshan-input-certs:ro'],{'environment':backend_env}),
            ('cms','cms',['192.0.2.10:443:443'],['./tls:/etc/nginx/tls:ro'],{}),
            ('data','minio',['192.0.2.10:9000:9000'],['./tls:/certs:ro'],{'command':['server','--certs-dir','/certs','/data']}),
            ('media','media',['192.0.2.10:18784:18784','192.0.2.10:18780:18780'],
             ['/etc/darshan/sites/' + self.site + '/live/media:/private:ro'],{'environment':media_env})]:
            directory = self.bundle / 'production' / role
            write(directory / '.env.production', ''.join(key + '=' + value + '\n' for key, value in values.items()))
            write(directory / 'docker-compose.yml', {'services':{service:{'image':'synthetic:never-run',
                'env_file':['.env.production'], 'ports':ports, 'volumes':volumes, **extra}}})
        self.player_config = {'player':{'runtime':{'root':'@PROFILE@'}, 'backend':{'baseUrl':self.semantic_endpoints['api'],
            'socketIoUrl':'wss://192.0.2.10:3000'}, 'transportTls':{'enabled':True,'strictCertificateValidation':True},
            'realtime':{'enabled':True,'signedAuthEnabled':True,'deviceNamespace':'/device'}}}
        write(self.bundle / 'production/electron/config.windows.json', self.player_config)
        write(self.bundle / 'production/cms/www/config/app-config.json', {'cms':{
            'api':{'baseUrl':self.semantic_endpoints['cms']}, 'realtime':{'socketBaseUrl':self.semantic_endpoints['cms']}}})
        write(self.bundle / 'production/media/role.json', {'site':self.site,'release':self.release,
            'control_url':self.semantic_endpoints['media'],
            'witness_url':self.semantic_endpoints['api'] + '/api/v1/internal/live-media-witness'})
        write(self.bundle / 'production/cms/nginx/default.conf', """server {
 listen 443 ssl;
 ssl_certificate /etc/nginx/tls/tls.crt;
 ssl_certificate_key /etc/nginx/tls/tls.key;
 ssl_protocols TLSv1.2 TLSv1.3;
 location /api/v1/ {
  proxy_pass https://192.0.2.10:3000/api/v1/;
  proxy_ssl_server_name on;
  proxy_ssl_name backend.owned-fixture-only;
  proxy_ssl_verify on;
  proxy_ssl_trusted_certificate /etc/nginx/tls/transport-ca.crt;
 }
 location /socket.io/ {
  proxy_pass https://192.0.2.10:3000/socket.io/;
  proxy_ssl_server_name on;
  proxy_ssl_name backend.owned-fixture-only;
  proxy_ssl_verify on;
  proxy_ssl_trusted_certificate /etc/nginx/tls/transport-ca.crt;
 }
 location /objects/ {
  proxy_pass https://192.0.2.10:9000;
  proxy_ssl_server_name on;
  proxy_ssl_name minio.owned-fixture-only;
  proxy_ssl_verify on;
  proxy_ssl_trusted_certificate /etc/nginx/tls/transport-ca.crt;
 }
}
""")
        configuration = h.read_json(self.bundle / 'CONFIGURATION_MANIFEST.json')
        configuration['configuration'] = [{'key':key,'value':value} for key,value in values.items()]
        fingerprint = lambda path: command(['openssl','x509','-in',path,'-noout','-fingerprint','-sha256']).decode().strip().split('=',1)[1]
        configuration['certificateFingerprints'] = {key:fingerprint(tls / 'leaf.crt') for key in ('cms','backend','media','minio')}
        configuration['certificateFingerprints']['transportCa'] = fingerprint(tls / 'ca.crt')
        write(self.bundle / 'CONFIGURATION_MANIFEST.json', configuration)

    def save_receipt(self):
        write(self.receipt_path, self.receipt)
        sign(self.receipt_path, self.gate_key)

    def validate(self):
        # Deliberate in-process unit-test substitution only. Callable availability
        # does not close deliberately incomplete source-owned lifecycle cases.
        def synthetic_only(repo, implementation, operations):
            assert Path(repo) == self.repo and set(operations) == h.OPERATIONS
            assert implementation[h.CAPABILITY_SOURCE] == h.TRUSTED_CAPABILITY_SHA256
            return copy.deepcopy(self.simulated_capabilities)
        def synthetic_lifecycle_only(repo, implementation):
            assert Path(repo) == self.repo
            assert implementation[h.CAPABILITY_SOURCE] == h.TRUSTED_CAPABILITY_SHA256
            return copy.deepcopy(self.simulated_lifecycle)
        with patch.object(h, 'verified_runtime_capabilities', side_effect=synthetic_only), \
             patch.object(h, 'verified_complete_lifecycle', side_effect=synthetic_lifecycle_only):
            return h.validate(self.config_path, self.pub, self.pin, self.gate_pub, self.gate_pin, self.repo)

    def make_closure(self):
        targets, qualified = [], {}
        for tid, os_name, roles, capabilities in (
            ('linux-fixture', 'ubuntu', list(h.ROLES), LINUX_CAPABILITIES),
            ('windows-fixture', 'windows', ['player'], WINDOWS_CAPABILITIES)):
            platform = {'os': os_name, 'version': '24.04' if os_name == 'ubuntu' else '10.0.19045',
                        'architecture': 'amd64' if os_name == 'ubuntu' else 'x64'}
            packages = {rid: {'version': '1.0-fixture', 'architecture': platform['architecture']} for rid in capabilities}
            inventory = write(self.root / (tid + '-inventory.json'), {'platform': platform, 'packages': packages,
                'targetId': tid, 'addresses': ['192.0.2.10' if os_name == 'ubuntu' else '192.0.2.20'],
                'machine': 'SYNTHETIC-WINDOWS' if os_name == 'windows' else 'synthetic-linux',
                'sid': 'S-1-5-21-111-222-333-1000' if os_name == 'windows' else None})
            ihash = h.digest(inventory)
            reqs = [{'id': rid, **packages[rid], 'platform': platform, 'dependencies': [],
                     'provider': {'kind': 'available', 'inventorySha256': ihash, 'installedVersion': '1.0-fixture'}}
                    for rid in sorted(capabilities)]
            targets.append({'id': tid, 'platform': platform, 'roles': roles, 'requirements': reqs,
                            'inventoryPath': inventory.name, 'inventorySha256': ihash})
            qualified[tid] = {'platform': platform, 'roles': roles, 'inventorySha256': ihash}
        return {'schemaVersion': 1, 'kind': 'darshan.offline-prerequisites.v1', 'networkPolicy': 'deny',
                'automaticDowngrade': False, 'targets': targets}, qualified


class CanonicalAssets(unittest.TestCase):
    def test_exact_legacy_copy_provenance_and_builder_closure(self):
        provenance = json.loads((ROOT / 'deployment/assets/ASSET_PROVENANCE.json').read_text())
        self.assertEqual(len(provenance['migrated']), 23)
        for item in provenance['migrated']:
            self.assertEqual(h.digest(ROOT / item['canonicalPath']), item['sha256'])
            self.assertEqual((ROOT / item['canonicalPath']).read_bytes(), (ROOT / item['legacyPath']).read_bytes())
        for name in provenance['consumers']:
            self.assertNotIn('deploy/production/', (ROOT / name).read_text(), name)
        for item in provenance['retainedSharedAssets']:
            self.assertEqual(h.digest(ROOT / item['path']), item['sha256'])


class RuntimeSelection(unittest.TestCase):
    def test_capability_source_mismatch_blocks_before_assessment_or_import(self):
        with tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-capability-source-') as temporary:
            source = Path(temporary) / h.CAPABILITY_SOURCE
            write(source, "raise RuntimeError('UNTRUSTED_SOURCE_MUST_NOT_EXECUTE')\n")
            with patch.object(h, 'assess_runtime_capabilities') as assessment:
                with self.assertRaisesRegex(h.HandoffError, 'MATCHING_GENERATOR_CAPABILITY_SOURCE_REQUIRED'):
                    h.verified_runtime_capabilities(Path(temporary),
                        {h.CAPABILITY_SOURCE: h.TRUSTED_CAPABILITY_SHA256}, h.OPERATIONS)
                assessment.assert_not_called()

    def test_exact_runtime_allowlist_excludes_build_test_producer_and_local_material(self):
        allowed = set(h.RUNTIME_LINUX_FILES) | {'scripts/single-vm/database_fingerprint.py',
                                              'scripts/single-vm/preservation.py',
                                              'scripts/single-vm/legacy_import.py'}
        self.assertIn('deployment/image_archive.py', allowed)
        forbidden = {'deployment/windows/src/DeployPlayer.cs', 'deployment/windows/src/NativeLaunchSecurity.cs',
            'deployment/windows/tests/OwnedQaNsisRehearsal.cs',
            'deployment/package/handoff.py', 'deployment/package/semantic_mapping.py',
            'deployment/contract/test-local.py', 'deployment/recovery/producer.py',
            'deployment/recovery/tests/fixtures.py', 'scripts/export/package-server.sh',
            'scripts/single-vm/repair-replacement-permissions.py', 'scripts/single-vm/preservation.test.py',
            'scripts/single-vm/legacy-import.test.py',
            'deployment/offline/private-signing.pem'}
        source = {name:'a' * 64 for name in allowed | forbidden}
        self.assertEqual(set(h.runtime_inventory(source)), allowed)


class Handoff(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-handoff-tests-')
        cls.fixture = Fixture(cls.temporary.name)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def test_completed_source_coverage_still_requires_actual_qualification(self):
        f = self.fixture
        self.assertEqual(h.verified_complete_lifecycle(f.repo,
            {h.CAPABILITY_SOURCE: h.TRUSTED_CAPABILITY_SHA256}),
            {'status': 'PASS', 'unsupported_cases': []})
        original = copy.deepcopy(f.receipt)
        try:
            f.receipt = copy.deepcopy(original)
            # This one rejection test uses the real source-only assessments,
            # rather than Fixture.validate's explicitly SIMULATED substitutes.
            implementation = {h.CAPABILITY_SOURCE: h.TRUSTED_CAPABILITY_SHA256}
            f.receipt['bindings']['runtimeCapabilities'] = h.verified_runtime_capabilities(
                f.repo, implementation, h.OPERATIONS)
            f.receipt['bindings']['lifecycleCoverage'] = h.verified_complete_lifecycle(
                f.repo, implementation)
            f.receipt['gates'][0]['status'] = 'NOT RUN'
            f.save_receipt()
            # Authentic fixture signatures do not turn unrun acceptance into
            # PASS now that the implemented source case is closed.
            with self.assertRaisesRegex(h.HandoffError,
                    '^REQUIRED_GATE_NOT_ACTUALLY_PASSED:' + f.receipt['gates'][0]['id'] + '$'):
                h.validate(f.config_path, f.pub, f.pin, f.gate_pub, f.gate_pin, f.repo)
        finally:
            f.receipt = original
            f.save_receipt()

    def test_current_unsupported_adapters_block_even_with_signed_actual_pass_claims(self):
        fixture = self.fixture
        self.assertTrue(all(gate['status'] == 'PASS' and gate['evidenceClass'] == 'actual'
                            for gate in fixture.receipt['gates']))
        h.verify_signature(fixture.receipt_path, Path(str(fixture.receipt_path) + '.sig'), fixture.gate_pub)
        # Simulate implementation unavailability explicitly; current lazy adapter
        # registration represents availability, never actual qualification.
        with patch('deployment.capabilities.RUNTIME_ADAPTERS', MappingProxyType({})):
            with self.assertRaisesRegex(h.HandoffError, 'UNSUPPORTED_PUBLIC_RUNTIME_OPERATIONS'):
                h.validate(fixture.config_path, fixture.pub, fixture.pin, fixture.gate_pub, fixture.gate_pin, fixture.repo)

    def test_incomplete_source_case_blocks_authentic_signed_actual_gate_claims(self):
        f = self.fixture
        self.assertEqual(h.assess_runtime_capabilities(h.OPERATIONS)['status'], 'PASS')
        self.assertTrue(all(g['status'] == 'PASS' and g['evidenceClass'] == 'actual' for g in f.receipt['gates']))
        h.verify_signature(f.receipt_path, Path(str(f.receipt_path) + '.sig'), f.gate_pub)
        # Model an unavailable source case explicitly. No signed operator claim
        # may override it, whether other source adapters have since completed.
        with patch('deployment.capabilities.INCOMPLETE_LIFECYCLE_CASES', ('fixture-unimplemented-case',)):
            self.assertEqual(h.assess_complete_lifecycle()['status'], 'BLOCKED')
            with self.assertRaisesRegex(h.HandoffError, 'INCOMPLETE_SOURCE_LIFECYCLE_CASES'):
                h.validate(f.config_path, f.pub, f.pin, f.gate_pub, f.gate_pin, f.repo)

    def test_signed_complete_fixture_validates_and_assembles_once(self):
        fixture = self.fixture
        v = fixture.validate()
        output = fixture.root / 'SYNTHETIC-OUTPUT-NOT-A-RELEASE'
        result = h.generate(v, output, fixture.key)
        self.assertEqual(result['status'], 'ASSEMBLED')
        self.assertFalse((output / 'ephemeral-release-private').exists())
        self.assertEqual(h.inventory(output / 'runtime/bundle'), h.inventory(fixture.bundle))
        h.checksum_manifest(output, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig', fixture.pub,
                            {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
        self.assertEqual(result['independentBootstrapReceipt']['packageManifestSha256'],
                         h.digest(output / 'checksums/PACKAGE_SHA256SUMS.txt'))
        self.assertEqual((output / 'windows' / fixture.installer.name).read_bytes(), fixture.installer.read_bytes())
        self.assertTrue((output / 'offline/linux-fixture-inventory.json').is_file())
        self.assertFalse((output / 'runtime/deployment/deploy.sh').exists())
        for forbidden in ('runtime/deployment/windows', 'runtime/deployment/package',
                          'runtime/deployment/contract/tests', 'runtime/deployment/contract/test-local.py',
                          'runtime/deployment/recovery/producer.py', 'runtime/scripts/export', 'runtime/deployment/assets'):
            self.assertFalse((output / forbidden).exists(), forbidden)
        for path in h.files(output).values():
            self.assertNotIn(b'SYNTHETIC-TEST-LOCAL-SID-AND-PATH-NEVER-SHIP', path.read_bytes())
            self.assertNotIn(b'SYNTHETIC-BUILD-ONLY-NEVER-SHIP', path.read_bytes())
            self.assertNotIn(b'SYNTHETIC-PRODUCER-SIGNING-ONLY-NEVER-SHIP', path.read_bytes())
        self.assertEqual({name: h.digest(output / 'runtime' / name) for name in v['bindings']['runtimeFiles']},
                         v['bindings']['runtimeFiles'])
        self.assertTrue((output / 'runtime/deployment/main.py').is_file())
        for name in ('site/execution.json', 'site/execution.json.sig', 'runtime/deployment/linux.py',
                     'runtime/deployment/image_archive.py', 'runtime/deployment/continuation.py', 'runtime/deployment/recovery/preflight.py',
                     'runtime/scripts/single-vm/legacy_import.py'):
            self.assertTrue((output / name).is_file(), name)
        self.assertTrue((output / 'runtime/scripts/single-vm/preservation.py').is_file())
        with self.assertRaisesRegex(h.HandoffError, 'OUTPUT_ALREADY_EXISTS'):
            h.generate(v, output, fixture.key)

    def test_missing_failed_simulated_and_untargeted_gates_block(self):
        fixture = self.fixture
        original = copy.deepcopy(fixture.receipt)
        mutations = [lambda r: r['gates'].pop(),
            lambda r: r['gates'][5].update(status='NOT RUN'),
            lambda r: r['gates'][5].update(status='SIMULATED'),
            lambda r: r['gates'][5].update(status='FAIL'),
            lambda r: r['gates'][5].update(status='BLOCKED'),
            lambda r: r['gates'][5].update(executionScope='owned-fixtures'),
            lambda r: r['gates'][5].update(targetIds=['linux-fixture']),
            lambda r: r.update(syntheticOnly=True),
            lambda r: r['bindings'].update(nativeHelperSha256='f' * 64)]
        try:
            for mutation in mutations:
                fixture.receipt = copy.deepcopy(original)
                mutation(fixture.receipt)
                fixture.save_receipt()
                with self.subTest(mutation=mutation), self.assertRaises(h.HandoffError):
                    fixture.validate()
        finally:
            fixture.receipt = original
            fixture.save_receipt()

    def test_native_helper_installer_and_recovery_must_match(self):
        fixture = self.fixture
        originals = {path: path.read_bytes() for path in (fixture.helper_manifest, fixture.config_path,
                     fixture.windows_assets['windows/recovery.json'], fixture.retained_manifest)}
        mutations = [lambda: write(fixture.helper_manifest, {**json.loads(originals[fixture.helper_manifest]),
                                                            'executableSha256': 'f' * 64}),
            lambda: write(fixture.config_path, {**fixture.config, 'nativeHelper': {
                'path': 'absent-Deploy-Player.exe', 'manifestPath': str(fixture.helper_manifest)}}),
            lambda: write(fixture.config_path, {**fixture.config, 'windowsInstaller': {
                **fixture.config['windowsInstaller'], 'kind': 'patch-only'}}),
            lambda: write(fixture.windows_assets['windows/recovery.json'], {
                **json.loads(originals[fixture.windows_assets['windows/recovery.json']]), 'status': 'SIMULATED'}),
            lambda: write(fixture.retained_manifest, {**json.loads(originals[fixture.retained_manifest]),
                                                     'sourceCommit': 'f' * 40})]
        for mutation in mutations:
            try:
                mutation()
                with self.subTest(mutation=mutation), self.assertRaises((h.HandoffError, ClosureError)):
                    fixture.validate()
            finally:
                for path, data in originals.items():
                    path.write_bytes(data)

    def test_deployment_commit_can_advance_without_rebuilding_unchanged_apps(self):
        with tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-reuse-apps-') as folder:
            fixture = Fixture(folder)
            app_commit = fixture.commit
            write(fixture.repo / 'deployment/deployment-only-change.txt', 'SYNTHETIC DEPLOYMENT SOURCE CHANGE')
            command(['git', 'add', '.'], fixture.repo)
            command(['git', '-c', 'user.name=Owned Fixture', '-c', 'user.email=fixture@example.invalid',
                     'commit', '-m', 'Synthetic deployment-only revision'], fixture.repo)
            new_commit = command(['git', 'rev-parse', 'HEAD'], fixture.repo).decode().strip()
            fixture.config['sourceCommit'] = new_commit
            manifest = h.read_json(fixture.helper_manifest)
            manifest['sourceCommit'] = new_commit
            write(fixture.helper_manifest, manifest)
            fixture.bindings.update(sourceCommit=new_commit,
                implementationFiles=h.implementation_inventory(fixture.repo),
                runtimeFiles=h.runtime_inventory(h.implementation_inventory(fixture.repo)),
                nativeHelperManifestSha256=h.digest(fixture.helper_manifest))
            fixture.receipt['bindings'] = fixture.bindings
            fixture.save_receipt()
            write(fixture.config_path, fixture.config)
            validated = fixture.validate()
            self.assertNotEqual(new_commit, app_commit)
            self.assertEqual(validated['config']['sourceCommit'], new_commit)
            self.assertEqual(validated['manifests']['player']['sourceCommit'], app_commit)

    def test_external_sidecar_update_remains_explicitly_blocked(self):
        configuration = {'configuration':[{'key':'BACKUP_MODE','value':'EXTERNAL_SIDECAR'}]}
        with self.assertRaisesRegex(h.HandoffError, 'EXTERNAL_SIDECAR_MODE_AWARE_ROLE_PREFLIGHT_NOT_IMPLEMENTED'):
            h.require_supported_recovery_mode(configuration, h.OPERATIONS)
        configuration['configuration'][0]['value'] = 'APPLICATION_OFFHOST'
        h.require_supported_recovery_mode(configuration, h.OPERATIONS)

    def test_sidecar_requires_current_signed_backend_dispatch_and_verifier_closure(self):
        with tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-backend-closure-') as folder:
            bundle = Path(folder)
            backend = bundle / 'production/backend'
            backend.mkdir(parents=True)
            config = {'configuration':[{'key':'BACKUP_MODE','value':'EXTERNAL_SIDECAR'}]}
            write(backend / 'ROLE_MANIFEST.sha256', '')
            with self.assertRaisesRegex(h.HandoffError, 'SIGNED_BACKEND_RECOVERY_RUNTIME_CLOSURE_REQUIRED'):
                h.require_supported_recovery_mode(config, h.OPERATIONS, ROOT, bundle)
            source = (ROOT / 'scripts/bundle/assemble-runtime-bundle.sh').read_text()
            function = source[source.index('write_backend_lifecycle_scripts() {'):source.index('\nwrite_stop_script() {')]
            subprocess.run(['bash', '-c', function + '\nwrite_backend_lifecycle_scripts "$1" .env.production true',
                            'synthetic-backend-render', str(backend)], check=True, capture_output=True,
                           env={**os.environ, 'PLATFORM_ROOT':str(ROOT)})
            for name in ('recovery-preflight.sh', 'upgrade.sh'):
                self.assertEqual((backend / name).read_bytes(), h.canonical_backend_script_bytes(ROOT, name))
            write(backend / 'ROLE_MANIFEST.sha256', ''.join(h.digest(p) + '  ' + n + '\n'
                for n, p in h.files(backend).items() if n != 'ROLE_MANIFEST.sha256'))
            h.require_supported_recovery_mode(config, h.OPERATIONS, ROOT, bundle)
            (backend / 'recovery-preflight.sh').write_text('# fake mode-aware dispatcher\n')
            with self.assertRaisesRegex(h.HandoffError, 'CANONICAL_BACKEND_MODE_DISPATCH_REQUIRED'):
                h.require_supported_recovery_mode(config, h.OPERATIONS, ROOT, bundle)
            (backend / 'recovery-preflight.sh').write_bytes(h.canonical_backend_script_bytes(ROOT, 'recovery-preflight.sh'))
            (backend / 'deployment/recovery/preflight.py').write_text('# stale verifier\n')
            with self.assertRaisesRegex(h.HandoffError, 'CURRENT_BACKEND_RECOVERY_RUNTIME_CLOSURE_REQUIRED'):
                h.require_supported_recovery_mode(config, h.OPERATIONS, ROOT, bundle)

    def test_execution_contract_denies_unbound_or_alternate_payloads(self):
        f = self.fixture
        original = f.execution_path.read_bytes()
        descriptor = h.read_json(f.descriptor_path)
        configuration = h.read_json(f.bundle / 'CONFIGURATION_MANIFEST.json')
        def validate(scenario=None, config=None):
            return h.verified_site_inputs(f.root, config or f.config, descriptor,
                scenario or f.scenario, f.bundle, f.repo, f.pub, configuration)
        self.assertEqual(set(validate()), {'site/execution.json', 'site/execution.json.sig',
            'site/update-forward-recovery.json', 'site/update-forward-recovery.json.sig'})
        mutations = [lambda x: x.update(schema_version=1), lambda x: x.update(descriptor_sha256='f' * 64),
            lambda x: x.update(manager='scripts/alternate-engine.sh'),
            lambda x: x['archives'].update(backend='runtime/bundle/transfer/cms.tgz'),
            lambda x: x.update(backup_mode='EXTERNAL_SIDECAR'),
            lambda x: x.update(admin_password_file='relative-password-file'),
            lambda x: x.update(recovery_requests={'update':{'path':'/approved/request.json','sha256':'bad'}})]
        try:
            for mutate in mutations:
                value = json.loads(original); mutate(value); write(f.execution_path, value); sign(f.execution_path, f.key)
                with self.subTest(mutation=mutate), self.assertRaises(h.HandoffError):
                    validate()
            f.execution_path.write_bytes(original); sign(f.execution_path, f.key)
            with self.assertRaisesRegex(h.HandoffError, 'LINUX_EXECUTION_PROFILE_OR_TOPOLOGY_UNSUPPORTED'):
                validate({**f.scenario, 'topology':'split-vm'})
            with self.assertRaisesRegex(h.HandoffError, 'EXPLICIT_LINUX_EXECUTION_INPUT_REQUIRED'):
                validate(config={**f.config, 'linuxExecution':{'path':str(f.execution_path), 'assets':{'site/secret':str(f.key)}}})
            f.execution_path.write_bytes(original + b' ')
            with self.assertRaisesRegex(h.HandoffError, 'VERIFICATION_COMMAND_FAILED'):
                validate()
        finally:
            f.execution_path.write_bytes(original); sign(f.execution_path, f.key)

    def test_native_plan_v3_rejects_labels_and_wrong_pins_or_roots(self):
        f = self.fixture
        path = f.windows_assets['windows/recovery.json']
        original = path.read_bytes()
        mutations = [lambda x:x.update(status='QUALIFIED'), lambda x:x.update(schema_version=1),
            lambda x:x.update(candidate_installer_sha256='f' * 64),
            lambda x:x.update(candidate_uninstaller='windows/retained-setup.exe'),
            lambda x:x.update(profile_root='C:\\Users\\Other\\profile'),
            lambda x:x.update(original_cached_installer_sha256='ABSENT'),
            lambda x:x.update(installed_record_sha256='not-a-hash')]
        try:
            for mutate in mutations:
                value = json.loads(original); mutate(value); write(path, value)
                with self.subTest(mutation=mutate), self.assertRaises(h.HandoffError):
                    h.verified_windows_adapter(f.repo, f.root, f.config, h.read_json(f.descriptor_path),
                                               f.installer, h.digest(f.installer))
            path.write_bytes(original)
            config = copy.deepcopy(f.config)
            config['windowsDeployment']['assets']['windows/unreferenced-private.key'] = str(f.key)
            with self.assertRaisesRegex(h.HandoffError, 'WINDOWS_UNREFERENCED_ASSET'):
                h.verified_windows_adapter(f.repo, f.root, config, h.read_json(f.descriptor_path),
                                           f.installer, h.digest(f.installer))
        finally:
            path.write_bytes(original)

    def test_forward_recovery_requires_signed_exact_context_and_complete_handoff_input(self):
        f=self.fixture; original=f.forward_path.read_bytes(); saved_config=f.config_path.read_bytes()
        descriptor=h.read_json(f.descriptor_path); configuration=h.read_json(f.bundle/'CONFIGURATION_MANIFEST.json')
        def validate(config=None):
            return h.verified_site_inputs(f.root,config or f.config,descriptor,f.scenario,f.bundle,f.repo,f.pub,configuration)
        try:
            self.assertIn('site/update-forward-recovery.json',validate())
            for mutate in (lambda x:x.update(environment='production'),lambda x:x.update(execution_sha256='f'*64),
                           lambda x:x.update(to_release='different'),lambda x:x.update(strategy='ROLLBACK_WITHOUT_RESTORE'),
                           lambda x:x['object_bounds'].update(max_objects=True),lambda x:x.update(extra='unapproved')):
                value=json.loads(original);mutate(value);write(f.forward_path,value);sign(f.forward_path,f.key)
                with self.subTest(mutation=mutate),self.assertRaises(h.HandoffError):validate()
            f.forward_path.write_bytes(original);sign(f.forward_path,f.key)
            f.forward_path.write_bytes(original+b' ')
            with self.assertRaisesRegex(h.HandoffError,'VERIFICATION_COMMAND_FAILED'):validate()
            f.forward_path.write_bytes(original);sign(f.forward_path,f.key)
            changed=copy.deepcopy(f.config);changed.pop('updateForwardRecovery');write(f.config_path,changed)
            with self.assertRaisesRegex(h.HandoffError,'COMPLETE_HANDOFF_UPDATE_RECOVERY_STRATEGY_REQUIRED'):f.validate()
        finally:
            f.forward_path.write_bytes(original);sign(f.forward_path,f.key);f.config_path.write_bytes(saved_config)

    def test_ordinary_adoption_consumes_exact_native_identity_report(self):
        f=self.fixture;path=f.windows_assets['windows/recovery.json'];original=path.read_bytes()
        config=copy.deepcopy(f.config);recovery=json.loads(original)
        recovery.pop('installed_record_sha256');recovery['adoption_report']='windows/adoption.json'
        report={'schema_version':1,'mode':'EXPLICIT_NATIVE_DISCOVERY',
            'binding':{k:recovery[k] for k in ('sid','site','environment','program_root','profile_root','profile_schema')},
            'full_installer_sha256':h.digest(f.windows_assets['windows/retained-setup.exe']),
            'native_discovery_sha256':'b'*64,
            'launch_security_sha256':'d'*64,
            'identity':{k:'c'*64 for k in ('auth_serial_sha256','device_id_sha256','certificate_der_sha256',
                'private_key_sha256','identity_ca_sha256','credential_sha256','device_state_sha256','cert_meta_sha256')}}
        report['binding']['release']=recovery['from_release']
        asset=f.root/'adoption-native-shape.json'
        config['windowsDeployment']['assets']['windows/adoption.json']=str(asset)
        def validate():
            return h.verified_windows_adapter(f.repo,f.root,config,h.read_json(f.descriptor_path),f.installer,h.digest(f.installer))
        try:
            write(path,recovery);write(asset,report);validate()
            missing=copy.deepcopy(report);missing['identity'].pop('auth_serial_sha256');write(asset,missing)
            with self.assertRaisesRegex(h.HandoffError,'WINDOWS_NATIVE_IDENTITY_BINDINGS_REQUIRED'):validate()
            for value in (None,'ABSENT','d'*63,True):
                invalid=copy.deepcopy(report)
                if value is None:invalid.pop('launch_security_sha256')
                else:invalid['launch_security_sha256']=value
                write(asset,invalid)
                with self.assertRaisesRegex(h.HandoffError,'WINDOWS_SIGNED_NATIVE_ADOPTION_REPORT_REQUIRED'):validate()
        finally:path.write_bytes(original)

    def test_optional_inspection_plan_has_exact_paired_predecessor_scope(self):
        f=self.fixture;descriptor_path=f.windows_descriptor;original=descriptor_path.read_bytes()
        config=copy.deepcopy(f.config);adapter=json.loads(original)
        recovery=h.read_json(f.windows_assets['windows/recovery.json'])
        keys=('sid','site','environment','target_machine','os_version','from_release','profile_schema',
              'program_root','profile_root','retained_installer','runtime_files',
              'original_uninstaller_sha256','preserved_tasks')
        plan={'schema_version':1,**{k:recovery[k] for k in keys}}
        asset=f.root/'inspection-plan.json';name='windows/inspection-plan.json'
        adapter['inspection_plan']=name;config['windowsDeployment']['assets'][name]=str(asset)
        def validate():
            return h.verified_windows_adapter(f.repo,f.root,config,h.read_json(f.descriptor_path),f.installer,h.digest(f.installer))
        try:
            write(descriptor_path,adapter);write(asset,plan)
            self.assertIn(name,validate())
            for mutate in (lambda x:x.update(schema_version=True),lambda x:x.update(from_release='wrong'),
                           lambda x:x.update(sid='wrong'),lambda x:x.update(runtime_files={}),
                           lambda x:x.update(preserved_tasks=['\\foreign']),lambda x:x.update(extra=True)):
                invalid=copy.deepcopy(plan);mutate(invalid);write(asset,invalid)
                with self.assertRaisesRegex(h.HandoffError,'WINDOWS_INSPECTION_PREDECESSOR_SCOPE_MISMATCH'):validate()
            write(asset,plan);adapter['inspection_plan']={};write(descriptor_path,adapter)
            with self.assertRaisesRegex(h.HandoffError,'WINDOWS_PAIRED_INSPECTION_ASSET_REQUIRED'):validate()
            adapter.pop('recovery_report');write(descriptor_path,adapter)
            with self.assertRaisesRegex(h.HandoffError,'COMPLETE_WINDOWS_DESCRIPTOR_REQUIRED'):validate()
        finally:descriptor_path.write_bytes(original)

    def test_managed_launch_policy_binds_only_verified_runtimes_and_transaction_manifests(self):
        f=self.fixture; recovery=h.read_json(f.windows_assets['windows/recovery.json'])
        runtime=h.read_json(f.windows_descriptor)['runtime']; descriptor=h.read_json(f.descriptor_path)
        task='\\DARSHAN-fixture';recovery['managed_tasks']=[{'name':task}]
        retained=h.digest(f.windows_assets['windows/retained-setup.exe'])
        policy={'schema_version':1,**{k:recovery[k] for k in ('sid','site','environment','program_root','profile_root')},
            'managed_task':task,'runtime_sets':[
                {'release':f.release,'full_installer_sha256':h.digest(f.installer),'uninstaller_sha256':runtime['uninstaller_sha256'],'files':runtime['files']},
                {'release':recovery['from_release'],'full_installer_sha256':retained,'uninstaller_sha256':recovery['original_uninstaller_sha256'],'files':recovery['runtime_files']}],
            'transactions':[{'schema_version':1,'transaction_id':'fixture-update','site':f.site,'environment':'staging',
                'sid':recovery['sid'],'release':f.release,'manifest_sha256':'@CURRENT_MANIFEST@','adopt_profile':True}]}
        path=f.root/'managed-launch-fixture.json'
        def validate():h.verified_managed_launch(path,recovery,runtime,h.digest(f.installer),descriptor,retained)
        write(path,policy);validate()
        delegated=copy.deepcopy(policy)
        delegated.update(package_resolution={'schema_version':1,'strategy':'JOURNAL_BOUND_SAME_SCOPE_V1'},
                         retained_installed_record_sha256=recovery['installed_record_sha256'])
        write(path,delegated);validate()
        for mutate in (lambda x:x['package_resolution'].update(schema_version=True),
                       lambda x:x['package_resolution'].update(strategy='UNSIGNED_POINTER'),
                       lambda x:x['package_resolution'].update(path='arbitrary'),
                       lambda x:x.update(retained_installed_record_sha256='4'*64),
                       lambda x:x.update(retained_installed_record_sha256='not-a-pin'),
                       lambda x:x.pop('package_resolution')):
            changed=copy.deepcopy(delegated);mutate(changed);write(path,changed)
            with self.subTest(resolution_mutation=mutate),self.assertRaises(h.HandoffError):validate()
        for mutate in (lambda x:x.update(status='QUALIFIED'),lambda x:x.update(managed_task='\\Unknown'),
                       lambda x:x['runtime_sets'][0]['files'].update({'resources/app.asar':'0'*64}),
                       lambda x:x['transactions'][0].update(release=recovery['from_release']),
                       lambda x:x['transactions'][0].update(adopt_profile=False),
                       lambda x:x['transactions'][0].update(manifest_sha256='unsigned')):
            changed=copy.deepcopy(policy);mutate(changed);write(path,changed)
            with self.subTest(mutation=mutate),self.assertRaises(h.HandoffError):validate()

    def test_signed_continuation_assets_have_exact_context_and_independent_import_pin(self):
        f = self.fixture
        original = f.execution_path.read_bytes()
        descriptor = h.read_json(f.descriptor_path)
        descriptor.update(site='pxe-drdo-single', release='2026-12-11-f3ceb27-single-vm-replacement')
        execution = json.loads(original)
        execution.update({k:descriptor[k] for k in ('site', 'environment', 'release')})
        execution['descriptor_sha256'] = h.canonical_sha256(descriptor)
        execution['model'].update({k:descriptor[k] for k in ('site', 'environment', 'release')})
        hashes = {k:'a' * 64 for k in ('journal','preservation','metadata','site_model','replacement_contract','package_manifest')}
        transaction = 'replacement-20261211-f3ceb27-r2'
        state = '/var/lib/darshan/single-vm/pxe-drdo-single/replacement-transactions/' + transaction
        policy = write(f.root / 'continuation-policy.json', {'schema_version':1, 'kind':'LEGACY_PRE_FENCE_IMPORT',
            'site':descriptor['site'], 'environment':'staging', 'to_release':descriptor['release'],
            'from_release':'2026-12-02-3e8604b-single-vm', 'transaction_id':transaction, 'original_hashes':hashes,
            'allowed_added_fields':['preservation_schema_version','volume_objects','database_fingerprint'],
            'authorization_ref':'SYNTHETIC-ONLY', 'valid_until':'2099-01-01T00:00:00+00:00'})
        sign(policy, f.gate_key)
        value = {'schema_version':1, 'kind':'R2_PRE_FENCE_CONTINUATION',
            **{k:descriptor[k] for k in ('site','environment','release')}, 'from_release':'2026-12-02-3e8604b-single-vm',
            'transaction_id':transaction, 'original_manifest_sha256':'a' * 64,
            'original_package_key_sha256':'7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c',
            'original_state_path':state, 'original_package_path':state + '/package-' + 'a' * 64,
            'original_hashes':hashes, 'import_policy':{'path':'site/import-policy.json',
                'signature_path':'site/import-policy.sig','public_key_path':'site/import-authority.pem',
                'sha256':h.digest(policy),'authority_sha256':f.gate_pin}}
        path = write(f.root / 'continuation.json', value); sign(path, f.key)
        config = {**f.config, 'continuation':{'path':str(path), 'assets':{
            'site/import-policy.json':str(policy), 'site/import-policy.sig':str(policy) + '.sig',
            'site/import-authority.pem':str(f.gate_pub)}}}
        config.pop('updateForwardRecovery',None) # Exact R2 bridge has its own signed historical recovery policy.
        def validate():
            return h.verified_site_inputs(f.root, config, descriptor, f.scenario, f.bundle, f.repo, f.pub,
                                         h.read_json(f.bundle / 'CONFIGURATION_MANIFEST.json'))
        try:
            write(f.execution_path, execution); sign(f.execution_path, f.key)
            self.assertEqual(set(validate()), {'site/execution.json','site/execution.json.sig',
                'site/continuation.json','site/continuation.json.sig','site/import-policy.json',
                'site/import-policy.sig','site/import-authority.pem'})
            value['import_policy']['authority_sha256'] = 'f' * 64
            write(path, value); sign(path, f.key)
            with self.assertRaisesRegex(h.HandoffError, 'CONTINUATION_IMPORT_POLICY_PIN_MISMATCH'):
                validate()
            value['import_policy']['authority_sha256'] = f.gate_pin
            value['original_package_path'] = '/tmp/alternate-engine'
            write(path, value); sign(path, f.key)
            with self.assertRaisesRegex(h.HandoffError, 'CANONICAL_ORIGINAL_R2_PATHS_REQUIRED'):
                validate()
        finally:
            f.execution_path.write_bytes(original); sign(f.execution_path, f.key)

    def test_independent_pins_and_gate_signature_required(self):
        fixture = self.fixture
        with self.assertRaisesRegex(h.HandoffError, 'INDEPENDENT_TRUST_PIN_MISMATCH'):
            h.validate(fixture.config_path, fixture.pub, 'f' * 64, fixture.gate_pub, fixture.gate_pin, fixture.repo)
        original = fixture.receipt_path.read_bytes()
        try:
            fixture.receipt_path.write_bytes(original + b' ')
            with self.assertRaisesRegex(h.HandoffError, 'VERIFICATION_COMMAND_FAILED'):
                fixture.validate()
        finally:
            fixture.receipt_path.write_bytes(original)

    def test_unlisted_bundle_payload_and_dirty_controller_block(self):
        fixture = self.fixture
        extra = write(fixture.bundle / 'hidden-supplement.txt', 'unexpected')
        try:
            with self.assertRaisesRegex(h.HandoffError, 'SIGNED_PAYLOAD_CLOSURE_MISMATCH'):
                fixture.validate()
        finally:
            extra.unlink()
        controller = fixture.repo / 'deployment/deploy.sh'
        original = controller.read_bytes()
        try:
            controller.write_bytes(original + b'# changed\n')
            with self.assertRaises(h.HandoffError):
                fixture.validate()
        finally:
            controller.write_bytes(original)

    def test_synthetic_scope_is_not_public_secret_evidence(self):
        with tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-public-evidence-') as folder:
            path = write(Path(folder) / 'proof.json', {'access_token': 'unacceptable-fixture-value'})
            with self.assertRaisesRegex(h.HandoffError, 'SECRET_IN_PUBLIC_EVIDENCE'):
                h.scan_public_evidence(path)
            write(path, {'status': 'PASS', 'secret': '[redacted]'})
            h.scan_public_evidence(path)

    def test_ignored_untracked_private_input_is_never_implementation_payload(self):
        fixture = self.fixture
        ignored = fixture.repo / 'deployment/ignored-private-input.pem'
        local_ignore = fixture.repo / '.git/info/exclude'
        original_ignore = local_ignore.read_bytes()
        try:
            local_ignore.write_bytes(original_ignore + b'\n/deployment/ignored-private-input.pem\n')
            ignored.write_text('SYNTHETIC SECRET MARKER; NEVER COPY')
            self.assertNotIn('deployment/ignored-private-input.pem', h.implementation_inventory(fixture.repo))
            self.assertEqual(fixture.validate()['bindings']['implementationFiles'], fixture.bindings['implementationFiles'])
        finally:
            ignored.unlink()
            local_ignore.write_bytes(original_ignore)

    def test_atomic_publication_refuses_racing_empty_directory(self):
        with tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-publish-') as folder:
            root = Path(folder)
            source, destination = root / 'prepared', root / 'racing-output'
            source.mkdir()
            write(source / 'receipt', 'synthetic-only')
            destination.mkdir()
            with self.assertRaisesRegex(h.HandoffError, 'OUTPUT_ALREADY_EXISTS'):
                h.publish_noreplace(source, destination)
            self.assertTrue((source / 'receipt').is_file())
            self.assertEqual(list(destination.iterdir()), [])

    def test_checksum_paths_duplicates_links_and_tamper_rejected(self):
        fixture = self.fixture
        with tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-manifest-') as folder:
            root = Path(folder)
            data = write(root / 'payload', 'fixture')
            for body in (h.digest(data) + '  ../escape\n', h.digest(data) + '  payload\n' * 2):
                write(root / 'sums', body)
                sign(root / 'sums', fixture.key)
                with self.assertRaises((h.HandoffError, ClosureError)):
                    h.checksum_manifest(root, 'sums', 'sums.sig', fixture.pub, {'sums', 'sums.sig'})
            signed_tree(root, 'sums', 'sums.sig', fixture.key)
            data.write_text('tampered')
            with self.assertRaisesRegex(h.HandoffError, 'CHECKSUM_MISMATCH'):
                h.checksum_manifest(root, 'sums', 'sums.sig', fixture.pub, {'sums', 'sums.sig'})
            (root / 'link').symlink_to(data)
            with self.assertRaisesRegex(h.HandoffError, 'SYMLINK_FORBIDDEN'):
                h.files(root)


class SemanticMapping(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-semantic-tests-')
        cls.fixture = Fixture(cls.temporary.name)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def verify(self, descriptor=None, configuration=None, template=None):
        fixture = self.fixture
        return h.verify_mapping(fixture.bundle, configuration or h.read_json(fixture.bundle / 'CONFIGURATION_MANIFEST.json'),
            descriptor or h.read_json(fixture.root / 'descriptor.json'), h.read_json, h.digest,
            fixture.player_config if template is None else template)

    def test_compose_external_references_block_before_cli_or_network(self):
        from semantic_mapping import compose
        with tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-compose-include-') as folder:
            directory = Path(folder)
            write(directory / 'docker-compose.yml', 'include: https://example.invalid/never-download.yml\n')
            with self.assertRaisesRegex(h.SemanticError, 'COMPOSE_EXTERNAL_REFERENCE_UNSUPPORTED'):
                compose(directory)

    def test_complete_signed_semantic_fixture_validates(self):
        self.assertEqual(self.fixture.validate()['bindings']['semanticMapping']['family'], 'canonical-direct-backend-v1')

    def test_resigned_descriptor_cannot_turn_direct_api_into_cms_proxy(self):
        fixture = self.fixture
        paths = [fixture.root / 'descriptor.json', fixture.root / 'descriptor.json.sig', fixture.policy,
                 Path(str(fixture.policy) + '.sig'), fixture.execution_path,
                 Path(str(fixture.execution_path) + '.sig'), fixture.forward_path,
                 Path(str(fixture.forward_path) + '.sig')]
        original = {path:path.read_bytes() for path in paths}
        try:
            descriptor = h.read_json(paths[0])
            descriptor['endpoints']['api'] = descriptor['endpoints']['cms']
            descriptor['ports']['api'] = 443
            write(paths[0], descriptor)
            sign(paths[0], fixture.key)
            policy = h.read_json(fixture.policy)
            policy['descriptor']['sha256'] = h.digest(paths[0])
            write(fixture.policy, policy)
            sign(fixture.policy, fixture.key)
            # Keep the other signed authorities coherent so this case reaches
            # the endpoint-family verifier rather than an earlier binding gate.
            execution = h.read_json(fixture.execution_path)
            execution['descriptor_sha256'] = h.canonical_sha256(descriptor)
            write(fixture.execution_path, execution)
            sign(fixture.execution_path, fixture.key)
            strategy = h.read_json(fixture.forward_path)
            strategy.update(descriptor_sha256=h.canonical_sha256(descriptor),
                            execution_sha256=h.digest(fixture.execution_path))
            write(fixture.forward_path, strategy)
            sign(fixture.forward_path, fixture.key)
            with self.assertRaisesRegex(h.SemanticError, 'API_FAMILY_MAPPING_UNSUPPORTED'):
                fixture.validate()
        finally:
            for path,data in original.items(): path.write_bytes(data)

    def test_descriptor_ports_ca_minimum_and_manifest_keys_cannot_disagree(self):
        original = h.read_json(self.fixture.root / 'descriptor.json')
        for name in original['ports']:
            descriptor = copy.deepcopy(original)
            descriptor['ports'][name] += 1
            with self.subTest(endpoint=name), self.assertRaisesRegex(h.SemanticError, 'DESCRIPTOR_CANONICAL_ENDPOINT_MISMATCH'):
                self.verify(descriptor=descriptor)
        descriptor = copy.deepcopy(original)
        descriptor['tls']['ca_sha256'] = 'f' * 64
        with self.assertRaisesRegex(h.SemanticError, 'DESCRIPTOR_TRANSPORT_CA_BYTES_MISMATCH'):
            self.verify(descriptor=descriptor)
        descriptor['tls']['minimum_version'] = 'TLSv1.3'
        with self.assertRaisesRegex(h.SemanticError, 'CANONICAL_TLS_MINIMUM_UNSUPPORTED'):
            self.verify(descriptor=descriptor)
        configuration = h.read_json(self.fixture.bundle / 'CONFIGURATION_MANIFEST.json')
        next(e for e in configuration['configuration'] if e['key'] == 'BACKEND_DEVICE_HOST')['value'] = 'device.example.invalid'
        with self.assertRaisesRegex(h.SemanticError, 'API_FAMILY_MAPPING_UNSUPPORTED'):
            self.verify(configuration=configuration)

    def test_actual_rendered_ports_tls_proxy_clients_and_media_mismatches_block(self):
        fixture = self.fixture
        cases = [
            ('production/backend/.env.production', lambda p: p.write_text(p.read_text().replace('API_HOST_PORT=3000','API_HOST_PORT=3001')),
             'MANIFEST_RENDERED_ENV_MISMATCH'),
            ('production/backend/docker-compose.yml', lambda p: self.edit_json(p, lambda j: j['services']['api'].update(ports=['192.0.2.10:3001:3000'])),
             'RENDERED_SERVICE_PORT_MISMATCH'),
            ('production/backend/docker-compose.yml', lambda p: self.edit_json(p, lambda j: j['services']['api']['environment'].update(SERVER_TLS_ENABLED='false')),
             'BACKEND_RENDERED_TLS_SETTINGS_MISMATCH'),
            ('production/data/docker-compose.yml', lambda p: self.edit_json(p, lambda j: j['services']['minio'].update(volumes=['./tls:/certs:rw'])),
             'RENDERED_TLS_MOUNT_MISMATCH'),
            ('production/media/docker-compose.yml', lambda p: self.edit_json(p, lambda j: j['services']['media']['environment'].update(DARSHAN_MEDIA_SIGNAL_URL='ws://192.0.2.10:18780')),
             'MEDIA_RENDERED_TLS_SETTINGS_MISMATCH'),
            ('production/cms/nginx/default.conf', lambda p: p.write_text(p.read_text().replace('proxy_ssl_verify on;','proxy_ssl_verify off;')),
             'RENDERED_TLS_DIRECTIVE_MISMATCH'),
            ('production/cms/nginx/default.conf', lambda p: p.write_text(p.read_text().replace('https://192.0.2.10:3000/api/v1/','https://192.0.2.10:3443/api/v1/')),
             'RENDERED_TLS_DIRECTIVE_MISMATCH'),
            ('production/electron/config.windows.json', lambda p: self.edit_json(p, lambda j: j['player']['transportTls'].update(strictCertificateValidation=False)),
             'PLAYER_RENDERED_ENDPOINT_OR_TLS_MISMATCH'),
            ('production/cms/www/config/app-config.json', lambda p: self.edit_json(p, lambda j: j['cms']['api'].update(baseUrl='https://192.0.2.10:3000')),
             'CMS_RENDERED_ENDPOINT_MISMATCH'),
            ('production/media/role.json', lambda p: self.edit_json(p, lambda j: j.update(control_url='https://192.0.2.10:18785')),
             'MEDIA_RENDERED_ENDPOINT_MISMATCH')]
        for relative, mutation, reason in cases:
            path = fixture.bundle / relative
            original = path.read_bytes()
            try:
                mutation(path)
                with self.subTest(path=relative,reason=reason), self.assertRaisesRegex(h.SemanticError, reason):
                    self.verify()
            finally:
                path.write_bytes(original)
        template = copy.deepcopy(fixture.player_config)
        template['player']['backend']['baseUrl'] = fixture.semantic_endpoints['cms']
        with self.assertRaisesRegex(h.SemanticError, 'PLAYER_RENDERED_ENDPOINT_OR_TLS_MISMATCH'):
            self.verify(template=template)

    @staticmethod
    def edit_json(path, mutation):
        value = h.read_json(path)
        mutation(value)
        write(path, value)

    def test_certificate_wrong_san_wrong_issuer_and_fingerprint_block(self):
        fixture = self.fixture
        tls = fixture.root / 'ephemeral-semantic-tls-authority'
        extension = write(tls / 'wrong-san.extensions', 'basicConstraints=critical,CA:FALSE\n'
            'subjectAltName=IP:192.0.2.99\nextendedKeyUsage=serverAuth\n')
        wrong = tls / 'wrong-san.crt'
        command(['openssl','x509','-req','-in',tls / 'leaf.csr','-CA',tls / 'ca.crt','-CAkey',tls / 'ca-private',
                 '-CAcreateserial','-out',wrong,'-days','1','-extfile',extension])
        path = fixture.bundle / 'production/cms/tls/tls.crt'
        original = path.read_bytes()
        try:
            path.write_bytes(wrong.read_bytes())
            with self.assertRaisesRegex(h.SemanticError, 'SEMANTIC_VERIFIER_FAILED:openssl'):
                self.verify()
        finally:
            path.write_bytes(original)
        # This unrelated ephemeral authority has the right name/SAN but cannot issue the trusted leaf.
        other_ca = tls / 'unrelated-ca.crt'
        command(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',tls / 'unrelated-ca-private',
                 '-out',other_ca,'-subj','/CN=SYNTHETIC-UNRELATED-CA','-days','1'])
        from semantic_mapping import certificate
        configuration = h.read_json(fixture.bundle / 'CONFIGURATION_MANIFEST.json')
        with self.assertRaisesRegex(h.SemanticError, 'SEMANTIC_VERIFIER_FAILED:openssl'):
            certificate(path,fixture.bundle / 'production/cms/tls/tls.key',other_ca,'192.0.2.10',
                        configuration['certificateFingerprints']['cms'])
        configuration['certificateFingerprints']['backend'] = 'AA:' * 31 + 'AA'
        with self.assertRaisesRegex(h.SemanticError, 'CONFIGURATION_CERTIFICATE_FINGERPRINT_MISMATCH'):
            self.verify(configuration=configuration)


class SensitivePolicy(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-sensitive-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.key = self.root / 'production/backend/certs/device-ca.key'
        self.key.parent.mkdir(parents=True)
        self.certificate = self.key.with_suffix('.crt')
        command(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', self.key,
                 '-out', self.certificate, '-subj', '/CN=SYNTHETIC-DEVICE-ISSUER-ONLY', '-days', '1',
                 '-addext', 'basicConstraints=critical,CA:TRUE'])
        self.key.chmod(0o600)
        self.policy = {'siteName': 'owned-fixture', 'releaseId': 'fixture-r1', 'environment': 'staging',
            'defaultSensitiveDistribution': 'deny', 'sensitiveInputs': [{'role': 'backend',
                'path': 'production/backend/certs/device-ca.key', 'sha256': h.digest(self.key),
                'classification': 'device-issuer-key'}]}
        self.policy['deviceIssuerException'] = {'environment': 'staging', 'role': 'backend',
            'path': 'production/backend/certs/device-ca.key', 'sha256': h.digest(self.key),
            'publicKeySha256': h.private_public_fingerprint(self.key), 'siteName': 'owned-fixture',
            'releaseId': 'fixture-r1'}

    def test_device_issuer_only_exact_explicit_staging_backend(self):
        h.sensitive_policy(self.root, self.policy, 'staging', 'a' * 64)
        for change in ('missing-exception', 'production', 'fingerprint', 'wrong-role'):
            policy = copy.deepcopy(self.policy)
            environment = 'staging'
            if change == 'missing-exception':
                policy.pop('deviceIssuerException')
            elif change == 'production':
                environment = policy['environment'] = 'production'
            elif change == 'fingerprint':
                policy['deviceIssuerException']['publicKeySha256'] = 'f' * 64
            else:
                policy['sensitiveInputs'][0]['role'] = 'cms'
            with self.subTest(change=change), self.assertRaises(h.HandoffError):
                h.sensitive_policy(self.root, policy, environment, 'a' * 64)

    def test_transport_and_release_private_key_identity_always_forbidden(self):
        target = self.key.parent / 'transport-ca.crt'
        shutil.copy2(self.certificate, target)
        with self.assertRaisesRegex(h.HandoffError, 'TRANSPORT_CA_OR_RELEASE_PRIVATE_KEY_FORBIDDEN'):
            h.sensitive_policy(self.root, self.policy, 'staging', 'a' * 64)
        target.unlink()
        with self.assertRaisesRegex(h.HandoffError, 'TRANSPORT_CA_OR_RELEASE_PRIVATE_KEY_FORBIDDEN'):
            h.sensitive_policy(self.root, self.policy, 'staging', h.private_public_fingerprint(self.key))

    def test_renamed_ca_cannot_claim_leaf_key_classification(self):
        renamed = self.key.parent / 'server.key'
        self.key.rename(renamed)
        item = self.policy['sensitiveInputs'][0]
        item.update(path='production/backend/certs/server.key', classification='leaf-key')
        with self.assertRaisesRegex(h.HandoffError, 'CA_PRIVATE_KEY_REQUIRES_DEVICE_EXCEPTION'):
            h.sensitive_policy(self.root, self.policy, 'staging', 'a' * 64)


class Closure(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='darshan-SYNTHETIC-offline-')
        self.addCleanup(self.temporary.cleanup)
        # Only closure construction; no key generation or artifact assembly needed.
        fixture = object.__new__(Fixture)
        fixture.root = Path(self.temporary.name)
        self.manifest, self.qualified = fixture.make_closure()
        self.root = fixture.root

    def test_exact_installed_closure_is_read_only(self):
        before = h.inventory(self.root)
        payloads = validate_closure(self.manifest, self.root, self.qualified)
        self.assertEqual(len(payloads), 2)
        self.assertEqual(before, h.inventory(self.root))

    def test_omitting_qualified_split_target_blocks_with_complete_role_union(self):
        linux, windows = self.manifest['targets']
        self.manifest['targets'] = [windows]
        self.qualified.pop(linux['id'])
        for index, roles in enumerate((['data', 'recovery'], ['valkey'], ['backend'],
                                      ['cms'], ['observability'], ['media'], ['recovery'])):
            target = copy.deepcopy(linux)
            target['id'] = 'split-linux-' + str(index)
            target['roles'] = roles
            installed = json.loads((self.root / linux['inventoryPath']).read_text())
            installed['targetId'] = target['id']
            inventory = write(self.root / (target['id'] + '-inventory.json'), installed)
            target.update(inventoryPath=inventory.name, inventorySha256=h.digest(inventory))
            for req in target['requirements']:
                req['provider']['inventorySha256'] = target['inventorySha256']
            self.manifest['targets'].append(target)
            self.qualified[target['id']] = {key: target[key] for key in ('platform', 'roles', 'inventorySha256')}
        self.assertEqual(len(validate_closure(self.manifest, self.root, self.qualified)), 8)
        self.manifest['targets'].pop()
        self.assertEqual(len([t for t in self.manifest['targets'] if t['platform']['os'] == 'ubuntu']), 6)
        self.assertEqual({role for t in self.manifest['targets'] for role in t['roles']}, set(h.ROLES) | {'player'})
        with self.assertRaisesRegex(ClosureError, 'OFFLINE_TARGET_SET_MISMATCH'):
            validate_closure(self.manifest, self.root, self.qualified)

    def test_required_os_arch_capabilities_dependencies_and_versions(self):
        mutations = [lambda m: m.update(networkPolicy='allow'),
            lambda m: m.update(automaticDowngrade=True),
            lambda m: m['targets'][0]['platform'].update(version='22.04'),
            lambda m: m['targets'][0]['requirements'][0].update(architecture='x64'),
            lambda m: m['targets'][0]['requirements'][0]['provider'].update(installedVersion='0.9'),
            lambda m: m['targets'][0]['requirements'].pop(),
            lambda m: m['targets'][0]['requirements'][0].update(dependencies=[{'id': 'missing', 'version': '1.0'}]),
            lambda m: m['targets'][0]['requirements'][0].update(version='>=1.0'),
            lambda m: m['targets'].pop()]
        for mutation in mutations:
            manifest = copy.deepcopy(self.manifest)
            mutation(manifest)
            with self.subTest(mutation=mutation), self.assertRaises(ClosureError):
                validate_closure(manifest, self.root, self.qualified)

    def test_exact_offline_native_package_metadata_and_payload(self):
        target = self.manifest['targets'][0]
        req = next(r for r in target['requirements'] if r['id'] == 'jq')
        payload = write(self.root / 'ubuntu-24.04/amd64/jq.deb', 'SYNTHETIC DEB FIXTURE ONLY')
        meta = write(self.root / 'ubuntu-24.04/amd64/jq.metadata.json', {key: req[key] for key in
                     ('id', 'version', 'architecture', 'platform', 'dependencies')})
        req['provider'] = {'kind': 'offline', 'path': str(payload.relative_to(self.root)), 'sha256': h.digest(payload),
                           'metadataPath': str(meta.relative_to(self.root)), 'metadataSha256': h.digest(meta), 'format': 'deb'}
        self.assertEqual(len(validate_closure(self.manifest, self.root, self.qualified)), 4)
        payload.write_text('changed')
        with self.assertRaisesRegex(ClosureError, 'OFFLINE_PAYLOAD_CHECKSUM_MISMATCH'):
            validate_closure(self.manifest, self.root, self.qualified)

    def test_docker_existing_store_cannot_be_silently_changed(self):
        req = next(r for r in self.manifest['targets'][0]['requirements'] if r['id'] == 'docker-engine')
        req['version'] = '0.1-old-engine'
        with self.assertRaisesRegex(ClosureError, 'EXISTING_DOCKER_ENGINE_VERSION_CHANGE_BLOCKED'):
            validate_closure(self.manifest, self.root, self.qualified)


if __name__ == '__main__':
    unittest.main()

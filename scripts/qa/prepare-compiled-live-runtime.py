#!/usr/bin/env python3
"""Prepare private actual-image API/worker launch inputs. Never launches containers.
Root coordinates the existing owned runtime and consumes the generated argv only
when its source, protected time, fixture and resource gates are ready.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

OWNER = 'site-time-compiled-runtime-qa-v1'
REPO = Path(__file__).resolve().parents[2]
SECRETS = ('DATABASE_URL', 'JWT_SECRET', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY',
           'VALKEY_URL', 'REDIS_URL', 'OBSERVABILITY_METRICS_BEARER_TOKEN',
           'BACKUP_OFFHOST_ACCESS_KEY', 'BACKUP_OFFHOST_SECRET_KEY')
CERTS = ('TLS_CERT_PATH', 'TLS_KEY_PATH', 'CA_CERT_PATH', 'CA_KEY_PATH',
         'DATABASE_CA_CERT_PATH', 'VALKEY_CA_CERT_PATH')
LABEL = 'com.darshan.qa.owner=site-time-local-live-20261129'
TRUSTED_FIXTURE = Path('/tmp/darshan-native-windows-qa-iwh7n1i3')


def protected_file(path):
    path = Path(path)
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid not in (0, 1000) or info.st_mode & 0o022:
        raise ValueError('Expected protected regular input file (contents omitted)')
    return path


def validate_protected_mount(path, backend):
    """Only the exact provisioned backend leaf may be owned by node (1000)."""
    path = Path(path)
    backend = Path(backend)
    if not path.is_absolute() or '..' in path.parts or str(path) in ('/', '/run', '/etc', '/tmp'):
        raise ValueError('Unsafe external protected mount')
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode):
        raise ValueError('Symlink external mount rejected')
    if path == backend:
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 1000 or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError('Exact backend mount must be the provisioned node-owned 0700 directory')
    elif info.st_uid != 0 or info.st_mode & 0o022 or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
        raise ValueError('Time and authority mounts must remain protected and root-owned')
    for parent in path.parents:
        ancestor = parent.lstat()
        if not stat.S_ISDIR(ancestor.st_mode) or ancestor.st_uid != 0 or ancestor.st_mode & 0o022:
            raise ValueError('External mount ancestors must be real protected root-owned directories')


def read_env(path):
    values = {}
    for line in protected_file(path).read_text().splitlines():
        if not line or line.startswith('#'):
            continue
        key, value = line.split('=', 1)
        if not re.fullmatch(r'[A-Z_][A-Z0-9_]*', key) or key in values or '\x00' in value:
            raise ValueError('Invalid or duplicate environment key')
        values[key] = value
    return values


def write_private(path, data):
    with path.open('x') as stream:
        stream.write(data)
    path.chmod(0o600)


def copy_private(source, destination):
    data = protected_file(source).read_bytes()
    with destination.open('xb') as stream:
        stream.write(data)
    destination.chmod(0o600)
    return hashlib.sha256(data).hexdigest()


def read_playback_witness(env, state):
    source = env.get('DARSHAN_PLAYBACK_AUTHORITY_FILE')
    if not source:
        return None
    expected = TRUSTED_FIXTURE / 'authority' / 'witness.json'
    if Path(state.get('fixture', '')) != TRUSTED_FIXTURE or source != str(expected):
        raise ValueError('Playback witness must be the exact approved fixture input')
    # Copy a root-owned regular leaf; never bind its user-owned /tmp ancestors.
    # O_NOFOLLOW prevents replacing the leaf with a symlink during preparation.
    for parent in expected.parents:
        if parent.is_symlink() or not parent.is_dir():
            raise ValueError('Playback witness ancestor symlink rejected')
    descriptor = os.open(expected, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 or info.st_size > 65536:
            raise ValueError('Playback witness must remain a bounded protected root-owned regular file')
        with os.fdopen(descriptor, 'rb', closefd=False) as stream:
            data = stream.read(65537)
    finally:
        os.close(descriptor)
    if len(data) > 65536 or not isinstance(json.loads(data), dict):
        raise ValueError('Bounded existing JSON witness required')
    return {'source': expected, 'data': data, 'sha256': hashlib.sha256(data).hexdigest(),
            'generation': json.loads(data).get('generation'), 'device': info.st_dev, 'inode': info.st_ino}


def prepare_role(role, env, state, output, image):
    if env.get('NODE_ENV') != 'production' or env.get('DATABASE_TLS_ENABLED') != 'true':
        raise ValueError('Actual production and certificate-verifying database TLS required')
    if env.get('DARSHAN_CONFIG_FILE') or env.get('SIGNHEX_CONFIG_FILE'):
        raise ValueError('Unexpected config selector: do not silently bypass file-config mapping')
    extra_ca = env.get('NODE_EXTRA_CA_CERTS')
    if extra_ca and extra_ca != env.get('CA_CERT_PATH'):
        raise ValueError('NODE_EXTRA_CA_CERTS must be the exact approved site CA input')
    witness = read_playback_witness(env, state)
    directory = output / role
    directory.mkdir(mode=0o700)
    for name in ('certs', 'secrets', 'worker-secrets', 'playback-authority'):
        (directory / name).mkdir(mode=0o700)
    copied = []
    if witness:
        destination = directory / 'playback-authority' / 'witness.json'
        with destination.open('xb') as stream:
            stream.write(witness['data'])
        destination.chmod(0o644)
        after = read_playback_witness(env, state)
        if (after['sha256'], after['device'], after['inode']) != (witness['sha256'], witness['device'], witness['inode']):
            raise ValueError('Original playback witness changed during copy; preserve output and retry deliberately')
        env['DARSHAN_PLAYBACK_AUTHORITY_FILE'] = '/run/darshan-playback-authority/witness.json'
        copied.append({'key': 'DARSHAN_PLAYBACK_AUTHORITY_FILE', 'sha256': witness['sha256'],
                       'generation': witness['generation'], 'kind': 'root-owned-authority-witness', 'original_unchanged': True,
                       'copied_uid': destination.stat().st_uid, 'copied_mode': oct(stat.S_IMODE(destination.stat().st_mode))})
    for key in CERTS:
        if not env.get(key):
            continue
        suffix = '.key' if 'KEY_PATH' in key else '.crt'
        name = key.lower() + suffix
        digest = copy_private(env[key], directory / 'certs' / name)
        env[key] = '/app/certs/' + name
        copied.append({'key': key, 'sha256': digest, 'kind': 'certificate-or-key'})
    if extra_ca:
        env['NODE_EXTRA_CA_CERTS'] = env['CA_CERT_PATH']
    for key in SECRETS:
        if env.get(key):
            raise ValueError('Direct credential rejected: ' + key)
        source = env.get(key + '_FILE')
        if not source:
            continue
        kind = 'worker-secrets' if key.startswith('BACKUP_OFFHOST_') else 'secrets'
        name = key.lower() + '.secret'
        digest = copy_private(source, directory / kind / name)
        env[key + '_FILE'] = '/run/' + kind + '/' + name
        copied.append({'key': key + '_FILE', 'sha256': digest, 'kind': kind})
    if not copied or not any(row['kind'] == 'secrets' for row in copied):
        raise ValueError('Protected credentials and certificates must be supplied')
    env.update(NPM_CONFIG_OFFLINE='true', NPM_CONFIG_UPDATE_NOTIFIER='false',
               DARSHAN_CONTAINER_ROLE=role, DARSHAN_PROCESS_ROLE=role,
               DARSHAN_RUNTIME_CONTAINER='true', PATH='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin')
    if role == 'worker':
        env.update(HOME='/tmp/darshan-worker-home', XDG_CONFIG_HOME='/tmp/darshan-worker-home/.config',
                   XDG_CACHE_HOME='/tmp/darshan-worker-home/.cache', TMPDIR='/tmp',
                   DARSHAN_EXPECTED_WORKER_UID='1000', DARSHAN_EXPECTED_WORKER_GID='1000')
    write_private(directory / 'runtime.env', ''.join(key + '=' + value + '\n' for key, value in sorted(env.items())))
    argv = ['docker', 'run', '--pull=never', '-d', '--name', 'darshan-owned-live-' + role + '-20261129',
            '--label', LABEL, '--restart=no', '--user', '0:0', '--network=host', '--cpus=0.75',
            '--memory=512m', '--pids-limit=' + ('160' if role == 'worker' else '128'), '--read-only',
            '--tmpfs', '/tmp:mode=1777,size=96m', '--env-file', str(directory / 'runtime.env')]
    for name, target in (('certs', '/run/darshan-input-certs'), ('secrets', '/run/darshan-input-secrets')):
        argv += ['-v', str(directory / name) + ':' + target + ':ro']
    if witness:
        argv += ['-v', str(directory / 'playback-authority' / 'witness.json') + ':/run/darshan-playback-authority/witness.json:ro']
    for target in ('/app/certs', '/run/secrets', '/run/darshan-bootstrap', '/run/darshan-evidence'):
        argv += ['--tmpfs', target + ':mode=0700,uid=0,gid=0,size=8m']
    if role == 'worker':
        argv += ['-v', str(directory / 'worker-secrets') + ':/run/darshan-input-worker-secrets:ro',
                 '--tmpfs', '/run/worker-secrets:mode=0700,uid=0,gid=0,size=4m',
                 '--tmpfs', '/var/lib/darshan-worker:mode=0700,uid=1000,gid=1000,size=64m']
    # These are the already-provisioned protected production contracts. Keep
    # original absolute paths and permissions; never bake them into an image.
    mounts = set(state['time_mounts'])
    backend = Path(state['private_root']) / 'backend'
    mounts.add(str(backend))
    for mount in sorted(mounts):
        path = Path(mount)
        validate_protected_mount(path, backend)
        argv += ['-v', mount + ':' + mount + ':ro']
    # Deliberately no --entrypoint or /app source/dependency bind mount. The
    # unchanged runtime entrypoint copies protected inputs and drops to node.
    argv += [image, 'npm', 'run', 'start:' + role]
    write_private(directory / 'argv.json', json.dumps(argv, indent=2) + '\n')
    return {'role': role, 'argv': str(directory / 'argv.json'), 'copied_inputs': copied,
            'entrypoint': 'original-image-entrypoint-root-copy-then-setpriv-node', 'started': False}


def assert_preparable_state(state, source, existing):
    if state.get('source_commit') != source:
        raise ValueError('Matching frozen source required')
    status = state.get('status')
    if status == 'PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING':
        if state.get('containers') != []:
            raise ValueError('Fresh prepared runtime must have no recorded container launches')
    elif status != 'STOPPED_EVIDENCE_RETAINED':
        raise ValueError('Matching stopped or fresh prepared owned runtime required')
    for role in ('api', 'worker', 'media'):
        info = existing('darshan-owned-live-' + role + '-20261129')
        if info is None:
            continue
        if info['Config'].get('Labels', {}).get('com.darshan.qa.owner') != 'site-time-local-live-20261129':
            raise ValueError('Existing role name has different ownership; preserve it')
        if info['State']['Running']:
            raise ValueError('Owned role is still running; preparation refused')


def existing_container(name):
    # Successful exact-name inventory is the absence proof. Docker's inspect
    # missing-object error casing/text varies by engine and locale; never use
    # that text to distinguish absence from an unavailable daemon.
    listing = subprocess.run(['docker', 'container', 'ls', '--all', '--filter',
                              'name=^/' + name + '$', '--format', '{{.Names}}'],
                             capture_output=True, timeout=20)
    if listing.returncode != 0:
        raise ValueError('Container inventory unavailable; preparation refused')
    names = listing.stdout.decode().splitlines()
    if not names:
        return None
    if names != [name]:
        raise ValueError('Ambiguous exact-name container inventory')
    result = subprocess.run(['docker', 'inspect', name], capture_output=True, timeout=20)
    if result.returncode != 0:
        raise ValueError('Existing container inspection failed; preparation refused')
    rows = json.loads(result.stdout)
    if len(rows) != 1 or rows[0].get('Name') != '/' + name:
        raise ValueError('Ambiguous existing container inspection')
    return rows[0]


def verify_server_source(server_source, combined_source):
    if not re.fullmatch('[a-f0-9]{40}', server_source) or not re.fullmatch('[a-f0-9]{40}', combined_source):
        raise ValueError('Exact server and combined commit identities required')
    git = ['git', '-c', 'safe.directory=' + str(REPO), '-C', str(REPO)]
    # Whole tracked component, including scripts/schema/tests/config. Never
    # substitute a selective list that could miss a packaged runtime input.
    comparison = git + ['diff', '--exit-code', server_source, combined_source, '--', 'darshan-server']
    if subprocess.run(comparison, capture_output=True, timeout=20).returncode != 0:
        raise ValueError('Server component differs from compiled image source; rebuild required')
    clean = git + ['diff', '--exit-code', combined_source, '--', 'darshan-server']
    if subprocess.run(clean, capture_output=True, timeout=20).returncode != 0:
        raise ValueError('Server working tree differs from frozen combined source')
    trees = [subprocess.check_output(git + ['rev-parse', commit + ':darshan-server'], timeout=20).decode().strip()
             for commit in (server_source, combined_source)]
    if trees[0] != trees[1] or not re.fullmatch('[a-f0-9]{40}', trees[0]):
        raise ValueError('Exact server tree equality proof unavailable')
    return {'status': 'IDENTICAL_ENTIRE_TRACKED_SERVER_TREE', 'server_source_commit': server_source,
            'combined_source_commit': combined_source, 'server_tree_sha1': trees[0],
            'combined_server_tree_sha1': trees[1], 'comparison_argv': comparison,
            'comparison_exit_code': 0, 'working_tree_comparison_exit_code': 0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--site', type=Path, default=Path('/etc/darshan/sites/owned-local-live-20261129'))
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--source', required=True)
    parser.add_argument('--server-source', help='Exact image build source; entire server tree must equal combined --source')
    parser.add_argument('--image', required=True)
    args = parser.parse_args()
    if os.geteuid() != 0 or not re.fullmatch('[a-f0-9]{40}', args.source) or not re.fullmatch('sha256:[a-f0-9]{64}', args.image):
        raise ValueError('Root and exact source/image identities required')
    if args.output.parent != Path('/run') or not args.output.name.startswith('darshan-compiled-runtime-qa-') or args.output.exists():
        raise ValueError('New exact owned /run directory required')
    state_path = protected_file(args.site / 'runtime-state.json')
    if state_path.stat().st_uid != 0:
        raise ValueError('Owned runtime state must remain root-owned')
    validate_protected_mount(state_path, args.site / 'private' / 'backend')
    state = json.loads(state_path.read_text())
    if Path(state['private_root']) != args.site / 'private':
        raise ValueError('Backend path must belong to the exact protected site')
    assert_preparable_state(state, args.source, existing_container)
    server_source = args.server_source or args.source
    server_equality = verify_server_source(server_source, args.source)
    image = json.loads(subprocess.check_output(['docker', 'image', 'inspect', args.image], timeout=20))[0]
    if image['Id'] != args.image or image['Config']['Labels'].get('org.opencontainers.image.revision') != server_source:
        raise ValueError('Compiled image/source label mismatch')
    if image['Config']['Entrypoint'] != ['/usr/local/bin/darshan-runtime-entrypoint']:
        raise ValueError('Actual production runtime entrypoint required')
    args.output.mkdir(mode=0o700)
    manifest = {'owner': OWNER, 'source_commit': args.source, 'image_source_commit': server_source,
                'server_tree_equality': server_equality, 'image_id': args.image,
                'status': 'PREPARED_NOT_STARTED', 'scope': 'Private owned fixture launcher inputs only; no runtime or acceptance claims', 'roles': []}
    write_private(args.output / 'ownership.json', json.dumps({'owner': OWNER, 'output': str(args.output)}) + '\n')
    for role in ('api', 'worker'):
        manifest['roles'].append(prepare_role(role, read_env(args.site / (role + '.env')), state, args.output, args.image))
        witness_copy = args.output / role / 'playback-authority' / 'witness.json'
        if witness_copy.exists():
            info = witness_copy.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o644:
                raise ValueError('Prepared ordinary witness must remain root-owned 0644')
    write_private(args.output / 'preparation.private.json', json.dumps(manifest, indent=2) + '\n')
    print(json.dumps({'status': manifest['status'], 'image_id': args.image, 'source_commit': args.source,
                      'image_source_commit': server_source, 'server_tree_equality': server_equality['status'],
                      'output': str(args.output), 'roles': ['api', 'worker'], 'started': False}))


if __name__ == '__main__':
    main()

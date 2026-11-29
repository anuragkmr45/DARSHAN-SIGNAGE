#!/usr/bin/env python3
"""Prepare current-source runtime images from verified cached inputs; no downloads.
Default is inventory only. --stage copies owned contexts; --build additionally builds.
Image export/production deployment is deliberately a separate qualified action.
"""
import argparse, datetime, hashlib, json, os, pathlib, shutil, subprocess, sys, time

ROOT = pathlib.Path(__file__).resolve().parents[2]
BASES = {
    'server': 'sha256:c5a5ab47776994b6aea508e1265eb54e6d5f3702c17e3aed25a0aae3ca80f77b',
    'media': 'sha256:679ece0b1576e184547661d38f502d11ddd337b1e39cd221e40bd2dfd2c440e5',
    'cms': 'sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10',
}
OWNER = 'darshan-offline-runtime-images-qa-v1'
DEADLINE = None

def remaining():
    if DEADLINE is None: return None
    value = DEADLINE - time.time()
    if value <= 0: raise TimeoutError('Execution deadline reached; preserve partial owned output')
    return value

def run(args, **kwargs):
    return subprocess.run(list(map(str, args)), check=True, timeout=remaining(), **kwargs)

def capture(args, **kwargs):
    return subprocess.check_output(list(map(str, args)), timeout=remaining(), **kwargs).decode().strip()

def sha(path):
    with open(path, 'rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def save(path, data):
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, indent=2) + '\n')
    os.replace(tmp, path)

def files(root):
    rows = []
    for p in sorted(root.rglob('*')):
        if p.is_symlink():
            target = p.resolve()
            if not target.is_relative_to(root.resolve()):
                raise ValueError('External context symlink: ' + str(p))
            rows.append({'path': p.relative_to(root).as_posix(), 'symlink': os.readlink(p)})
        elif p.is_file():
            rows.append({'path': p.relative_to(root).as_posix(), 'bytes': p.stat().st_size, 'sha256': sha(p)})
    return rows

def copy_directory(source, destination):
    if not source.is_dir() or source.is_symlink():
        raise ValueError('Expected actual directory: ' + str(source))
    shutil.copytree(source, destination, symlinks=True)

def verify_metadata(component, modules):
    lock = json.loads((ROOT / component / 'package-lock.json').read_text())
    checked = 0
    for rel, entry in lock['packages'].items():
        if not rel or entry.get('dev') or not entry.get('version'):
            continue  # npm lock placeholders have no actual versioned package.
        path = modules.parent / rel / 'package.json'
        if not path.exists() and entry.get('optional'):
            continue
        if not path.exists() or json.loads(path.read_text())['version'] != entry['version']:
            raise ValueError('Installed dependency does not match lock: ' + rel)
        checked += 1
    return checked

def clean_runtime_dependencies(modules):
    # Match the current production Dockerfile's source/map removal in THIS copy.
    for name in ('.vite', '.cache'):
        p = modules / name
        if p.exists():
            if p.is_symlink(): p.unlink()
            else: shutil.rmtree(p)
    for p in modules.rglob('*'):
        if p.is_file() and not p.is_symlink() and p.suffix in ('.ts', '.tsx', '.map'):
            p.unlink()

def stage_server(context, node, npm_cli):
    component = ROOT / 'darshan-server'
    for rel in ('dist-production', 'dist-cli'):
        source = component / rel
        if not source.is_dir() or not any(source.rglob('*.js')):
            raise ValueError('Run actual current npm run build:production first: ' + rel)
        copy_directory(source, context / ('dist' if rel == 'dist-production' else rel))
    copy_directory(component / 'drizzle', context / 'drizzle')
    shutil.copyfile(component / 'docker/runtime-entrypoint.sh', context / 'runtime-entrypoint.sh')
    runtime = subprocess.check_output([str(node), 'scripts/build-production-package.mjs'], cwd=component, timeout=remaining())
    json.loads(runtime)
    (context / 'package.json').write_bytes(runtime)
    deps = context.parent / 'server-prod-dependencies'
    deps.mkdir()
    for rel in ('package.json', 'package-lock.json'):
        shutil.copyfile(component / rel, deps / rel)
    copy_directory(component / 'node_modules', deps / 'node_modules')
    # npm requires separate config paths; neither may read the host configuration.
    user_config = deps / 'empty-user.npmrc'; user_config.write_text('')
    global_config = deps / 'empty-global.npmrc'; global_config.write_text('')
    # Never use the host npm cache/config, never lifecycle scripts or network.
    env = dict(os.environ, NODE_OPTIONS='--max-old-space-size=384', npm_config_offline='true')
    run([node, npm_cli, 'prune', '--omit=dev', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
         '--userconfig', user_config, '--globalconfig', global_config, '--cache', deps / 'owned-npm-cache'], cwd=deps, env=env)
    count = verify_metadata('darshan-server', deps / 'node_modules')
    clean_runtime_dependencies(deps / 'node_modules')
    shutil.move(str(deps / 'node_modules'), context / 'node_modules')
    return {'production_dependency_version_metadata_checked': count, 'production_build': 'Caller must bind actual source-frozen build log separately'}

def dockerfile(component, source):
    label = f'LABEL org.opencontainers.image.revision="{source}" com.darshan.qa.owner="{OWNER}"\n'
    prefix = f'FROM {BASES[component]}\nWORKDIR /app\n' + label
    if component == 'server':
        return prefix + '''RUN rm -rf /app && mkdir -p /app
COPY package.json /app/package.json
COPY node_modules /app/node_modules
COPY dist /app/dist
COPY dist-cli /app/dist-cli
COPY drizzle /app/drizzle
COPY runtime-entrypoint.sh /usr/local/bin/darshan-runtime-entrypoint
RUN chmod 0755 /usr/local/bin/darshan-runtime-entrypoint && mkdir -p /app/logs /app/tmp && chown -R node:node /app
ENV DARSHAN_RUNTIME_CONTAINER=true
ENTRYPOINT ["/usr/local/bin/darshan-runtime-entrypoint"]
CMD ["npm","start"]
'''
    if component == 'media':
        return prefix + '''RUN find /app -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
COPY package.json package-lock.json /app/
COPY src /app/src
ENV NODE_ENV=production
CMD ["node","src/supervisor.js"]
'''
    return prefix + '''RUN rm -rf /usr/share/nginx/html/* /usr/share/nginx/html/.[!.]* /usr/share/nginx/html/..?*
COPY dist/ /usr/share/nginx/html/
COPY default.conf.template /etc/nginx/templates/default.conf.template
'''

def main():
    global DEADLINE
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--source', required=True)
    ap.add_argument('--output', type=pathlib.Path, required=True)
    ap.add_argument('--deadline-utc', help='Hard UTC execution stop, e.g.2026-11-29T11:18:00Z')
    ap.add_argument('--stage', action='store_true')
    ap.add_argument('--build', action='store_true')
    ap.add_argument('--node', type=pathlib.Path, default=pathlib.Path('/home/hexmon/.nvm/versions/node/v20.20.2/bin/node'))
    ap.add_argument('--npm-cli', type=pathlib.Path, default=pathlib.Path('/home/hexmon/.nvm/versions/node/v20.20.2/lib/node_modules/npm/bin/npm-cli.js'))
    args = ap.parse_args()
    if args.deadline_utc:
        stamp = datetime.datetime.fromisoformat(args.deadline_utc.replace('Z', '+00:00'))
        if stamp.tzinfo is None: raise ValueError('Timezone-qualified deadline required')
        DEADLINE = stamp.timestamp(); remaining()
    head = capture(['git', '-C', ROOT, 'rev-parse', 'HEAD'])
    if len(args.source) != 40 or any(c not in '0123456789abcdef' for c in args.source): raise ValueError('Exact frozen source commit required')
    source = capture(['git', '-C', ROOT, 'rev-parse', '--verify', args.source + '^{commit}'])
    if source != args.source: raise ValueError('Exact frozen source commit required')
    if args.build and not args.stage: raise ValueError('--build requires explicit --stage')
    output = args.output.absolute()
    if output.exists(): raise ValueError('Existing output is preserved; choose a NEW owned directory')
    if output.is_relative_to(ROOT / 'darshan-server') or output.is_relative_to(ROOT / 'darshan-media') or output.is_relative_to(ROOT / 'darshan-cms'):
        raise ValueError('Output must not overlap component inputs')
    # Read tracked runtime inputs only; permitted fixture/AGENTS edits are unrelated.
    inputs = ['darshan-server/src', 'darshan-server/scripts', 'darshan-server/drizzle', 'darshan-server/package.json', 'darshan-server/package-lock.json', 'darshan-server/docker/runtime-entrypoint.sh', 'darshan-server/tsconfig.json', 'darshan-server/Dockerfile', 'darshan-server/tsconfig.production.json', 'darshan-server/tsconfig.production-cli.json', 'darshan-media/Dockerfile', 'darshan-media/src', 'darshan-media/package.json', 'darshan-media/package-lock.json', 'darshan-cms/vite.config.ts', 'darshan-cms/tsconfig.json', 'darshan-cms/tsconfig.app.json', 'darshan-cms/tailwind.config.ts', 'darshan-cms/postcss.config.js', 'darshan-cms/index.html', 'deploy/production/docker/cms/Dockerfile', 'darshan-cms/src', 'darshan-cms/public', 'darshan-cms/package.json', 'darshan-cms/package-lock.json', 'deploy/production/docker/cms/nginx/default.conf.template']
    run(['git', '-C', ROOT, 'diff', '--quiet', source, '--', *inputs])
    runtime_paths = capture(['git', '-C', ROOT, 'ls-files', '--', *inputs]).splitlines()
    output.mkdir(parents=True, mode=0o700)
    save(output / 'ownership.json', {'owner': OWNER, 'source_commit': source, 'workspace_head': head, 'output': str(output)})
    manifest = {'schema_version': 1, 'owner': OWNER, 'source_commit': source, 'workspace_head': head, 'phase': 'INVENTORY_ONLY', 'downloads': False, 'deployment': 'NOT_AUTHORIZED_OR_EXECUTED', 'bases': {}, 'source_inputs': [{'path': p, 'sha256': sha(ROOT / p)} for p in runtime_paths], 'contexts': {}, 'images': {}, 'execution_deadline_utc': args.deadline_utc, 'qualification': 'PENDING; build is not deployment/native/site acceptance', 'cms_runtime_config': 'Current default static config is development; actual production compose must mount reviewed site-specific CMS_RUNTIME_CONFIG_SOURCE. No private config/CA/key is baked here.'}
    for component, image in BASES.items():
        info = json.loads(capture(['docker', 'image', 'inspect', image]))[0]
        if info['Id'] != image or info['Architecture'] != 'amd64' or info['Os'] != 'linux': raise ValueError('Cached base identity/platform mismatch')
        manifest['bases'][component] = {'image_id': image, 'platform': 'linux/amd64', 'scope': 'Cached tooling/dependency layers only, replaced current application content'}
    for component in BASES:
        context = output / component
        context.mkdir()
        (context / 'Dockerfile').write_text(dockerfile(component, source))
    save(output / 'preparation.json', manifest)
    if not args.stage:
        print(json.dumps({'status': 'INVENTORY_ONLY_NO_COPY_BUILD_OR_EXPORT', 'manifest': str(output / 'preparation.json')})); return
    try:
        manifest['contexts']['server'] = stage_server(output / 'server', args.node, args.npm_cli)
        for rel in ('src',): copy_directory(ROOT / 'darshan-media' / rel, output / 'media' / rel)
        for rel in ('package.json', 'package-lock.json'): shutil.copyfile(ROOT / 'darshan-media' / rel, output / 'media' / rel)
        copy_directory(ROOT / 'darshan-cms/dist', output / 'cms/dist')
        shutil.copyfile(ROOT / 'deploy/production/docker/cms/nginx/default.conf.template', output / 'cms/default.conf.template')
        for component in BASES: manifest['contexts'].setdefault(component, {})['files'] = files(output / component)
        manifest['phase'] = 'CONTEXTS_STAGED_NOT_BUILT'; save(output / 'preparation.json', manifest)
        if args.build:
            env = dict(os.environ, DOCKER_BUILDKIT='0')
            for component in BASES:
                tag = f'darshan-offline-qa-{component}:{source[:12]}'
                present = subprocess.run(['docker', 'image', 'inspect', tag], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                if present.returncode == 0: raise ValueError('Existing image preserved: ' + tag)
                run(['docker', 'build', '--pull=false', '--network=none', '--memory=512m', '--cpu-period=100000', '--cpu-quota=50000', '--tag', tag, output / component], env=env)
                image = json.loads(capture(['docker', 'image', 'inspect', tag]))[0]
                manifest['images'][component] = {'tag': tag, 'image_id': image['Id'], 'qualified': False, 'export': 'NOT_EXPORTED_PENDING_QUALIFICATION'}
                save(output / 'preparation.json', manifest)
            manifest['phase'] = 'BUILT_NOT_QUALIFIED_NOT_EXPORTED'; save(output / 'preparation.json', manifest)
        print(json.dumps({'status': manifest['phase'], 'manifest': str(output / 'preparation.json')}))
    except Exception as exc:
        manifest['phase'] = 'FAILED_OWNED_OUTPUT_RETAINED'; manifest['error'] = str(exc); save(output / 'preparation.json', manifest); raise

if __name__ == '__main__':
    main()

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { prunePlayerPatchNonruntimeFixtures } = require('./player-patch-nonruntime.cjs');
const repo = path.resolve(__dirname, '../..');
const cachedSdk = path.join(repo, 'darshan-player/node_modules/livekit-client');
const fixturePath = 'node_modules/livekit-client/src/room/token-source/test-tokens.ts';
const fixtureSha = '5c1168560efe11b27f135f872e9475f02135051d1839c2e60cc05995b2e47cbd';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function source(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-patch-nonruntime-'));
  const stage = path.join(root, 'stage'), app = path.join(stage, 'app'), sdk = path.join(app, 'node_modules/livekit-client');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(path.join(app, fixturePath)), { recursive: true });
  // The public SDK unit-test fixture is copied only into this owned temporary app.
  const fixture = fs.readFileSync(path.join(cachedSdk, 'src/room/token-source/test-tokens.ts'));
  assert.equal(digest(fixture), fixtureSha);
  fs.writeFileSync(path.join(app, fixturePath), fixture);
  const pkg = JSON.parse(fs.readFileSync(path.join(cachedSdk, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify(pkg));
  const strings = value => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
  for (const rel of new Set([pkg.main, pkg.module, ...strings(pkg.exports)])) {
    const target = path.join(sdk, rel); fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '// immutable runtime entry\n');
  }
  for (const rel of ['dist/player.js', 'node_modules/native/runtime.dll']) {
    const target = path.join(app, rel); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, 'unchanged runtime bytes\n');
  }
  return { root, stage, app, sdk, fixture, pkg, target: path.join(app, fixturePath) };
}
function tree(root) {
  const result = {};
  function visit(folder) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const p = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(p);
      else if (entry.isFile()) result[path.relative(root, p).replaceAll(path.sep, '/')] = digest(fs.readFileSync(p));
    }
  }
  visit(root); return result;
}
test('omits exactly the known unused vendor test fixture, recording its provenance', t => {
  const f = source(t), before = tree(f.app), installedBefore = digest(fs.readFileSync(path.join(cachedSdk, 'src/room/token-source/test-tokens.ts')));
  const removed = prunePlayerPatchNonruntimeFixtures(f.stage);
  assert.equal(fs.existsSync(f.target), false); assert.equal(removed.length, 1);
  assert.equal(removed[0].path, fixturePath); assert.equal(removed[0].sha256, fixtureSha);
  assert.equal(removed[0].bytes, f.fixture.length); assert.equal(removed[0].package_version, '2.23.0');
  delete before[fixturePath]; assert.deepEqual(tree(f.app), before, 'every required runtime/native file must remain byte-identical');
  assert.equal(digest(fs.readFileSync(path.join(cachedSdk, 'src/room/token-source/test-tokens.ts'))), installedBefore, 'installed dependency cache must remain unchanged');
});
test('refuses changed fixture bytes and leaves all payload files untouched', t => {
  const f = source(t); fs.appendFileSync(f.target, '\n// unexpected vendor change\n'); const before = tree(f.app);
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /fixture.*hash|fixture.*checksum/i); assert.deepEqual(tree(f.app), before);
});
test('refuses an unexpected SDK version', t => {
  const f = source(t); f.pkg.version = '2.24.0'; fs.writeFileSync(path.join(f.sdk, 'package.json'), JSON.stringify(f.pkg));
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /version|package/i); assert.equal(fs.existsSync(f.target), true);
});
test('refuses an SDK runtime export into source/tests', t => {
  const f = source(t); f.pkg.exports['.'].import = './src/room/token-source/test-tokens.ts'; fs.writeFileSync(path.join(f.sdk, 'package.json'), JSON.stringify(f.pkg));
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /runtime|entrypoint|export/i); assert.equal(fs.existsSync(f.target), true);
});
test('accepts the actual SDK metadata when optional TypeScript declarations were stripped from the Windows base', t => {
  const f = source(t);
  fs.rmSync(path.join(f.sdk, 'dist/src'), { recursive: true });
  const before = tree(f.app), removed = prunePlayerPatchNonruntimeFixtures(f.stage);
  assert.equal(removed.length, 1); assert.equal(fs.existsSync(f.target), false);
  delete before[fixturePath]; assert.deepEqual(tree(f.app), before);
});
for (const [label, runtime] of [
  ['main', f => f.pkg.main], ['module', f => f.pkg.module],
  ['worker require', f => f.pkg.exports['./e2ee-worker'].require],
]) {
  test('still refuses a missing actual ' + label + ' runtime entry', t => {
    const f = source(t); fs.unlinkSync(path.join(f.sdk, runtime(f)));
    assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /runtime|ENOENT|entry/i);
    assert.equal(fs.existsSync(f.target), true);
  });
}
test('optional type metadata cannot escape the vendor dist directory', t => {
  const f = source(t); f.pkg.exports['.'].types = '../outside.d.ts'; fs.writeFileSync(path.join(f.sdk, 'package.json'), JSON.stringify(f.pkg));
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /runtime|export|dist/i);
  assert.equal(fs.existsSync(f.target), true);
});
test('missing optional declarations do not permit a linked declaration ancestor', t => {
  const f = source(t), declarationRoot = path.join(f.sdk, 'dist/src'), outside = path.join(f.root, 'outside-types');
  fs.rmSync(declarationRoot, { recursive: true }); fs.mkdirSync(outside); fs.symlinkSync(outside, declarationRoot, 'dir');
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /link/i);
  assert.equal(fs.existsSync(f.target), true);
});
test('refuses missing expected fixture rather than treating an unknown payload as pruned', t => {
  const f = source(t); fs.unlinkSync(f.target);
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /fixture|payload/i);
});
test('refuses a linked fixture without deleting its target', t => {
  const f = source(t), outside = path.join(f.root, 'outside-fixture.ts'); fs.renameSync(f.target, outside); fs.symlinkSync(outside, f.target);
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /link|regular/i); assert.equal(fs.existsSync(outside), true);
});
test('refuses a linked payload ancestor', t => {
  const f = source(t), moved = path.join(f.root, 'moved-sdk'); fs.renameSync(f.sdk, moved); fs.symlinkSync(moved, f.sdk, 'dir');
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /link/i); assert.equal(fs.existsSync(path.join(moved, 'src/room/token-source/test-tokens.ts')), true);
});
test('refuses hardlinked fixture bytes without changing the other link', t => {
  const f = source(t), outside = path.join(f.root, 'other-fixture.ts'); fs.linkSync(f.target, outside);
  assert.throws(() => prunePlayerPatchNonruntimeFixtures(f.stage), /link|regular/i); assert.equal(fs.existsSync(outside), true);
});
function scan(file) {
  const code = "import importlib.util,pathlib,sys; s=importlib.util.spec_from_file_location('handoff_guard',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m)\ntry:m.scan(pathlib.Path(sys.argv[2]))\nexcept m.GuardError:sys.exit(2)";
  return cp.spawnSync('python3', ['-c', code, path.join(repo, 'scripts/qa/build-site-time-handoff.py'), file], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
}
test('the unchanged actual handoff scanner refuses the fixture ASAR before pruning and accepts it afterward', async t => {
  const f = source(t), asar = require(path.join(repo, 'darshan-player/node_modules/@electron/asar'));
  const before = path.join(f.root, 'before.asar'), after = path.join(f.root, 'after.asar');
  await asar.createPackage(f.app, before); assert.equal(scan(before).status, 2, 'the original scanner must reject the token-containing ASAR');
  prunePlayerPatchNonruntimeFixtures(f.stage); await asar.createPackage(f.app, after);
  assert.equal(scan(after).status, 0, 'a payload without the unused fixture must pass the unchanged scanner');
  // A token-like value in an actual runtime entry still blocks export afterward.
  fs.appendFileSync(path.join(f.app, 'dist/player.js'), f.fixture);
  const unsafe = path.join(f.root, 'unsafe-runtime.asar'); await asar.createPackage(f.app, unsafe);
  assert.equal(scan(unsafe).status, 2, 'pruning must never bypass scanning of retained runtime bytes');
});

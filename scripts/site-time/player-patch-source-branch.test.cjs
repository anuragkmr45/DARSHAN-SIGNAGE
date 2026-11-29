'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { assertPlayerPatchSourceBranch } = require('./player-patch-source-branch.cjs');
const ORIGINAL = 'codex/take-down-reliability';
const STAGING = 'codex/staging-fixes-20261129-1945';
function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-patch-branch-'));
  const repo = path.join(workspace, 'editable repo');
  fs.mkdirSync(repo);
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const git = (...args) => cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', ORIGINAL);
  fs.mkdirSync(path.join(repo, 'darshan-player/src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'darshan-player/src/index.ts'), '// supplied source\n');
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Offline fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Owned fixture');
    return git('rev-parse', 'HEAD');
  };
  const base = commit();
  const snapshot = value => fs.writeFileSync(path.join(workspace, 'SNAPSHOT.json'), JSON.stringify(value ?? { source_branch: ORIGINAL, source_commit: base }));
  return { workspace, repo, git, commit, base, snapshot };
}
test('keeps the existing authoritative implementation branch usable without a staging workspace', t => {
  const f = fixture(t);
  assert.equal(assertPlayerPatchSourceBranch(f.repo).branch, ORIGINAL);
});
test('accepts a local staging-fix branch at the exact supplied source', t => {
  const f = fixture(t); f.snapshot(); f.git('switch', '-c', STAGING);
  const result = assertPlayerPatchSourceBranch(f.repo);
  assert.equal(result.branch, STAGING); assert.equal(result.base_commit, f.base);
});
test('accepts reviewed local descendants of the supplied source, including paths with spaces', t => {
  const f = fixture(t); f.snapshot(); f.git('switch', '-c', STAGING);
  fs.writeFileSync(path.join(f.repo, 'fix.txt'), 'local fix\n'); f.commit();
  assert.equal(assertPlayerPatchSourceBranch(f.repo).base_commit, f.base);
});
for (const branch of ['release-01', 'codex/other', 'codex/staging-fixes-arbitrary']) {
  test('rejects unauthorized branch ' + branch + ' even with a valid snapshot', t => {
    const f = fixture(t); f.snapshot(); f.git('switch', '-c', branch);
    assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /Wrong implementation branch/);
  });
}
test('rejects detached HEAD even at a valid supplied source', t => {
  const f = fixture(t); f.snapshot(); f.git('checkout', '--detach');
  assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /Wrong implementation branch/);
});
test('rejects staging branches outside a supplied parent workspace', t => {
  const f = fixture(t); f.git('switch', '-c', STAGING);
  assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /snapshot/i);
});
test('rejects a linked snapshot instead of following outside workspace metadata', t => {
  const f = fixture(t); f.git('switch', '-c', STAGING);
  fs.writeFileSync(path.join(f.workspace, 'other.json'), JSON.stringify({ source_branch: ORIGINAL, source_commit: f.base }));
  fs.symlinkSync('other.json', path.join(f.workspace, 'SNAPSHOT.json'));
  assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /snapshot/i);
});
for (const [label, change] of [
  ['wrong original branch', f => ({ source_branch: 'release-01', source_commit: f.base })],
  ['malformed commit', () => ({ source_branch: ORIGINAL, source_commit: '313b406' })],
  ['missing commit', () => ({ source_branch: ORIGINAL, source_commit: 'f'.repeat(40) })],
]) {
  test('rejects snapshot with ' + label, t => {
    const f = fixture(t); f.snapshot(change(f)); f.git('switch', '-c', STAGING);
    assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /snapshot|commit/i);
  });
}
test('rejects malformed snapshot JSON', t => {
  const f = fixture(t); f.git('switch', '-c', STAGING);
  fs.writeFileSync(path.join(f.workspace, 'SNAPSHOT.json'), '{broken');
  assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /snapshot/i);
});
test('rejects an actual unrelated commit even when its object exists locally', t => {
  const f = fixture(t); f.git('switch', '--orphan', 'unrelated-local-root');
  fs.writeFileSync(path.join(f.repo, 'unrelated.txt'), 'unrelated root\n');
  const unrelated = f.commit(); f.git('switch', ORIGINAL); f.git('switch', '-c', STAGING);
  f.snapshot({ source_branch: ORIGINAL, source_commit: unrelated });
  assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /descendant|ancestor/i);
});
test('rejects a branch behind the latest supplied snapshot checkpoint', t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.repo, 'new-checkpoint.txt'), 'latest supplied checkpoint\n');
  const latest = f.commit(); f.snapshot({ source_branch: ORIGINAL, source_commit: latest });
  f.git('switch', '-c', STAGING, f.base);
  assert.throws(() => assertPlayerPatchSourceBranch(f.repo), /descendant|ancestor/i);
});
function invokeBuilder(f) {
  const tools = path.join(f.repo, 'scripts/site-time'); fs.mkdirSync(tools, { recursive: true });
  for (const name of ['build-offline-player-patch.cjs', 'player-patch-source-branch.cjs']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(tools, name));
  }
  const output = path.join(f.workspace, 'artifact'), stage = path.join(f.workspace, 'stage');
  const installer = path.join(f.workspace, 'unknown-base.exe'); fs.writeFileSync(installer, 'not a validated installer');
  const result = cp.spawnSync(process.execPath, [path.join(tools, 'build-offline-player-patch.cjs'), '--base-installer', installer, '--output', output, '--stage', stage], { encoding: 'utf8' });
  assert.equal(result.status, 1); assert.equal(fs.existsSync(output), false); assert.equal(fs.existsSync(stage), false);
  return result.stderr;
}
test('the actual builder keeps rejecting dirty runtime source before creating artifacts', t => {
  const f = fixture(t); f.snapshot(); f.git('switch', '-c', STAGING);
  fs.appendFileSync(path.join(f.repo, 'darshan-player/src/index.ts'), '// uncommitted fix\n');
  assert.match(invokeBuilder(f), /Commit player source before release build/);
});
test('the actual builder still requires the exact validated Windows base installer', t => {
  const f = fixture(t); f.snapshot(); f.git('switch', '-c', STAGING);
  assert.match(invokeBuilder(f), /Unknown base installer/);
});

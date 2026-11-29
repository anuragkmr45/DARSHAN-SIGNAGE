'use strict';
// Local Git proof only. Never configure or contact a remote to decide a base.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const ORIGINAL_BRANCH = 'codex/take-down-reliability';
const STAGING_BRANCH = /^codex\/staging-fixes-\d{8}-\d{4}$/;
function git(repo, args) {
  return cp.spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'] });
}
function assertPlayerPatchSourceBranch(repo) {
  const current = git(repo, ['branch', '--show-current']);
  const branch = current.stdout?.trim();
  if (current.status !== 0 || !branch) throw Error('Wrong implementation branch: an attached local branch is required');
  if (branch === ORIGINAL_BRANCH) return { branch };
  if (!STAGING_BRANCH.test(branch)) throw Error('Wrong implementation branch');
  const snapshotPath = path.join(path.dirname(path.resolve(repo)), 'SNAPSHOT.json');
  let snapshot;
  try {
    const info = fs.lstatSync(snapshotPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 65536) throw Error();
    snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  } catch { throw Error('Valid parent workspace SNAPSHOT.json required for a staging fix branch'); }
  if (!snapshot || Array.isArray(snapshot) || snapshot.source_branch !== ORIGINAL_BRANCH ||
      typeof snapshot.source_commit !== 'string' || !/^[a-f0-9]{40}$/.test(snapshot.source_commit)) {
    throw Error('Workspace snapshot must identify the original branch and exact supplied source commit');
  }
  const object = git(repo, ['cat-file', '-t', snapshot.source_commit]);
  if (object.status !== 0 || object.stdout.trim() !== 'commit') throw Error('Workspace snapshot source commit is not present in this local repository');
  const ancestry = git(repo, ['merge-base', '--is-ancestor', snapshot.source_commit, 'HEAD']);
  if (ancestry.status !== 0) throw Error('Staging HEAD must be a descendant of the supplied snapshot source commit');
  return { branch, base_commit: snapshot.source_commit, snapshot_path: snapshotPath };
}
module.exports = { assertPlayerPatchSourceBranch };

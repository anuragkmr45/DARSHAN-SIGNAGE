'use strict';
// An exact unused vendor unit-test fixture is not a runtime dependency. Omit it
// only from the newly extracted stage; the installed SDK and export scanner stay intact.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const FIXTURE = 'node_modules/livekit-client/src/room/token-source/test-tokens.ts';
const EXPECTED_SHA256 = '5c1168560efe11b27f135f872e9475f02135051d1839c2e60cc05995b2e47cbd';
function plainPath(file, directory = false) {
  let current = path.resolve(file);
  for (;;) {
    const info = fs.lstatSync(current);
    if (info.isSymbolicLink()) throw Error('Linked staged vendor payload refused');
    if (current === path.resolve(file)) {
      if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) throw Error('Regular nonlinked staged vendor payload required');
    } else if (!info.isDirectory()) throw Error('Plain staged vendor parent directory required');
    const parent = path.dirname(current); if (parent === current) break; current = parent;
  }
}
function exportTargets(value, typesOnly = false) {
  if (typeof value === 'string') return [{ entry: value, typesOnly }];
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Unexpected vendor runtime export metadata');
  return Object.entries(value).flatMap(([condition, target]) => exportTargets(target, typesOnly || condition === 'types'));
}
function optionalDeclaration(file) {
  // The validated Windows base omits .d.ts files. Missing types are not missing
  // executable exports, but every existing path component must still be plain.
  let current = path.resolve(file), target = true;
  for (;;) {
    let info;
    try { info = fs.lstatSync(current); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (info) {
      if (info.isSymbolicLink()) throw Error('Linked staged vendor declaration refused');
      if (target ? !info.isFile() || info.nlink !== 1 : !info.isDirectory()) throw Error('Plain staged vendor declaration path required');
    }
    const parent = path.dirname(current); if (parent === current) break; current = parent; target = false;
  }
}
function prunePlayerPatchNonruntimeFixtures(stageRoot) {
  const app = path.join(path.resolve(stageRoot), 'app');
  plainPath(app, true);
  const sdk = path.join(app, 'node_modules/livekit-client');
  const metadata = path.join(sdk, 'package.json'); plainPath(metadata);
  if (fs.statSync(metadata).size > 65536) throw Error('Unexpected vendor package metadata');
  const pkg = JSON.parse(fs.readFileSync(metadata, 'utf8'));
  if (pkg.name !== 'livekit-client' || pkg.version !== '2.23.0') throw Error('Unexpected vendor package/version; fixture omission refused');
  if (pkg.main !== './dist/livekit-client.umd.js' || pkg.module !== './dist/livekit-client.esm.mjs') throw Error('Unexpected vendor runtime entrypoint');
  const entries = [{ entry: pkg.main, typesOnly: false }, { entry: pkg.module, typesOnly: false }, ...exportTargets(pkg.exports)];
  if (!entries.length) throw Error('Missing vendor runtime exports');
  for (const { entry, typesOnly } of entries) {
    if (!entry.startsWith('./dist/') || entry.includes('\\') || entry.split('/').some(part => part === '..' || part === '')) throw Error('Vendor runtime export must remain inside dist');
    const target = path.join(sdk, entry);
    if (typesOnly && /\.d\.(?:ts|mts|cts)$/.test(entry)) optionalDeclaration(target);
    else {
      try { plainPath(target); } catch (error) {
        if (error.code === 'ENOENT') throw Error('Required vendor runtime entry missing from staged payload');
        throw error;
      }
    }
  }
  const target = path.join(app, ...FIXTURE.split('/'));
  try { fs.lstatSync(target); } catch { throw Error('Expected vendor test fixture missing from staged payload'); }
  plainPath(target);
  const descriptor = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  let info, digest;
  try {
    info = fs.fstatSync(descriptor);
    if (!info.isFile() || info.nlink !== 1 || info.size > 65536) throw Error('Regular nonlinked vendor fixture required');
    digest = crypto.createHash('sha256').update(fs.readFileSync(descriptor)).digest('hex');
  } finally { fs.closeSync(descriptor); }
  if (digest !== EXPECTED_SHA256) throw Error('Unexpected vendor test fixture hash; payload retained');
  const current = fs.lstatSync(target);
  if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.dev !== info.dev || current.ino !== info.ino ||
      current.size !== info.size || current.mtimeMs !== info.mtimeMs || current.ctimeMs !== info.ctimeMs) throw Error('Vendor fixture changed during verification; payload retained');
  fs.unlinkSync(target);
  return [{ path: FIXTURE, bytes: info.size, sha256: digest, package_name: pkg.name, package_version: pkg.version,
    reason: 'Unused vendor unit-test fixture; all declared runtime exports remain in dist' }];
}
module.exports = { prunePlayerPatchNonruntimeFixtures };

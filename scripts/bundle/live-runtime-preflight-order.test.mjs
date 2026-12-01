import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
for (const action of ['enable', 'disable']) for (const invalid of ['api', 'worker', null]) {
  test(`${action}: ${invalid ? `invalid ${invalid} preflight blocks restart` : 'both role preflights precede restart'}`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-live-preflight-order-'))
    try {
      const bin = path.join(root, 'bin'); fs.mkdirSync(bin)
      const trace = path.join(root, 'trace')
      const script = path.join(root, 'live-runtime.sh')
      fs.copyFileSync(path.join(repo, 'deploy/production/media/backend-live-runtime.sh'), script)
      const executable = (name, body) => { fs.writeFileSync(name, '#!/usr/bin/env bash\nset -euo pipefail\n' + body, { mode: 0o755 }) }
      executable(path.join(bin, 'id'), 'echo 0\n')
      executable(path.join(bin, 'python3'), 'echo private-check >> "$TRACE"\n')
      executable(path.join(bin, 'docker'), `
if [[ "$*" == *live-runtime-preflight.js* ]]; then
  [[ " $* " != *" --entrypoint "* ]] || { echo 'Runtime input staging was bypassed' >&2; exit 92; }
  role=api; [[ " $* " != *" worker node "* ]] || role=worker
  echo "preflight-$role" >> "$TRACE"
  [[ "$INVALID_PREFLIGHT" != "$role" ]] || exit 78
elif [[ " $* " == *" up "* ]]; then
  echo restart >> "$TRACE"
else
  echo "Unexpected Docker operation" >&2; exit 91
fi
`)
      fs.writeFileSync(path.join(root, 'deployment-control.sh'), 'acquire_deployment_lock(){ :; }; require_prepared_host(){ :; }; require_active_release(){ :; };\n')
      executable(path.join(root, 'verify-role.sh'), 'echo verify >> "$TRACE"\n')
      executable(path.join(root, 'wait-ready.sh'), 'echo ready >> "$TRACE"\n')
      const result = spawnSync('bash', [script, action], { encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, TRACE: trace, INVALID_PREFLIGHT: invalid || 'none' } })
      const events = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n') : []
      assert.ok(events.includes('verify'), 'existing role verification must remain')
      if (invalid) {
        assert.notEqual(result.status, 0, result.stderr)
        assert.ok(events.includes('preflight-' + invalid))
        assert.equal(events.includes('restart'), false, 'no restart after invalid configuration')
        assert.equal(events.includes('ready'), false)
      } else {
        assert.equal(result.status, 0, result.stderr)
        for (const role of ['api', 'worker']) {
          assert.ok(events.includes('preflight-' + role), 'each role configuration must be checked')
          assert.ok(events.indexOf('preflight-' + role) < events.indexOf('restart'))
        }
        assert.ok(events.indexOf('restart') < events.indexOf('ready'))
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
}

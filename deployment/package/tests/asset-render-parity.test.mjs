import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { renderLiveMediaRole } from '../../../scripts/bundle/render-live-media-role.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function snapshot(root, prefix = '') {
  return Object.fromEntries(fs.readdirSync(path.join(root, prefix), {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const relative = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) return Object.entries(snapshot(root, relative))
    return [[relative, {sha256: hash(path.join(root, relative)), mode: fs.statSync(path.join(root, relative)).mode & 0o777}]]
  }))
}

test('canonical Media renderer preserves exact old asset output bytes and modes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-SYNTHETIC-assets-parity-'))
  try {
    const env = {SITE_NAME:'owned-fixture', DARSHAN_RELEASE_ID:'fixture-r1', MEDIA_IMAGE:'fixture-media:only',
      MEDIA_PRIVATE_HOST:'media.example.invalid', MEDIA_BIND_ADDRESS:'192.0.2.60', MEDIA_CONTROL_PORT:'18784',
      MEDIA_SIGNAL_PORT:'18780', MEDIA_RTC_TCP_PORT:'18782', MEDIA_RTC_UDP_PORT:'18783', MEDIA_CPU_LIMIT:'4',
      MEDIA_MEMORY_LIMIT:'4g', MEDIA_PIDS_LIMIT:'512', MEDIA_MIN_FREE_DISK_BYTES:'10737418240',
      BACKEND_PRIVATE_HOST:'backend.example.invalid', API_HOST_PORT:'3443', CMS_PUBLIC_HOST:'cms.example.invalid',
      CMS_HTTPS_PORT:'443', CONTAINER_LOG_MAX_SIZE:'20m', CONTAINER_LOG_MAX_FILES:'5', NGINX_IMAGE:'fixture-nginx:only',
      NODE_EXPORTER_IMAGE:'fixture-exporter:only', METRICS_GATEWAY_HOST_PORT:'9443', EXPORTER_CPU_LIMIT:'0.5',
      EXPORTER_MEMORY_LIMIT:'256m', EXPORTER_PIDS_LIMIT:'128', PLAYER_SOURCE_COMMIT:'a'.repeat(40),
      DARSHAN_COMPATIBILITY_GENERATION:'1'}
    for (const [name, source] of [['legacy','deploy/production/media'], ['canonical','deployment/assets/media']]) {
      const input = path.join(root, name, 'source'), output = path.join(root, name, 'rendered')
      fs.mkdirSync(path.join(input, 'deployment/assets'), {recursive:true})
      fs.cpSync(path.join(repo, source), path.join(input, 'deployment/assets/media'), {recursive:true})
      for (const relative of ['darshan-media/host-watchdog.py','darshan-media/deploy/darshan-media-watchdog@.service',
                              'docs/runbooks/live-media-vm-deployment.md']) {
        fs.mkdirSync(path.dirname(path.join(input,relative)), {recursive:true})
        fs.copyFileSync(path.join(repo,relative),path.join(input,relative))
      }
      fs.mkdirSync(path.join(output,'backend'),{recursive:true})
      renderLiveMediaRole(path.join(output,'media'),path.join(output,'backend'),input,env)
    }
    assert.deepEqual(snapshot(path.join(root,'legacy/rendered')),snapshot(path.join(root,'canonical/rendered')))
  } finally { fs.rmSync(root,{recursive:true,force:true}) }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { singleVmLayoutErrors } from './production-bundle-config.mjs'
import { renderSingleVmBackend } from './render-single-vm-backend.mjs'

function fixture() {
  const config = { DEPLOYMENT_TOPOLOGY: 'single-vm', INCLUDE_LIVE_MEDIA: 'true' }
  for (const role of ['DATA', 'VALKEY', 'BACKEND', 'CMS', 'OBSERVABILITY', 'MEDIA']) config[`${role}_BIND_ADDRESS`] = '192.168.128.74'
  Object.assign(config, { POSTGRES_HOST_PORT: '5432', MINIO_HOST_PORT: '9000', MINIO_CONSOLE_PORT: '9001', VALKEY_HOST_PORT: '6379', API_HOST_PORT: '3000', CMS_HTTP_PORT: '80', CMS_HTTPS_PORT: '443', PROMETHEUS_HOST_PORT: '9090', ALERTMANAGER_HOST_PORT: '9093', GRAFANA_HOST_PORT: '3001', MEDIA_CONTROL_PORT: '18784', MEDIA_SIGNAL_PORT: '18780', MEDIA_RTC_TCP_PORT: '18782', MEDIA_RTC_UDP_PORT: '18783' })
  for (const [index, role] of ['DATA', 'VALKEY', 'BACKEND', 'CMS', 'MEDIA'].entries()) config[`${role}_METRICS_GATEWAY_HOST_PORT`] = String(9443 + index)
  return config
}

test('all six roles fit one IP with distinct metrics gateways', () => {
  assert.deepEqual(singleVmLayoutErrors(fixture()), [])
})
test('rejects the former shared-port metrics collision on one IP', () => {
  const config = fixture()
  config.VALKEY_METRICS_GATEWAY_HOST_PORT = config.DATA_METRICS_GATEWAY_HOST_PORT
  assert.match(singleVmLayoutErrors(config).join('\n'), /DATA_METRICS_GATEWAY_HOST_PORT and VALKEY_METRICS_GATEWAY_HOST_PORT/)
})
test('rejects a CMS/API port collision even when metrics are distinct', () => {
  const config = fixture()
  config.API_HOST_PORT = config.CMS_HTTPS_PORT
  assert.match(singleVmLayoutErrors(config).join('\n'), /API_HOST_PORT and CMS_HTTPS_PORT/)
})
test('rejects an accidentally retained second VM address', () => {
  const config = fixture()
  config.MEDIA_BIND_ADDRESS = '192.168.128.76'
  assert.match(singleVmLayoutErrors(config).join('\n'), /same concrete IPv4/)
})
test('permits separate UDP and TCP sockets with the same number', () => {
  const config = fixture()
  config.MEDIA_RTC_UDP_PORT = config.MEDIA_RTC_TCP_PORT
  assert.deepEqual(singleVmLayoutErrors(config), [])
})
test('leaves established split-VM layout validation unchanged', () => {
  const config = fixture()
  config.DEPLOYMENT_TOPOLOGY = 'split-vm'
  config.VALKEY_METRICS_GATEWAY_HOST_PORT = config.DATA_METRICS_GATEWAY_HOST_PORT
  assert.deepEqual(singleVmLayoutErrors(config), [])
})

test('generated API and worker retain read-only ordinary authority across Live overlays', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-single-authority-'))
  try {
    fs.writeFileSync(path.join(root, '.env.production'), 'COMPOSE_PROJECT_NAME=darshan-owned-authority-test\n')
    fs.writeFileSync(path.join(root, 'docker-compose.yml'), 'services:\n' + ['api','worker'].map(role => `  ${role}:\n    image: fixture:1\n    env_file: .env.production\n    volumes:\n      - ./certs:/run/darshan-input-certs:ro\n`).join(''))
    renderSingleVmBackend(root, 'owned-test')
    fs.writeFileSync(path.join(root, 'live.yml'), 'services:\n  api:\n    environment:\n      DARSHAN_LIVE_RUNTIME_ENABLED: "true"\n    volumes:\n      - /etc/darshan/sites/owned-test/live/backend:/run/darshan-live:ro\n')
    const result = spawnSync('docker', ['compose','-f','docker-compose.yml','-f','live.yml','config','--format','json'], {cwd:root, encoding:'utf8'})
    assert.equal(result.status, 0, result.stderr)
    const services = JSON.parse(result.stdout).services
    for (const service of Object.values(services)) {
      assert.equal(service.environment.DARSHAN_PLAYBACK_AUTHORITY_FILE, '/run/darshan-authority/ordinary-witness.json')
      const mount = service.volumes.find(v => v.target === '/run/darshan-authority')
      assert.equal(mount.source, '/etc/darshan/sites/owned-test/ordinary-authority')
      assert.equal(mount.read_only, true)
    }
    assert.equal(services.api.environment.DARSHAN_LIVE_RUNTIME_ENABLED, 'true')
    assert.equal(spawnSync('bash',['-n',path.join(root,'authority-maintenance.sh')]).status, 0)
    assert.throws(() => renderSingleVmBackend(root, '../other'), /Invalid/)
  } finally { fs.rmSync(root, {recursive:true, force:true}) }
})

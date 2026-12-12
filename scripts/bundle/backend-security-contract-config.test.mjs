// Ephemeral SIMULATED configuration only. No Docker, keys, bundle or target run.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadProductionBundleConfig, parseBundleEnvText, toAssemblerEnvironment,
  assertBackendSecurityContractUnchanged } from './production-bundle-config.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'SIMULATED-r2-bundle-config-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = (name, text = 'SIMULATED public fixture input') => {
    const filename = path.join(root, name)
    fs.writeFileSync(filename, text, { mode: 0o600 }); return filename
  }
  const release = '2026-12-12-SIMULATED-config-only'
  const contract = { schema_version: 1, site: 'pxe-drdo-single', environment: 'staging',
    address: '192.168.128.74', from_release: '2026-12-02-3e8604b-single-vm',
    transaction_id: 'replacement-SIMULATED-configuration',
    supersedes_transaction_id: 'replacement-20261211-f3ceb27-r2',
    security_preservation: 'retain-existing-security-v1',
    staging_approval_valid_through: '2026-12-18T23:59:59+05:30',
    authorization: { preserve_pairing_security_records: true, application_database_reinitialization: true,
      dedicated_valkey_application_cache_reset: true, delete_volume_objects: false,
      reset_pki_trust_or_windows_profiles: false, production_activation: false, rotate_authority: false } }
  const contractPath = file('REPLACEMENT.json', JSON.stringify(contract))
  const values = { RELEASE_ID: release, SITE_NAME: 'pxe-drdo-single', DEPLOYMENT_TOPOLOGY: 'single-vm',
    INCLUDE_LIVE_MEDIA: 'true', VOLUME_PROVISIONING_MODE: 'require-existing',
    EXPORT_SERVER: 'false', EXPORT_CMS: 'false', EXPORT_ELECTRON: 'false', EXPORT_MEDIA: 'false',
    PLAYER_TARGET_PLATFORMS: 'windows', TRANSPORT_TLS_MODE: 'internal-ca',
    TRANSPORT_CA_CERT_FILE: file('transport.crt'), TRANSPORT_CA_KEY_FILE: file('transport.key'),
    DEVICE_CA_CERT_FILE: file('device.crt'), DEVICE_CA_KEY_FILE: file('device.key'),
    MEDIA_TLS_CERT_FILE: file('media.crt'), MEDIA_TLS_KEY_FILE: file('media.key'),
    RELEASE_SIGNING_PRIVATE_KEY: file('release.key'),
    POSTGRES_PASSWORD: 'owned-synthetic-postgres-password', POSTGRES_MONITORING_PASSWORD: 'owned-synthetic-monitoring-password',
    VALKEY_PASSWORD: 'owned-synthetic-valkey-password', OBSERVABILITY_METRICS_BEARER_TOKEN: 'owned-synthetic-observability-token-value',
    GRAFANA_ADMIN_USER: 'owned-admin', GRAFANA_ADMIN_PASSWORD: 'owned-synthetic-grafana-password',
    MINIO_ACCESS_KEY: 'owned-synthetic-access', MINIO_SECRET_KEY: 'owned-synthetic-minio-secret',
    JWT_SECRET: 'owned-synthetic-jwt-secret-long-value', INITIAL_ADMIN_EMAIL: 'admin@example.invalid',
    CAPACITY_VALIDATION_MODE: 'waived', CAPACITY_WAIVER_APPROVED_BY: 'SIMULATED test fixture',
    CAPACITY_WAIVER_REASON: 'SIMULATED configuration tests only no actual capacity qualification',
    CAPACITY_WAIVER_EXPIRES_AT: '2026-12-18T23:59:59+05:30', MAXIMUM_EXPECTED_PLAYERS: '1', TEMPORARY_SPIKE_PLAYERS: '1',
    BACKUP_MODE: 'EXTERNAL_SIDECAR', BACKUP_INTERVAL_HOURS: '24', BACKUP_RETENTION_DAYS: '30',
    BACKUP_SCHEDULE_TIME: '00:00', BACKUP_SCHEDULE_TIMEZONE: 'Asia/Kolkata', BACKUP_RETRY_SECONDS: '60',
    BACKUP_MAX_AGE_SECONDS: '172800', BACKUP_MIN_FREE_BYTES: '1073741824',
    BACKUP_HOST_PATH: '/var/lib/darshan/backups/pxe-drdo-single', CONTAINER_LOG_MAX_SIZE: '20m', CONTAINER_LOG_MAX_FILES: '5' }
  for (const role of ['CMS_PUBLIC', 'BACKEND_PRIVATE', 'BACKEND_DEVICE', 'DATA_PRIVATE', 'VALKEY_PRIVATE', 'OBSERVABILITY_PRIVATE', 'MEDIA_PRIVATE']) values[role + '_HOST'] = '192.168.128.74'
  for (const role of ['CMS', 'BACKEND', 'DATA', 'VALKEY', 'OBSERVABILITY', 'MEDIA']) values[role + '_BIND_ADDRESS'] = '192.168.128.74'
  for (const role of ['DATA', 'VALKEY', 'BACKEND', 'CMS', 'OBSERVABILITY', 'MEDIA']) values[role + '_MIN_FREE_DISK_BYTES'] = '1073741824'
  for (const role of ['POSTGRES', 'MINIO', 'VALKEY', 'BACKEND_API', 'BACKEND_WORKER', 'CMS', 'BACKUP', 'PROMETHEUS', 'ALERTMANAGER', 'GRAFANA', 'EXPORTER', 'MEDIA']) {
    values[role + '_CPU_LIMIT'] = '1'; values[role + '_MEMORY_LIMIT'] = '1g'; values[role + '_PIDS_LIMIT'] = '128'
  }
  for (const role of ['POSTGRES', 'MINIO', 'VALKEY', 'PROMETHEUS', 'ALERTMANAGER', 'GRAFANA']) values[role + '_VOLUME_NAME'] = 'SIMULATED-' + role.toLowerCase()
  const env = path.join(root, 'bundle.env')
  return { root, contract, contractPath, values,
    load(extra = {}) { fs.writeFileSync(env, Object.entries({ ...values, ...extra }).map(([key, value]) => `${key}=${value}`).join('\n') + '\n'); return loadProductionBundleConfig(env, root) } }
}

test('explicit approved staging contract reaches assembler with exact byte binding', t => {
  const f = fixture(t), loaded = f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: f.contractPath })
  assert.equal(toAssemblerEnvironment(loaded.config).BACKEND_SECURITY_PRESERVATION_CONTRACT, f.contractPath)
  assert.equal(loaded.securityContract.sha256, crypto.createHash('sha256').update(fs.readFileSync(f.contractPath)).digest('hex'))
  assert.equal(loaded.config.BACKEND_SECURITY_PRESERVATION_CONTRACT_SHA256, loaded.securityContract.sha256)
  assert.equal(loaded.securityContract.marker.contract_sha256, loaded.securityContract.sha256)
  assert.deepEqual(loaded.outputs.BACKEND_SECURITY_PRESERVATION_CONTRACT_SHA256,
    ['production/backend/SECURITY_IDENTITY_REQUIRED.json'])
  assert.equal(loaded.securityContract.marker.environment, 'staging')
  assertBackendSecurityContractUnchanged(loaded.securityContract)
  fs.appendFileSync(f.contractPath, ' ')
  assert.throws(() => assertBackendSecurityContractUnchanged(loaded.securityContract), /changed after validation/)
})

test('ordinary bundle never selects a contract from inherited environment or a default', t => {
  const f = fixture(t), previous = process.env.BACKEND_SECURITY_PRESERVATION_CONTRACT
  process.env.BACKEND_SECURITY_PRESERVATION_CONTRACT = f.contractPath
  try {
    const loaded = f.load()
    assert.equal(Object.hasOwn(loaded, 'securityContract'), false)
    assert.equal(Object.hasOwn(loaded.config, 'BACKEND_SECURITY_PRESERVATION_CONTRACT'), false)
    assert.equal(Object.hasOwn(toAssemblerEnvironment(loaded.config), 'BACKEND_SECURITY_PRESERVATION_CONTRACT'), false)
  } finally { if (previous === undefined) delete process.env.BACKEND_SECURITY_PRESERVATION_CONTRACT; else process.env.BACKEND_SECURITY_PRESERVATION_CONTRACT = previous }
})

test('production, wrong origin, reset-security permission and excessive expiry refuse', t => {
  const f = fixture(t)
  for (const changed of [{ environment: 'production' }, { supersedes_transaction_id: 'other-transaction' },
    { authorization: { ...f.contract.authorization, reset_pki_trust_or_windows_profiles: true } },
    { staging_approval_valid_through: '2099-01-01T00:00:00+00:00' }]) {
    fs.writeFileSync(f.contractPath, JSON.stringify({ ...f.contract, ...changed }))
    assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: f.contractPath }), /BACKEND_SECURITY_PRESERVATION_CONTRACT/)
  }
})

test('linked, multi-link, writable, directory and missing contract inputs refuse', t => {
  const f = fixture(t), link = path.join(f.root, 'link.json'), hard = path.join(f.root, 'hard.json')
  fs.symlinkSync(f.contractPath, link)
  assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: link }), /BACKEND_SECURITY_PRESERVATION_CONTRACT/)
  fs.linkSync(f.contractPath, hard)
  assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: f.contractPath }), /BACKEND_SECURITY_PRESERVATION_CONTRACT/)
  fs.unlinkSync(hard); fs.chmodSync(f.contractPath, 0o666)
  assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: f.contractPath }), /BACKEND_SECURITY_PRESERVATION_CONTRACT/)
  assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: f.root }), /BACKEND_SECURITY_PRESERVATION_CONTRACT/)
  assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: path.join(f.root, 'absent') }), /BACKEND_SECURITY_PRESERVATION_CONTRACT/)
})

test('explicit blank input, caller hash override and wrong topology refuse', t => {
  const f = fixture(t)
  assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: '' }), /must be nonempty/)
  assert.throws(() => parseBundleEnvText('BACKEND_SECURITY_PRESERVATION_CONTRACT_SHA256=' + 'a'.repeat(64)), /unknown key/)
  assert.throws(() => f.load({ BACKEND_SECURITY_PRESERVATION_CONTRACT: f.contractPath, DEPLOYMENT_TOPOLOGY: 'split-vm' }), /BACKEND_SECURITY_PRESERVATION_CONTRACT/)
})

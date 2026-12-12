import fs from 'node:fs'
import crypto from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Bump this source-controlled value only when a release intentionally breaks
// cross-role or player wire compatibility. It is not an operator input.
export const PRODUCTION_COMPATIBILITY_GENERATION = 1

const ROLE_METRICS_FIELDS = ['DATA', 'VALKEY', 'BACKEND', 'CMS', 'MEDIA']
  .map(role => `${role}_METRICS_GATEWAY_HOST_PORT`)

const BOOLEAN_FIELDS = new Set([
  'EXPORT_SERVER', 'EXPORT_CMS', 'EXPORT_ELECTRON',
  'VITE_ENABLE_PRODUCTION_LOCKDOWN', 'VITE_REALTIME_DELIVERY_STATUS_UI', 'VITE_MEDIA_CACHE_STATUS_UI',
  'INCLUDE_LIVE_MEDIA', 'EXPORT_MEDIA',
])

const PORT_FIELDS = new Set([
  ...ROLE_METRICS_FIELDS,
  'CMS_HTTPS_PORT', 'CMS_HTTP_PORT', 'API_HOST_PORT', 'POSTGRES_HOST_PORT', 'MINIO_HOST_PORT',
  'MINIO_CONSOLE_PORT', 'VALKEY_HOST_PORT', 'PROMETHEUS_HOST_PORT', 'ALERTMANAGER_HOST_PORT', 'GRAFANA_HOST_PORT',
  'NODE_EXPORTER_HOST_PORT', 'POSTGRES_EXPORTER_HOST_PORT', 'NGINX_EXPORTER_HOST_PORT',
  'METRICS_GATEWAY_HOST_PORT', 'MEDIA_CONTROL_PORT', 'MEDIA_SIGNAL_PORT', 'MEDIA_RTC_TCP_PORT', 'MEDIA_RTC_UDP_PORT',
])

const HOST_FIELDS = new Set([
  'CMS_PUBLIC_HOST', 'BACKEND_PRIVATE_HOST', 'BACKEND_DEVICE_HOST', 'DATA_PRIVATE_HOST',
  'VALKEY_PRIVATE_HOST', 'OBSERVABILITY_PRIVATE_HOST',
])

// Docker host-port publication needs a concrete local interface. Keeping this
// separate from service DNS names avoids accidentally publishing sensitive
// services on every network interface when a host name is used for TLS/SAN.
const BIND_ADDRESS_FIELDS = new Set([
  'CMS_BIND_ADDRESS', 'BACKEND_BIND_ADDRESS', 'DATA_BIND_ADDRESS',
  'VALKEY_BIND_ADDRESS', 'OBSERVABILITY_BIND_ADDRESS',
])

const PATH_FIELDS = new Set([
  'BACKEND_SECURITY_PRESERVATION_CONTRACT',
  'MEDIA_TLS_CERT_FILE', 'MEDIA_TLS_KEY_FILE',
  'PACKAGE_OUTPUT_BASE', 'BUNDLE_OUTPUT_BASE', 'SERVER_PACKAGE_DIR', 'CMS_PACKAGE_DIR', 'PLAYER_ARTIFACTS_DIR',
  'PKI_ROOT_DIR', 'SITE_PKI_DIR',
  'TRANSPORT_CA_CERT_FILE', 'TRANSPORT_CA_KEY_FILE', 'CMS_TLS_CERT_FILE', 'CMS_TLS_KEY_FILE',
  'BACKEND_TLS_CERT_FILE', 'BACKEND_TLS_KEY_FILE', 'MINIO_TLS_CERT_FILE', 'MINIO_TLS_KEY_FILE',
  'POSTGRES_TLS_CERT_FILE', 'POSTGRES_TLS_KEY_FILE', 'VALKEY_TLS_CERT_FILE', 'VALKEY_TLS_KEY_FILE',
  'OBSERVABILITY_TLS_CERT_FILE', 'OBSERVABILITY_TLS_KEY_FILE',
  'DEVICE_CA_CERT_FILE', 'DEVICE_CA_KEY_FILE',
  'RELEASE_SIGNING_PRIVATE_KEY',
  'CAPACITY_EVIDENCE_FILE', 'MEDIA_PACKAGE_DIR',
])

const SECRET_FIELDS = new Set([
  'MEDIA_TLS_KEY_FILE',
  'POSTGRES_PASSWORD', 'POSTGRES_MONITORING_PASSWORD', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY', 'JWT_SECRET', 'VALKEY_PASSWORD',
  'OBSERVABILITY_METRICS_BEARER_TOKEN', 'GRAFANA_ADMIN_PASSWORD',
  'BACKUP_OFFHOST_ACCESS_KEY', 'BACKUP_OFFHOST_SECRET_KEY',
  'TRANSPORT_CA_KEY_FILE', 'CMS_TLS_KEY_FILE', 'BACKEND_TLS_KEY_FILE', 'MINIO_TLS_KEY_FILE',
  'POSTGRES_TLS_KEY_FILE', 'VALKEY_TLS_KEY_FILE', 'DEVICE_CA_KEY_FILE',
  'OBSERVABILITY_TLS_KEY_FILE',
  'RELEASE_SIGNING_PRIVATE_KEY',
])

// Production capacity is deliberately a site decision. These values have no
// defaults and are consumed by the generated Compose roles.
const RESOURCE_COMPONENTS = [
  'POSTGRES', 'MINIO', 'VALKEY', 'BACKEND_API', 'BACKEND_WORKER', 'CMS', 'BACKUP',
  'PROMETHEUS', 'ALERTMANAGER', 'GRAFANA', 'EXPORTER',
]
const RESOURCE_LIMIT_FIELDS = RESOURCE_COMPONENTS.flatMap((component) => [
  `${component}_CPU_LIMIT`, `${component}_MEMORY_LIMIT`, `${component}_PIDS_LIMIT`,
])
const REQUIRED_RESOURCE_LIMIT_FIELDS = RESOURCE_COMPONENTS
  .filter((component) => component !== 'BACKUP')
  .flatMap((component) => [
    `${component}_CPU_LIMIT`, `${component}_MEMORY_LIMIT`, `${component}_PIDS_LIMIT`,
  ])
const DISK_FREE_FIELDS = [
  'DATA_MIN_FREE_DISK_BYTES', 'VALKEY_MIN_FREE_DISK_BYTES', 'BACKEND_MIN_FREE_DISK_BYTES',
  'CMS_MIN_FREE_DISK_BYTES', 'OBSERVABILITY_MIN_FREE_DISK_BYTES',
]
const VOLUME_FIELDS = [
  'POSTGRES_VOLUME_NAME', 'MINIO_VOLUME_NAME', 'VALKEY_VOLUME_NAME',
  'PROMETHEUS_VOLUME_NAME', 'ALERTMANAGER_VOLUME_NAME', 'GRAFANA_VOLUME_NAME',
]
const OPERATIONS_POLICY_FIELDS = [
  'CAPACITY_VALIDATION_MODE', 'CAPACITY_EVIDENCE_FILE',
  'CAPACITY_WAIVER_APPROVED_BY', 'CAPACITY_WAIVER_REASON', 'CAPACITY_WAIVER_EXPIRES_AT',
  'MAXIMUM_EXPECTED_PLAYERS', 'TEMPORARY_SPIKE_PLAYERS',
  'BACKUP_MODE', 'BACKUP_INTERVAL_HOURS', 'BACKUP_RETENTION_DAYS',
  'BACKUP_SCHEDULE_TIME', 'BACKUP_SCHEDULE_TIMEZONE', 'BACKUP_RETRY_SECONDS',
  'BACKUP_MAX_AGE_SECONDS', 'BACKUP_MIN_FREE_BYTES', 'BACKUP_HOST_PATH',
  'BACKUP_OFFHOST_DESTINATION', 'BACKUP_OFFHOST_ENDPOINT', 'BACKUP_OFFHOST_REGION',
  'CONTAINER_LOG_MAX_SIZE', 'CONTAINER_LOG_MAX_FILES',
  ...DISK_FREE_FIELDS,
  ...RESOURCE_LIMIT_FIELDS,
  'VOLUME_PROVISIONING_MODE',
  ...VOLUME_FIELDS,
]
const REQUIRED_OPERATIONS_POLICY_FIELDS = [
  'CAPACITY_VALIDATION_MODE',
  'MAXIMUM_EXPECTED_PLAYERS', 'TEMPORARY_SPIKE_PLAYERS',
  'BACKUP_MODE', 'BACKUP_INTERVAL_HOURS', 'BACKUP_RETENTION_DAYS',
  'CONTAINER_LOG_MAX_SIZE', 'CONTAINER_LOG_MAX_FILES',
  ...DISK_FREE_FIELDS,
  ...REQUIRED_RESOURCE_LIMIT_FIELDS,
  'VOLUME_PROVISIONING_MODE',
  ...VOLUME_FIELDS,
]

const OUTPUTS = {
  DEPLOYMENT_TOPOLOGY: ['production/backend/docker-compose.yml', 'production/backend/authority-maintenance.sh'],
  ...Object.fromEntries(ROLE_METRICS_FIELDS.map(field => [field, ['production/*/.env.production', 'production/observability/prometheus/prometheus.yml']])),
  MEDIA_TLS_CERT_FILE: ['production/media/tls/media.crt'],
  MEDIA_TLS_KEY_FILE: ['production/media/tls/media.key'],
  INCLUDE_LIVE_MEDIA: ['production/media/', 'transfer/*-media.tgz', 'production/backend/docker-compose.live.yml', 'production/observability/prometheus/prometheus.yml'],
  MEDIA_PRIVATE_HOST: ['production/media/.env.production', 'production/backend/docker-compose.live.yml', 'production/observability/.env.production', 'production/observability/prometheus/prometheus.yml'],
  MEDIA_BIND_ADDRESS: ['production/media/.env.production'],
  MEDIA_IMAGE: ['production/media/.env.production', 'production/media/images/IMAGE_MANIFEST.tsv'],
  MEDIA_PACKAGE_DIR: ['production/media/images/', 'CONFIGURATION_MANIFEST.json'],
  RELEASE_ID: ['BUNDLE_OVERVIEW.md', 'CONFIGURATION_MANIFEST.json'],
  SITE_NAME: ['BUNDLE_OVERVIEW.md', 'CONFIGURATION_MANIFEST.json'],
  PLAYER_TARGET_PLATFORMS: ['BUNDLE_OVERVIEW.md', 'CONFIGURATION_MANIFEST.json', 'production/electron/'],
  CMS_PUBLIC_HOST: ['production/cms/.env.production', 'production/cms/nginx/default.conf', 'production/cms/www/config/app-config.json', 'production/observability/.env.production'],
  BACKEND_PRIVATE_HOST: ['production/backend/.env.production', 'production/cms/nginx/default.conf', 'production/observability/prometheus/prometheus.yml'],
  BACKEND_DEVICE_HOST: ['production/electron/config.json'],
  DATA_PRIVATE_HOST: ['production/backend/.env.production', 'production/cms/.env.production', 'production/observability/.env.production', 'production/observability/prometheus/prometheus.yml'],
  VALKEY_PRIVATE_HOST: ['production/backend/.env.production', 'production/valkey/.env.production', 'production/observability/.env.production', 'production/observability/prometheus/prometheus.yml'],
  CMS_BIND_ADDRESS: ['production/cms/.env.production'],
  BACKEND_BIND_ADDRESS: ['production/backend/.env.production', 'production/cms/.env.production', 'production/observability/.env.production'],
  DATA_BIND_ADDRESS: ['production/data/.env.production', 'production/backend/.env.production', 'production/cms/.env.production', 'production/observability/.env.production'],
  VALKEY_BIND_ADDRESS: ['production/valkey/.env.production', 'production/backend/.env.production', 'production/observability/.env.production'],
  OBSERVABILITY_BIND_ADDRESS: ['production/cms/.env.production', 'production/observability/.env.production'],
  DEVICE_AUTH_MODE: ['production/backend/.env.production'],
  DEVICE_AUTH_LEGACY_COMPATIBILITY_EXPIRES_AT: ['production/backend/.env.production'],
  OBSERVABILITY_PRIVATE_HOST: ['production/cms/.env.production', 'production/observability/.env.production'],
  TRANSPORT_TLS_MODE: ['production/data/tls', 'production/backend/certs', 'production/cms/tls', 'production/electron/transport-ca.crt'],
  TRANSPORT_CA_CERT_FILE: ['production/data/tls/CAs/transport-ca.crt', 'production/backend/certs/transport-ca.crt', 'production/cms/tls/transport-ca.crt', 'production/electron/transport-ca.crt'],
  POSTGRES_TLS_CERT_FILE: ['production/data/tls/postgres.crt'],
  VALKEY_TLS_CERT_FILE: ['production/valkey/tls/server.crt'],
  DEVICE_CA_CERT_FILE: ['production/backend/certs/device-ca.crt'],
  DEVICE_CA_KEY_FILE: ['production/backend/certs/device-ca.key'],
  POSTGRES_PASSWORD: ['production/data/.env.production', 'production/backend/.env.production'],
  POSTGRES_MONITORING_PASSWORD: ['production/data/secrets/postgres-monitoring-password'],
  VALKEY_PASSWORD: ['production/valkey/secrets/valkey-password', 'production/backend/secrets/valkey-url'],
  OBSERVABILITY_METRICS_BEARER_TOKEN: [
    'production/backend/secrets/observability-metrics-bearer-token',
    'production/observability/secrets/backend-metrics-bearer-token',
  ],
  GRAFANA_ADMIN_USER: ['production/observability/.env.production'],
  GRAFANA_ADMIN_PASSWORD: ['production/observability/secrets/grafana-admin-password'],
  MINIO_ACCESS_KEY: ['production/data/.env.production', 'production/backend/.env.production'],
  MINIO_SECRET_KEY: ['production/data/.env.production', 'production/backend/.env.production'],
  JWT_SECRET: ['production/backend/.env.production'],
  BACKUP_INTERVAL_HOURS: ['OPERATIONS_POLICY.json'],
  BACKUP_MODE: ['OPERATIONS_POLICY.json', 'production/data/.env.production', 'production/backend/.env.production'],
  BACKUP_RETENTION_DAYS: ['OPERATIONS_POLICY.json'],
  BACKUP_SCHEDULE_TIME: ['OPERATIONS_POLICY.json', 'production/data/.env.production', 'production/backend/.env.production'],
  BACKUP_SCHEDULE_TIMEZONE: ['OPERATIONS_POLICY.json', 'production/data/.env.production', 'production/backend/.env.production'],
  BACKUP_RETRY_SECONDS: ['OPERATIONS_POLICY.json', 'production/data/.env.production'],
  BACKUP_MAX_AGE_SECONDS: ['OPERATIONS_POLICY.json', 'production/data/.env.production'],
  BACKUP_MIN_FREE_BYTES: ['OPERATIONS_POLICY.json', 'production/data/.env.production'],
  BACKUP_HOST_PATH: ['OPERATIONS_POLICY.json', 'production/data/.env.production'],
  BACKUP_OFFHOST_DESTINATION: ['OPERATIONS_POLICY.json'],
  BACKUP_OFFHOST_ENDPOINT: ['OPERATIONS_POLICY.json', 'production/backend/.env.production'],
  BACKUP_OFFHOST_REGION: ['OPERATIONS_POLICY.json', 'production/backend/.env.production'],
  CAPACITY_EVIDENCE_FILE: ['OPERATIONS_POLICY.json', 'CONFIGURATION_MANIFEST.json'],
  CAPACITY_VALIDATION_MODE: ['OPERATIONS_POLICY.json', 'CONFIGURATION_MANIFEST.json'],
  CAPACITY_WAIVER_APPROVED_BY: ['OPERATIONS_POLICY.json'],
  CAPACITY_WAIVER_REASON: ['OPERATIONS_POLICY.json'],
  CAPACITY_WAIVER_EXPIRES_AT: ['OPERATIONS_POLICY.json'],
  MAXIMUM_EXPECTED_PLAYERS: ['OPERATIONS_POLICY.json'],
  TEMPORARY_SPIKE_PLAYERS: ['OPERATIONS_POLICY.json'],
  BACKUP_OFFHOST_ACCESS_KEY: ['production/backend/worker-secrets/backup-offhost-access-key'],
  BACKUP_OFFHOST_SECRET_KEY: ['production/backend/worker-secrets/backup-offhost-secret-key'],
  VOLUME_PROVISIONING_MODE: ['OPERATIONS_POLICY.json', 'production/*/.env.production'],
  POSTGRES_VOLUME_NAME: ['production/data/.env.production'],
  MINIO_VOLUME_NAME: ['production/data/.env.production'],
  VALKEY_VOLUME_NAME: ['production/valkey/.env.production'],
  PROMETHEUS_VOLUME_NAME: ['production/observability/.env.production'],
  ALERTMANAGER_VOLUME_NAME: ['production/observability/.env.production'],
  GRAFANA_VOLUME_NAME: ['production/observability/.env.production'],
  CONTAINER_LOG_MAX_SIZE: ['OPERATIONS_POLICY.json'],
  CONTAINER_LOG_MAX_FILES: ['OPERATIONS_POLICY.json'],
  DATA_MIN_FREE_DISK_BYTES: ['OPERATIONS_POLICY.json', 'production/data/.env.production'],
  VALKEY_MIN_FREE_DISK_BYTES: ['OPERATIONS_POLICY.json', 'production/valkey/.env.production'],
  BACKEND_MIN_FREE_DISK_BYTES: ['OPERATIONS_POLICY.json', 'production/backend/.env.production'],
  CMS_MIN_FREE_DISK_BYTES: ['OPERATIONS_POLICY.json', 'production/cms/.env.production'],
  OBSERVABILITY_MIN_FREE_DISK_BYTES: ['OPERATIONS_POLICY.json', 'production/observability/.env.production'],
  INITIAL_ADMIN_EMAIL: ['production/backend/.env.production'],
  BACKEND_SECURITY_PRESERVATION_CONTRACT: ['production/backend/SECURITY_IDENTITY_REQUIRED.json'],
  BACKEND_SECURITY_PRESERVATION_CONTRACT_SHA256: ['production/backend/SECURITY_IDENTITY_REQUIRED.json'],
  MAX_UPLOAD_MB: ['production/backend/.env.production'],
  VITE_ENABLE_PRODUCTION_LOCKDOWN: ['CMS build artifact'],
  VITE_REALTIME_DELIVERY_STATUS_UI: ['CMS build artifact'],
  VITE_MEDIA_CACHE_STATUS_UI: ['CMS build artifact'],
}

const ALLOWED_FIELDS = new Set([
  'BACKEND_SECURITY_PRESERVATION_CONTRACT',
  'DEPLOYMENT_TOPOLOGY', ...ROLE_METRICS_FIELDS,
  'MEDIA_TLS_CERT_FILE', 'MEDIA_TLS_KEY_FILE',
  'INCLUDE_LIVE_MEDIA', 'EXPORT_MEDIA', 'MEDIA_PACKAGE_DIR', 'MEDIA_IMAGE', 'MEDIA_PRIVATE_HOST', 'MEDIA_BIND_ADDRESS',
  'MEDIA_CONTROL_PORT', 'MEDIA_SIGNAL_PORT', 'MEDIA_RTC_TCP_PORT', 'MEDIA_RTC_UDP_PORT',
  'MEDIA_CPU_LIMIT', 'MEDIA_MEMORY_LIMIT', 'MEDIA_PIDS_LIMIT', 'MEDIA_MIN_FREE_DISK_BYTES',
  'RELEASE_ID', 'SITE_NAME', 'EXPORT_SERVER', 'EXPORT_CMS', 'EXPORT_ELECTRON', 'ELECTRON_PLATFORM', 'PLAYER_TARGET_PLATFORMS',
  'PACKAGE_OUTPUT_BASE', 'BUNDLE_OUTPUT_BASE', 'SERVER_PACKAGE_DIR', 'PKI_ROOT_DIR', 'SITE_PKI_DIR',
  'CMS_PACKAGE_DIR', 'PLAYER_ARTIFACTS_DIR', 'CMS_PUBLIC_HOST', 'BACKEND_PRIVATE_HOST', 'BACKEND_DEVICE_HOST',
  'DATA_PRIVATE_HOST', 'VALKEY_PRIVATE_HOST', 'OBSERVABILITY_PRIVATE_HOST',
  'CMS_BIND_ADDRESS', 'BACKEND_BIND_ADDRESS', 'DATA_BIND_ADDRESS', 'VALKEY_BIND_ADDRESS', 'OBSERVABILITY_BIND_ADDRESS',
  'CMS_HTTPS_PORT', 'CMS_HTTP_PORT',
  'API_HOST_PORT', 'POSTGRES_HOST_PORT', 'MINIO_HOST_PORT', 'MINIO_CONSOLE_PORT', 'VALKEY_HOST_PORT',
  'PROMETHEUS_HOST_PORT', 'ALERTMANAGER_HOST_PORT', 'GRAFANA_HOST_PORT',
  'NODE_EXPORTER_HOST_PORT', 'POSTGRES_EXPORTER_HOST_PORT', 'NGINX_EXPORTER_HOST_PORT', 'METRICS_GATEWAY_HOST_PORT', 'TRANSPORT_TLS_MODE',
  'TRANSPORT_CA_CERT_FILE', 'TRANSPORT_CA_KEY_FILE', 'CMS_TLS_CERT_FILE', 'CMS_TLS_KEY_FILE',
  'BACKEND_TLS_CERT_FILE', 'BACKEND_TLS_KEY_FILE', 'MINIO_TLS_CERT_FILE', 'MINIO_TLS_KEY_FILE',
  'POSTGRES_TLS_CERT_FILE', 'POSTGRES_TLS_KEY_FILE', 'VALKEY_TLS_CERT_FILE', 'VALKEY_TLS_KEY_FILE',
  'OBSERVABILITY_TLS_CERT_FILE', 'OBSERVABILITY_TLS_KEY_FILE',
  'DEVICE_CA_CERT_FILE', 'DEVICE_CA_KEY_FILE', 'POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_MONITORING_USER', 'POSTGRES_MONITORING_PASSWORD', 'POSTGRES_DB',
  'RELEASE_SIGNING_PRIVATE_KEY',
  'CAPACITY_EVIDENCE_FILE',
  'CAPACITY_VALIDATION_MODE', 'CAPACITY_WAIVER_APPROVED_BY', 'CAPACITY_WAIVER_REASON', 'CAPACITY_WAIVER_EXPIRES_AT',
  'MAXIMUM_EXPECTED_PLAYERS', 'TEMPORARY_SPIKE_PLAYERS',
  'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY', 'MINIO_REGION', 'JWT_SECRET', 'VALKEY_PASSWORD', 'OBSERVABILITY_METRICS_BEARER_TOKEN', 'GRAFANA_ADMIN_USER', 'GRAFANA_ADMIN_PASSWORD', 'JWT_EXPIRY', 'INITIAL_ADMIN_EMAIL',
  'BACKUP_OFFHOST_ACCESS_KEY', 'BACKUP_OFFHOST_SECRET_KEY',
  'BACKUP_MODE', 'BACKUP_SCHEDULE_TIME', 'BACKUP_SCHEDULE_TIMEZONE', 'BACKUP_RETRY_SECONDS',
  'BACKUP_MAX_AGE_SECONDS', 'BACKUP_MIN_FREE_BYTES', 'BACKUP_HOST_PATH', 'BACKUP_IMAGE',
  'VOLUME_PROVISIONING_MODE', ...VOLUME_FIELDS,
  'DEVICE_AUTH_MODE', 'DEVICE_AUTH_LEGACY_COMPATIBILITY_EXPIRES_AT',
  'MAX_UPLOAD_MB',
  'LOG_LEVEL', 'POSTGRES_IMAGE', 'MINIO_IMAGE', 'VALKEY_IMAGE', 'NGINX_IMAGE',
  'NODE_EXPORTER_IMAGE', 'POSTGRES_EXPORTER_IMAGE', 'NGINX_PROMETHEUS_EXPORTER_IMAGE',
  'PROMETHEUS_IMAGE', 'ALERTMANAGER_IMAGE', 'GRAFANA_IMAGE', 'PROMETHEUS_SCRAPE_INTERVAL',
  'PROMETHEUS_EVALUATION_INTERVAL', 'PROMETHEUS_RETENTION_TIME', 'VITE_ENABLE_PRODUCTION_LOCKDOWN',
  'VITE_REALTIME_DELIVERY_STATUS_UI', 'VITE_MEDIA_CACHE_STATUS_UI',
  ...OPERATIONS_POLICY_FIELDS,
])

const REQUIRED_FIELDS = [
  'RELEASE_ID', 'SITE_NAME', 'CMS_PUBLIC_HOST', 'BACKEND_PRIVATE_HOST', 'DATA_PRIVATE_HOST',
  'OBSERVABILITY_PRIVATE_HOST', 'CMS_BIND_ADDRESS', 'BACKEND_BIND_ADDRESS', 'DATA_BIND_ADDRESS',
  'VALKEY_BIND_ADDRESS', 'OBSERVABILITY_BIND_ADDRESS',
  'TRANSPORT_TLS_MODE', 'TRANSPORT_CA_CERT_FILE', 'DEVICE_CA_CERT_FILE', 'DEVICE_CA_KEY_FILE',
  'RELEASE_SIGNING_PRIVATE_KEY',
  'POSTGRES_PASSWORD', 'POSTGRES_MONITORING_PASSWORD', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY', 'JWT_SECRET', 'VALKEY_PASSWORD', 'OBSERVABILITY_METRICS_BEARER_TOKEN', 'GRAFANA_ADMIN_USER', 'GRAFANA_ADMIN_PASSWORD', 'INITIAL_ADMIN_EMAIL',
  'VOLUME_PROVISIONING_MODE',
  ...REQUIRED_OPERATIONS_POLICY_FIELDS,
]

const DEFAULTS = {
  DEPLOYMENT_TOPOLOGY: 'split-vm',
  INCLUDE_LIVE_MEDIA: 'false', EXPORT_MEDIA: 'true',
  MEDIA_CONTROL_PORT: '18784', MEDIA_SIGNAL_PORT: '18780', MEDIA_RTC_TCP_PORT: '18782', MEDIA_RTC_UDP_PORT: '18783',
  EXPORT_SERVER: 'true', EXPORT_CMS: 'true', EXPORT_ELECTRON: 'false', ELECTRON_PLATFORM: 'linux',
  PLAYER_TARGET_PLATFORMS: 'windows,linux',
  PACKAGE_OUTPUT_BASE: 'out', BUNDLE_OUTPUT_BASE: 'dist/onprem',
  CMS_HTTPS_PORT: '443', CMS_HTTP_PORT: '80', API_HOST_PORT: '3000', POSTGRES_HOST_PORT: '5432',
  MINIO_HOST_PORT: '9000', MINIO_CONSOLE_PORT: '9001', VALKEY_HOST_PORT: '6379',
  PROMETHEUS_HOST_PORT: '9090', ALERTMANAGER_HOST_PORT: '9093', GRAFANA_HOST_PORT: '3001',
  NODE_EXPORTER_HOST_PORT: '9100', POSTGRES_EXPORTER_HOST_PORT: '9187', NGINX_EXPORTER_HOST_PORT: '9113',
  METRICS_GATEWAY_HOST_PORT: '9443',
  POSTGRES_USER: 'postgres', POSTGRES_MONITORING_USER: 'darshan_monitoring', POSTGRES_DB: 'darshan', MINIO_REGION: 'us-east-1', BACKUP_OFFHOST_REGION: 'us-east-1', JWT_EXPIRY: '900', LOG_LEVEL: 'info', MAX_UPLOAD_MB: '500',
  POSTGRES_IMAGE: 'postgres:15-alpine', MINIO_IMAGE: 'darshan-minio:RELEASE.2025-10-15T17-29-55Z', VALKEY_IMAGE: 'valkey/valkey:7-alpine',
  NGINX_IMAGE: 'nginx:1.27-alpine', PROMETHEUS_IMAGE: 'prom/prometheus:v3.3.1',
  ALERTMANAGER_IMAGE: 'prom/alertmanager:v0.28.1', GRAFANA_IMAGE: 'grafana/grafana:12.0.2',
  NODE_EXPORTER_IMAGE: 'prom/node-exporter:v1.9.1',
  POSTGRES_EXPORTER_IMAGE: 'quay.io/prometheuscommunity/postgres-exporter:v0.15.0',
  NGINX_PROMETHEUS_EXPORTER_IMAGE: 'nginx/nginx-prometheus-exporter:1.4.2',
  PROMETHEUS_SCRAPE_INTERVAL: '30s', PROMETHEUS_EVALUATION_INTERVAL: '30s', PROMETHEUS_RETENTION_TIME: '30d',
  VITE_ENABLE_PRODUCTION_LOCKDOWN: 'true', VITE_REALTIME_DELIVERY_STATUS_UI: 'true',
  VITE_MEDIA_CACHE_STATUS_UI: 'true',
  BACKUP_MODE: 'APPLICATION_OFFHOST',
  CAPACITY_VALIDATION_MODE: 'measured',
  // Fresh installations do not need a legacy protocol window. Existing fleets
  // must explicitly opt into dual mode and provide a finite expiry below.
  DEVICE_AUTH_MODE: 'signature',
}

function fail(message) {
  throw createValidationError([message])
}

function createValidationError(messages) {
  const uniqueMessages = [...new Set(messages)]
  const count = uniqueMessages.length
  if (count === 1) return new Error(`Invalid production bundle config: ${uniqueMessages[0]}`)
  return new Error([
    `Invalid production bundle config (${count} errors):`,
    ...uniqueMessages.map((message, index) => `  ${index + 1}. ${message}`),
  ].join('\n'))
}

function unquote(value, lineNumber, addError) {
  if (!value.startsWith('"') && !value.startsWith("'")) return value
  const quote = value[0]
  if (value.length < 2 || value.at(-1) !== quote) {
    addError(`line ${lineNumber} has an unterminated quoted value`)
    return undefined
  }
  const body = value.slice(1, -1)
  if (body.includes(quote)) {
    addError(`line ${lineNumber} contains an unsupported embedded quote`)
    return undefined
  }
  return body
}

function parseBundleEnvTextInternal(text) {
  const values = {}
  const explicit = new Set()
  const invalidKeys = new Set()
  const errors = []
  const addError = (message) => errors.push(message)
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) return
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
    if (!match) {
      addError(`line ${lineNumber} must use KEY=value syntax`)
      return
    }
    const [, key, rawValue] = match
    if (!ALLOWED_FIELDS.has(key)) {
      addError(`line ${lineNumber} uses unknown key ${key}`)
      return
    }
    if (explicit.has(key)) {
      addError(`line ${lineNumber} duplicates key ${key}`)
      return
    }
    const value = unquote(rawValue.trim(), lineNumber, addError)
    if (value === undefined) {
      invalidKeys.add(key)
      return
    }
    if (/\$\{|\$\(|`/.test(value)) {
      addError(`line ${lineNumber} contains shell interpolation; values must be literal`)
      invalidKeys.add(key)
      return
    }
    if (/[<>]/.test(value) || /^(change[-_ ]?me|replace[-_ ]?me)(?:\b|[-_])/i.test(value)) {
      addError(`line ${lineNumber} contains an unresolved placeholder for ${key}`)
      invalidKeys.add(key)
      return
    }
    values[key] = value
    explicit.add(key)
  })
  return { values, explicit, invalidKeys, errors }
}

export function parseBundleEnvText(text) {
  const parsed = parseBundleEnvTextInternal(text)
  if (parsed.errors.length) throw createValidationError(parsed.errors)
  return { values: parsed.values, explicit: parsed.explicit }
}

function isValidHostname(value) {
  if (!value || value.length > 253 || value.endsWith('.')) return false
  return value.split('.').every((label) => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))
}

function validateHost(name, value, addError) {
  if (!value) return
  if (value.includes('://') || value.includes('/') || value.includes(':')) {
    addError(`${name} must be a hostname or IPv4 address without a scheme, path, or port`)
    return
  }
  if (net.isIP(value) !== 4 && !isValidHostname(value)) addError(`${name} must be a valid hostname or IPv4 address`)
}

function validateBindAddress(name, value, addError) {
  if (!value) return
  if (net.isIP(value) !== 4) {
    addError(`${name} must be a concrete IPv4 address assigned to the target VM`)
    return
  }
  if (value === '0.0.0.0' || value.startsWith('127.')) {
    addError(`${name} must not publish a production service on an unspecified or loopback interface`)
  }
}

function resolvePath(repoRoot, value) {
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(repoRoot, value)
}

function requireReadableFile(name, value, addError) {
  let stats
  try {
    stats = fs.statSync(value)
  } catch {
    addError(`${name} file does not exist: ${value}`)
    return
  }
  if (!stats.isFile()) {
    addError(`${name} must point to a file: ${value}`)
    return
  }
  try {
    fs.accessSync(value, fs.constants.R_OK)
  } catch {
    addError(`${name} file is not readable: ${value}`)
  }
}

function backendSecurityContractBytes(filename) {
  for (let current = filename; ; current = path.dirname(current)) {
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('linked contract path')
    if (current === path.dirname(current)) break
  }
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0))
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.size > 1_048_576 || (info.mode & 0o022) !== 0) throw new Error('unsafe contract file')
    const data = Buffer.alloc(1_048_577)
    let count = 0
    while (count < data.length) {
      const read = fs.readSync(fd, data, count, data.length - count, null)
      if (read === 0) break
      count += read
    }
    if (count === 0 || count > 1_048_576) throw new Error('contract size')
    return data.subarray(0, count)
  } finally { fs.closeSync(fd) }
}

export function assertBackendSecurityContractUnchanged(binding) {
  if (binding && crypto.createHash('sha256').update(backendSecurityContractBytes(binding.path)).digest('hex') !== binding.sha256) {
    throw new Error('BACKEND_SECURITY_PRESERVATION_CONTRACT changed after validation')
  }
}

function validateBackendSecurityContract(config) {
  const filename = config.BACKEND_SECURITY_PRESERVATION_CONTRACT
  if (!filename) return undefined
  if (config.DEPLOYMENT_TOPOLOGY !== 'single-vm' || config.INCLUDE_LIVE_MEDIA !== 'true' ||
      config.VOLUME_PROVISIONING_MODE !== 'require-existing') throw new Error('exact existing single-VM scope required')
  const raw = backendSecurityContractBytes(filename)
  // Current trusted source owns the pure semantic check. Never load Python or
  // executable code from the supplied contract/package, and write no marker.
  const renderer = fileURLToPath(new URL('../single-vm/render-security-identity-marker.py', import.meta.url))
  const source = "import json,runpy,sys; value=runpy.run_path(sys.argv[1])['render'](sys.stdin.buffer.read(),site=sys.argv[2],release=sys.argv[3]); print(json.dumps(value,sort_keys=True))"
  const result = spawnSync('python3', ['-I', '-c', source, renderer, config.SITE_NAME, config.RELEASE_ID],
    { input: raw, encoding: 'utf8', timeout: 10000, maxBuffer: 1_048_576,
      env: { PATH: process.env.PATH || '/usr/bin:/bin' } })
  if (result.error || result.status !== 0) throw new Error('current approved staging security contract required')
  const marker = JSON.parse(result.stdout)
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex')
  if (marker.contract_sha256 !== sha256) throw new Error('contract marker binding changed')
  config.BACKEND_SECURITY_PRESERVATION_CONTRACT_SHA256 = sha256
  return { path: filename, raw, sha256, marker }
}

function requirePrivateKeyPermissions(name, value, addError) {
  if (process.platform === 'win32') return
  let mode
  try {
    mode = fs.statSync(value).mode & 0o777
  } catch {
    return
  }
  if ((mode & 0o077) !== 0) addError(`${name} must not be accessible by group/other (current mode ${mode.toString(8)})`)
}

function validateSecret(name, value, minimumLength, addError) {
  if (value.length < minimumLength) addError(`${name} must be at least ${minimumLength} characters`)
  if (/^(postgres|minioadmin|admin|password|secret|localdev@123)$/i.test(value)) addError(`${name} uses a development default`)
  if (!/^[A-Za-z0-9._~-]+$/.test(value)) {
    addError(`${name} may contain only letters, numbers, dot, underscore, tilde, and hyphen`)
  }
}

function validatePositiveInteger(name, value, minimum, maximum, addError) {
  if (!/^\d+$/.test(value)) {
    addError(`${name} must be an integer`)
    return
  }
  const numeric = Number(value)
  if (!Number.isSafeInteger(numeric) || numeric < minimum || numeric > maximum) {
    addError(`${name} must be an integer from ${minimum} to ${maximum}`)
  }
}

function validateCpuLimit(name, value, addError) {
  if (!/^(?:0\.[0-9]+|[1-9][0-9]*(?:\.[0-9]+)?)$/.test(value)) {
    addError(`${name} must be a positive decimal CPU count`)
    return
  }
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 0.1 || numeric > 128) {
    addError(`${name} must be from 0.1 to 128 CPUs`)
  }
}

function validateMemoryLimit(name, value, addError) {
  if (!/^[1-9][0-9]*[mMgG]$/.test(value)) {
    addError(`${name} must be a whole-number Docker memory limit ending in m or g`)
  }
}

function validateOffHostHost(name, hostname, addError) {
  if (['localhost', '127.0.0.1', '::1'].includes(hostname.toLowerCase()) || net.isIP(hostname)) {
    addError(`${name} must not resolve to a local or VM IP address`)
  }
}

function validateOffHostBackupDestination(value, addError) {
  if (/(?:^|\/)\.\.(?:\/|$)|(?:^|\/)\.(?:\/|$)/.test(value)) {
    addError('BACKUP_OFFHOST_DESTINATION prefix must not contain dot path segments')
    return
  }
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    addError('BACKUP_OFFHOST_DESTINATION must be an s3:// bucket/prefix URI without credentials')
    return
  }
  if (parsed.protocol !== 's3:' || !parsed.hostname || parsed.username || parsed.password || !parsed.pathname || parsed.pathname === '/' || parsed.search || parsed.hash) {
    addError('BACKUP_OFFHOST_DESTINATION must be an s3:// bucket/prefix URI without credentials')
    return
  }
  if (parsed.pathname.split('/').some((segment) => segment === '.' || segment === '..')) {
    addError('BACKUP_OFFHOST_DESTINATION prefix must not contain dot path segments')
  }
  validateOffHostHost('BACKUP_OFFHOST_DESTINATION', parsed.hostname, addError)
}

function validateOffHostBackupEndpoint(value, addError) {
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    addError('BACKUP_OFFHOST_ENDPOINT must be an https:// S3-compatible endpoint without credentials')
    return
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) {
    addError('BACKUP_OFFHOST_ENDPOINT must be an https:// S3-compatible endpoint without credentials')
    return
  }
  validateOffHostHost('BACKUP_OFFHOST_ENDPOINT', parsed.hostname, addError)
}

function validateBackupCredential(name, value, minimumLength, addError) {
  if (value.length < minimumLength || value.length > 1024 || /[\r\n\0]/.test(value)) {
    addError(`${name} must be ${minimumLength}-1024 characters and contain no control characters`)
  }
}

function readJsonFile(name, value, addError) {
  try {
    return JSON.parse(fs.readFileSync(value, 'utf8'))
  } catch (error) {
    addError(`${name} must be readable JSON: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

function validateSha256Field(name, value, addError) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) {
    addError(`${name} must be a SHA-256 hex digest`)
  }
}

function validateCapacityEvidence(config, addError) {
  if (!config.CAPACITY_EVIDENCE_FILE) return
  let stats
  try {
    stats = fs.statSync(config.CAPACITY_EVIDENCE_FILE)
  } catch {
    return
  }
  if (!stats.isFile()) return

  const evidence = readJsonFile('CAPACITY_EVIDENCE_FILE', config.CAPACITY_EVIDENCE_FILE, addError)
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    addError('CAPACITY_EVIDENCE_FILE must contain a JSON object')
    return
  }

  if (evidence.evidence_type !== 'darshan.production.capacity-certification.v1') {
    addError('CAPACITY_EVIDENCE_FILE evidence_type must be darshan.production.capacity-certification.v1')
  }
  if (evidence.site_name !== config.SITE_NAME) {
    addError('CAPACITY_EVIDENCE_FILE site_name must match SITE_NAME')
  }
  if (evidence.release_id !== config.RELEASE_ID) {
    addError('CAPACITY_EVIDENCE_FILE release_id must match RELEASE_ID')
  }
  if (evidence.status !== 'approved') {
    addError('CAPACITY_EVIDENCE_FILE status must be approved')
  }
  if (evidence.model_only === true) {
    addError('CAPACITY_EVIDENCE_FILE must reference measured runtime evidence, not model-only sizing')
  }
  if (typeof evidence.profile_name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/.test(evidence.profile_name)) {
    addError('CAPACITY_EVIDENCE_FILE profile_name must be 1-80 safe characters')
  }
  if (!Number.isSafeInteger(evidence.max_players) || evidence.max_players < 1) {
    addError('CAPACITY_EVIDENCE_FILE max_players must be a positive integer')
  } else if (String(evidence.max_players) !== config.MAXIMUM_EXPECTED_PLAYERS) {
    addError('CAPACITY_EVIDENCE_FILE max_players must match MAXIMUM_EXPECTED_PLAYERS')
  }
  if (evidence.resource_policy_reviewed !== true) {
    addError('CAPACITY_EVIDENCE_FILE resource_policy_reviewed must be true')
  }
  const validUntil = new Date(evidence.valid_until)
  if (typeof evidence.valid_until !== 'string' || Number.isNaN(validUntil.getTime())) {
    addError('CAPACITY_EVIDENCE_FILE valid_until must be an ISO-8601 timestamp')
  } else if (validUntil.getTime() <= Date.now()) {
    addError('CAPACITY_EVIDENCE_FILE valid_until must be in the future')
  }

  if (!Array.isArray(evidence.runtime_evidence) || evidence.runtime_evidence.length === 0) {
    addError('CAPACITY_EVIDENCE_FILE runtime_evidence must contain at least one measured artifact')
  } else {
    evidence.runtime_evidence.forEach((artifact, index) => {
      const prefix = `CAPACITY_EVIDENCE_FILE runtime_evidence[${index}]`
      if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
        addError(`${prefix} must be an object`)
        return
      }
      if (typeof artifact.kind !== 'string' || !/^(load-test|hardware-certification|qa-runtime|soak-test)$/.test(artifact.kind)) {
        addError(`${prefix}.kind must be load-test, hardware-certification, qa-runtime, or soak-test`)
      }
      validateSha256Field(`${prefix}.artifact_sha256`, artifact.artifact_sha256, addError)
    })
  }

  if (typeof evidence.approved_by !== 'string' || evidence.approved_by.trim().length < 3) {
    addError('CAPACITY_EVIDENCE_FILE approved_by must name the approver or approval authority')
  }

  const evidenceText = fs.readFileSync(config.CAPACITY_EVIDENCE_FILE)
  config.CAPACITY_EVIDENCE_SHA256 = crypto.createHash('sha256').update(evidenceText).digest('hex')
  config.CAPACITY_EVIDENCE_PROFILE_NAME = evidence.profile_name
  config.CAPACITY_EVIDENCE_MAX_PLAYERS = String(evidence.max_players)
  config.CAPACITY_EVIDENCE_VALID_UNTIL = evidence.valid_until
}

function validateCapacityWaiver(config, addError) {
  const approvedBy = config.CAPACITY_WAIVER_APPROVED_BY ?? ''
  const reason = config.CAPACITY_WAIVER_REASON ?? ''
  const expiresAt = new Date(config.CAPACITY_WAIVER_EXPIRES_AT ?? '')
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._()\/-]{2,99}$/.test(approvedBy)) {
    addError('CAPACITY_WAIVER_APPROVED_BY must name a 3-100 character approval authority')
  }
  if (reason.length < 12 || reason.length > 240 || /["\\\r\n\0]/.test(reason)) {
    addError('CAPACITY_WAIVER_REASON must be 12-240 characters without quotes, backslashes, or control characters')
  }
  if (!config.CAPACITY_WAIVER_EXPIRES_AT || Number.isNaN(expiresAt.getTime())) {
    addError('CAPACITY_WAIVER_EXPIRES_AT must be an ISO-8601 timestamp')
  } else {
    const now = Date.now()
    if (expiresAt.getTime() <= now) addError('CAPACITY_WAIVER_EXPIRES_AT must be in the future')
    if (expiresAt.getTime() > now + 90 * 24 * 60 * 60 * 1000) {
      addError('CAPACITY_WAIVER_EXPIRES_AT must be no more than 90 days in the future')
    }
  }
  const waiverText = [config.SITE_NAME, config.RELEASE_ID, approvedBy, reason, config.CAPACITY_WAIVER_EXPIRES_AT].join('\n')
  config.CAPACITY_WAIVER_SHA256 = crypto.createHash('sha256').update(waiverText).digest('hex')
  config.CAPACITY_EVIDENCE_SHA256 = ''
  config.CAPACITY_EVIDENCE_PROFILE_NAME = 'waived'
  config.CAPACITY_EVIDENCE_MAX_PLAYERS = config.MAXIMUM_EXPECTED_PLAYERS
  config.CAPACITY_EVIDENCE_VALID_UNTIL = config.CAPACITY_WAIVER_EXPIRES_AT
}

export function loadProductionBundleConfig(envFile, repoRoot = process.cwd()) {
  const absoluteEnvFile = path.resolve(envFile)
  let text
  try { text = fs.readFileSync(absoluteEnvFile, 'utf8') } catch { fail(`file not found: ${absoluteEnvFile}`) }
  const parsed = parseBundleEnvTextInternal(text)
  const errors = [...parsed.errors]
  const addError = (message) => errors.push(message)
  const config = { ...DEFAULTS, ...parsed.values }
  if (config.PKI_ROOT_DIR && !config.SITE_PKI_DIR && config.SITE_NAME) {
    config.SITE_PKI_DIR = path.join(config.PKI_ROOT_DIR, config.SITE_NAME)
  }
  if (config.SITE_PKI_DIR) {
    config.TRANSPORT_CA_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'transport-ca.crt')
    config.TRANSPORT_CA_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'transport-ca.key')
    config.DEVICE_CA_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'device-ca.crt')
    config.DEVICE_CA_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'device-ca.key')
    if (config.TRANSPORT_TLS_MODE === 'provided') {
      config.CMS_TLS_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'cms.crt')
      config.CMS_TLS_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'cms.key')
      config.BACKEND_TLS_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'backend.crt')
      config.BACKEND_TLS_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'backend.key')
      config.MINIO_TLS_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'minio.crt')
      config.MINIO_TLS_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'minio.key')
      config.POSTGRES_TLS_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'postgres.crt')
      config.POSTGRES_TLS_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'postgres.key')
      config.VALKEY_TLS_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'valkey.crt')
      config.VALKEY_TLS_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'valkey.key')
      config.OBSERVABILITY_TLS_CERT_FILE ||= path.join(config.SITE_PKI_DIR, 'observability.crt')
      config.OBSERVABILITY_TLS_KEY_FILE ||= path.join(config.SITE_PKI_DIR, 'observability.key')
    }
  }
  if (config.RELEASE_ID && config.PACKAGE_OUTPUT_BASE) {
    config.SERVER_PACKAGE_DIR ||= path.join(config.PACKAGE_OUTPUT_BASE, config.RELEASE_ID, 'server')
    config.CMS_PACKAGE_DIR ||= path.join(config.PACKAGE_OUTPUT_BASE, config.RELEASE_ID, 'cms')
    config.PLAYER_ARTIFACTS_DIR ||= path.join(config.PACKAGE_OUTPUT_BASE, config.RELEASE_ID, 'electron')
    config.MEDIA_PACKAGE_DIR ||= path.join(config.PACKAGE_OUTPUT_BASE, config.RELEASE_ID, 'media')
  }
  for (const [index, field] of ROLE_METRICS_FIELDS.entries()) {
    config[field] ||= String(Number(config.METRICS_GATEWAY_HOST_PORT) + (config.DEPLOYMENT_TOPOLOGY === 'single-vm' ? index : 0))
  }
  if (!['split-vm', 'single-vm'].includes(config.DEPLOYMENT_TOPOLOGY)) addError('DEPLOYMENT_TOPOLOGY must be split-vm or single-vm')
  config.BACKEND_DEVICE_HOST ||= config.BACKEND_PRIVATE_HOST
  config.VALKEY_PRIVATE_HOST ||= config.BACKEND_PRIVATE_HOST
  config.CMS_BIND_ADDRESS ||= config.CMS_PUBLIC_HOST
  config.BACKEND_BIND_ADDRESS ||= config.BACKEND_PRIVATE_HOST
  config.DATA_BIND_ADDRESS ||= config.DATA_PRIVATE_HOST
  config.VALKEY_BIND_ADDRESS ||= config.VALKEY_PRIVATE_HOST
  config.OBSERVABILITY_BIND_ADDRESS ||= config.OBSERVABILITY_PRIVATE_HOST
  const defaultVolumePrefix = config.SITE_NAME ? `darshan-${config.SITE_NAME}` : 'darshan-site'
  config.POSTGRES_VOLUME_NAME ||= `${defaultVolumePrefix}-postgres-data`
  config.MINIO_VOLUME_NAME ||= `${defaultVolumePrefix}-minio-data`
  config.VALKEY_VOLUME_NAME ||= `${defaultVolumePrefix}-valkey-data`
  config.PROMETHEUS_VOLUME_NAME ||= `${defaultVolumePrefix}-prometheus-data`
  config.ALERTMANAGER_VOLUME_NAME ||= `${defaultVolumePrefix}-alertmanager-data`
  config.GRAFANA_VOLUME_NAME ||= `${defaultVolumePrefix}-grafana-data`
  config.BACKUP_IMAGE ||= `darshan-simple-backup:${config.RELEASE_ID}`
  config.MEDIA_IMAGE ||= `darshan-media:${config.RELEASE_ID}`
  for (const name of REQUIRED_FIELDS) {
    if (!config[name] && !parsed.invalidKeys.has(name)) addError(`${name} is required`)
  }
  if (config.RELEASE_ID && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(config.RELEASE_ID)) {
    addError('RELEASE_ID has invalid characters')
  }
  if (config.SITE_NAME && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(config.SITE_NAME)) {
    addError('SITE_NAME must be a lowercase DNS-style label')
  }
  if (config.PLAYER_TARGET_PLATFORMS && !/^(?:linux|windows|linux,windows|windows,linux)$/.test(config.PLAYER_TARGET_PLATFORMS)) {
    addError('PLAYER_TARGET_PLATFORMS must be linux, windows, or windows,linux')
  }
  if (!['create', 'require-existing'].includes(config.VOLUME_PROVISIONING_MODE)) {
    addError('VOLUME_PROVISIONING_MODE must be create or require-existing')
  }
  for (const name of VOLUME_FIELDS) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(config[name] || '')) addError(`${name} must be a valid Docker volume name`)
    if (config.VOLUME_PROVISIONING_MODE === 'require-existing' && !parsed.explicit.has(name)) {
      addError(`${name} must be explicitly inventoried when VOLUME_PROVISIONING_MODE=require-existing`)
    }
  }
  if (config.POSTGRES_USER && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.POSTGRES_USER)) {
    addError('POSTGRES_USER must be a PostgreSQL identifier')
  }
  if (config.POSTGRES_MONITORING_USER && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.POSTGRES_MONITORING_USER)) {
    addError('POSTGRES_MONITORING_USER must be a PostgreSQL identifier')
  }
  if (config.POSTGRES_DB && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.POSTGRES_DB)) {
    addError('POSTGRES_DB must be a PostgreSQL identifier')
  }
  for (const name of BOOLEAN_FIELDS) {
    if (!['true', 'false'].includes(config[name])) addError(`${name} must be true or false`)
  }
  for (const name of PORT_FIELDS) {
    const port = Number(config[name])
    if (!Number.isInteger(port) || port < 1 || port > 65535) addError(`${name} must be an integer from 1 to 65535`)
  }
  for (const name of HOST_FIELDS) validateHost(name, config[name], addError)
  for (const name of BIND_ADDRESS_FIELDS) validateBindAddress(name, config[name], addError)
  if (config.INCLUDE_LIVE_MEDIA === 'true') {
    for (const name of ['MEDIA_PRIVATE_HOST', 'MEDIA_BIND_ADDRESS']) if (!config[name]) addError(`${name} is required when INCLUDE_LIVE_MEDIA=true`)
    validateHost('MEDIA_PRIVATE_HOST', config.MEDIA_PRIVATE_HOST, addError)
    validateBindAddress('MEDIA_BIND_ADDRESS', config.MEDIA_BIND_ADDRESS, addError)
    for (const name of ['MEDIA_CPU_LIMIT', 'MEDIA_MEMORY_LIMIT', 'MEDIA_PIDS_LIMIT', 'MEDIA_MIN_FREE_DISK_BYTES']) {
      if (!config[name]) addError(`${name} is required when INCLUDE_LIVE_MEDIA=true`)
    }
    if (config.MEDIA_CPU_LIMIT) validateCpuLimit('MEDIA_CPU_LIMIT', config.MEDIA_CPU_LIMIT, addError)
    if (config.MEDIA_MEMORY_LIMIT) validateMemoryLimit('MEDIA_MEMORY_LIMIT', config.MEDIA_MEMORY_LIMIT, addError)
    if (config.MEDIA_PIDS_LIMIT) validatePositiveInteger('MEDIA_PIDS_LIMIT', config.MEDIA_PIDS_LIMIT, 16, 32768, addError)
    if (config.MEDIA_MIN_FREE_DISK_BYTES) validatePositiveInteger('MEDIA_MIN_FREE_DISK_BYTES', config.MEDIA_MIN_FREE_DISK_BYTES, 1_073_741_824, Number.MAX_SAFE_INTEGER, addError)
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/.test(config.MEDIA_IMAGE)) addError('MEDIA_IMAGE must be a Docker image reference')
    if (new Set([config.MEDIA_CONTROL_PORT, config.MEDIA_SIGNAL_PORT, config.MEDIA_RTC_TCP_PORT, config.MEDIA_METRICS_GATEWAY_HOST_PORT]).size !== 4) {
      addError('Media control, signal, RTC TCP and metrics gateway ports must be distinct')
    }
  }
  for (const message of singleVmLayoutErrors(config)) addError(message)
  if (config.TRANSPORT_TLS_MODE && !['internal-ca', 'provided'].includes(config.TRANSPORT_TLS_MODE)) {
    addError('TRANSPORT_TLS_MODE must be internal-ca or provided')
  }
  if (!['windows', 'macos', 'linux', 'all-supported'].includes(config.ELECTRON_PLATFORM)) addError('ELECTRON_PLATFORM is invalid')
  if (!['trace', 'debug', 'info', 'warn', 'error', 'fatal'].includes(config.LOG_LEVEL)) addError('LOG_LEVEL is invalid')
  if (!/^\d+$/.test(config.JWT_EXPIRY) || Number(config.JWT_EXPIRY) < 60) addError('JWT_EXPIRY must be at least 60 seconds')
  if (!/^\d+$/.test(config.MAX_UPLOAD_MB) || Number(config.MAX_UPLOAD_MB) !== 500) {
    addError('MAX_UPLOAD_MB must be exactly 500 so the application policy remains below the 1000M CMS proxy envelope')
  }
  if (config.INITIAL_ADMIN_EMAIL && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.INITIAL_ADMIN_EMAIL)) addError('INITIAL_ADMIN_EMAIL must be valid')
  if (config.MAXIMUM_EXPECTED_PLAYERS) validatePositiveInteger('MAXIMUM_EXPECTED_PLAYERS', config.MAXIMUM_EXPECTED_PLAYERS, 1, 1000, addError)
  if (config.TEMPORARY_SPIKE_PLAYERS) validatePositiveInteger('TEMPORARY_SPIKE_PLAYERS', config.TEMPORARY_SPIKE_PLAYERS, 1, 2000, addError)
  if (/^\d+$/.test(config.MAXIMUM_EXPECTED_PLAYERS ?? '') && /^\d+$/.test(config.TEMPORARY_SPIKE_PLAYERS ?? '')
    && Number(config.TEMPORARY_SPIKE_PLAYERS) < Number(config.MAXIMUM_EXPECTED_PLAYERS)) {
    addError('TEMPORARY_SPIKE_PLAYERS must be at least MAXIMUM_EXPECTED_PLAYERS')
  }
  if (!['dual', 'signature'].includes(config.DEVICE_AUTH_MODE)) {
    addError('DEVICE_AUTH_MODE must be dual or signature for production')
  }
  if (config.DEVICE_AUTH_MODE === 'dual') {
    const expiresAt = new Date(config.DEVICE_AUTH_LEGACY_COMPATIBILITY_EXPIRES_AT)
    if (!config.DEVICE_AUTH_LEGACY_COMPATIBILITY_EXPIRES_AT || Number.isNaN(expiresAt.getTime())) {
      addError('DEVICE_AUTH_LEGACY_COMPATIBILITY_EXPIRES_AT is required as an ISO-8601 timestamp when DEVICE_AUTH_MODE=dual')
    } else if (expiresAt.getTime() <= Date.now()) {
      addError('DEVICE_AUTH_LEGACY_COMPATIBILITY_EXPIRES_AT must be in the future when DEVICE_AUTH_MODE=dual')
    }
  }
  if (config.POSTGRES_PASSWORD) validateSecret('POSTGRES_PASSWORD', config.POSTGRES_PASSWORD, 12, addError)
  if (config.POSTGRES_MONITORING_PASSWORD) validateSecret('POSTGRES_MONITORING_PASSWORD', config.POSTGRES_MONITORING_PASSWORD, 24, addError)
  if (config.MINIO_ACCESS_KEY) validateSecret('MINIO_ACCESS_KEY', config.MINIO_ACCESS_KEY, 8, addError)
  if (config.MINIO_SECRET_KEY) validateSecret('MINIO_SECRET_KEY', config.MINIO_SECRET_KEY, 16, addError)
  if (config.JWT_SECRET) validateSecret('JWT_SECRET', config.JWT_SECRET, 32, addError)
  if (config.VALKEY_PASSWORD) validateSecret('VALKEY_PASSWORD', config.VALKEY_PASSWORD, 24, addError)
  if (config.OBSERVABILITY_METRICS_BEARER_TOKEN) validateSecret('OBSERVABILITY_METRICS_BEARER_TOKEN', config.OBSERVABILITY_METRICS_BEARER_TOKEN, 32, addError)
  if (config.GRAFANA_ADMIN_USER && !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(config.GRAFANA_ADMIN_USER)) {
    addError('GRAFANA_ADMIN_USER must be 3-64 letters, numbers, dot, underscore, or hyphen')
  }
  if (config.GRAFANA_ADMIN_PASSWORD) validateSecret('GRAFANA_ADMIN_PASSWORD', config.GRAFANA_ADMIN_PASSWORD, 24, addError)
  if (config.BACKUP_OFFHOST_ACCESS_KEY) validateBackupCredential('BACKUP_OFFHOST_ACCESS_KEY', config.BACKUP_OFFHOST_ACCESS_KEY, 8, addError)
  if (config.BACKUP_OFFHOST_SECRET_KEY) validateBackupCredential('BACKUP_OFFHOST_SECRET_KEY', config.BACKUP_OFFHOST_SECRET_KEY, 16, addError)
  if (!['APPLICATION_OFFHOST', 'EXTERNAL_SIDECAR'].includes(config.BACKUP_MODE)) {
    addError('BACKUP_MODE must be APPLICATION_OFFHOST or EXTERNAL_SIDECAR')
  }
  if (config.BACKUP_INTERVAL_HOURS) validatePositiveInteger('BACKUP_INTERVAL_HOURS', config.BACKUP_INTERVAL_HOURS, 1, 168, addError)
  if (config.BACKUP_RETENTION_DAYS) validatePositiveInteger('BACKUP_RETENTION_DAYS', config.BACKUP_RETENTION_DAYS, 1, 3650, addError)
  if (config.BACKUP_MODE === 'APPLICATION_OFFHOST') {
    for (const name of [
      'BACKUP_OFFHOST_DESTINATION', 'BACKUP_OFFHOST_ENDPOINT', 'BACKUP_OFFHOST_REGION',
      'BACKUP_OFFHOST_ACCESS_KEY', 'BACKUP_OFFHOST_SECRET_KEY',
    ]) {
      if (!config[name] && !parsed.invalidKeys.has(name)) addError(`${name} is required when BACKUP_MODE=APPLICATION_OFFHOST`)
    }
    if (config.BACKUP_OFFHOST_DESTINATION) validateOffHostBackupDestination(config.BACKUP_OFFHOST_DESTINATION, addError)
    if (config.BACKUP_OFFHOST_ENDPOINT) validateOffHostBackupEndpoint(config.BACKUP_OFFHOST_ENDPOINT, addError)
  }
  if (config.BACKUP_MODE === 'EXTERNAL_SIDECAR') {
    const requiredSidecarFields = [
      'BACKUP_SCHEDULE_TIME', 'BACKUP_SCHEDULE_TIMEZONE', 'BACKUP_RETRY_SECONDS',
      'BACKUP_MAX_AGE_SECONDS', 'BACKUP_MIN_FREE_BYTES', 'BACKUP_HOST_PATH',
    ]
    for (const name of requiredSidecarFields) {
      if (!config[name] && !parsed.invalidKeys.has(name)) addError(`${name} is required when BACKUP_MODE=EXTERNAL_SIDECAR`)
    }
    for (const name of ['BACKUP_CPU_LIMIT', 'BACKUP_MEMORY_LIMIT', 'BACKUP_PIDS_LIMIT']) {
      if (!config[name] && !parsed.invalidKeys.has(name)) addError(`${name} is required when BACKUP_MODE=EXTERNAL_SIDECAR`)
    }
    if (config.BACKUP_INTERVAL_HOURS && config.BACKUP_INTERVAL_HOURS !== '24') {
      addError('EXTERNAL_SIDECAR requires BACKUP_INTERVAL_HOURS=24')
    }
    if (config.BACKUP_RETENTION_DAYS && config.BACKUP_RETENTION_DAYS !== '30') {
      addError('EXTERNAL_SIDECAR requires BACKUP_RETENTION_DAYS=30')
    }
    if (config.BACKUP_SCHEDULE_TIME && config.BACKUP_SCHEDULE_TIME !== '00:00') {
      addError('EXTERNAL_SIDECAR requires BACKUP_SCHEDULE_TIME=00:00')
    }
    if (config.BACKUP_SCHEDULE_TIMEZONE && config.BACKUP_SCHEDULE_TIMEZONE !== 'Asia/Kolkata') {
      addError('EXTERNAL_SIDECAR requires BACKUP_SCHEDULE_TIMEZONE=Asia/Kolkata')
    }
    if (config.BACKUP_RETRY_SECONDS) validatePositiveInteger('BACKUP_RETRY_SECONDS', config.BACKUP_RETRY_SECONDS, 60, 86400, addError)
    if (config.BACKUP_MAX_AGE_SECONDS) validatePositiveInteger('BACKUP_MAX_AGE_SECONDS', config.BACKUP_MAX_AGE_SECONDS, 86400, 604800, addError)
    if (config.BACKUP_MIN_FREE_BYTES) validatePositiveInteger('BACKUP_MIN_FREE_BYTES', config.BACKUP_MIN_FREE_BYTES, 1_073_741_824, 9_007_199_254_740_991, addError)
    const expectedBackupPath = config.SITE_NAME ? `/var/lib/darshan/backups/${config.SITE_NAME}` : ''
    if (config.BACKUP_HOST_PATH && config.BACKUP_HOST_PATH !== expectedBackupPath) {
      addError(`EXTERNAL_SIDECAR requires BACKUP_HOST_PATH=${expectedBackupPath}`)
    }
    for (const name of [
      'BACKUP_OFFHOST_DESTINATION', 'BACKUP_OFFHOST_ENDPOINT',
      'BACKUP_OFFHOST_ACCESS_KEY', 'BACKUP_OFFHOST_SECRET_KEY',
    ]) {
      if (config[name]) addError(`${name} must be empty when BACKUP_MODE=EXTERNAL_SIDECAR`)
    }
  }
  if (config.CONTAINER_LOG_MAX_SIZE) validateMemoryLimit('CONTAINER_LOG_MAX_SIZE', config.CONTAINER_LOG_MAX_SIZE, addError)
  if (config.CONTAINER_LOG_MAX_FILES) validatePositiveInteger('CONTAINER_LOG_MAX_FILES', config.CONTAINER_LOG_MAX_FILES, 2, 100, addError)
  for (const name of DISK_FREE_FIELDS) {
    if (config[name]) validatePositiveInteger(name, config[name], 1_073_741_824, 9_007_199_254_740_991, addError)
  }
  for (const component of RESOURCE_COMPONENTS) {
    if (config[`${component}_CPU_LIMIT`]) validateCpuLimit(`${component}_CPU_LIMIT`, config[`${component}_CPU_LIMIT`], addError)
    if (config[`${component}_MEMORY_LIMIT`]) validateMemoryLimit(`${component}_MEMORY_LIMIT`, config[`${component}_MEMORY_LIMIT`], addError)
    if (config[`${component}_PIDS_LIMIT`]) validatePositiveInteger(`${component}_PIDS_LIMIT`, config[`${component}_PIDS_LIMIT`], 16, 32768, addError)
  }
  for (const name of PATH_FIELDS) if (config[name]) config[name] = resolvePath(repoRoot, config[name])
  const requiredFiles = ['TRANSPORT_CA_CERT_FILE', 'DEVICE_CA_CERT_FILE', 'DEVICE_CA_KEY_FILE', 'RELEASE_SIGNING_PRIVATE_KEY']
  const privateKeys = ['DEVICE_CA_KEY_FILE', 'RELEASE_SIGNING_PRIVATE_KEY']
  if ((config.DEPLOYMENT_TOPOLOGY === 'single-vm' && config.INCLUDE_LIVE_MEDIA === 'true') || config.MEDIA_TLS_CERT_FILE || config.MEDIA_TLS_KEY_FILE) {
    requiredFiles.push('MEDIA_TLS_CERT_FILE', 'MEDIA_TLS_KEY_FILE')
    privateKeys.push('MEDIA_TLS_KEY_FILE')
  }
  if (config.TRANSPORT_TLS_MODE === 'internal-ca') {
    requiredFiles.push('TRANSPORT_CA_KEY_FILE')
    privateKeys.push('TRANSPORT_CA_KEY_FILE')
  } else if (config.TRANSPORT_TLS_MODE === 'provided') {
    requiredFiles.push(
      'CMS_TLS_CERT_FILE', 'CMS_TLS_KEY_FILE', 'BACKEND_TLS_CERT_FILE', 'BACKEND_TLS_KEY_FILE',
      'MINIO_TLS_CERT_FILE', 'MINIO_TLS_KEY_FILE', 'POSTGRES_TLS_CERT_FILE', 'POSTGRES_TLS_KEY_FILE',
      'VALKEY_TLS_CERT_FILE', 'VALKEY_TLS_KEY_FILE', 'OBSERVABILITY_TLS_CERT_FILE', 'OBSERVABILITY_TLS_KEY_FILE'
    )
    privateKeys.push('CMS_TLS_KEY_FILE', 'BACKEND_TLS_KEY_FILE', 'MINIO_TLS_KEY_FILE', 'POSTGRES_TLS_KEY_FILE', 'VALKEY_TLS_KEY_FILE', 'OBSERVABILITY_TLS_KEY_FILE')
  }
  for (const name of requiredFiles) {
    if (!config[name]) {
      if (!parsed.invalidKeys.has(name)) addError(`${name} is required for TRANSPORT_TLS_MODE=${config.TRANSPORT_TLS_MODE}`)
      continue
    }
    requireReadableFile(name, config[name], addError)
  }
  for (const name of privateKeys) {
    if (config[name]) requirePrivateKeyPermissions(name, config[name], addError)
  }
  if (!['measured', 'waived'].includes(config.CAPACITY_VALIDATION_MODE)) {
    addError('CAPACITY_VALIDATION_MODE must be measured or waived')
  } else if (config.CAPACITY_VALIDATION_MODE === 'measured') {
    if (!config.CAPACITY_EVIDENCE_FILE && !parsed.invalidKeys.has('CAPACITY_EVIDENCE_FILE')) {
      addError('CAPACITY_EVIDENCE_FILE is required when CAPACITY_VALIDATION_MODE=measured')
    } else if (config.CAPACITY_EVIDENCE_FILE) {
      requireReadableFile('CAPACITY_EVIDENCE_FILE', config.CAPACITY_EVIDENCE_FILE, addError)
    }
    for (const name of ['CAPACITY_WAIVER_APPROVED_BY', 'CAPACITY_WAIVER_REASON', 'CAPACITY_WAIVER_EXPIRES_AT']) {
      if (config[name]) addError(`${name} must be empty when CAPACITY_VALIDATION_MODE=measured`)
    }
    validateCapacityEvidence(config, addError)
  } else {
    if (config.CAPACITY_EVIDENCE_FILE) {
      addError('CAPACITY_EVIDENCE_FILE must be empty when CAPACITY_VALIDATION_MODE=waived')
    }
    validateCapacityWaiver(config, addError)
  }
  let securityContract
  if (parsed.explicit.has('BACKEND_SECURITY_PRESERVATION_CONTRACT') && !config.BACKEND_SECURITY_PRESERVATION_CONTRACT) {
    addError('BACKEND_SECURITY_PRESERVATION_CONTRACT must be nonempty when explicitly selected')
  }
  if (config.BACKEND_SECURITY_PRESERVATION_CONTRACT) {
    try { securityContract = validateBackendSecurityContract(config) }
    catch { addError('BACKEND_SECURITY_PRESERVATION_CONTRACT must be an unchanged regular current approved staging R2 contract') }
  }
  if (errors.length) throw createValidationError(errors)
  return { config, explicit: parsed.explicit, envFile: absoluteEnvFile, sourceText: text, secretFields: SECRET_FIELDS, outputs: OUTPUTS,
    ...(securityContract ? { securityContract } : {}) }
}

// Same-host roles retain their own Compose projects and TLS identities. Validate
// actual published sockets before any images are exported or host state changes.
export function singleVmLayoutErrors(config) {
  if (config.DEPLOYMENT_TOPOLOGY !== 'single-vm') return []
  const bindings = [
    ['DATA', ['POSTGRES_HOST_PORT', 'MINIO_HOST_PORT', 'MINIO_CONSOLE_PORT', 'DATA_METRICS_GATEWAY_HOST_PORT']],
    ['VALKEY', ['VALKEY_HOST_PORT', 'VALKEY_METRICS_GATEWAY_HOST_PORT']],
    ['BACKEND', ['API_HOST_PORT', 'BACKEND_METRICS_GATEWAY_HOST_PORT']],
    ['CMS', ['CMS_HTTP_PORT', 'CMS_HTTPS_PORT', 'CMS_METRICS_GATEWAY_HOST_PORT']],
    ['OBSERVABILITY', ['PROMETHEUS_HOST_PORT', 'ALERTMANAGER_HOST_PORT', 'GRAFANA_HOST_PORT']],
  ]
  if (config.INCLUDE_LIVE_MEDIA === 'true') bindings.push(['MEDIA', ['MEDIA_CONTROL_PORT', 'MEDIA_SIGNAL_PORT', 'MEDIA_RTC_TCP_PORT', 'MEDIA_METRICS_GATEWAY_HOST_PORT']])
  const errors = []
  const addresses = new Set(bindings.map(([role]) => config[`${role}_BIND_ADDRESS`]))
  if (addresses.size !== 1 || !net.isIPv4([...addresses][0] || '')) errors.push('single-vm requires every role to bind the same concrete IPv4 address')
  const sockets = new Map()
  for (const [role, ports] of bindings) {
    for (const field of ports) {
      const socket = `${config[`${role}_BIND_ADDRESS`]}:${Number(config[field])}/tcp`
      if (sockets.has(socket)) errors.push(`Single-VM published port collision: ${sockets.get(socket)} and ${field} at ${socket}`)
      sockets.set(socket, field)
    }
  }
  // The RTC UDP socket may share a numeric port with TCP; protocols are distinct.
  return errors
}

export function toAssemblerEnvironment(config) {
  return {
    ...config,
    DARSHAN_COMPATIBILITY_GENERATION: String(PRODUCTION_COMPATIBILITY_GENERATION),
    CMS_PUBLIC_SCHEME: 'https', MINIO_USE_SSL: 'true',
    ONPREM_CERT_MODE: config.TRANSPORT_TLS_MODE === 'internal-ca' ? 'generate' : 'provided',
    OUTPUT_BASE: config.BUNDLE_OUTPUT_BASE,
    CA_CERT_PATH: '/app/certs/device-ca.crt', CA_KEY_PATH: '/app/certs/device-ca.key',
    TLS_CERT_PATH: '/app/certs/server.crt', TLS_KEY_PATH: '/app/certs/server.key', SERVER_TLS_ENABLED: 'true',
    AUTH_COOKIE_SECURE: 'true', SIGNHEX_DEPLOYMENT_ID: config.SITE_NAME,
    SIGNHEX_ENVIRONMENT_NAME: 'production', SIGNHEX_SERVER_ID: `backend-${config.SITE_NAME}`,
  }
}

#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { spawnSync } from 'node:child_process'

export function renderLiveMediaRole(mediaDir, backendDir, repo, env = process.env) {
  const required = key => { if (!env[key]) throw new Error(`${key} is required for the media role`); return env[key] }
  const values = Object.fromEntries(['SITE_NAME', 'DARSHAN_RELEASE_ID', 'MEDIA_IMAGE', 'MEDIA_PRIVATE_HOST', 'MEDIA_BIND_ADDRESS',
    'MEDIA_CONTROL_PORT', 'MEDIA_SIGNAL_PORT', 'MEDIA_RTC_TCP_PORT', 'MEDIA_RTC_UDP_PORT', 'MEDIA_CPU_LIMIT', 'MEDIA_MEMORY_LIMIT',
    'MEDIA_PIDS_LIMIT', 'MEDIA_MIN_FREE_DISK_BYTES', 'BACKEND_PRIVATE_HOST', 'API_HOST_PORT', 'CMS_PUBLIC_HOST', 'CMS_HTTPS_PORT',
    'CONTAINER_LOG_MAX_SIZE', 'CONTAINER_LOG_MAX_FILES', 'NGINX_IMAGE', 'NODE_EXPORTER_IMAGE', 'METRICS_GATEWAY_HOST_PORT',
    'EXPORTER_CPU_LIMIT', 'EXPORTER_MEMORY_LIMIT', 'EXPORTER_PIDS_LIMIT'].map(key => [key, required(key)]))
  values.METRICS_GATEWAY_HOST_PORT = env.MEDIA_METRICS_GATEWAY_HOST_PORT || values.METRICS_GATEWAY_HOST_PORT
  values.CMS_PUBLIC_ORIGIN = new URL(`https://${values.CMS_PUBLIC_HOST}:${values.CMS_HTTPS_PORT}`).origin
  values.PRIVATE_ROOT = `/etc/darshan/sites/${values.SITE_NAME}/live`
  const put = (name, content, mode = 0o750) => fs.writeFileSync(path.join(mediaDir, name), content, { mode })
  fs.mkdirSync(mediaDir, { recursive: true })
  const templateRoot = path.join(repo, 'deployment/assets/media')
  for (const file of fs.readdirSync(templateRoot)) {
    if (!fs.statSync(path.join(templateRoot, file)).isFile()) continue
    if (file.startsWith('.') || file.endsWith('.test.py') || file === 'backend-live-runtime.sh') continue
    fs.copyFileSync(path.join(repo, 'deployment/assets/media', file), path.join(mediaDir, file))
    fs.chmodSync(path.join(mediaDir, file), file.endsWith('.sh') || file.endsWith('.py') ? 0o750 : 0o640)
  }
  // A lifecycle transaction must fence Docker restart at creation, not after it.
  const composeFile = path.join(mediaDir, 'docker-compose.yml')
  fs.writeFileSync(composeFile, fs.readFileSync(composeFile, 'utf8').replaceAll('restart: unless-stopped', 'restart: ${DARSHAN_UPDATE_RESTART_POLICY:-unless-stopped}'))
  // The updated watchdog is installed atomically before the backend-mode node
  // starts; its optional authority boot field must never reach an old parser.
  fs.copyFileSync(path.join(repo, 'darshan-media/host-watchdog.py'), path.join(mediaDir, 'host-watchdog.py'))
  fs.copyFileSync(path.join(repo, 'darshan-media/deploy/darshan-media-watchdog@.service'), path.join(mediaDir, 'darshan-media-watchdog@.service'))
  put('.env.production', Object.entries({ ...values, COMPOSE_PROJECT_NAME: `darshan-${values.SITE_NAME}-media` }).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', 0o640)
  put('role.json', JSON.stringify({ version: 1, site: values.SITE_NAME, release: values.DARSHAN_RELEASE_ID,
    private_root: values.PRIVATE_ROOT, control_url: `https://${values.MEDIA_PRIVATE_HOST}:${values.MEDIA_CONTROL_PORT}`,
    witness_url: `https://${values.BACKEND_PRIVATE_HOST}:${values.API_HOST_PORT}/api/v1/internal/live-media-witness`,
    media_image: values.MEDIA_IMAGE, media_uid: 1000, backend_effective_uid: 1000,
    acceptance: { capacity: 'UNMEASURED', direct_pidfd_lsm: 'OPEN', cross_vm: 'OPEN', windows: 'OPEN', restore: 'OPEN' } }, null, 2) + '\n', 0o640)
  put('COMPATIBILITY.json', JSON.stringify({ schemaVersion: 1, siteName: values.SITE_NAME, role: 'media', releaseId: values.DARSHAN_RELEASE_ID,
    sourceCommit: env.PLAYER_SOURCE_COMMIT, compatibilityGeneration: Number(env.DARSHAN_COMPATIBILITY_GENERATION),
    requires: { backend: Number(env.DARSHAN_COMPATIBILITY_GENERATION), player: Number(env.DARSHAN_COMPATIBILITY_GENERATION) } }, null, 2) + '\n', 0o640)
  put('metrics-gateway.conf', `pid /tmp/nginx.pid;
events {}
http {
  access_log off;
  server {
    listen 9443 ssl;
    ssl_certificate /etc/darshan/tls/server.crt;
    ssl_certificate_key /etc/darshan/tls/server.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    location = /healthz { return 200 "ok\\n"; }
    location = /darshan/compatibility {
      default_type application/json;
      return 200 '{"site":"${values.SITE_NAME}","role":"media","release_id":"${values.DARSHAN_RELEASE_ID}","source_commit":"${env.PLAYER_SOURCE_COMMIT}","compatibility_generation":${Number(env.DARSHAN_COMPATIBILITY_GENERATION)}}';
    }
    location = /node/metrics { proxy_pass http://node-exporter:9100/metrics; }
    location / { return 404; }
  }
}
`, 0o644)
  fs.copyFileSync(path.join(repo, 'docs/runbooks/live-media-vm-deployment.md'), path.join(mediaDir, 'README.md'))
  if (env.MEDIA_TLS_CERT_FILE || env.MEDIA_TLS_KEY_FILE) {
    for (const key of ['MEDIA_TLS_CERT_FILE', 'MEDIA_TLS_KEY_FILE', 'TRANSPORT_CA_CERT_FILE']) required(key)
    const openssl = args => {
      const result = spawnSync('openssl', args, { encoding: 'utf8' })
      if (result.status !== 0) throw new Error('Media TLS identity validation failed')
      return result.stdout
    }
    openssl(['verify', '-purpose', 'sslserver', net.isIP(values.MEDIA_PRIVATE_HOST) ? '-verify_ip' : '-verify_hostname',
      values.MEDIA_PRIVATE_HOST, '-CAfile', env.TRANSPORT_CA_CERT_FILE, env.MEDIA_TLS_CERT_FILE])
    openssl(['x509', '-in', env.MEDIA_TLS_CERT_FILE, '-noout', '-checkend', '86400'])
    if (openssl(['x509', '-in', env.MEDIA_TLS_CERT_FILE, '-pubkey', '-noout']) !== openssl(['pkey', '-in', env.MEDIA_TLS_KEY_FILE, '-pubout'])) throw new Error('Media TLS key mismatch')
    fs.mkdirSync(path.join(mediaDir, 'tls'), { mode: 0o700 })
    for (const [name, source] of [['media.crt', env.MEDIA_TLS_CERT_FILE], ['media.key', env.MEDIA_TLS_KEY_FILE], ['site-ca.crt', env.TRANSPORT_CA_CERT_FILE]]) {
      fs.copyFileSync(source, path.join(mediaDir, 'tls', name))
      fs.chmodSync(path.join(mediaDir, 'tls', name), 0o600)
    }
  }
  const privateRoot = values.PRIVATE_ROOT
  fs.copyFileSync(path.join(repo, 'deployment/assets/media/provision-private.py'), path.join(backendDir, 'provision-live-private.py'))
  fs.copyFileSync(path.join(repo, 'deployment/assets/media/backend-live-runtime.sh'), path.join(backendDir, 'live-runtime.sh'))
  fs.chmodSync(path.join(backendDir, 'live-runtime.sh'), 0o750)
  fs.writeFileSync(path.join(backendDir, 'docker-compose.live.yml'), `services:
  api: &live-api
    environment:
      DARSHAN_LIVE_RUNTIME_ENABLED: "true"
      DARSHAN_LIVE_AUTHORITY_FILE: /run/darshan-live/authority.json
      DARSHAN_LIVE_MEDIA_CONTROL_URL: https://${values.MEDIA_PRIVATE_HOST}:${values.MEDIA_CONTROL_PORT}
      DARSHAN_LIVE_MEDIA_CA_CERT_PATH: /run/darshan-live/site-ca.crt
      DARSHAN_LIVE_MEDIA_CONTROL_SECRET_FILE: /run/darshan-live/control-secret
      DARSHAN_LIVE_NODE_WITNESS_SECRET_FILE: /run/darshan-live/witness-secret
    volumes:
      - ${privateRoot}/backend:/run/darshan-live:ro
  worker:
    <<: *live-api
`, { mode: 0o640 })
  fs.writeFileSync(path.join(backendDir, 'LIVE_RUNTIME.json'), JSON.stringify({ enabledByDefault: false, privateRoot,
    effectiveUid: 1000, mediaOrigin: `https://${values.MEDIA_PRIVATE_HOST}:${values.MEDIA_CONTROL_PORT}` }, null, 2) + '\n', { mode: 0o640 })
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  renderLiveMediaRole(...process.argv.slice(2))
}

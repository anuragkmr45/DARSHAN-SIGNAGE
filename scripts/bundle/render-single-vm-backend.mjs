#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function renderSingleVmBackend(directory, site) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(site)) throw new Error('Invalid single-VM site')
  const compose = path.join(directory, 'docker-compose.yml')
  const source = fs.readFileSync(compose, 'utf8')
  const marker = '      - ./certs:/run/darshan-input-certs:ro'
  if (source.split(marker).length !== 3) throw new Error('Expected exactly API and worker certificate mounts')
  fs.writeFileSync(compose, source.replaceAll(marker, `${marker}\n      - /etc/darshan/sites/${site}/ordinary-authority:/run/darshan-authority:ro`))
  fs.appendFileSync(path.join(directory, '.env.production'), '\nDARSHAN_PLAYBACK_AUTHORITY_FILE=/run/darshan-authority/ordinary-witness.json\n')
  const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../single-vm/authority-maintenance.sh')
  fs.copyFileSync(script, path.join(directory, 'authority-maintenance.sh'))
  fs.chmodSync(path.join(directory, 'authority-maintenance.sh'), 0o750)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) renderSingleVmBackend(process.argv[2], process.argv[3])

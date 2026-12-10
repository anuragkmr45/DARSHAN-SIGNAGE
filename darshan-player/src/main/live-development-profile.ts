import * as fs from 'fs'
import * as path from 'path'
import type { AppConfig } from '../common/types'
import { loadPlayerFileConfig } from '../common/file-config'
const LIVE_MARKER = '.darshan-normal-live-test.json'
const QA_MARKER = '.darshan-normal-qa-test.json'
const QA_FLAG = 'DARSHAN_QA_PROFILE_ISOLATION'
const QA_SESSION_DIRECTORY = 'chromium-session'
const PATH_SELECTORS = ['DARSHAN_PLAYER_CONFIG_FILE', 'SIGNHEX_PLAYER_CONFIG_FILE', 'DARSHAN_CONFIG_PATH', 'SIGNAGE_CONFIG_PATH', 'HEXMON_CONFIG_PATH',
  'DARSHAN_CACHE_PATH', 'HEXMON_CACHE_PATH', 'DARSHAN_MTLS_CERT_DIR', 'HEXMON_MTLS_CERT_DIR', 'DARSHAN_MTLS_CERT_PATH', 'HEXMON_MTLS_CERT_PATH',
  'DARSHAN_MTLS_KEY_PATH', 'HEXMON_MTLS_KEY_PATH', 'DARSHAN_MTLS_CA_PATH', 'HEXMON_MTLS_CA_PATH'] as const
function equalPath(a: string, b: string): boolean { return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b }
function privateOwner(stat: fs.Stats, mode: number): boolean {
  return process.platform === 'win32' || ((stat.mode & 0o777) === mode && (typeof process.getuid !== 'function' || stat.uid === process.getuid()))
}
function ownedTestRoot(env: NodeJS.ProcessEnv, markerName: string, purpose: string): string {
  const root = env['DARSHAN_RUNTIME_ROOT']
  if (!root || !path.isAbsolute(root)) throw new Error('Normal integration requires an explicit private profile')
  // Normal startup intentionally migrates legacy Linux identity when only a
  // runtime root is selected. Explicit paths suppress that legacy import.
  if (!['DARSHAN_CONFIG_PATH', 'DARSHAN_CACHE_PATH', 'DARSHAN_MTLS_CERT_DIR'].every(key => env[key] && ownedPath(root, env[key]!))) throw new Error('Normal integration requires explicit owned config, cache and identity paths')
  const directory = fs.lstatSync(root)
  if (!directory.isDirectory() || directory.isSymbolicLink() || !privateOwner(directory, 0o700) || !equalPath(fs.realpathSync(root), path.resolve(root))) throw new Error('Invalid normal integration profile')
  for (const key of PATH_SELECTORS) {
    if (env[key] && !ownedPath(root, env[key]!)) throw new Error('Normal integration paths must stay in the owned profile')
  }
  const markerPath = path.join(root, markerName), marker = fs.lstatSync(markerPath)
  if (!marker.isFile() || marker.isSymbolicLink() || !privateOwner(marker, 0o600) || marker.size > 1024) throw new Error('Invalid normal integration marker')
  const handle = fs.openSync(markerPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const opened = fs.fstatSync(handle)
    if (!opened.isFile() || opened.dev !== marker.dev || opened.ino !== marker.ino || !privateOwner(opened, 0o600)) throw new Error('Changed normal integration marker')
    const buffer = Buffer.alloc(1025), bytes = fs.readSync(handle, buffer, 0, buffer.length, 0)
    if (bytes > 1024) throw new Error('Changed normal integration marker')
    const value = JSON.parse(buffer.subarray(0, bytes).toString('utf8')) as Record<string, unknown>
    if (!value || typeof value !== 'object' || Object.keys(value).sort().join(',') !== 'purpose,version' || value['version'] !== 1 || value['purpose'] !== purpose) throw new Error('Invalid normal integration marker')
  } finally { fs.closeSync(handle) }
  return path.resolve(root)
}

export function developmentLiveTestRoot(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env[QA_FLAG] !== undefined && env['DARSHAN_DEV_LIVE_CAPABILITY'] !== undefined) throw new Error('Normal QA and development LIVE profile flags cannot be combined')
  if (env['DARSHAN_DEV_LIVE_CAPABILITY'] !== '1') return undefined
  if (env['DARSHAN_RUNTIME_MODE'] !== 'dev') throw new Error('Live integration override requires explicit development mode')
  return ownedTestRoot(env, LIVE_MARKER, 'normal-live-integration')
}

/** Profile isolation is independent of playback authority and LIVE capability.
 * An explicit QA-only profile uses the unchanged fullscreen QA runtime policy. */
export function normalPlayerTestRoot(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env[QA_FLAG] === undefined) return developmentLiveTestRoot(env)
  if (env[QA_FLAG] !== '1' || env['DARSHAN_DEV_LIVE_CAPABILITY'] !== undefined) throw new Error('Invalid or mixed normal QA profile flags')
  if (env['DARSHAN_RUNTIME_MODE'] !== 'qa') throw new Error('Normal QA isolation requires explicit QA mode')
  const root = ownedTestRoot(env, QA_MARKER, 'normal-qa-integration')
  validateQaConfigurationPaths(root, env)
  return root
}

/** Read-only selection; the dispatcher creates this validated child before
 * ordinary imports can initialize Chromium sessions or application caches. */
export function normalPlayerTestSessionDataPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env[QA_FLAG] === undefined) return undefined
  const root = normalPlayerTestRoot(env)
  return root ? path.join(root, QA_SESSION_DIRECTORY) : undefined
}

/** ConfigManager can save during construction. Inspect every path-bearing
 * configuration layer read-only before allowing that constructor to load. */
function validateQaConfigurationPaths(root: string, env: NodeJS.ProcessEnv): void {
  const sessionData = path.join(root, QA_SESSION_DIRECTORY)
  if (!ownedPath(root, sessionData)) throw new Error('Invalid normal QA Chromium session directory')
  if (fs.existsSync(sessionData)) {
    const stat = fs.lstatSync(sessionData)
    if (!privateOwner(stat, 0o700) || !stat.isDirectory() || stat.isSymbolicLink() ||
      !equalPath(fs.realpathSync(sessionData), path.resolve(sessionData))) throw new Error('Invalid normal QA Chromium session directory')
  }
  const disjoint = (selected: string): void => {
    // Enforce Windows case-folded separation on every platform, including
    // exact aliases and ancestor/descendant writer paths. A shared parent is OK.
    const left = path.resolve(sessionData).toLowerCase(), right = path.resolve(selected).toLowerCase()
    if (left === right || left.startsWith(right + path.sep) || right.startsWith(left + path.sep)) {
      throw new Error('Normal QA paths must not overlap Chromium session storage')
    }
  }
  for (const key of PATH_SELECTORS) if (env[key]) disjoint(env[key]!)
  const certDir = env['DARSHAN_MTLS_CERT_DIR']!
  const defaults = {
    cache: { path: env['DARSHAN_CACHE_PATH'] },
    mtls: {
      certPath: env['DARSHAN_MTLS_CERT_PATH'] || env['HEXMON_MTLS_CERT_PATH'] || path.join(certDir, 'client.crt'),
      keyPath: env['DARSHAN_MTLS_KEY_PATH'] || env['HEXMON_MTLS_KEY_PATH'] || path.join(certDir, 'client.key'),
      caPath: env['DARSHAN_MTLS_CA_PATH'] || env['HEXMON_MTLS_CA_PATH'] || path.join(certDir, 'ca.crt'),
    },
    transportTls: { caPath: env['DARSHAN_TRANSPORT_TLS_CA_PATH'] || '' },
    observability: {
      tlsCertPath: env['DARSHAN_OBSERVABILITY_TLS_CERT_PATH'] || '',
      tlsKeyPath: env['DARSHAN_OBSERVABILITY_TLS_KEY_PATH'] || '',
      tlsCaPath: env['DARSHAN_OBSERVABILITY_TLS_CA_PATH'] || '',
    },
  }
  const validate = (value: unknown): void => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid normal QA configuration object')
    for (const [section, fields, optional] of [
      ['cache', ['path'], false], ['mtls', ['certPath', 'keyPath', 'caPath'], false],
      ['transportTls', ['caPath'], true], ['observability', ['tlsCertPath', 'tlsKeyPath', 'tlsCaPath'], true],
    ] as const) {
      const group = (value as Record<string, unknown>)[section]
      if (group === undefined) continue
      if (!group || typeof group !== 'object' || Array.isArray(group)) throw new Error('Invalid normal QA configuration section: ' + section)
      for (const field of fields) {
        const selected = (group as Record<string, unknown>)[field]
        if (selected === undefined || (optional && selected === '')) continue
        if (typeof selected !== 'string' || !ownedPath(root, selected)) throw new Error('Normal QA configuration path must stay in its owned profile: ' + section + '.' + field)
        disjoint(selected)
      }
    }
  }
  validate(defaults)
  const filename = env['DARSHAN_CONFIG_PATH']!
  if (fs.existsSync(filename)) {
    if (!fs.lstatSync(filename).isFile()) throw new Error('Normal QA runtime configuration must be a regular file')
    let runtime: unknown
    try { runtime = JSON.parse(fs.readFileSync(filename, 'utf8')) }
    catch { throw new Error('Invalid normal QA runtime configuration JSON') }
    validate(runtime)
  }
  // Use the real CONFIG2 schema/selector, without loading an OS site default
  // or creating ConfigManager/identity/cache singletons. Reject every supplied
  // path even if a later layer would otherwise override it.
  validate(loadPlayerFileConfig(env, { allowDefaultPath: false }).config)
  for (const name of ['device-state.json', 'pairing-credential', 'pairing-completion.json']) {
    const selected = path.join(path.dirname(filename), name)
    if (!ownedPath(root, selected)) throw new Error('Normal QA identity state must stay in its owned profile')
    disjoint(selected)
  }
}

/** Autostart belongs to the OS user, not Electron userData. Private integration
 * profiles must not remove or replace an ordinary installation's login entry. */
export async function registerNormalProfileAutostart(register: () => Promise<unknown>, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  // A deployment-owned task/service must not replace another installation's
  // OS login entry. This changes startup ownership, never playback authority.
  if (env['DARSHAN_AUTOSTART_MANAGED_EXTERNALLY'] === 'true') return
  if (!normalPlayerTestRoot(env)) await register()
}

/** Reject existing symlink/junction components before identity/cache creation. */
function ownedPath(root: string, value: string): boolean {
  if (!within(root, value)) return false
  const boundary = path.resolve(root)
  let current = path.resolve(value)
  while (!equalPath(current, boundary)) {
    try { if (fs.lstatSync(current).isSymbolicLink()) return false }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false }
    current = path.dirname(current)
  }
  return true
}
function within(root: string, value: string): boolean {
  if (!path.isAbsolute(value)) return false
  const relative = path.relative(root, path.resolve(value))
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}
/** Private development fixture only; production capability has its own strict
 * opt-in path in player-capabilities and must pass the release runtime gates. */
export function developmentLiveCapability(config: AppConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  if (config.runtime.mode !== 'dev' || config.livePlayback?.enabled !== true) return false
  try {
    const root = developmentLiveTestRoot(env)
    if (!root || !within(root, config.cache.path) || ![config.mtls.certPath, config.mtls.keyPath, config.mtls.caPath].every(value => within(root, value))) return false
    const backend = new URL(config.apiBase)
    return !backend.username && !backend.password && !backend.search && !backend.hash && backend.pathname === '/' &&
      ['http:', 'https:'].includes(backend.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname.toLowerCase())
  } catch { return false }
}

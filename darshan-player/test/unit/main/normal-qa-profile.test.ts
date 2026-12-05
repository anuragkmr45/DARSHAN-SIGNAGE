const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')
const { normalPlayerTestRoot, normalPlayerTestSessionDataPath, developmentLiveTestRoot, developmentLiveCapability, registerNormalProfileAutostart } = require('../../../src/main/live-development-profile')
const { buildPlayerCapabilities } = require('../../../src/main/services/player-capabilities')
const { getRuntimeWindowPolicy } = require('../../../src/main/runtime-mode')

function dispatchProfile(current) {
  const events = []
  const source = fs.readFileSync(path.join(__dirname, '../../../src/main/index.ts'), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  vm.runInNewContext(compiled, {
    exports: {}, process: { argv: ['owned-player'], env: current }, console: { error() {} },
    require: name => {
      if (name === 'electron') return { app: { setPath: (name, value) => events.push(['setPath', name, value]), exit: code => events.push(['exit', code]) } }
      if (name === './live-prototype/config') return { parseLivePrototypeArgument: () => undefined }
      if (name === 'fs') return { mkdirSync: (value, options) => events.push(['mkdir', value, options.recursive, options.mode]) }
      if (name === './live-development-profile') return { normalPlayerTestRoot: () => normalPlayerTestRoot(current), normalPlayerTestSessionDataPath: () => normalPlayerTestSessionDataPath(current) }
      if (name === './application') { events.push(['application']); return {} }
      throw new Error('Unexpected startup import: ' + name)
    },
  })
  return events
}

describe('Explicit owned normal QA profile', () => {
  let root, env, marker, outside
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'normal-qa-owned-'))
    fs.chmodSync(root, 0o700)
    marker = path.join(root, '.darshan-normal-qa-test.json')
    fs.writeFileSync(marker, JSON.stringify({ version: 1, purpose: 'normal-qa-integration' }), { mode: 0o600 })
    env = { DARSHAN_QA_PROFILE_ISOLATION: '1', DARSHAN_RUNTIME_MODE: 'qa', DARSHAN_RUNTIME_ROOT: root,
      DARSHAN_CONFIG_PATH: path.join(root, 'config.json'), DARSHAN_CACHE_PATH: path.join(root, 'cache'), DARSHAN_MTLS_CERT_DIR: path.join(root, 'certs') }
  })
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
    if (outside) fs.rmSync(outside, { recursive: true, force: true })
    outside = undefined
  })

  it('selects owned userData while keeping the unchanged QA fullscreen/kiosk policy', () => {
    expect(normalPlayerTestRoot(env)).to.equal(root)
    const policy = getRuntimeWindowPolicy(env.DARSHAN_RUNTIME_MODE)
    expect(policy.fullscreen).to.equal(true)
    expect(policy.kiosk).to.equal(true)
    expect(policy.frame).to.equal(false)
    expect(policy.disableInput).to.equal(true)
  })

  it('isolates userData before loading the real ordinary application dispatcher', () => {
    expect(dispatchProfile(env)).to.deep.equal([['mkdir', path.join(root, 'chromium-session'), true, 0o700], ['setPath', 'userData', root], ['setPath', 'sessionData', path.join(root, 'chromium-session')], ['application']])
    expect(dispatchProfile({ ...env, DARSHAN_DEV_LIVE_CAPABILITY: '1' })).to.deep.equal([['exit', 1]])
  })

  it('selects a separate Chromium session only for explicit QA isolation', () => {
    expect(normalPlayerTestSessionDataPath(env)).to.equal(path.join(root, 'chromium-session'))
    expect(normalPlayerTestSessionDataPath({ DARSHAN_RUNTIME_MODE: 'qa' })).to.equal(undefined)
    expect(normalPlayerTestSessionDataPath({ DARSHAN_RUNTIME_MODE: 'production' })).to.equal(undefined)
    const dev = { ...env, DARSHAN_DEV_LIVE_CAPABILITY: '1', DARSHAN_RUNTIME_MODE: 'dev' }; delete dev.DARSHAN_QA_PROFILE_ISOLATION
    expect(normalPlayerTestSessionDataPath(dev)).to.equal(undefined)
    expect(dispatchProfile({ DARSHAN_RUNTIME_MODE: 'production' })).to.deep.equal([['application']])
  })

  it('rejects case-folded session aliases and descendants in every environment path selector before any write', () => {
    for (const key of ['DARSHAN_CONFIG_PATH', 'DARSHAN_CACHE_PATH', 'DARSHAN_MTLS_CERT_DIR', 'DARSHAN_PLAYER_CONFIG_FILE', 'SIGNHEX_PLAYER_CONFIG_FILE',
      'SIGNAGE_CONFIG_PATH', 'HEXMON_CONFIG_PATH', 'HEXMON_CACHE_PATH', 'HEXMON_MTLS_CERT_DIR', 'DARSHAN_MTLS_CERT_PATH', 'HEXMON_MTLS_CERT_PATH',
      'DARSHAN_MTLS_KEY_PATH', 'HEXMON_MTLS_KEY_PATH', 'DARSHAN_MTLS_CA_PATH', 'HEXMON_MTLS_CA_PATH', 'DARSHAN_TRANSPORT_TLS_CA_PATH',
      'DARSHAN_OBSERVABILITY_TLS_CERT_PATH', 'DARSHAN_OBSERVABILITY_TLS_KEY_PATH', 'DARSHAN_OBSERVABILITY_TLS_CA_PATH']) {
      for (const value of [path.join(root, 'chromium-session'), path.join(root, 'CHROMIUM-SESSION'), path.join(root, 'chromium-session', 'nested')]) {
        const changed = { ...env, [key]: value }
        expect(() => normalPlayerTestRoot(changed), key + ': ' + value).to.throw('overlap Chromium')
        expect(dispatchProfile(changed)).to.deep.equal([['exit', 1]])
      }
    }
    expect(fs.readdirSync(root)).to.deep.equal(['.darshan-normal-qa-test.json'])
  })

  it('rejects session aliases in persisted runtime and actual CONFIG2 layers while accepting distinct siblings', () => {
    for (const [section, field] of [['cache', 'path'], ['mtls', 'certPath'], ['mtls', 'keyPath'], ['mtls', 'caPath'], ['transportTls', 'caPath'], ['observability', 'tlsCertPath'], ['observability', 'tlsKeyPath'], ['observability', 'tlsCaPath']]) {
      const bytes = JSON.stringify({ [section]: { [field]: path.join(root, 'CHROMIUM-SESSION', 'nested') } })
      fs.writeFileSync(env.DARSHAN_CONFIG_PATH, bytes)
      expect(() => normalPlayerTestRoot(env)).to.throw('overlap Chromium')
      expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
      expect(fs.readFileSync(env.DARSHAN_CONFIG_PATH, 'utf8')).to.equal(bytes)
    }
    fs.unlinkSync(env.DARSHAN_CONFIG_PATH)
    const selected = path.join(root, 'site.json')
    for (const [section, field] of [['transportTls', 'caPath'], ['observability', 'tlsCertPath'], ['observability', 'tlsKeyPath'], ['observability', 'tlsCaPath']]) {
      fs.writeFileSync(selected, JSON.stringify({ player: { [section]: { [field]: path.join(root, 'chromium-session', 'nested') } } }))
      expect(dispatchProfile({ ...env, DARSHAN_PLAYER_CONFIG_FILE: selected })).to.deep.equal([['exit', 1]])
    }
    fs.unlinkSync(selected)
    const bytes = JSON.stringify({ cache: { path: path.join(root, 'cache') }, mtls: { keyPath: path.join(root, 'certs', 'client.key') } })
    fs.writeFileSync(env.DARSHAN_CONFIG_PATH, bytes)
    expect(normalPlayerTestRoot(env)).to.equal(root)
    expect(fs.readdirSync(root).sort()).to.deep.equal(['.darshan-normal-qa-test.json', 'config.json'])
  })

  it('accepts an existing private Chromium directory but refuses a file, alias or permissive directory before startup', function () {
    const session = path.join(root, 'chromium-session')
    fs.writeFileSync(session, 'preserve')
    expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
    expect(fs.readFileSync(session, 'utf8')).to.equal('preserve')
    fs.unlinkSync(session)
    fs.mkdirSync(session, { mode: 0o700 })
    expect(normalPlayerTestSessionDataPath(env)).to.equal(session)
    if (process.platform !== 'win32') {
      fs.chmodSync(session, 0o755)
      expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
      fs.chmodSync(session, 0o700); fs.rmdirSync(session)
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'normal-qa-preserved-'))
      fs.symlinkSync(outside, session, 'dir')
      expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
      expect(fs.readdirSync(outside)).to.deep.equal([])
    }
  })

  it('leaves autostart untouched only for the validated owned QA profile', async () => {
    let registrations = 0
    const register = async () => { registrations += 1 }
    await registerNormalProfileAutostart(register, env)
    expect(registrations).to.equal(0)
    for (const mode of ['dev', 'qa', 'production']) await registerNormalProfileAutostart(register, { DARSHAN_RUNTIME_MODE: mode })
    expect(registrations).to.equal(3)
    let refused = false
    try { await registerNormalProfileAutostart(register, { ...env, DARSHAN_RUNTIME_MODE: 'production' }) } catch { refused = true }
    expect(refused).to.equal(true)
    expect(registrations).to.equal(3)
  })

  it('does not grant development LIVE capability or change unflagged QA/production startup', () => {
    const config = { runtime: { mode: 'qa' }, livePlayback: { enabled: true }, apiBase: 'https://127.0.0.1:15443',
      cache: { path: path.join(root, 'cache') }, mtls: { certPath: path.join(root, 'certs/client.crt'), keyPath: path.join(root, 'certs/client.key'), caPath: path.join(root, 'certs/ca.crt') } }
    expect(developmentLiveTestRoot(env)).to.equal(undefined)
    expect(developmentLiveCapability(config, env)).to.equal(false)
    expect(developmentLiveCapability({ ...config, runtime: { mode: 'dev' } }, env)).to.equal(false)
    expect(buildPlayerCapabilities(config, env).features).not.to.include('live_broadcast_v1')
    expect(normalPlayerTestRoot({ DARSHAN_RUNTIME_MODE: 'qa' })).to.equal(undefined)
    expect(normalPlayerTestRoot({ DARSHAN_RUNTIME_MODE: 'production' })).to.equal(undefined)
  })

  it('rejects unknown/mixed flags, non-QA modes and missing explicit paths', () => {
    for (const flag of ['', '0', 'true', '2']) expect(() => normalPlayerTestRoot({ ...env, DARSHAN_QA_PROFILE_ISOLATION: flag })).to.throw()
    for (const flag of ['', '0', '1']) expect(() => normalPlayerTestRoot({ ...env, DARSHAN_DEV_LIVE_CAPABILITY: flag })).to.throw()
    for (const mode of ['dev', 'production', '']) expect(() => normalPlayerTestRoot({ ...env, DARSHAN_RUNTIME_MODE: mode })).to.throw()
    for (const key of ['DARSHAN_CONFIG_PATH', 'DARSHAN_CACHE_PATH', 'DARSHAN_MTLS_CERT_DIR']) {
      const missing = { ...env }; delete missing[key]
      expect(() => normalPlayerTestRoot(missing)).to.throw()
    }
  })

  it('rejects path escapes and preserves a sentinel outside the owned profile', () => {
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'normal-qa-preserved-'))
    const sentinel = path.join(outside, 'identity'); fs.writeFileSync(sentinel, 'preserve existing identity')
    for (const key of ['DARSHAN_CONFIG_PATH', 'DARSHAN_CACHE_PATH', 'DARSHAN_MTLS_CERT_DIR', 'DARSHAN_MTLS_KEY_PATH', 'DARSHAN_PLAYER_CONFIG_FILE', 'HEXMON_CONFIG_PATH']) {
      expect(() => normalPlayerTestRoot({ ...env, [key]: sentinel })).to.throw()
    }
    expect(() => normalPlayerTestRoot({ ...env, DARSHAN_CACHE_PATH: root })).to.throw()
    expect(() => normalPlayerTestRoot({ ...env, DARSHAN_CONFIG_PATH: 'relative.json' })).to.throw()
    expect(fs.readFileSync(sentinel, 'utf8')).to.equal('preserve existing identity')
  })

  it('rejects symlink/junction selectors before loading config or creating identity', function () {
    if (process.platform === 'win32') this.skip()
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'normal-qa-preserved-'))
    fs.symlinkSync(outside, path.join(root, 'alias'), 'dir')
    expect(() => normalPlayerTestRoot({ ...env, DARSHAN_CONFIG_PATH: path.join(root, 'alias/config.json') })).to.throw()
    expect(() => normalPlayerTestRoot({ ...env, DARSHAN_MTLS_CERT_DIR: path.join(root, 'alias') })).to.throw()
    expect(fs.readdirSync(outside)).to.deep.equal([])
  })

  it('requires the separate QA marker, exact purpose/version and private Linux modes', () => {
    for (const value of [{ version: 1, purpose: 'normal-live-integration' }, { version: 2, purpose: 'normal-qa-integration' }, { version: 1, purpose: 'normal-qa-integration', extra: true }]) {
      fs.writeFileSync(marker, JSON.stringify(value))
      expect(() => normalPlayerTestRoot(env)).to.throw()
    }
    fs.unlinkSync(marker)
    fs.writeFileSync(path.join(root, '.darshan-normal-live-test.json'), JSON.stringify({ version: 1, purpose: 'normal-live-integration' }), { mode: 0o600 })
    expect(() => normalPlayerTestRoot(env)).to.throw()
    fs.writeFileSync(marker, JSON.stringify({ version: 1, purpose: 'normal-qa-integration' }), { mode: 0o600 })
    if (process.platform !== 'win32') {
      fs.chmodSync(marker, 0o644)
      expect(() => normalPlayerTestRoot(env)).to.throw()
      fs.chmodSync(marker, 0o600); fs.chmodSync(root, 0o755)
      expect(() => normalPlayerTestRoot(env)).to.throw()
    }
  })

  it('rejects persisted path overrides before ordinary application construction and leaves sentinel bytes untouched', () => {
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'normal-qa-preserved-'))
    const sentinel = path.join(outside, 'identity'); fs.writeFileSync(sentinel, 'preserve existing identity')
    for (const [section, field] of [['cache', 'path'], ['mtls', 'certPath'], ['mtls', 'keyPath'], ['mtls', 'caPath'], ['transportTls', 'caPath'], ['observability', 'tlsKeyPath']]) {
      const bytes = JSON.stringify({ [section]: { [field]: sentinel } })
      fs.writeFileSync(env.DARSHAN_CONFIG_PATH, bytes)
      expect(() => normalPlayerTestRoot(env)).to.throw('configuration path must stay')
      expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
      expect(fs.readFileSync(env.DARSHAN_CONFIG_PATH, 'utf8')).to.equal(bytes)
      expect(fs.readFileSync(sentinel, 'utf8')).to.equal('preserve existing identity')
    }
    expect(fs.readdirSync(outside)).to.deep.equal(['identity'])
  })

  it('accepts owned persisted paths and empty optional TLS fields without writing the profile', () => {
    const value = { runtime: { mode: 'qa' }, deviceId: 'preserved-qa-device', cache: { path: path.join(root, 'cache') },
      mtls: { certPath: path.join(root, 'certs/client.crt'), keyPath: path.join(root, 'certs/client.key'), caPath: path.join(root, 'certs/ca.crt') },
      transportTls: { caPath: '' }, observability: { tlsCertPath: '', tlsKeyPath: '', tlsCaPath: '' } }
    const bytes = JSON.stringify(value)
    fs.writeFileSync(env.DARSHAN_CONFIG_PATH, bytes)
    expect(normalPlayerTestRoot(env)).to.equal(root)
    expect(dispatchProfile(env)).to.deep.equal([['mkdir', path.join(root, 'chromium-session'), true, 0o700], ['setPath', 'userData', root], ['setPath', 'sessionData', path.join(root, 'chromium-session')], ['application']])
    expect(fs.readFileSync(env.DARSHAN_CONFIG_PATH, 'utf8')).to.equal(bytes)
    expect(fs.readdirSync(root).sort()).to.deep.equal(['.darshan-normal-qa-test.json', 'config.json'])
  })

  it('checks actual selected CONFIG2 and default TLS selectors rather than only runtime JSON', () => {
    const selected = path.join(root, 'site.json')
    for (const [section, field] of [['transportTls', 'caPath'], ['observability', 'tlsCertPath'], ['observability', 'tlsKeyPath'], ['observability', 'tlsCaPath']]) {
      fs.writeFileSync(selected, JSON.stringify({ player: { [section]: { [field]: path.join(path.dirname(root), 'outside.pem') } } }))
      expect(() => normalPlayerTestRoot({ ...env, DARSHAN_PLAYER_CONFIG_FILE: selected })).to.throw('configuration path must stay')
      expect(dispatchProfile({ ...env, DARSHAN_PLAYER_CONFIG_FILE: selected })).to.deep.equal([['exit', 1]])
    }
    for (const key of ['DARSHAN_TRANSPORT_TLS_CA_PATH', 'DARSHAN_OBSERVABILITY_TLS_CERT_PATH', 'DARSHAN_OBSERVABILITY_TLS_KEY_PATH', 'DARSHAN_OBSERVABILITY_TLS_CA_PATH']) {
      expect(() => normalPlayerTestRoot({ ...env, [key]: path.join(path.dirname(root), 'outside.pem') })).to.throw('configuration path must stay')
    }
    fs.writeFileSync(selected, JSON.stringify({ player: { cache: { maxBytes: 128 * 1024 * 1024 }, transportTls: { caPath: path.join(root, 'trust/ca.crt') } } }))
    expect(normalPlayerTestRoot({ ...env, DARSHAN_PLAYER_CONFIG_FILE: selected })).to.equal(root)
  })

  it('rejects malformed saved config instead of allowing constructor fallback writes', () => {
    for (const bytes of ['{broken', 'null', '[]', JSON.stringify({ cache: { path: null } }), JSON.stringify({ mtls: { keyPath: 42 } })]) {
      fs.writeFileSync(env.DARSHAN_CONFIG_PATH, bytes)
      expect(() => normalPlayerTestRoot(env)).to.throw()
      expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
      expect(fs.readFileSync(env.DARSHAN_CONFIG_PATH, 'utf8')).to.equal(bytes)
    }
  })

  it('rejects persisted symlink paths and derived private-key/state aliases before ordinary startup', function () {
    if (process.platform === 'win32') this.skip()
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'normal-qa-preserved-'))
    const sentinel = path.join(outside, 'identity'); fs.writeFileSync(sentinel, 'preserve existing identity')
    fs.symlinkSync(outside, path.join(root, 'alias'), 'dir')
    fs.writeFileSync(env.DARSHAN_CONFIG_PATH, JSON.stringify({ cache: { path: path.join(root, 'alias/cache') } }))
    expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
    fs.unlinkSync(env.DARSHAN_CONFIG_PATH)
    fs.mkdirSync(env.DARSHAN_MTLS_CERT_DIR)
    fs.symlinkSync(sentinel, path.join(env.DARSHAN_MTLS_CERT_DIR, 'client.key'))
    expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
    fs.unlinkSync(path.join(env.DARSHAN_MTLS_CERT_DIR, 'client.key'))
    fs.symlinkSync(sentinel, path.join(root, 'pairing-credential'))
    expect(dispatchProfile(env)).to.deep.equal([['exit', 1]])
    expect(fs.readFileSync(sentinel, 'utf8')).to.equal('preserve existing identity')
  })
})

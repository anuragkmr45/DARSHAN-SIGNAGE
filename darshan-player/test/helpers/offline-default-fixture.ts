const fs = require('fs'), path = require('path'), http = require('http'), sinon = require('sinon')
const { expect } = require('chai')
const { createTempDir, cleanupTempDir, calculateHash, createTestCertificateAuthority } = require('./test-utils.ts')
const { isPlayerSourceModulePath } = require('./module-paths.cjs')

export async function offlineDefaultFixture() {
  const directory = createTempDir('offline-default-receipt-'), sandbox = sinon.createSandbox()
  const selected = /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/i
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => selected.test(key)))
  for (const key of Object.keys(inherited)) delete process.env[key]
  const owned = file => { const rel = path.relative(directory, path.resolve(file)); if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Unowned offline fixture path') }
  const clear = () => { for (const key of Object.keys(require.cache)) if (isPlayerSourceModulePath(key)) delete require.cache[key] }
  const cert = createTestCertificateAuthority('Owned offline default identity')
  for (const [name, bytes] of Object.entries({ 'client.crt': cert.certPem, 'client.key': cert.keyPem, 'ca.crt': cert.certPem, 'pairing-credential': 'a'.repeat(64) })) {
    fs.writeFileSync(path.join(directory, name), bytes, { mode: 0o600 })
  }
  const bytes = Buffer.from('owned immutable default restart bytes'), sha256 = calculateHash(bytes)
  let reads = 0
  const sockets = new Set<any>()
  const server = http.createServer((_request, response) => { reads++; response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': bytes.length }); response.end(bytes) })
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  Object.assign(process.env, { DARSHAN_RUNTIME_ROOT: directory, DARSHAN_CONFIG_PATH: path.join(directory, 'config.json'),
    DARSHAN_CACHE_PATH: path.join(directory, 'cache'), DARSHAN_MTLS_CERT_DIR: directory,
    DARSHAN_MTLS_CERT_PATH: path.join(directory, 'client.crt'), DARSHAN_MTLS_KEY_PATH: path.join(directory, 'client.key'), DARSHAN_MTLS_CA_PATH: path.join(directory, 'ca.crt') })
  const device = '11111111-1111-4111-8111-111111111111', media = '22222222-2222-4222-8222-222222222222', epoch = '33333333-3333-4333-8333-333333333333'
  fs.writeFileSync(process.env.DARSHAN_CONFIG_PATH, JSON.stringify({ apiBase: base, wsUrl: base.replace('http:', 'ws:'), deviceId: device,
    environment: { name: 'development', deploymentId: 'owned-offline-default', serverId: 'owned-api' },
    mtls: { enabled: false, certPath: path.join(directory, 'client.crt'), keyPath: path.join(directory, 'client.key'), caPath: path.join(directory, 'ca.crt') },
    cache: { path: path.join(directory, 'cache'), maxBytes: 10485760 }, realtime: { enabled: false } }))
  clear()
  let cache, snapshots, defaults, guard, store, pairing, flow
  const graph = () => {
    const config = require('../../src/common/config').getConfigManager().getConfig()
    for (const file of [config.cache.path, config.mtls.certPath, config.mtls.keyPath, config.mtls.caPath]) owned(file)
    store = require('../../src/main/services/device-state-store').getDeviceStateStore(); owned(store.statePath)
    cache = require('../../src/main/services/cache/cache-manager').getCacheManager()
    pairing = require('../../src/main/services/pairing-service').getPairingService()
    // Local identity construction remains real and owned. This fixture controls
    // authenticated Backend responses; it does not qualify a target handshake.
    sandbox.stub(pairing, 'isPairedDevice').returns(true)
    sandbox.stub(pairing, 'getStoredIdentityHealth').returns({ health: 'complete', issues: [] })
    guard = require('../../src/main/services/secure-playback-guard').getSecurePlaybackGuard()
    snapshots = require('../../src/main/services/snapshot-manager').getSnapshotManager()
  }
  graph()
  const payload = { source: 'SCREEN', aspect_ratio: '16:9', media_id: media, version: 'accepted-default-v1',
    media: { id: media, type: 'IMAGE', content_type: 'image/png', media_url: `${base}/asset.png`, sha256, size: bytes.length } }
  const control = (selection = { kind: 'default', media_id: media, version: payload.version }, revision = '1') => {
    const now = Date.now()
    return { version: 1, complete: true, device_id: device, deployment_id: 'owned-offline-default', generation: '1', epoch, revision,
      issued_at: new Date(now).toISOString(), valid_until: new Date(now + 120000).toISOString(), selection,
      next_selection: null, next_transition_at: null, reported_publication: null, receipt_token: 'b'.repeat(64) }
  }
  const accept = async (expectReceipt = true) => {
    await store.update({ deviceId: device, fingerprint: 'owned-serial', lastValidatedDeviceId: device,
      lastPairingValidationStatus: 'VALID', lastPairingValidatedAt: new Date().toISOString(),
      lastValidatedServerIdentity: { environment: 'development', deploymentId: 'owned-offline-default', serverId: 'owned-api' } })
    defaults = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    snapshots.acceptPlaybackControl(control(), { elapsedMs: 0 })
    guard.markBackendSuccess('owned-authenticated-bootstrap')
    sandbox.stub(require('../../src/main/services/settings/settings-client').getSettingsClient(), 'getDefaultMedia').resolves(payload)
    await defaults.refreshNow('owned-authenticated-default')
    if (expectReceipt) expect(store.getState().offlineDefaultReceipt, 'accepted verified default must be durably bound').to.be.an('object')
    return defaults.getCurrent().media.local_path
  }
  const closeGraph = async () => {
    flow?.stop(); snapshots?.stop(); guard?.reset()
    require('../../src/main/services/network/request-queue').getRequestQueue().stopPeriodicFlush()
    await cache.cleanup()
    await store.persistenceTail.catch(() => undefined)
  }
  const restart = async (beforeDefaults?, beforeGraph?) => {
    await closeGraph(); sandbox.restore(); clear()
    if (beforeGraph) await beforeGraph()
    graph()
    if (beforeDefaults) await beforeDefaults(cache, store)
    defaults = require('../../src/main/services/settings/default-media-service').getDefaultMediaService()
    return defaults
  }
  const startOffline = async () => {
    const { DeviceApiError } = require('../../src/common/types')
    flow = require('../../src/main/services/player-flow').getPlayerFlow()
    flow.bindDefaultMediaListener(); flow.bindSecurePlaybackGuard()
    sandbox.stub(flow, 'validateBackendPairingStatus').rejects(new DeviceApiError({ code: 'NETWORK_ERROR', message: 'Owned offline Backend', transient: true }))
    await flow.start()
    return flow
  }
  const cleanup = async () => {
    try { await closeGraph(); await cache.clear(true) }
    finally {
      for (const socket of sockets) socket.destroy()
      await new Promise(resolve => server.close(resolve))
      sandbox.restore(); clear()
      for (const key of Object.keys(process.env)) if (selected.test(key)) delete process.env[key]
      Object.assign(process.env, inherited); cleanupTempDir(directory)
    }
  }
  return { directory, sandbox, device, media, epoch, payload, control, accept, restart, startOffline, cleanup,
    bytes, sha256, cert, get reads() { return reads }, get cache() { return cache }, get defaults() { return defaults },
    get snapshots() { return snapshots }, get guard() { return guard }, get store() { return store } }
}

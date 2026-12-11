const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const https = require('https')
const crypto = require('crypto')
const forge = require('node-forge')
const { WebSocketServer } = require('ws')
const { createTestCertificateAuthority, waitFor } = require('../helpers/test-utils.ts')
const { isPlayerSourceModulePath } = require('../helpers/module-paths.cjs')

describe('Doctor canonical signed Socket.IO over real strict TLS', function () {
  this.timeout(30000)
  let directory: string
  let inherited: Record<string, string | undefined>
  let server: any
  let sockets: any
  let certificates: any
  let endpoint: string
  let connections: Set<any>
  let behavior: string
  let authVerified: number
  let received: any[]
  let reportedCertificatePath: string
  const deviceId = '11111111-1111-4111-8111-111111111111'
  const challenge = 'c'.repeat(64)
  const connectionId = '22222222-2222-4222-8222-222222222222'
  const selector = /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/i
  const resetModules = () => {
    for (const key of Object.keys(require.cache)) if (isPlayerSourceModulePath(key)) delete require.cache[key]
  }
  before(async () => {
    inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => selector.test(key)))
    for (const key of Object.keys(inherited)) delete process.env[key]
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-doctor-wire-'))
    certificates = createTestCertificateAuthority('Doctor Fixture')
    const certificate = forge.pki.certificateFromPem(certificates.certPem)
    certificate.setExtensions([
      { name: 'basicConstraints', cA: true },
      { name: 'keyUsage', keyCertSign: true, digitalSignature: true, keyEncipherment: true },
      { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
    ])
    certificate.sign(forge.pki.privateKeyFromPem(certificates.keyPem), forge.md.sha256.create())
    certificates.certPem = forge.pki.certificateToPem(certificate)
    for (const [name, contents] of Object.entries({ 'client.crt': certificates.certPem, 'client.key': certificates.keyPem, 'ca.crt': certificates.certPem })) {
      fs.writeFileSync(path.join(directory, name), contents, { mode: 0o600 })
    }
    server = https.createServer({ key: certificates.keyPem, cert: certificates.certPem })
    sockets = new WebSocketServer({ server, path: '/socket.io/', maxPayload: 32768 })
    connections = new Set()
    sockets.on('connection', (socket: any, request: any) => {
      connections.add(socket); socket.once('close', () => connections.delete(socket))
      expect(request.url).to.equal('/socket.io/?EIO=4&transport=websocket')
      socket.send('0' + JSON.stringify({ sid: 'fixture-engine-id', upgrades: [], pingInterval: 25000, pingTimeout: 20000 }))
      let admitted = false
      socket.on('message', (data: any) => {
        const packet = data.toString()
        if (packet.startsWith('40/device,')) {
          const auth = JSON.parse(packet.slice('40/device,'.length))
          // Same canonical v1 payload consumed by the server's existing signed
          // handshake verifier; this fixture performs actual RSA verification.
          const payload = ['DARSHAN_DEVICE_SOCKET_AUTH_V1', 'CONNECT', '/device', deviceId, 'fixture-serial', auth.auth_timestamp, auth.auth_nonce].join('\n')
          const verified = auth.device_id === deviceId && auth.device_serial === 'fixture-serial' && auth.auth_version === 'v1' &&
            crypto.verify('RSA-SHA256', Buffer.from(payload), new crypto.X509Certificate(certificates.certPem).publicKey, Buffer.from(auth.auth_signature, 'base64'))
          if (!verified || behavior === 'reject-auth') { socket.send('44/device,{"message":"Unauthorized"}'); return }
          authVerified++; admitted = true
          if (behavior === 'silent-namespace') return
          if (behavior === 'wrong-namespace') {
            socket.send('40/device-other,{"sid":"wrong-namespace-id"}')
            setTimeout(() => { if (socket.readyState === 1) socket.send('44/device,{"message":"Not admitted"}') }, 50)
          } else socket.send('40/device,{"sid":"fixture-namespace-id"}')
        }
        if (!packet.startsWith('42/device,')) return
        expect(admitted).to.equal(true)
        const [event, payload] = JSON.parse(packet.slice('42/device,'.length))
        received.push({ event, payload })
        if (event === 'HELLO' && behavior === 'malformed-event') { socket.send('42/device,[invalid-json'); return }
        if (event === 'HELLO') socket.send('42/device,' + JSON.stringify(['HELLO_ACK', {
          type: 'HELLO_ACK', protocol_version: '1.0', device_id: deviceId, session_id: payload.session_id,
          connection_id: connectionId, server_time: new Date().toISOString(), server_release_id: 'fixture-release', compatibility_generation: 1,
        }]))
        if (event === 'PING') socket.send('42/device,' + JSON.stringify(['PONG', {
          type: 'PONG', server_time: new Date().toISOString(), echo: behavior === 'stale-pong' ? { ...payload, nonce: 'old' } : payload,
        }]))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    endpoint = `wss://127.0.0.1:${server.address().port}/ws`
  })
  beforeEach(() => {
    behavior = 'accept'; authVerified = 0; received = []
    reportedCertificatePath = path.join(directory, 'client.crt')
    process.env.DARSHAN_RUNTIME_ROOT = directory
    process.env.DARSHAN_CONFIG_PATH = path.join(directory, 'config.json')
    process.env.DARSHAN_CACHE_PATH = path.join(directory, 'cache')
    process.env.DARSHAN_MTLS_CERT_DIR = directory
    process.env.DARSHAN_MTLS_CERT_PATH = path.join(directory, 'client.crt')
    process.env.DARSHAN_MTLS_KEY_PATH = path.join(directory, 'client.key')
    process.env.DARSHAN_MTLS_CA_PATH = path.join(directory, 'ca.crt')
    fs.writeFileSync(process.env.DARSHAN_CONFIG_PATH, JSON.stringify({
      apiBase: endpoint.replace('wss:', 'https:').replace('/ws', '/api'), wsUrl: endpoint,
      realtime: { enabled: true, signedAuthEnabled: true, deviceNamespace: '/device' },
      transportTls: { enabled: true, strictCertificateValidation: true, caPath: path.join(directory, 'ca.crt') },
      environment: { compatibilityGeneration: 1 },
    }))
    resetModules()
    const { getConfigManager } = require('../../src/common/config')
    for (const value of Object.values(getConfigManager().getRuntimePaths())) {
      if (typeof value === 'string') expect(path.relative(directory, path.resolve(value))).not.to.match(/^\.\.(?:[\\/]|$)/)
    }
    const certPaths = require('../../src/main/services/cert-manager').getCertificateManager().getCertificatePaths()
    for (const value of Object.values(certPaths)) expect(path.relative(directory, path.resolve(value))).not.to.match(/^\.\.(?:[\\/]|$)/)
  })
  afterEach(() => {
    const { disposeHttpClient } = require('../../src/main/services/network/http-client')
    disposeHttpClient(); resetModules()
  })
  after(async () => {
    for (const connection of connections) connection.terminate()
    await new Promise<void>((resolve) => sockets.close(resolve))
    await new Promise<void>((resolve) => server.close(resolve))
    for (const key of Object.keys(process.env)) if (selector.test(key)) delete process.env[key]
    for (const [key, value] of Object.entries(inherited)) if (value !== undefined) process.env[key] = value
    fs.rmSync(directory, { recursive: true, force: true })
  })
  async function probe() {
    const { getConfigManager } = require('../../src/common/config')
    const { runDoctorTransportProbe } = require('../../src/main/services/doctor-transport')
    const result = await runDoctorTransportProbe({
      challenge, paired: true, config: getConfigManager().getConfig(), deviceId,
      deviceSerial: 'fixture-serial', certificatePath: reportedCertificatePath,
    })
    // The client close event precedes the peer's close callback by a tick.
    // Observe both ends independently instead of equating their event ordering.
    await waitFor(() => connections.size === 0, 2000, 5)
    return result
  }
  it('proves actual signed namespace admission, matching HELLO/PONG and completed native close', async () => {
    const before = crypto.createHash('sha256').update(fs.readFileSync(path.join(directory, 'client.key'))).digest('hex')
    const result = await probe()
    expect(result).to.include({ status: 'authenticated', challenge, connectionId, closed: true, connectedAtObservation: true })
    expect(result.endpoint).to.equal(endpoint.replace('/ws', '/socket.io/?EIO=4&transport=websocket'))
    expect(authVerified).to.equal(1); expect(connections.size).to.equal(0)
    expect(received.map((entry) => entry.event)).to.deep.equal(['HELLO', 'PING'])
    expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(directory, 'client.key'))).digest('hex')).to.equal(before)
    expect(fs.existsSync(path.join(directory, 'device-state.json'))).to.equal(false)
  })
  it('refuses namespace authentication denial and closes its real TLS socket', async () => {
    behavior = 'reject-auth'
    const result = await probe()
    expect(result.status).to.equal('failed'); expect(authVerified).to.equal(0); expect(connections.size).to.equal(0)
  })
  it('refuses a stale challenge on an otherwise authenticated real connection', async () => {
    behavior = 'stale-pong'
    const result = await probe()
    expect(result.code).to.equal('PONG_CHALLENGE_MISMATCH'); expect(authVerified).to.equal(1); expect(connections.size).to.equal(0)
  })
  it('refuses an untrusted server certificate without namespace admission', async () => {
    const { getConfigManager } = require('../../src/common/config')
    const untrusted = path.join(directory, 'untrusted.crt')
    fs.writeFileSync(untrusted, createTestCertificateAuthority().certPem)
    getConfigManager().updateConfig({ transportTls: { enabled: true, strictCertificateValidation: true, caPath: untrusted } })
    const result = await probe()
    expect(result.status).to.equal('failed'); expect(authVerified).to.equal(0); expect(received).to.deep.equal([])
  })
  it('does not mistake a neighboring namespace for authenticated device admission', async () => {
    behavior = 'wrong-namespace'
    const result = await probe()
    expect(result.status).to.equal('failed'); expect(authVerified).to.equal(1)
    expect(received).to.deep.equal([])
  })
  it('rejects malformed Socket.IO event JSON through the normal failure and joined-close path', async () => {
    behavior = 'malformed-event'
    const result = await probe()
    expect(result.code).to.equal('TRANSPORT_REJECTED'); expect(authVerified).to.equal(1)
    expect(received.map((entry) => entry.event)).to.deep.equal(['HELLO'])
  })
  it('retains the timed-out native socket until joined close and leaves no peer connection', async () => {
    behavior = 'silent-namespace'
    const result = await probe()
    expect(result.status).to.equal('failed'); expect(result.closed).not.to.equal(true)
    expect(authVerified).to.equal(1); expect(received).to.deep.equal([]); expect(connections.size).to.equal(0)
  })
  it('refuses a different reported leaf certificate even when canonical auth signs with the valid fixture key', async () => {
    reportedCertificatePath = path.join(directory, 'unrelated-leaf.crt')
    fs.writeFileSync(reportedCertificatePath, createTestCertificateAuthority().certPem)
    const result = await probe()
    expect(result.code).to.equal('SIGNING_KEY_CERTIFICATE_MISMATCH')
    expect(authVerified).to.equal(0); expect(received).to.deep.equal([])
  })
})

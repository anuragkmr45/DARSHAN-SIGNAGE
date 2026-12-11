const { expect } = require('chai')
const { EventEmitter } = require('events')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createHash, sign, X509Certificate } = require('crypto')
const { createTestCertificateAuthority } = require('../../helpers/test-utils.ts')
const { runDoctorTransportProbe } = require('../../../src/main/services/doctor-transport')

describe('Doctor authenticated transport proof', function () {
  this.timeout(10000)
  let directory: string
  let certificatePath: string
  let certificate: string
  let privateKey: string
  let otherPrivateKey: string
  const challenge = 'a'.repeat(64)
  const deviceId = '11111111-1111-4111-8111-111111111111'
  const connectionId = '22222222-2222-4222-8222-222222222222'
  const config = () => ({
    apiBase: 'https://localhost:8443/api', wsUrl: 'wss://localhost:8443/ws',
    realtime: { enabled: true, signedAuthEnabled: true, deviceNamespace: '/device' },
    transportTls: { enabled: true, strictCertificateValidation: true, caPath: certificatePath },
    environment: { compatibilityGeneration: 1 },
  })
  before(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-doctor-proof-'))
    certificatePath = path.join(directory, 'certificate.crt')
    const issued = createTestCertificateAuthority()
    certificate = issued.certPem; privateKey = issued.keyPem
    otherPrivateKey = createTestCertificateAuthority().keyPem
    fs.writeFileSync(certificatePath, certificate)
  })
  after(() => fs.rmSync(directory, { recursive: true, force: true }))

  function fixture(options: any = {}) {
    const events: any[] = []
    class Transport extends EventEmitter {
      connected = false
      closed = false
      async connect() { this.connected = true }
      isConnected() { return this.connected }
      async disconnectAndWait() {
        this.connected = false; this.closed = true
        if (options.closeFails) throw new Error('private-key-sensitive-error')
        this.emit('disconnect')
      }
      sendEvent(event: string, payload: any) {
        events.push({ event, payload })
        if (options.silent) return
        if (options.disconnect) { this.connected = false; this.emit('disconnect'); return }
        if (event === 'HELLO') this.emit('HELLO_ACK', {
          type: 'HELLO_ACK', protocol_version: '1.0', device_id: deviceId,
          session_id: payload.session_id, connection_id: connectionId,
          server_time: new Date().toISOString(), server_release_id: 'r-test', compatibility_generation: 1,
          ...options.hello,
        })
        if (event === 'PING') {
          if (options.disconnectedAtObservation) this.connected = false
          this.emit('PONG', { type: 'PONG', server_time: new Date().toISOString(), echo: { ...payload, ...options.echo } })
        }
      }
    }
    const transport = new Transport()
    const buildAuthPayload = (input: any) => ['DARSHAN_DEVICE_SOCKET_AUTH_V1', 'CONNECT', '/device', input.deviceId, input.serial, input.timestamp, input.nonce].join('\n')
    const dependencies = {
      buildAuthPayload,
      buildAuth: async () => {
        if (options.legacy) return { device_id: deviceId, device_serial: 'sensitive-serial' }
        const timestamp = Date.now().toString(), nonce = 'b'.repeat(32)
        return {
          device_id: deviceId, device_serial: 'sensitive-serial', auth_version: 'v1',
          auth_timestamp: timestamp, auth_nonce: nonce,
          auth_signature: sign('RSA-SHA256', Buffer.from(buildAuthPayload({ deviceId, serial: 'sensitive-serial', timestamp, nonce })), options.wrongKey ? otherPrivateKey : privateKey).toString('base64'),
        }
      },
      buildUrl: () => 'wss://localhost:8443/socket.io/?EIO=4&transport=websocket',
      createTransport: () => transport,
      deadlineMs: options.silent ? 10 : 1000,
    }
    const input = { challenge, paired: true, deviceId, deviceSerial: 'sensitive-serial', config: config(), certificatePath, ...options.input }
    return { input, dependencies, transport, events }
  }
  async function execute(options: any = {}) {
    const f = fixture(options)
    return { ...f, result: await runDoctorTransportProbe(f.input, f.dependencies) }
  }
  it('binds actual HELLO identity and same-socket PONG, joins close, and emits no credentials', async () => {
    const { result, transport, events } = await execute()
    expect(result).to.include({ status: 'authenticated', challenge, sessionId: `doctor-${challenge}`,
      connectionId, authVersion: 'v1', protocolVersion: '1.0', strictTls: true,
      pongChallenge: challenge, connectedAtObservation: true, closed: true })
    expect(result.deviceIdSha256).to.equal(createHash('sha256').update(deviceId).digest('hex'))
    expect(result.certificateFingerprintSha256).to.equal(createHash('sha256').update(new X509Certificate(certificate).raw).digest('hex'))
    expect(transport.closed).to.equal(true)
    expect(events.map((item: any) => item.event)).to.deep.equal(['HELLO', 'PING'])
    expect(events[0].payload).to.have.all.keys('type', 'protocol_version', 'device_id', 'session_id')
    expect(JSON.stringify(result)).not.to.include(deviceId).and.not.to.include('sensitive-serial').and.not.to.include('SSSSSSSS')
  })
  it('does not contact the server without a helper challenge or paired identity', async () => {
    for (const [input, status] of [[{ challenge: undefined }, 'not_requested'], [{ paired: false }, 'not_paired']]) {
      const { result, events } = await execute({ input })
      expect(result.status).to.equal(status); expect(events).to.deep.equal([])
    }
  })
  it('rejects malformed external challenges without echoing them', async () => {
    const { result } = await execute({ input: { challenge: 'credential-like-invalid-input' } })
    expect(result).to.deep.equal({ schemaVersion: 1, status: 'failed', code: 'INVALID_CHALLENGE' })
  })
  it('refuses legacy authentication fallback', async () => {
    const { result, events } = await execute({ legacy: true })
    expect(result.code).to.equal('SIGNED_AUTH_UNAVAILABLE'); expect(events).to.deep.equal([])
  })
  it('refuses a real signature produced by a different key than the reported leaf certificate', async () => {
    const { result, events } = await execute({ wrongKey: true })
    expect(result.code).to.equal('SIGNING_KEY_CERTIFICATE_MISMATCH'); expect(events).to.deep.equal([])
  })
  it('requires configured strict TLS and signed realtime without overriding the configuration', async () => {
    for (const update of [
      { transportTls: { enabled: false, strictCertificateValidation: true } },
      { transportTls: { enabled: true, strictCertificateValidation: false } },
      { realtime: { enabled: true, signedAuthEnabled: false, deviceNamespace: '/device' } },
      { wsUrl: 'ws://localhost/ws' }, { wsUrl: 'wss://user:secret@localhost/ws' },
    ]) {
      const { result, events } = await execute({ input: { config: { ...config(), ...update } } })
      expect(result.status).to.equal('failed'); expect(events).to.deep.equal([])
    }
  })
  for (const [name, hello] of [
    ['another device', { device_id: '33333333-3333-4333-8333-333333333333' }],
    ['old session', { session_id: 'old-doctor-session' }],
    ['missing connection', { connection_id: undefined }],
    ['another protocol', { protocol_version: '2.0' }],
    ['invalid server time', { server_time: 'invalid' }],
    ['missing release', { server_release_id: '' }],
    ['incompatible server', { compatibility_generation: 2 }],
  ]) it(`refuses HELLO_ACK with ${name}`, async () => {
    const { result, transport, events } = await execute({ hello })
    expect(result.status).to.equal('failed'); expect(transport.closed).to.equal(true)
    expect(events.map((item: any) => item.event)).to.deep.equal(['HELLO'])
  })
  it('refuses a stale PONG challenge', async () => {
    const { result } = await execute({ echo: { nonce: 'b'.repeat(64) } })
    expect(result.code).to.equal('PONG_CHALLENGE_MISMATCH')
  })
  it('refuses disconnected or unclosed transports', async () => {
    for (const options of [{ disconnect: true }, { disconnectedAtObservation: true }, { closeFails: true }]) {
      const { result } = await execute(options)
      expect(result.status).to.equal('failed'); expect(result.closed).not.to.equal(true)
      expect(JSON.stringify(result)).not.to.include('private-key-sensitive-error')
    }
  })
  it('bounds a non-responsive server and still joins close', async () => {
    const { result, transport } = await execute({ silent: true })
    expect(result.code).to.equal('TRANSPORT_DEADLINE_EXCEEDED'); expect(transport.closed).to.equal(true)
  })
})

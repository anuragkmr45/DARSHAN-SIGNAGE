const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const https = require('https')
const crypto = require('crypto')
const forge = require('node-forge')
const sinon = require('sinon')
const { normalizeModulePath } = require('../helpers/module-paths.cjs')
const { createTestCertificateAuthority } = require('../helpers/test-utils.ts')

describe('Credential-bound HTTP mTLS connection reuse', function () {
  this.timeout(20000)
  const device = '11111111-1111-4111-8111-111111111111'
  const environmentKey = key => /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/i.test(key) || ['API_BASE_URL', 'WS_URL'].includes(key)
  const clearModules = () => {
    for (const key of Object.keys(require.cache)) {
      const name = normalizeModulePath(key)
      if (name.includes('/src/main/services/') || name.includes('/src/common/')) delete require.cache[key]
    }
  }
  let authority, otherAuthority, serverIdentity, otherServerIdentity, firstIdentity, renewedIdentity, rotatedIdentity
  let folder, saved, server, sockets, client, manager, config, base, requests, connections, sentinel, inheritedFolder
  const issue = (ca, serial, serverRole = false, existingKey?) => {
    const keys = existingKey || forge.pki.rsa.generateKeyPair(2048)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = serial
    cert.validity.notBefore = new Date(Date.now() - 60000)
    cert.validity.notAfter = new Date(Date.now() + 86400000)
    cert.setSubject([{ name: 'commonName', value: serverRole ? 'localhost' : 'owned-device' }])
    cert.setIssuer(forge.pki.certificateFromPem(ca.certPem).subject.attributes)
    cert.setExtensions([
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', clientAuth: !serverRole, serverAuth: serverRole },
      ...(serverRole ? [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }] : []),
    ])
    cert.sign(forge.pki.privateKeyFromPem(ca.keyPem), forge.md.sha256.create())
    return { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey), keys }
  }
  const owned = candidate => {
    const relative = path.relative(folder, path.resolve(candidate))
    expect(relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), 'owned fixture path').to.equal(true)
  }
  const writeIdentity = value => {
    fs.writeFileSync(config.mtls.certPath, value.cert, { mode: 0o600 })
    fs.writeFileSync(config.mtls.keyPath, value.key, { mode: 0o600 })
    fs.writeFileSync(config.mtls.caPath, authority.certPem)
  }
  const get = suffix => client.get(`/api/v1/device/${device}/${suffix}`, { retry: false, proxy: false })
  const failed = async operation => {
    try { await operation; throw Error('EXPECTED_REQUEST_FAILURE') } catch (error) {
      if (error.message === 'EXPECTED_REQUEST_FAILURE') throw error
      return error
    }
  }
  const strictMode = async (strictCertificateValidation = true) => {
    const handler = server.listeners('request')[0]
    const events = Object.fromEntries(['connection', 'secureConnection', 'tlsClientError'].map(name => [name, server.listeners(name)]))
    await new Promise(resolve => server.close(resolve))
    server = https.createServer({ key: serverIdentity.key, cert: serverIdentity.cert, requestCert: false }, handler)
    server.keepAliveTimeout = 10000
    for (const [name, listeners] of Object.entries(events)) for (const listener of listeners as any[]) server.on(name, listener)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `https://127.0.0.1:${server.address().port}`
    config = manager.updateConfig({ apiBase: base, wsUrl: base.replace('https:', 'wss:') + '/ws',
      mtls: { ...config.mtls, enabled: false }, transportTls: { ...config.transportTls, strictCertificateValidation } })
    client.applyConfig(config)
    const live = new (require('../../src/main/services/live-authority-client').LiveAuthorityClient)(device)
    return suffix => live.request('GET', `/api/v1/device/${device}/${suffix}`, undefined)
  }

  before(() => {
    authority = createTestCertificateAuthority('owned mTLS CA')
    otherAuthority = createTestCertificateAuthority('other owned mTLS CA')
    serverIdentity = issue(authority, '2001', true)
    otherServerIdentity = issue(otherAuthority, '2002', true)
    firstIdentity = issue(authority, '3001')
    renewedIdentity = issue(authority, '3002', false, firstIdentity.keys)
    rotatedIdentity = issue(authority, '3003')
  })

  beforeEach(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-mtls-reuse-'))
    inheritedFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-mtls-inherited-'))
    sentinel = path.join(inheritedFolder, 'client.key')
    fs.writeFileSync(sentinel, 'inherited profile must remain byte identical')
    saved = Object.fromEntries(Object.entries(process.env).filter(([key]) => environmentKey(key)))
    // Deliberately inherit a different owned profile before fixture isolation.
    // Neither configuration imports nor CertificateManager may touch it.
    process.env.DARSHAN_RUNTIME_ROOT = inheritedFolder
    process.env.DARSHAN_CONFIG_PATH = path.join(inheritedFolder, 'config.json')
    for (const key of Object.keys(process.env)) if (environmentKey(key)) delete process.env[key]
    process.env.DARSHAN_RUNTIME_ROOT = folder
    process.env.DARSHAN_CONFIG_PATH = process.env.HEXMON_CONFIG_PATH = path.join(folder, 'config.json')
    process.env.DARSHAN_CACHE_PATH = path.join(folder, 'cache')
    process.env.DARSHAN_MTLS_CERT_DIR = folder
    process.env.DARSHAN_MTLS_CERT_PATH = path.join(folder, 'client.crt')
    process.env.DARSHAN_MTLS_KEY_PATH = path.join(folder, 'client.key')
    process.env.DARSHAN_MTLS_CA_PATH = path.join(folder, 'client-ca.crt')
    sockets = new Set(); requests = []; connections = 0
    const socketIds = new WeakMap()
    server = https.createServer({ key: serverIdentity.key, cert: serverIdentity.cert,
      ca: [authority.certPem, otherAuthority.certPem], requestCert: true, rejectUnauthorized: true }, (req, res) => {
      requests.push({ url: req.url, connection: socketIds.get(req.socket), peer: req.socket.getPeerCertificate().fingerprint256,
        serial: req.headers['x-device-serial'], timestamp: req.headers['x-device-timestamp'], signature: req.headers['x-device-signature'] })
      if (req.url.endsWith('/slow')) return
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ connection: socketIds.get(req.socket), peer: req.socket.getPeerCertificate().fingerprint256 }))
    })
    server.keepAliveTimeout = 10000
    server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
    server.on('secureConnection', socket => { socketIds.set(socket, ++connections) })
    server.on('tlsClientError', () => {})
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `https://127.0.0.1:${server.address().port}`
    fs.writeFileSync(path.join(folder, 'transport-ca.crt'), authority.certPem)
    fs.writeFileSync(process.env.DARSHAN_CONFIG_PATH, JSON.stringify({
      apiBase: base, wsUrl: base.replace('https:', 'wss:') + '/ws', deviceId: device,
      environment: { deploymentId: 'owned-mtls-reuse' },
      mtls: { enabled: true, certPath: process.env.DARSHAN_MTLS_CERT_PATH,
        keyPath: process.env.DARSHAN_MTLS_KEY_PATH, caPath: process.env.DARSHAN_MTLS_CA_PATH },
      transportTls: { enabled: true, caPath: path.join(folder, 'transport-ca.crt'), strictCertificateValidation: true },
      cache: { path: process.env.DARSHAN_CACHE_PATH },
    }))
    clearModules()
    manager = require('../../src/common/config').getConfigManager()
    config = manager.getConfig()
    for (const candidate of [manager.getConfigPath(), config.cache.path, config.mtls.certPath, config.mtls.keyPath, config.mtls.caPath]) owned(candidate)
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    for (const candidate of Object.values(certManager.getCertificatePaths())) owned(candidate)
    writeIdentity(firstIdentity)
    const state = require('../../src/main/services/device-state-store').getDeviceStateStore()
    owned(state.statePath)
    await state.update({ deviceId: device, fingerprint: 'owned-fingerprint' })
    client = require('../../src/main/services/network/http-client').getHttpClient()
  })

  afterEach(async () => {
    client?.dispose?.()
    // Old implementation has no dispose; the RED fixture still closes only its own sockets.
    for (const socket of sockets || []) socket.destroy()
    if (server) await new Promise(resolve => server.close(resolve))
    sinon.restore()
    expect(fs.readFileSync(sentinel, 'utf8')).to.equal('inherited profile must remain byte identical')
    clearModules()
    for (const key of Object.keys(process.env)) if (environmentKey(key)) delete process.env[key]
    Object.assign(process.env, saved)
    fs.rmSync(folder, { recursive: true, force: true })
    fs.rmSync(inheritedFolder, { recursive: true, force: true })
    client = undefined; server = undefined
  })

  it('reuses one real TLS connection while signing each device request freshly', async () => {
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const signing = sinon.spy(certManager, 'signDeviceRequest')
    const first = await get('probe?sequence=1'), second = await get('probe?sequence=2')
    expect(second.connection).to.equal(first.connection)
    expect(connections).to.equal(1)
    expect(requests).to.have.length(2)
    expect(signing.callCount).to.equal(2)
    expect(signing.firstCall.args[0].url).not.to.equal(signing.secondCall.args[0].url)
    expect(requests.every(row => row.serial === 'owned-fingerprint' && row.timestamp && row.signature)).to.equal(true)
    expect(requests[0].signature).not.to.equal(requests[1].signature)
  })

  it('retires the pooled connection on certificate renewal and private-key rotation', async () => {
    const first = await get('before-renewal')
    writeIdentity(renewedIdentity)
    const renewed = await get('after-renewal')
    expect(renewed.connection).not.to.equal(first.connection)
    expect(renewed.peer).not.to.equal(first.peer)
    writeIdentity(rotatedIdentity)
    const rotated = await get('after-key-rotation')
    expect(rotated.connection).not.to.equal(renewed.connection)
    expect(rotated.peer).not.to.equal(renewed.peer)
    expect((await get('stable-rotated')).connection).to.equal(rotated.connection)
  })

  for (const field of ['certPath', 'keyPath', 'caPath']) {
    it(`fails closed without reusing a live socket after deletion of ${field}`, async () => {
      await get('before-delete')
      fs.unlinkSync(config.mtls[field])
      const error = await failed(get('after-delete'))
      expect(error).to.exist
      expect(requests).to.have.length(1)
      expect(client.mtlsAgent).to.equal(undefined)
      writeIdentity(firstIdentity)
      expect((await get('after-repair')).connection).to.equal(2)
    })
  }

  it('rejects a replaced or missing effective CA instead of using the old authorized socket', async () => {
    await get('before-ca-change')
    fs.writeFileSync(config.transportTls.caPath, otherAuthority.certPem)
    await failed(get('wrong-server-ca'))
    expect(requests).to.have.length(1)
    server.setSecureContext({ key: otherServerIdentity.key, cert: otherServerIdentity.cert,
      ca: [authority.certPem, otherAuthority.certPem], requestCert: true, rejectUnauthorized: true })
    const repaired = await get('new-server-ca')
    expect((await get('stable-new-server-ca')).connection).to.equal(repaired.connection)
    fs.unlinkSync(config.transportTls.caPath)
    await failed(get('missing-effective-ca'))
    expect(requests).to.have.length(3)
    expect(client.mtlsAgent).to.equal(undefined)
  })

  it('does not publish a stale agent after configuration changes during credential loading', async () => {
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const original = certManager.loadCertificates.bind(certManager)
    let entered, release
    const loading = new Promise(resolve => { entered = resolve })
    sinon.stub(certManager, 'loadCertificates').callsFake(async () => {
      const result = await original(); entered(); await new Promise(resolve => { release = resolve }); return result
    })
    const pending = get('obsolete-generation').catch(error => error)
    await loading
    client.applyConfig({ ...config, environment: { ...config.environment, deploymentId: 'new-owned-generation' } })
    release()
    expect((await pending).code).to.equal('NETWORK_ERROR')
    expect(requests).to.have.length(0)
    expect(client.mtlsAgent).to.equal(undefined)
    sinon.restore()
    expect((await get('current-generation')).connection).to.equal(1)
  })

  it('destroys the pool and fences old work on disable, invalid configuration and dispose', async () => {
    await get('before-disable')
    const old = client.mtlsAgent.agent, destroy = sinon.spy(old, 'destroy')
    client.disableMTLS()
    expect(destroy.calledOnce).to.equal(true)
    expect(client.mtlsAgent).to.equal(undefined)
    client.enableMTLS()
    await get('after-enable')
    expect(() => client.applyConfig({ ...config, transportTls: { ...config.transportTls, caPath: path.join(folder, 'missing') } })).to.throw()
    expect(client.mtlsAgent).to.equal(undefined)
    client.applyConfig(config)
    await get('before-dispose')
    const current = client.mtlsAgent.agent, finalDestroy = sinon.spy(current, 'destroy')
    client.dispose()
    expect(finalDestroy.calledOnce).to.equal(true)
    expect((await failed(get('after-dispose'))).code).to.equal('NETWORK_ERROR')
    expect(requests).to.have.length(3)
    expect(() => client.applyConfig(config)).to.throw()
  })

  it('cannot resurrect an older credential load over a newer live identity pool', async () => {
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const original = certManager.loadCertificates.bind(certManager)
    let entered, release
    const loading = new Promise(resolve => { entered = resolve })
    const load = sinon.stub(certManager, 'loadCertificates')
    load.onFirstCall().callsFake(async () => {
      const old = await original(); entered(); await new Promise(resolve => { release = resolve }); return old
    })
    load.callsFake(original)
    const obsolete = get('old-held-identity').catch(error => error)
    await loading
    writeIdentity(rotatedIdentity)
    const current = await get('new-identity')
    const destroy = sinon.spy(client.mtlsAgent.agent, 'destroy')
    release()
    expect((await obsolete).code).to.equal('NETWORK_ERROR')
    expect(destroy.called).to.equal(false)
    expect((await get('new-identity-again')).connection).to.equal(current.connection)
    expect(requests.map(row => row.url)).not.to.include(`/api/v1/device/${device}/old-held-identity`)
  })

  it('advances credential freshness on cache hits before an older different load completes', async () => {
    const first = await get('initial-A')
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const original = certManager.loadCertificates.bind(certManager)
    let entered, release
    const loading = new Promise(resolve => { entered = resolve })
    const load = sinon.stub(certManager, 'loadCertificates')
    load.onFirstCall().callsFake(async () => {
      const olderB = await original(); entered(); await new Promise(resolve => { release = resolve }); return olderB
    })
    load.callsFake(original)
    writeIdentity(rotatedIdentity)
    const olderB = get('delayed-B').catch(error => error)
    await loading
    writeIdentity(firstIdentity)
    expect((await get('newer-A-cache-hit')).connection).to.equal(first.connection)
    release()
    expect((await olderB).code).to.equal('NETWORK_ERROR')
    expect((await get('still-current-A')).connection).to.equal(first.connection)
    expect(requests).to.have.length(3)
  })

  it('retains a failed credential-read tombstone after the old pool was destroyed', async () => {
    await get('initial-A')
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const original = certManager.loadCertificates.bind(certManager)
    let entered, release
    const loading = new Promise(resolve => { entered = resolve })
    const load = sinon.stub(certManager, 'loadCertificates')
    load.onFirstCall().callsFake(async () => {
      const olderA = await original(); entered(); await new Promise(resolve => { release = resolve }); return olderA
    })
    load.callsFake(original)
    const olderA = get('old-after-delete').catch(error => error)
    await loading
    fs.unlinkSync(config.mtls.keyPath)
    await failed(get('newer-key-missing'))
    expect(client.mtlsAgent).to.equal(undefined)
    release()
    expect((await olderA).code).to.equal('NETWORK_ERROR')
    expect(requests).to.have.length(1)
    writeIdentity(firstIdentity)
    const repaired = await get('repaired-A')
    expect((await get('repaired-A-reused')).connection).to.equal(repaired.connection)
    expect(repaired.connection).to.equal(2)
  })

  it('does not let an older failed read destroy a newer cache hit', async () => {
    const first = await get('initial-A')
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const original = certManager.loadCertificates.bind(certManager)
    let entered, release
    const loading = new Promise(resolve => { entered = resolve })
    const load = sinon.stub(certManager, 'loadCertificates')
    load.onFirstCall().callsFake(async () => {
      entered(); await new Promise(resolve => { release = resolve }); throw Error('owned delayed read failure')
    })
    load.callsFake(original)
    const older = get('old-failed-read').catch(error => error)
    await loading
    expect((await get('newer-A')).connection).to.equal(first.connection)
    const destroy = sinon.spy(client.mtlsAgent.agent, 'destroy')
    release()
    await older
    expect(destroy.called).to.equal(false)
    expect((await get('still-A')).connection).to.equal(first.connection)
  })

  it('allows an older successful load to reuse the same newer verified identity', async () => {
    const first = await get('initial-A')
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const original = certManager.loadCertificates.bind(certManager)
    let entered, release
    const loading = new Promise(resolve => { entered = resolve })
    const load = sinon.stub(certManager, 'loadCertificates')
    load.onFirstCall().callsFake(async () => {
      const same = await original(); entered(); await new Promise(resolve => { release = resolve }); return same
    })
    load.callsFake(original)
    const older = get('older-same-A')
    await loading
    expect((await get('newer-same-A')).connection).to.equal(first.connection)
    release()
    expect((await older).connection).to.equal(first.connection)
    expect(connections).to.equal(1)
  })

  it('keeps overlapping same-origin calls independent without an active socket cap', async () => {
    let firstArrived, releaseFirst
    const arrived = new Promise(resolve => { firstArrived = resolve })
    server.removeAllListeners('request')
    server.on('request', (req, res) => {
      if (req.url.endsWith('/held')) { releaseFirst = () => res.end('{"held":true}'); firstArrived(); return }
      res.end('{"independent":true}')
    })
    const first = get('held')
    await arrived
    expect((await get('independent')).independent).to.equal(true)
    releaseFirst()
    expect((await first).held).to.equal(true)
    expect(connections).to.equal(2)
  })

  it('does not share or replace the API pool when another HTTPS origin is requested', async () => {
    const first = await get('api-before-other-origin')
    let otherConnections = 0
    const other = https.createServer({ key: serverIdentity.key, cert: serverIdentity.cert,
      ca: authority.certPem, requestCert: true, rejectUnauthorized: true }, (_req, res) => res.end('{"other":true}'))
    other.on('secureConnection', () => { otherConnections++ })
    other.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve))
    try {
      const otherUrl = `https://127.0.0.1:${other.address().port}/other`
      expect((await client.get(otherUrl, { retry: false, proxy: false })).other).to.equal(true)
      expect((await client.get(otherUrl, { retry: false, proxy: false })).other).to.equal(true)
      expect(otherConnections).to.equal(2)
      expect((await get('api-after-other-origin')).connection).to.equal(first.connection)
    } finally { await new Promise(resolve => other.close(resolve)) }
  })

  for (const change of ['rotation', 'deletion']) {
    it(`fences a prepared agent retired by ${change} while request signing is delayed`, async () => {
      await get('warm-before-delayed-sign')
      const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
      const original = certManager.signDeviceRequest.bind(certManager)
      let entered, release
      const signing = new Promise(resolve => { entered = resolve })
      const sign = sinon.stub(certManager, 'signDeviceRequest')
      sign.onFirstCall().callsFake(async value => {
        const signature = await original(value); entered(); await new Promise(resolve => { release = resolve }); return signature
      })
      sign.callsFake(original)
      const older = get('retired-during-sign').catch(error => error)
      await signing
      if (change === 'rotation') {
        writeIdentity(rotatedIdentity)
        await get('current-rotated-identity')
      } else {
        fs.unlinkSync(config.mtls.keyPath)
        await failed(get('current-missing-key'))
      }
      const beforeRelease = requests.length
      release()
      expect((await older).code).to.equal('NETWORK_ERROR')
      expect(requests).to.have.length(beforeRelease)
      expect(requests.map(row => row.url)).not.to.include(`/api/v1/device/${device}/retired-during-sign`)
    })
  }

  it('fences a nonpooled external-origin agent after signing yields to credential rotation', async () => {
    await get('warm-api')
    let externalRequests = 0
    const other = https.createServer({ key: serverIdentity.key, cert: serverIdentity.cert,
      ca: authority.certPem, requestCert: true, rejectUnauthorized: true }, (_req, res) => { externalRequests++; res.end('{}') })
    other.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve))
    const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
    const original = certManager.signDeviceRequest.bind(certManager)
    let entered, release
    const signing = new Promise(resolve => { entered = resolve })
    const sign = sinon.stub(certManager, 'signDeviceRequest')
    sign.onFirstCall().callsFake(async value => {
      const signature = await original(value); entered(); await new Promise(resolve => { release = resolve }); return signature
    })
    sign.callsFake(original)
    try {
      const older = client.get(`https://127.0.0.1:${other.address().port}/api/v1/device/${device}/external-held`, { retry: false, proxy: false }).catch(error => error)
      await signing
      writeIdentity(rotatedIdentity)
      await get('current-api-identity')
      release()
      expect((await older).code).to.equal('NETWORK_ERROR')
      expect(externalRequests).to.equal(0)
    } finally { await new Promise(resolve => other.close(resolve)) }
  })

  it('fences actual Agent dispatch if Axios retires the context after the interceptor returns', async () => {
    await get('warm-before-dispatch-gap')
    const error = await failed(client.get(`/api/v1/device/${device}/must-not-dispatch`, {
      retry: false, proxy: false,
      transformRequest: [data => { client.disableMTLS(); return data }],
    }))
    expect(error.code).to.equal('NETWORK_ERROR')
    expect(requests).to.have.length(1)
  })

  it('keeps the real Live authority 1500 ms total deadline and makes no retry after pooling', async () => {
    await get('warm-connection')
    const authorityClient = new (require('../../src/main/services/live-authority-client').LiveAuthorityClient)(device)
    const began = performance.now()
    const error = await failed(authorityClient.request('POST', `/api/v1/device/${device}/slow`, {}))
    const elapsed = performance.now() - began
    expect(error.code).to.equal('LIVE_AUTHORITY_TIMEOUT')
    expect(elapsed).to.be.within(1400, 2400)
    expect(requests.filter(row => row.url.endsWith('/slow'))).to.have.length(1)
    expect(requests[0].connection).to.equal(requests[1].connection)
  })

  for (const change of ['removed', 'rotated']) {
    it(`fences old mTLS signing work when the strict selector observes a ${change} shared CA`, async () => {
      await get('warm-mtls')
      const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
      const original = certManager.signDeviceRequest.bind(certManager)
      let entered, release
      const signing = new Promise(resolve => { entered = resolve })
      const sign = sinon.stub(certManager, 'signDeviceRequest')
      sign.onFirstCall().callsFake(async value => {
        const result = await original(value); entered()
        await new Promise(resolve => { release = resolve }); return result
      })
      sign.callsFake(original)
      const older = get('retired-cross-pool').catch(error => error)
      await signing
      if (change === 'removed') fs.unlinkSync(config.transportTls.caPath)
      else fs.writeFileSync(config.transportTls.caPath, otherAuthority.certPem)
      if (change === 'removed') expect(() => client.getStrictTransportHttpsAgent()).to.throw()
      else client.getStrictTransportHttpsAgent()
      release()
      expect((await older).code).to.equal('NETWORK_ERROR')
      expect(requests).to.have.length(1)
    })

    it(`fences old strict signing work when mTLS observes a ${change} shared CA`, async () => {
      await strictMode()
      client.enableMTLS()
      const agent = client.getStrictTransportHttpsAgent()
      const request = suffix => client.get(`/api/v1/device/${device}/${suffix}`, {
        retry: false, proxy: false, mtls: false, httpsAgent: agent,
      })
      await request('warm-strict')
      const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
      const original = certManager.signDeviceRequest.bind(certManager)
      let entered, release
      const signing = new Promise(resolve => { entered = resolve })
      const sign = sinon.stub(certManager, 'signDeviceRequest')
      sign.onFirstCall().callsFake(async value => {
        const result = await original(value); entered()
        await new Promise(resolve => { release = resolve }); return result
      })
      sign.callsFake(original)
      const older = request('retired-cross-pool').catch(error => error)
      await signing
      if (change === 'removed') fs.unlinkSync(config.transportTls.caPath)
      else fs.writeFileSync(config.transportTls.caPath, otherAuthority.certPem)
      await failed(get('mtls-observe-shared-ca'))
      release()
      expect((await older).code).to.equal('NETWORK_ERROR')
      expect(requests).to.have.length(1)
    })
  }

  it('does not retire the strict pool when only an mTLS private-key read fails', async () => {
    await strictMode()
    client.enableMTLS()
    const agent = client.getStrictTransportHttpsAgent()
    const request = suffix => client.get(`/api/v1/device/${device}/${suffix}`, {
      retry: false, proxy: false, mtls: false, httpsAgent: agent,
    })
    const first = await request('warm-strict')
    fs.unlinkSync(config.mtls.keyPath)
    await failed(get('mtls-missing-key'))
    expect(client.getStrictTransportHttpsAgent()).to.equal(agent)
    expect((await request('still-current-strict')).connection).to.equal(first.connection)
    expect(requests).to.have.length(2)
  })

  describe('actual strict-TLS-only Live transport', () => {
    it('reuses one real TLS connection through production defaultRequest with mTLS disabled', async () => {
      const request = await strictMode()
      const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
      const load = sinon.spy(certManager, 'loadCertificates'), sign = sinon.spy(certManager, 'signDeviceRequest')
      const first = await request('actual-live?sequence=1'), second = await request('actual-live?sequence=2')
      expect(second.connection).to.equal(first.connection)
      expect(connections).to.equal(1)
      expect(load.called).to.equal(false)
      expect(sign.callCount).to.equal(2)
      expect(requests[0].signature).not.to.equal(requests[1].signature)
    })

    it('keeps Live TLS strict even when generic transport policy allows invalid certificates', async () => {
      const request = await strictMode(false)
      await request('strict-warm')
      fs.writeFileSync(config.transportTls.caPath, otherAuthority.certPem)
      await failed(request('wrong-current-ca'))
      expect(requests).to.have.length(1)
      server.setSecureContext({ key: otherServerIdentity.key, cert: otherServerIdentity.cert })
      const changed = await request('new-ca')
      expect((await request('new-ca-reused')).connection).to.equal(changed.connection)
      fs.unlinkSync(config.transportTls.caPath)
      await failed(request('removed-ca'))
      expect(requests).to.have.length(3)
    })

    for (const change of ['removed', 'rotated']) it(`fences the prepared strict agent when the CA is ${change} during device signing`, async () => {
      const request = await strictMode()
      await request('strict-warm')
      const certManager = require('../../src/main/services/cert-manager').getCertificateManager()
      const original = certManager.signDeviceRequest.bind(certManager)
      let entered, release
      const signing = new Promise(resolve => { entered = resolve })
      const sign = sinon.stub(certManager, 'signDeviceRequest')
      sign.onFirstCall().callsFake(async value => {
        const signature = await original(value); entered(); await new Promise(resolve => { release = resolve }); return signature
      })
      sign.callsFake(original)
      const old = request('strict-retired-during-sign').catch(error => error)
      await signing
      if (change === 'removed') {
        fs.unlinkSync(config.transportTls.caPath)
        await failed(request('newer-ca-missing'))
      } else {
        fs.writeFileSync(config.transportTls.caPath, otherAuthority.certPem)
        server.setSecureContext({ key: otherServerIdentity.key, cert: otherServerIdentity.cert })
        await request('newer-valid-ca')
      }
      const beforeRelease = requests.length
      release()
      expect((await old).code).to.equal('NETWORK_ERROR')
      expect(requests).to.have.length(beforeRelease)
    })

    it('retains the 1500ms Live deadline and no retry on the pooled strict-only path', async () => {
      const request = await strictMode()
      await request('strict-warm')
      const began = performance.now(), error = await failed(request('slow'))
      expect(error.code).to.equal('LIVE_AUTHORITY_TIMEOUT')
      expect(performance.now() - began).to.be.within(1400, 2400)
      expect(requests.filter(row => row.url.endsWith('/slow'))).to.have.length(1)
      expect(requests[0].connection).to.equal(requests[1].connection)
    })

    it('disposes the strict-only pool', async () => {
      const request = await strictMode()
      await request('strict-warm')
      const destroy = sinon.spy(client.strictAgent.agent, 'destroy')
      client.dispose()
      expect(destroy.calledOnce).to.equal(true)
      await failed(request('after-dispose'))
      expect(requests).to.have.length(1)
    })

    it('preserves default trust when private transport CA is disabled', async () => {
      const request = await strictMode()
      config = manager.updateConfig({ transportTls: { ...config.transportTls, enabled: false } })
      client.applyConfig(config)
      expect(client.getStrictTransportHttpsAgent()).to.equal(undefined)
      expect(client.getAxiosInstance().defaults.httpsAgent).to.equal(undefined)
      await failed(request('private-ca-not-trusted-by-system'))
      expect(requests).to.have.length(0)
    })

    it('fences the strict-only Agent at actual Axios dispatch after configuration retirement', async () => {
      const request = await strictMode()
      await request('strict-warm')
      client.getAxiosInstance().defaults.transformRequest = [data => {
        client.applyConfig({ ...config, environment: { ...config.environment, deploymentId: 'retired-before-dispatch' } })
        return data
      }]
      expect((await failed(request('must-not-dispatch'))).code).to.equal('NETWORK_ERROR')
      expect(requests).to.have.length(1)
    })
  })
})

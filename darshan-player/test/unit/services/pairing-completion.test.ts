const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const sinon = require('sinon')
const { isPlayerSourceModulePath } = require('../../helpers/module-paths.cjs')

describe('Durable pairing completion', () => {
  let root: string, sandbox: any, original: any
  const reset = () => { for (const key of Object.keys(require.cache)) if (isPlayerSourceModulePath(key)) delete require.cache[key] }
  beforeEach(() => {
    sandbox = sinon.createSandbox()
    original = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/.test(key)))
    for (const key of Object.keys(original)) delete process.env[key]
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-completion-owned-'))
    process.env.DARSHAN_RUNTIME_ROOT = root
    process.env.DARSHAN_CONFIG_PATH = path.join(root, 'config.json')
    fs.writeFileSync(process.env.DARSHAN_CONFIG_PATH, JSON.stringify({ runtime: { mode: 'dev' }, apiBase: 'http://fixture.invalid',
      wsUrl: 'ws://fixture.invalid/ws', deviceId: '11111111-1111-4111-8111-111111111111', cache: { path: path.join(root, 'cache') },
      mtls: { enabled: false, certPath: path.join(root, 'certs/client.crt'), keyPath: path.join(root, 'certs/client.key'), caPath: path.join(root, 'certs/ca.crt') } }))
    reset()
    const config = require('../../../src/common/config').getConfigManager().getConfig()
    for (const filename of [config.cache.path, config.mtls.certPath, config.mtls.keyPath, config.mtls.caPath]) {
      const relative = path.relative(root, filename)
      expect(relative.startsWith('..') || path.isAbsolute(relative)).to.equal(false)
    }
  })
  afterEach(() => {
    sandbox.restore(); reset(); fs.rmSync(root, { recursive: true, force: true })
    for (const key of Object.keys(process.env)) if (/^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/.test(key)) delete process.env[key]
    Object.assign(process.env, original)
  })
  it('reveals pairing status only with the existing local-device binder header', async () => {
    const service = require('../../../src/main/services/pairing-service').getPairingService()
    const credentials = require('../../../src/main/services/pairing-credential-store').getPairingCredentialStore()
    const http = require('../../../src/main/services/network/http-client').getHttpClient()
    const get = sandbox.stub(http, 'get').resolves({ device_id: service.getDeviceId(), active_pairing: null })
    const binder = credentials.ensure()
    await service.fetchPairingStatus(undefined, { fresh: true })
    expect(get.firstCall.args[1].headers['x-darshan-pairing-credential']).to.equal(binder)
    expect(get.firstCall.args[1].headers['Cache-Control']).to.equal('no-cache, no-store')
    expect(get.firstCall.args[0]).not.to.include(binder)
    await service.fetchPairingStatus('22222222-2222-4222-8222-222222222222')
    expect(get.secondCall.args[1].headers).not.to.have.property('x-darshan-pairing-credential')
  })
  it('restarts after a lost completion response with the same durable request, CSR and private key', async () => {
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getPairingCredentialStore } = require('../../../src/main/services/pairing-credential-store')
    const { getPairingCompletionStore } = require('../../../src/main/services/pairing-completion-store')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getCertificateManager } = require('../../../src/main/services/cert-manager')
    const { DeviceApiError } = require('../../../src/common/types')
    expect(getPairingCredentialStore().read()).to.equal(null) // Upgraded devices used to discard this binder.
    await getCertificateManager().generateCSR({ deviceId: '11111111-1111-4111-8111-111111111111', hostname: 'owned-upgraded-device' })
    fs.writeFileSync(getCertificateManager().getCertificatePaths().cert, 'owned-existing-cert')
    const originalKey = crypto.createHash('sha256').update(fs.readFileSync(getCertificateManager().getCertificatePaths().key)).digest('hex')
    await getDeviceStateStore().update({ deviceId: '11111111-1111-4111-8111-111111111111', pairingCode: 'ABC123', fingerprint: 'owned-old-serial' })
    sandbox.stub(getHttpClient(), 'get').resolves({ device_id: getPairingService().getDeviceId(), server_time: new Date().toISOString(),
      active_pairing: { pairing_code: 'ABC123', confirmed: true, mode: 'RECOVERY', expires_at: new Date(Date.now() + 60000).toISOString() } })
    let first: any
    sandbox.stub(getHttpClient(), 'post').callsFake(async (_url: string, body: any) => {
      first = body
      throw new DeviceApiError({ code: 'NETWORK_ERROR', message: 'owned lost response', transient: true })
    })
    try { await getPairingService().submitPairing('ABC123') } catch (error) { expect((error as Error).message).to.equal('owned lost response') }
    const pending = getPairingCompletionStore().read()
    expect(pending, 'exact completion tuple must be durable before sending its first POST').not.to.equal(undefined)
    expect(pending.completion_request_id).to.equal(first.completion_request_id)
    expect(pending.csr).to.equal(first.csr)
    expect(first.pairing_credential).to.match(/^[a-f0-9]{64}$/)
    const key = getCertificateManager().getCertificatePaths().key
    const keyHash = crypto.createHash('sha256').update(fs.readFileSync(key)).digest('hex')
    expect(keyHash).to.equal(originalKey)
    reset() // New process service graph; only owned durable fixture files remain.
    const service = require('../../../src/main/services/pairing-service').getPairingService()
    const certificates = require('../../../src/main/services/cert-manager').getCertificateManager()
    const installed = sandbox.stub(certificates, 'storeCertificate').resolves()
    let replay: any
    sandbox.stub(require('../../../src/main/services/network/http-client').getHttpClient(), 'post').callsFake(async (_url: string, body: any) => {
      replay = body
      return { device_id: body.device_id, certificate: 'owned-issued-cert', ca_certificate: 'owned-ca', fingerprint: 'owned-fingerprint' }
    })
    await service.submitPairing('ABC123')
    expect(replay).to.deep.equal(first)
    expect(crypto.createHash('sha256').update(fs.readFileSync(key)).digest('hex')).to.equal(keyHash)
    expect(installed.calledOnceWithExactly('owned-issued-cert', 'owned-ca')).to.equal(true)
    expect(require('../../../src/main/services/pairing-completion-store').getPairingCompletionStore().read()).to.equal(undefined)
  })
  it('cannot establish a missing binder from a UUID and leaked approval without existing certificate proof', async () => {
    const credentials = require('../../../src/main/services/pairing-credential-store').getPairingCredentialStore()
    const http = require('../../../src/main/services/network/http-client').getHttpClient()
    const post = sandbox.stub(http, 'post').rejects(new Error('must not reach completion'))
    let failure: any
    try { await require('../../../src/main/services/pairing-service').getPairingService().submitPairing('ABC123') } catch (error) { failure = error }
    expect(failure.message).to.contain('Protected pairing credential is unavailable')
    expect(post.called).to.equal(false)
    expect(credentials.read()).to.equal(null)
    expect(require('../../../src/main/services/pairing-completion-store').getPairingCompletionStore().read()).to.equal(undefined)
  })
  it('binds a migrated recovery binder and CSR to the actual signed completion URL', async () => {
    const certificates = require('../../../src/main/services/cert-manager').getCertificateManager()
    await certificates.generateCSR({ deviceId: '11111111-1111-4111-8111-111111111111', hostname: 'owned' })
    fs.writeFileSync(certificates.getCertificatePaths().cert, 'owned-existing-cert')
    const state = require('../../../src/main/services/device-state-store').getDeviceStateStore()
    await state.update({ deviceId: '11111111-1111-4111-8111-111111111111', fingerprint: 'owned-valid-serial' })
    const publicKey = crypto.createPublicKey(fs.readFileSync(certificates.getCertificatePaths().key))
    const keyHash = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
    let posted = false
    require('../../../src/main/services/network/http-client').getHttpClient().getAxiosInstance().defaults.adapter = async (request: any) => {
      if (request.method === 'get') return { status: 200, statusText: 'OK', headers: {}, config: request, data: {
        device_id: state.getState().deviceId, server_time: new Date().toISOString(), active_pairing: {
          pairing_code: 'ABC123', confirmed: true, mode: 'RECOVERY', expires_at: new Date(Date.now() + 60000).toISOString() } } }
      const body = JSON.parse(request.data)
      const hash = crypto.createHash('sha256').update(JSON.stringify([body.device_id, body.completion_request_id,
        crypto.createHash('sha256').update(body.pairing_credential).digest('hex'), keyHash])).digest('hex')
      expect(request.url).to.equal(`/api/v1/device-pairing/complete?recovery_binding=${hash}`)
      expect(request.headers['x-darshan-pairing-credential']).to.equal(body.pairing_credential)
      const payload = ['DARSHAN_DEVICE_AUTH_V1', 'POST', request.url, body.device_id, request.headers['x-device-timestamp']].join('\n')
      expect(crypto.verify('RSA-SHA256', Buffer.from(payload), publicKey, Buffer.from(request.headers['x-device-signature'], 'base64'))).to.equal(true)
      expect(crypto.verify('RSA-SHA256', Buffer.from(payload.replace(hash, '0'.repeat(64))), publicKey, Buffer.from(request.headers['x-device-signature'], 'base64'))).to.equal(false)
      posted = true
      throw new Error('owned response lost after verified request')
    }
    try { await require('../../../src/main/services/pairing-service').getPairingService().submitPairing('ABC123') } catch (error) {
      expect((error as Error).message).to.equal('owned response lost after verified request')
    }
    expect(posted).to.equal(true)
  })
  for (const scenario of ['redacted', 'unconfirmed', 'wrong device', 'stale', 'initial pairing']) it(`does not mint a migration binder from ${scenario} status`, async () => {
    const certificates = require('../../../src/main/services/cert-manager').getCertificateManager()
    fs.mkdirSync(path.dirname(certificates.getCertificatePaths().cert), { recursive: true })
    fs.writeFileSync(certificates.getCertificatePaths().cert, 'owned-existing-cert')
    const state = require('../../../src/main/services/device-state-store').getDeviceStateStore()
    await state.update({ deviceId: '11111111-1111-4111-8111-111111111111', fingerprint: 'owned-valid-serial' })
    const http = require('../../../src/main/services/network/http-client').getHttpClient()
    const post = sandbox.stub(http, 'post')
    sandbox.stub(http, 'get').resolves({ device_id: scenario === 'wrong device' ? '22222222-2222-4222-8222-222222222222' : state.getState().deviceId,
      server_time: new Date(Date.now() - (scenario === 'stale' ? 60000 : 0)).toISOString(), active_pairing: {
        pairing_code: scenario === 'redacted' ? undefined : 'ABC123', confirmed: scenario !== 'unconfirmed',
        mode: scenario === 'initial pairing' ? 'PAIRING' : 'RECOVERY', expires_at: new Date(Date.now() + 60000).toISOString() } })
    let failure: any
    try { await require('../../../src/main/services/pairing-service').getPairingService().submitPairing('ABC123') } catch (error) { failure = error }
    expect(failure.message).to.contain('No fresh authenticated recovery approval')
    expect(post.called).to.equal(false)
    expect(require('../../../src/main/services/pairing-credential-store').getPairingCredentialStore().read()).to.equal(null)
  })
  it('independent certificate managers cannot replace the private key after another manager publishes its CSR', async () => {
    const { CertificateManager } = require('../../../src/main/services/cert-manager')
    const first = new CertificateManager(), second = new CertificateManager()
    const pair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
    const firstPair = pair(), secondPair = pair()
    let releaseFirst!: () => void, releaseSecond!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    const secondGate = new Promise<void>(resolve => { releaseSecond = resolve })
    let entered = 0, enterBoth!: () => void
    const both = new Promise<void>(resolve => { enterBoth = resolve })
    const generate = (gate: Promise<void>, keys: any) => async () => { if (++entered === 2) enterBoth(); await gate; return keys }
    sandbox.stub(first, 'generateKeyPair').callsFake(generate(firstGate, firstPair))
    sandbox.stub(second, 'generateKeyPair').callsFake(generate(secondGate, secondPair))
    const device = { deviceId: 'owned-device', hostname: 'owned-host', platform: 'linux', arch: 'x64', appVersion: '1', electronVersion: '1', nodeVersion: process.version }
    const firstCSR = first.generateCSR(device), secondCSR = second.generateCSR(device)
    const completed = Promise.allSettled([firstCSR, secondCSR])
    try {
      await both
      releaseFirst()
      const a = await firstCSR
      const originalKey = crypto.createHash('sha256').update(fs.readFileSync(first.getCertificatePaths().key)).digest('hex')
      releaseSecond()
      const b = await secondCSR
      expect(crypto.createHash('sha256').update(fs.readFileSync(first.getCertificatePaths().key)).digest('hex'), 'a later independent creator must use the already published key').to.equal(originalKey)
      const forge = require('node-forge')
      const publicKey = (csr: string) => crypto.createPublicKey(forge.pki.publicKeyToPem(forge.pki.certificationRequestFromPem(csr).publicKey)).export({ type: 'spki', format: 'der' }).toString('hex')
      expect(publicKey(a)).to.equal(publicKey(b))
    } finally { releaseFirst(); releaseSecond(); await completed }
  })
  it('joins simultaneous completion attempts before private-key and CSR generation', async () => {
    const service = require('../../../src/main/services/pairing-service').getPairingService()
    const certificates = require('../../../src/main/services/cert-manager').getCertificateManager()
    require('../../../src/main/services/pairing-credential-store').getPairingCredentialStore().ensure()
    const originalCSR = certificates.generateCSR.bind(certificates)
    let release!: () => void, enter!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const entered = new Promise<void>(resolve => { enter = resolve })
    const generate = sandbox.stub(certificates, 'generateCSR').callsFake(async (...args: any[]) => {
      enter(); await held; return await originalCSR(...args)
    })
    sandbox.stub(certificates, 'storeCertificate').resolves()
    const post = sandbox.stub(require('../../../src/main/services/network/http-client').getHttpClient(), 'post').callsFake(async (_url: string, body: any) => ({
      device_id: body.device_id, certificate: 'owned-issued-cert', ca_certificate: 'owned-ca', fingerprint: 'owned-fingerprint',
    }))
    const completed = Promise.allSettled([service.submitPairing('ABC123'), service.submitPairing('ABC123')])
    try {
      await entered
      await new Promise(resolve => setImmediate(resolve))
      expect(generate.callCount, 'two callers must not race the persisted private key').to.equal(1)
      release()
      const results = await completed
      expect(results.every(result => result.status === 'fulfilled')).to.equal(true)
      expect(post.calledOnce).to.equal(true)
    } finally { release(); await completed }
  })
  it('a different approval in an independent service is rejected before cryptography while the first is reserved', async () => {
    const { PairingService } = require('../../../src/main/services/pairing-service')
    const first = new PairingService(), second = new PairingService()
    const certificates = require('../../../src/main/services/cert-manager').getCertificateManager()
    require('../../../src/main/services/pairing-credential-store').getPairingCredentialStore().ensure()
    const originalCSR = certificates.generateCSR.bind(certificates)
    let release!: () => void, enter!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const entered = new Promise<void>(resolve => { enter = resolve })
    const generate = sandbox.stub(certificates, 'generateCSR').callsFake(async (...args: any[]) => { enter(); await held; return await originalCSR(...args) })
    sandbox.stub(certificates, 'storeCertificate').resolves()
    const post = sandbox.stub(require('../../../src/main/services/network/http-client').getHttpClient(), 'post').callsFake(async (_url: string, body: any) => ({
      device_id: body.device_id, certificate: 'owned-issued-cert', ca_certificate: 'owned-ca', fingerprint: 'owned-fingerprint',
    }))
    const pending = first.submitPairing('ABC123')
    const settled = Promise.allSettled([pending])
    try {
      await entered
      let rejection: any
      try { await second.submitPairing('XYZ789') } catch (error) { rejection = error }
      expect(rejection.message).to.contain('different pairing completion')
      expect(generate.calledOnce).to.equal(true)
      expect(post.called).to.equal(false)
      release(); await pending
    } finally { release(); await settled }
  })
  it('never sends an approval completion if its exact retry record cannot persist', async () => {
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getPairingCredentialStore } = require('../../../src/main/services/pairing-credential-store')
    const { getPairingCompletionStore } = require('../../../src/main/services/pairing-completion-store')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    getPairingCredentialStore().ensure()
    const post = sandbox.stub(getHttpClient(), 'post')
    sandbox.stub(getPairingCompletionStore(), 'create').throws(Object.assign(new Error('owned EACCES'), { code: 'EACCES' }))
    let failure: any
    try { await getPairingService().submitPairing('ABC123') } catch (error) { failure = error }
    expect(failure.code).to.equal('EACCES')
    expect(post.called).to.equal(false)
  })
  it('retains the exact completion when time becomes unhealthy before credential installation', async () => {
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getPairingCredentialStore } = require('../../../src/main/services/pairing-credential-store')
    const { getPairingCompletionStore } = require('../../../src/main/services/pairing-completion-store')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSiteTimeHealth } = require('../../../src/main/services/site-time-health')
    const { getCertificateManager } = require('../../../src/main/services/cert-manager')
    getPairingCredentialStore().ensure()
    const healthy = { required: true, status: 'healthy', reason: 'SYNCHRONIZED', utc_accuracy: 'site-relative' }
    const health = sandbox.stub(getSiteTimeHealth(), 'refresh').resolves(healthy)
    const installed = sandbox.stub(getCertificateManager(), 'storeCertificate').resolves()
    const post = sandbox.stub(getHttpClient(), 'post').callsFake(async (_url: string, body: any) => {
      health.resolves({ ...healthy, status: 'waiting', reason: 'CLOCK_JUMP_REQUIRES_FRESH_SAMPLE' })
      return { device_id: body.device_id, certificate: 'owned-issued-cert', ca_certificate: 'owned-ca', fingerprint: 'owned-fingerprint' }
    })
    let failure: any
    try { await getPairingService().submitPairing('ABC123') } catch (error) { failure = error }
    expect(failure.code).to.equal('TIME_SYNC_REQUIRED')
    expect(installed.called).to.equal(false)
    const pending = getPairingCompletionStore().read()
    expect(pending.completion_request_id).to.equal(post.firstCall.args[1].completion_request_id)
    expect(pending.csr).to.equal(post.firstCall.args[1].csr)
  })
  for (const scenario of ['new confirmed approval', 'same old approval', 'unconfirmed approval', 'stale generation', 'changed device', 'time fault', 'late status']) {
    it(`terminal completion recovery accepts only a fresh confirmed superseding approval: ${scenario}`, async () => {
      const service = require('../../../src/main/services/pairing-service').getPairingService()
      const state = require('../../../src/main/services/device-state-store').getDeviceStateStore()
      const records = require('../../../src/main/services/pairing-completion-store').getPairingCompletionStore()
      const credentials = require('../../../src/main/services/pairing-credential-store').getPairingCredentialStore()
      const certificates = require('../../../src/main/services/cert-manager').getCertificateManager()
      const { DeviceApiError } = require('../../../src/common/types')
      const device = '11111111-1111-4111-8111-111111111111'
      const oldApproval = '22222222-2222-4222-8222-222222222222', newApproval = '33333333-3333-4333-8333-333333333333'
      const credential = credentials.ensure()
      await state.update({ deviceId: device, fingerprint: 'owned-old-serial', pairingCode: 'ABC123', pairingGeneration: 1, activePairingId: oldApproval })
      const time = require('../../../src/main/services/site-time-health').getSiteTimeHealth()
      const healthy = { required: true, status: 'healthy', reason: 'SYNCHRONIZED', utc_accuracy: 'site-relative' }
      const health = sandbox.stub(time, 'refresh').resolves(healthy)
      const installed = sandbox.stub(certificates, 'storeCertificate').resolves()
      let elapsed = 0
      const clock = scenario === 'late status' ? sandbox.stub(require('perf_hooks').performance, 'now').callsFake(() => elapsed) : undefined
      let statusReads = 0, replacements = 0
      let oldRequestId: string | undefined
      require('../../../src/main/services/network/http-client').getHttpClient().getAxiosInstance().defaults.adapter = async (request: any) => {
        if (request.method === 'post') {
          const body = JSON.parse(request.data)
          if (body.pairing_code === 'ABC123') {
            oldRequestId ??= body.completion_request_id
            expect(body.completion_request_id).to.equal(oldRequestId)
            throw new DeviceApiError({ code: 'FORBIDDEN', status: 403,
              message: 'Owned old receipt revoked', detailsPayload: { reason: 'PAIRING_COMPLETION_REVOKED' } })
          }
          replacements++
          expect(body.pairing_code).to.equal('XYZ789')
          expect(body.completion_request_id).not.to.equal(oldRequestId)
          expect(body.device_id).to.equal(device)
          expect(body.pairing_credential).to.equal(credential)
          return { status: 201, statusText: 'Created', headers: {}, config: request, data: {
            device_id: device, certificate: 'owned-new-certificate', ca_certificate: 'owned-ca', fingerprint: 'owned-new-serial' } }
        }
        expect(request.url).to.contain('/device-pairing/status?device_id=')
        expect(request.headers['Cache-Control']).to.contain('no-cache')
        expect(request.headers['x-device-signature']).to.be.a('string')
        statusReads++
        if (scenario === 'time fault') health.resolves({ ...healthy, status: 'waiting', reason: 'SOURCE_UNAVAILABLE' })
        if (clock) elapsed += 10001
        return { status: 200, statusText: 'OK', headers: {}, config: request, data: {
          device_id: scenario === 'changed device' ? newApproval : device,
          server_time: new Date().toISOString(), screen: { id: device, status: 'ACTIVE' },
          active_pairing: { id: scenario === 'same old approval' ? oldApproval : newApproval,
            pairing_code: scenario === 'same old approval' ? 'ABC123' : 'XYZ789',
            generation: scenario === 'same old approval' ? 1 : scenario === 'stale generation' ? 0 : 2,
            confirmed: scenario !== 'unconfirmed approval', mode: 'RECOVERY', expires_at: new Date(Date.now() + 60000).toISOString() },
        } }
      }
      try {
        try { await service.submitPairing('ABC123') } catch (error) { expect((error as any).code).to.equal('FORBIDDEN') }
        const pending = records.read(), keyHash = crypto.createHash('sha256').update(fs.readFileSync(certificates.getCertificatePaths().key)).digest('hex')
        const results = await Promise.allSettled([service.recoverPendingCompletion(), service.recoverPendingCompletion(), service.submitPairing('ABC123')])
        expect(statusReads, 'automatic and manual recovery share one authenticated status read').to.equal(1)
        if (scenario === 'new confirmed approval') {
          expect(results.every(result => result.status === 'fulfilled')).to.equal(true)
          expect(replacements).to.equal(1)
          expect(installed.calledOnce).to.equal(true)
          expect(state.getState()).to.include({ deviceId: device, fingerprint: 'owned-new-serial' })
          expect(records.read()).to.equal(undefined)
        } else {
          expect(results.every(result => result.status === 'rejected')).to.equal(true)
          expect(replacements).to.equal(0)
          expect(installed.called).to.equal(false)
          expect(records.read().completion_request_id).to.equal(pending.completion_request_id)
          expect(state.getState()).to.include({ deviceId: device, fingerprint: 'owned-old-serial' })
        }
        expect(crypto.createHash('sha256').update(fs.readFileSync(certificates.getCertificatePaths().key)).digest('hex')).to.equal(keyHash)
        expect(credentials.read()).to.equal(credential)
      } finally { clock?.restore() }
    })
  }
  it('classifies a real HTTP-adapter TLS clock failure as time waiting without replacing the paired identity', async () => {
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSiteTimeHealth } = require('../../../src/main/services/site-time-health')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getCertificateManager } = require('../../../src/main/services/cert-manager')
    const { getPlayerFlow } = require('../../../src/main/services/player-flow')
    const deviceId = '11111111-1111-4111-8111-111111111111'
    const certificates = getCertificateManager().getCertificatePaths()
    fs.writeFileSync(certificates.key, crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey)
    fs.writeFileSync(certificates.cert, 'owned-existing-public-certificate')
    fs.writeFileSync(certificates.ca, 'owned-existing-ca')
    const priorKey = crypto.createHash('sha256').update(fs.readFileSync(certificates.key)).digest('hex')
    await getDeviceStateStore().update({ deviceId, fingerprint: 'owned-valid-identity' })
    const health = { required: true, status: 'healthy', reason: 'SYNCHRONIZED', expected_source: '10.0.0.2',
      actual_source: '10.0.0.2', offset_ms: 0, error_bound_ms: 1, sample_age_ms: 0, utc_accuracy: 'site-relative' }
    const time = sandbox.stub(getSiteTimeHealth(), 'refresh').resolves(health)
    let requests = 0
    getHttpClient().getAxiosInstance().defaults.adapter = async (config: any) => {
      requests++
      time.resolves({ ...health, status: 'waiting', reason: 'CLOCK_JUMP_REQUIRES_FRESH_SAMPLE' })
      throw Object.assign(new Error('owned certificate not yet valid'), { code: 'CERT_NOT_YET_VALID', config })
    }
    const flow = getPlayerFlow()
    try {
      await flow.start()
      expect(flow.getState()).to.equal('TIME_SYNC_WAITING')
      expect(requests).to.equal(1)
      expect(getDeviceStateStore().getState()).to.include({ deviceId, fingerprint: 'owned-valid-identity' })
      expect(crypto.createHash('sha256').update(fs.readFileSync(certificates.key)).digest('hex')).to.equal(priorKey)
      expect(fs.readFileSync(certificates.cert, 'utf8')).to.equal('owned-existing-public-certificate')
    } finally { flow.stop() }
  })
})

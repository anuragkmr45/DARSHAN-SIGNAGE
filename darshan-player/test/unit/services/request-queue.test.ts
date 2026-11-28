const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

describe('Request Queue', () => {
  let tempDir: string
  let sandbox: sinon.SinonSandbox
  let originalDarshanPlayerConfigFile: string | undefined
  let originalSignhexPlayerConfigFile: string | undefined

  beforeEach(() => {
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('request-queue-test-')
    // Avoid leaking a provisioned player's site configuration into this
    // isolated queue-budget fixture.
    originalDarshanPlayerConfigFile = process.env.DARSHAN_PLAYER_CONFIG_FILE
    originalSignhexPlayerConfigFile = process.env.SIGNHEX_PLAYER_CONFIG_FILE
    delete process.env.DARSHAN_PLAYER_CONFIG_FILE
    delete process.env.SIGNHEX_PLAYER_CONFIG_FILE

    process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
    fs.writeFileSync(
      process.env.HEXMON_CONFIG_PATH,
      JSON.stringify(
        {
          apiBase: 'https://api-test.darshan.com',
          wsUrl: 'wss://api-test.darshan.com/ws',
          deviceId: 'queue-device',
          cache: {
            path: path.join(tempDir, 'cache'),
            maxBytes: 1024 * 1024,
          },
          intervals: {
            heartbeatMs: 30000,
            commandPollMs: 30000,
            schedulePollMs: 60000,
            defaultMediaPollMs: 60000,
            healthCheckMs: 60000,
            screenshotMs: 300000,
          },
        },
        null,
        2
      )
    )

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  })

  afterEach(async () => {
    sandbox.restore()
    delete process.env.HEXMON_CONFIG_PATH
    if (originalDarshanPlayerConfigFile === undefined) {
      delete process.env.DARSHAN_PLAYER_CONFIG_FILE
    } else {
      process.env.DARSHAN_PLAYER_CONFIG_FILE = originalDarshanPlayerConfigFile
    }
    if (originalSignhexPlayerConfigFile === undefined) {
      delete process.env.SIGNHEX_PLAYER_CONFIG_FILE
    } else {
      process.env.SIGNHEX_PLAYER_CONFIG_FILE = originalSignhexPlayerConfigFile
    }

    try {
      const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
      await getRequestQueue().cleanup()
    } catch {
      // ignore cleanup during module resets
    }

    cleanupTempDir(tempDir)
    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  })

  it('compacts oversized heartbeat backlog and exposes queue stats', async () => {
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const requestQueue = getRequestQueue()

    for (let index = 0; index < 40; index += 1) {
      await requestQueue.enqueue({
        method: 'POST',
        url: '/api/v1/device/heartbeat',
        data: {
          seq: index,
          blob: 'x'.repeat(12000),
        },
        maxRetries: 3,
      })
    }

    const queue = requestQueue.getQueue()
    const stats = requestQueue.getStats()

    expect(queue.filter((entry: any) => entry.category === 'heartbeat').length).to.be.at.most(24)
    expect(stats.pendingItems).to.equal(queue.length)
    expect(stats.pendingBytes).to.be.at.most(256 * 1024)
    expect(stats.compacted).to.be.greaterThan(0)
    expect(stats.lastCompactionReason).to.be.a('string')

    const budgets = requestQueue.getBudgetSnapshot()
    const oldestAges = requestQueue.getOldestAgeSeconds()

    expect(budgets.totalMaxItems).to.equal(256)
    expect(budgets.totalMaxBytes).to.equal(512 * 1024)
    expect(budgets.categories.heartbeat.maxItems).to.equal(24)
    expect(budgets.categories.screenshot.maxBytes).to.equal(512 * 1024)
    expect(oldestAges.all).to.be.greaterThanOrEqual(0)
    expect(oldestAges.heartbeat).to.be.greaterThanOrEqual(0)
  })

  it('replays queued requests in paced endpoint-aware batches', async () => {
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const requestQueue = getRequestQueue()
    const httpClient = getHttpClient()

    const postStub = sandbox.stub(httpClient, 'post').resolves({})

    for (let index = 0; index < 10; index += 1) {
      await requestQueue.enqueue({
        method: 'POST',
        url: '/api/v1/device/heartbeat',
        data: {
          seq: index,
        },
        maxRetries: 3,
      })
    }

    for (let index = 0; index < 3; index += 1) {
      await requestQueue.enqueue({
        method: 'POST',
        url: '/api/v1/device/screenshot',
        data: {
          seq: index,
          image_data: Buffer.from(`img-${index}`).toString('base64'),
        },
        maxRetries: 3,
      })
    }

    await requestQueue.flush()

    // Heartbeats are state snapshots, so enqueue compacts ten observations to
    // the newest one. A replay batch still keeps screenshot work paced at one
    // item while sending the current heartbeat immediately.
    expect(postStub.callCount).to.equal(2)
    expect(postStub.firstCall.args[1]).to.deep.include({ seq: 9 })
    expect(requestQueue.getSize()).to.equal(2)
  })

  it('returns false when an incoming request cannot fit within queue budgets', async () => {
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const requestQueue = getRequestQueue()

    const accepted = await requestQueue.enqueue({
      method: 'POST',
      url: '/api/v1/device/screenshot',
      data: {
        image_data: 'x'.repeat(700 * 1024),
      },
      maxRetries: 3,
    })

    expect(accepted).to.equal(false)
    expect(requestQueue.getSize()).to.equal(0)
  })

  it('TD-35 retires identity-bound heartbeat and acknowledgements before HTTP after identity changes', async () => {
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    await getDeviceStateStore().update({ deviceId: 'old-device', fingerprint: 'old-credential' })
    const post = sandbox.stub(getHttpClient(), 'post').resolves({})
    const queue = getRequestQueue()
    await queue.enqueue({ method: 'POST', url: '/api/v1/device/heartbeat', data: {}, maxRetries: 3 })
    await queue.enqueue({ method: 'POST', url: '/api/v1/device/old-device/commands/cmd/ack', data: {}, maxRetries: 3 })
    await getDeviceStateStore().update({ deviceId: 'new-device', fingerprint: 'new-credential' })
    await queue.flush()
    expect(post.called).to.equal(false)
    expect(queue.getSize()).to.equal(0)
  })

  it('TD-35 consumes replay authority and commands before retiring the queued heartbeat', async () => {
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const queue = getRequestQueue()
    const response = { playback_control: { marker: 'fresh-control' }, commands: [{ id: 'command' }] }
    sandbox.stub(getHttpClient(), 'post').resolves(response)
    const consume = sandbox.stub(getHeartbeatService(), 'consumeAuthorityAndCommands').callsFake(async (received, payload) => {
      expect(received).to.equal(response)
      expect(payload).to.deep.equal({ applied_publish_id: 'A' })
      expect(queue.getSize()).to.equal(1)
    })
    await queue.enqueue({ method: 'POST', url: '/api/v1/device/heartbeat', data: { applied_publish_id: 'A' }, maxRetries: 3 })
    await queue.flush()
    expect(consume.calledOnce).to.equal(true)
    expect(queue.getSize()).to.equal(0)
  })

  it('TD-35 retires an expired command delivery without revoking device identity', async () => {
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')
    const { DeviceApiError } = require('../../../src/common/types')
    const failure = sandbox.spy(getLifecycleEvents(), 'emitRuntimeAuthFailure')
    sandbox.stub(getHttpClient(), 'post').rejects(new DeviceApiError({ code: 'NOT_FOUND', status: 404, message: 'Command not found' }))
    const queue = getRequestQueue()
    await queue.enqueue({ method: 'POST', url: '/api/v1/device/queue-device/commands/expired/ack', data: { delivery_token: 'old' }, maxRetries: 3 })
    await queue.flush()
    expect(queue.getSize()).to.equal(0)
    expect(failure.called).to.equal(false)
  })

  it('uses raw request URL data for byte accounting while logs can redact the URL', async () => {
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const { redactUrlOrPathForDiagnostics } = require('../../../src/common/redaction')
    const requestQueue = getRequestQueue()
    const rawUrl = `/api/v1/device/heartbeat?token=${'x'.repeat(64)}#secret`
    const data = { seq: 1 }

    const accepted = await requestQueue.enqueue({
      method: 'POST',
      url: rawUrl,
      data,
      maxRetries: 3,
    })

    const [queued] = requestQueue.getQueue()
    const rawEstimate = Buffer.byteLength(
      JSON.stringify({
        method: 'POST',
        url: rawUrl,
        data,
        headers: null,
      }),
      'utf8'
    )
    const redactedEstimate = Buffer.byteLength(
      JSON.stringify({
        method: 'POST',
        url: redactUrlOrPathForDiagnostics(rawUrl),
        data,
        headers: null,
      }),
      'utf8'
    )

    expect(accepted).to.equal(true)
    expect(queued.sizeBytes).to.equal(rawEstimate)
    expect(queued.sizeBytes).to.be.greaterThan(redactedEstimate)
    expect(requestQueue.getStats().pendingBytes).to.equal(rawEstimate)
  })
})

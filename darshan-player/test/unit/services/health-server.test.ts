const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const http = require('http')
const https = require('https')
const { execFileSync } = require('child_process')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

describe('Health Server', () => {
  let tempDir: string
  let sandbox: sinon.SinonSandbox
  let healthServer: any

  function resetModules() {
    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  }

  function writeConfig(overrides = {}) {
    const configPath = path.join(tempDir, 'config.json')
    const config = {
      apiBase: 'https://api-test.darshan.com',
      wsUrl: 'wss://api-test.darshan.com/ws',
      deviceId: 'health-device',
      cache: {
        path: path.join(tempDir, 'cache'),
        maxBytes: 10485760,
      },
      intervals: {
        heartbeatMs: 30000,
        commandPollMs: 5000,
        schedulePollMs: 60000,
        defaultMediaPollMs: 60000,
        healthCheckMs: 60000,
        screenshotMs: 300000,
      },
      observability: {
        enabled: true,
        metricsEnabled: true,
        bindAddress: '127.0.0.1',
        port: 33301,
        allowRemoteAccess: false,
      },
      ...overrides,
    }

    fs.writeFileSync(configPath, JSON.stringify(config, null, 2))
    process.env.HEXMON_CONFIG_PATH = configPath
  }

  function httpGet(url: string): Promise<{ statusCode?: number; body: string; headers: http.IncomingHttpHeaders }> {
    return new Promise((resolve, reject) => {
      const req = http.get(url, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            body: Buffer.concat(chunks).toString('utf-8'),
            headers: res.headers,
          })
        })
      })
      req.on('error', reject)
    })
  }

  function httpsGet(
    url: string,
    options: Record<string, unknown>
  ): Promise<{ statusCode?: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = https.get(url, options, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString('utf-8') }))
      })
      req.on('error', reject)
    })
  }

  function createMutualTlsFixture() {
    const tlsDir = path.join(tempDir, 'tls')
    fs.mkdirSync(tlsDir, { recursive: true })
    const run = (...args: string[]) => execFileSync(process.env.OPENSSL_BIN || 'openssl', args, { cwd: tlsDir, stdio: 'ignore' })
    run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-subj', '/CN=DARSHAN Test CA', '-days', '1')
    fs.writeFileSync(path.join(tlsDir, 'server.ext'), 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n')
    run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=127.0.0.1')
    run('x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '1', '-extfile', 'server.ext')
    fs.writeFileSync(path.join(tlsDir, 'client.ext'), 'extendedKeyUsage=clientAuth\n')
    run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'client.key', '-out', 'client.csr', '-subj', '/CN=prometheus')
    run('x509', '-req', '-in', 'client.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'client.crt', '-days', '1', '-extfile', 'client.ext')
    return {
      ca: path.join(tlsDir, 'ca.crt'),
      serverCert: path.join(tlsDir, 'server.crt'),
      serverKey: path.join(tlsDir, 'server.key'),
      clientCert: path.join(tlsDir, 'client.crt'),
      clientKey: path.join(tlsDir, 'client.key'),
    }
  }

  beforeEach(() => {
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('health-server-test-')
    writeConfig()
    resetModules()
  })

  afterEach(async () => {
    if (healthServer) {
      healthServer.stop()
      healthServer = null
    }

    try {
      const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
      await getRequestQueue().cleanup()
    } catch {
      // ignore cleanup failures during module reset
    }

    try {
      const { getProofOfPlayService } = require('../../../src/main/services/pop-service')
      await getProofOfPlayService().cleanup()
    } catch {
      // ignore cleanup failures during module reset
    }

    sandbox.restore()
    delete process.env.HEXMON_CONFIG_PATH
    cleanupTempDir(tempDir)
    resetModules()
  })

  it('serves Prometheus metrics from the maintainable player registry', async () => {
    const { HealthServer } = require('../../../src/main/services/telemetry/health-server')
    const { getSystemStatsCollector } = require('../../../src/main/services/telemetry/system-stats')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const { getProofOfPlayService } = require('../../../src/main/services/pop-service')
    const { getPlayerMetrics } = require('../../../src/main/services/telemetry/player-metrics')

    const statsCollector = getSystemStatsCollector()
    const cacheManager = getCacheManager()
    const requestQueue = getRequestQueue()
    const proofOfPlayService = getProofOfPlayService()
    const playerMetrics = getPlayerMetrics()

    sandbox.stub(statsCollector, 'collect').resolves({
      cpuUsage: 12.5,
      cpuCores: 4,
      cpuLoad1m: 0.5,
      cpuLoad5m: 0.4,
      cpuLoad15m: 0.3,
      memoryUsage: 1024,
      memoryTotal: 4096,
      memoryFree: 3072,
      diskUsage: 2048,
      diskTotal: 8192,
      diskFree: 6144,
      temperature: 55,
      uptime: 7200,
      networkInterfaces: [],
      displayCount: 2,
      displays: [],
      hostname: 'player-host',
      osVersion: 'linux',
      batteryPercent: 80,
      isCharging: true,
      powerSource: 'AC',
    })
    sandbox.stub(cacheManager, 'getStats').resolves({
      totalBytes: 1000,
      usedBytes: 400,
      freeBytes: 600,
      entryCount: 4,
      quarantinedCount: 1,
      usagePercent: 40,
      itemCount: 4,
    })
    sandbox.stub(requestQueue, 'getStats').returns({
      pendingItems: 2,
      pendingBytes: 128,
      dropped: 1,
      droppedBytes: 64,
      compacted: 1,
      compactedBytes: 64,
      categories: {
        heartbeat: { pendingItems: 1, pendingBytes: 64, dropped: 1, compacted: 0 },
        screenshot: { pendingItems: 1, pendingBytes: 64, dropped: 0, compacted: 1 },
        'command-ack': { pendingItems: 0, pendingBytes: 0, dropped: 0, compacted: 0 },
        default: { pendingItems: 0, pendingBytes: 0, dropped: 0, compacted: 0 },
      },
    })
    sandbox.stub(requestQueue, 'getBudgetSnapshot').returns({
      totalMaxItems: 256,
      totalMaxBytes: 524288,
      categories: {
        heartbeat: { maxItems: 24, maxBytes: 262144, replayBatchSize: 4, replayDelayMs: [50, 150] },
        screenshot: { maxItems: 4, maxBytes: 524288, replayBatchSize: 1, replayDelayMs: [250, 500] },
        'command-ack': { maxItems: 128, maxBytes: 262144, replayBatchSize: 8, replayDelayMs: [50, 150] },
        default: { maxItems: 64, maxBytes: 524288, replayBatchSize: 6, replayDelayMs: [100, 250] },
      },
    })
    sandbox.stub(requestQueue, 'getOldestAgeSeconds').returns({
      all: 10,
      heartbeat: 5,
      screenshot: 10,
      'command-ack': 0,
      default: 0,
    })
    sandbox.stub(proofOfPlayService, 'getReplayStats').returns({
      bufferItems: 3,
      bufferBytes: 96,
      spoolFiles: 2,
      spoolBytes: 512,
      droppedEvents: 1,
      droppedBytes: 32,
      compactedEvents: 2,
      compactedBytes: 64,
    })
    sandbox.stub(proofOfPlayService, 'getReplayBudget').returns({
      maxBufferEvents: 100,
      maxBufferBytes: 524288,
      maxSpoolFiles: 32,
      maxSpoolBytes: 1048576,
      maxSpoolEventsPerFile: 50,
      maxReplayBatchSize: 25,
    })

    playerMetrics.safeRecordHeartbeat('success', 0.25)
    playerMetrics.setPlayerState('PAIRED_RUNTIME')
    playerMetrics.recordCommandOutcome('REFRESH', 'heartbeat', 'success')
    playerMetrics.recordScreenshotUpload('queued')
    playerMetrics.setLastScheduleSync('2026-04-08T10:00:00.000Z')

    healthServer = new HealthServer()
    healthServer.start()

    const renderSpy = sandbox.spy(playerMetrics, 'renderPrometheusMetrics')
    const response = await httpGet('http://127.0.0.1:33301/metrics')
    expect(renderSpy.calledOnce, 'HTTP listener must expose this exact registry graph').to.equal(true)

    expect(response.statusCode).to.equal(200)
    expect(response.headers['content-type']).to.contain('text/plain')
    expect(response.body).to.contain('darshan_player_info')
    expect(response.body).to.contain('darshan_player_heartbeat_total{result="success"} 1')
    expect(response.body).to.contain('darshan_player_request_queue_items{category="all"} 2')
    expect(response.body).to.contain('darshan_player_request_queue_budget_bytes{category="all"} 524288')
    expect(response.body).to.contain('darshan_player_request_queue_adjustments_total{category="heartbeat",action="dropped"} 1')
    expect(response.body).to.contain('darshan_player_cache_bytes{state="used"} 400')
    expect(response.body).to.contain('darshan_player_pop_replay_backlog{state="spool_files"} 2')
    expect(response.body).to.contain('darshan_player_pop_replay_adjustments_total{action="compacted"} 2')
    expect(response.body).to.contain('darshan_player_state{state="PAIRED_RUNTIME"} 1')
    expect(response.body).to.contain('darshan_player_command_total{command_type="REFRESH",source="heartbeat",result="success"} 1')
    expect(response.body).to.contain('darshan_player_screenshot_upload_total{result="queued"} 1')
  })

  it('keeps health checks available while metrics exposure is disabled by config', async () => {
    writeConfig({
      observability: {
        enabled: true,
        metricsEnabled: false,
        bindAddress: '127.0.0.1',
        port: 33302,
        allowRemoteAccess: false,
      },
    })
    resetModules()

    const { HealthServer } = require('../../../src/main/services/telemetry/health-server')
    const { getSystemStatsCollector } = require('../../../src/main/services/telemetry/system-stats')
    const { getCacheManager } = require('../../../src/main/services/cache/cache-manager')

    sandbox.stub(getSystemStatsCollector(), 'collect').resolves({
      cpuUsage: 10,
      cpuCores: 4,
      cpuLoad1m: 0.1,
      cpuLoad5m: 0.1,
      cpuLoad15m: 0.1,
      memoryUsage: 1024,
      memoryTotal: 4096,
      memoryFree: 3072,
      diskUsage: 1024,
      diskTotal: 8192,
      diskFree: 7168,
      uptime: 100,
      networkInterfaces: [],
      displayCount: 1,
      displays: [],
      hostname: 'player-host',
      osVersion: 'linux',
    })
    sandbox.stub(getCacheManager(), 'getStats').resolves({
      totalBytes: 1000,
      usedBytes: 100,
      freeBytes: 900,
      entryCount: 1,
      quarantinedCount: 0,
      usagePercent: 10,
      itemCount: 1,
    })

    healthServer = new HealthServer()
    healthServer.start()

    const healthResponse = await httpGet('http://127.0.0.1:33302/healthz')
    const metricsResponse = await httpGet('http://127.0.0.1:33302/metrics')
    const parsedHealth = JSON.parse(healthResponse.body)

    expect(healthResponse.statusCode).to.equal(200)
    expect(parsedHealth.offlineReplay.requestQueue).to.be.an('object')
    expect(parsedHealth.offlineReplay.proofOfPlay).to.be.an('object')
    expect(metricsResponse.statusCode).to.equal(404)
  })

  it('requires a trusted client certificate on the HTTPS metrics listener', async () => {
    const tls = createMutualTlsFixture()
    writeConfig({
      observability: {
        enabled: true,
        metricsEnabled: true,
        bindAddress: '127.0.0.1',
        port: 33303,
        allowRemoteAccess: false,
        tlsEnabled: true,
        tlsCertPath: tls.serverCert,
        tlsKeyPath: tls.serverKey,
        tlsCaPath: tls.ca,
        requireClientCertificate: true,
      },
    })
    resetModules()

    const { HealthServer } = require('../../../src/main/services/telemetry/health-server')
    healthServer = new HealthServer()
    healthServer.start()

    let rejected = false
    try {
      await httpsGet('https://127.0.0.1:33303/not-found', {
        ca: fs.readFileSync(tls.ca),
        rejectUnauthorized: true,
      })
    } catch {
      rejected = true
    }
    expect(rejected).to.equal(true)

    const authorized = await httpsGet('https://127.0.0.1:33303/not-found', {
      ca: fs.readFileSync(tls.ca),
      cert: fs.readFileSync(tls.clientCert),
      key: fs.readFileSync(tls.clientKey),
      rejectUnauthorized: true,
    })
    expect(authorized.statusCode).to.equal(404)
  })
})

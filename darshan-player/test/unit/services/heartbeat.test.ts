const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

describe('Heartbeat Service', () => {
  let tempDir
  let sandbox
  let inheritedPlayerEnvironment
  const isPlayerEnvironment = key => /^(DARSHAN|HEXMON|SIGNHEX|SIGNAGE)_/i.test(key)

  beforeEach(() => {
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('heartbeat-test-')
    // Native/login aliases may point at a real paired player. Isolate all
    // selectors before importing singleton services or touching state.
    inheritedPlayerEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => isPlayerEnvironment(key)))
    for (const key of Object.keys(inheritedPlayerEnvironment)) delete process.env[key]
    process.env.DARSHAN_RUNTIME_ROOT = tempDir
    process.env.DARSHAN_CONFIG_PATH = process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
    process.env.DARSHAN_CACHE_PATH = path.join(tempDir, 'cache')
    process.env.DARSHAN_MTLS_CERT_DIR = tempDir
    process.env.DARSHAN_MTLS_CERT_PATH = path.join(tempDir, 'client.crt')
    process.env.DARSHAN_MTLS_KEY_PATH = path.join(tempDir, 'client.key')
    process.env.DARSHAN_MTLS_CA_PATH = path.join(tempDir, 'ca.crt')
    fs.writeFileSync(
      process.env.HEXMON_CONFIG_PATH,
      JSON.stringify(
        {
          apiBase: 'https://api-test.darshan.com',
          wsUrl: 'wss://api-test.darshan.com/ws',
          deviceId: 'device-1',
          mtls: {
            enabled: false,
            certPath: path.join(tempDir, 'client.crt'),
            keyPath: path.join(tempDir, 'client.key'),
            caPath: path.join(tempDir, 'ca.crt'),
          },
          cache: {
            path: path.join(tempDir, 'cache'),
            maxBytes: 10485760,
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
    const paths = require('../../../src/common/platform-paths').resolveRuntimePaths()
    const contained = candidate => {
      const relative = path.relative(path.resolve(tempDir), path.resolve(candidate))
      expect(relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
        'heartbeat mutable paths must remain inside the owned fixture').to.equal(true)
    }
    for (const candidate of [paths.runtimeRoot, paths.configPath, paths.cachePath, paths.certDir]) contained(candidate)
    const configManager = require('../../../src/common/config').getConfigManager()
    const config = configManager.getConfig()
    for (const candidate of [configManager.getConfigPath(), config.cache.path, config.mtls.certPath,
      config.mtls.keyPath, config.mtls.caPath, path.join(path.dirname(configManager.getConfigPath()), 'device-state.json')]) contained(candidate)
  })

  afterEach(() => {
    try {
      sandbox.restore()
      cleanupTempDir(tempDir)
      Object.keys(require.cache).forEach((key) => {
        if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
          delete require.cache[key]
        }
      })
    } finally {
      for (const key of Object.keys(process.env)) if (isPlayerEnvironment(key)) delete process.env[key]
      Object.assign(process.env, inheritedPlayerEnvironment)
    }
  })

  it('keeps applied delivery identity across playback clears and repeated heartbeat payloads', () => {
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const heartbeatService = getHeartbeatService()
    const stats = {
      uptime: 1,
      memoryUsage: 1,
      memoryTotal: 2,
      memoryFree: 1,
      cpuUsage: 3,
      cpuCores: 1,
      cpuLoad1m: 0,
      cpuLoad5m: 0,
      cpuLoad15m: 0,
      diskUsage: 1,
      diskTotal: 2,
      diskFree: 1,
      displayCount: 0,
      displays: [],
      hostname: 'player-test',
      osVersion: 'test',
    }

    heartbeatService.setAppliedSnapshot('publish-1', 'snapshot-1')
    const first = (heartbeatService as any).buildHeartbeatPayload('device-1', 'ONLINE', stats)
    heartbeatService.setCurrentSchedule('schedule-1')
    heartbeatService.clearCurrent()
    const second = (heartbeatService as any).buildHeartbeatPayload('device-1', 'ONLINE', stats)

    expect(first.applied_publish_id).to.equal('publish-1')
    expect(first.applied_snapshot_id).to.equal('snapshot-1')
    expect(second.applied_publish_id).to.equal('publish-1')
    expect(second.applied_snapshot_id).to.equal('snapshot-1')
    expect(second.current_schedule_id).to.equal(undefined)
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    expect(first.runtime_session_id).to.equal(getPairingService().getRuntimeSessionId())
    expect(first.player_capabilities.features).to.deep.equal(['message_emergency_v1', 'webcontents_view_v1', 'pdf_page_selection_v1'])
    expect(second.player_capabilities).to.deep.equal(first.player_capabilities)
  })

  it('sends expanded system resource metrics in the heartbeat payload', async () => {
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSystemStatsCollector } = require('../../../src/main/services/telemetry/system-stats')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPlayerMetrics } = require('../../../src/main/services/telemetry/player-metrics')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')

    const heartbeatService = getHeartbeatService()
    const httpClient = getHttpClient()
    const statsCollector = getSystemStatsCollector()
    const pairingService = getPairingService()
    const commandProcessor = getCommandProcessor()
    const deviceStateStore = getDeviceStateStore()
    const securePlaybackGuard = getSecurePlaybackGuard()
    const requestQueue = getRequestQueue()
    const originalQueueStats = requestQueue.getStats()
    sandbox.stub(requestQueue, 'getStats').returns({ ...originalQueueStats, pendingItems: 4 })
    sandbox.stub(requestQueue, 'getOldestAgeSeconds').returns({ all: 27, heartbeat: 0, screenshot: 0, 'command-ack': 0, default: 0 })

    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    sandbox.stub(statsCollector, 'collect').resolves({
      cpuUsage: 37.25,
      cpuCores: 8,
      cpuLoad1m: 1.25,
      cpuLoad5m: 1.5,
      cpuLoad15m: 1.75,
      memoryUsage: 4 * 1024 * 1024 * 1024,
      memoryTotal: 8 * 1024 * 1024 * 1024,
      memoryFree: 4 * 1024 * 1024 * 1024,
      diskUsage: 100 * 1024 * 1024 * 1024,
      diskTotal: 200 * 1024 * 1024 * 1024,
      diskFree: 100 * 1024 * 1024 * 1024,
      temperature: 62.4,
      uptime: 7200,
      networkInterfaces: [],
      primaryNetworkInterface: 'eth0',
      primaryNetworkAddress: '10.20.0.20',
      displayCount: 2,
      displays: [
        {
          id: '1',
          width: 1920,
          height: 1080,
          refresh_rate_hz: 60,
          orientation: 'landscape',
          connected: true,
          model: 'Display 1',
        },
        {
          id: '2',
          width: 1080,
          height: 1920,
          refresh_rate_hz: 60,
          orientation: 'portrait',
          connected: true,
          model: 'Display 2',
        },
      ],
      hostname: 'player-host',
      osVersion: 'linux 6.8.0',
      batteryPercent: 84,
      isCharging: true,
      powerSource: 'AC',
    })

    const postStub = sandbox
      .stub(httpClient, 'post')
      .resolves({ success: true, timestamp: new Date().toISOString(), commands: [] })
    sandbox.stub(commandProcessor, 'acceptCommands').resolves()
    const updateStub = sandbox.stub(deviceStateStore, 'update').resolves()
    sandbox.stub(securePlaybackGuard, 'isPlaybackLocked').returns(true)
    const reachableStub = sandbox.stub(securePlaybackGuard, 'markBackendReachable')
    const successStub = sandbox.stub(securePlaybackGuard, 'markBackendSuccess')

    heartbeatService.setCurrentSchedule('schedule-1')
    heartbeatService.setCurrentMedia('media-1')
    heartbeatService.setAppliedSnapshot(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222'
    )

    await heartbeatService.sendImmediate()
    const metrics = await getPlayerMetrics().renderPrometheusMetrics(async () => await statsCollector.collect())

    expect(postStub.calledOnce).to.equal(true)
    const payload = postStub.firstCall.args[1]
    expect(payload).to.include({
      device_id: 'device-123',
      status: 'ONLINE',
      uptime: 7200,
      memory_usage: 50,
      cpu_usage: 37.25,
      request_queue_items: 4,
      request_queue_oldest_age_seconds: 27,
      current_schedule_id: 'schedule-1',
      current_media_id: 'media-1',
      applied_publish_id: '11111111-1111-4111-8111-111111111111',
      applied_snapshot_id: '22222222-2222-4222-8222-222222222222',
      memory_total_mb: 8192,
      memory_used_mb: 4096,
      memory_free_mb: 4096,
      cpu_cores: 8,
      cpu_load_1m: 1.25,
      cpu_load_5m: 1.5,
      cpu_load_15m: 1.75,
      cpu_temp_c: 62.4,
      disk_total_gb: 200,
      disk_used_gb: 100,
      disk_free_gb: 100,
      disk_usage_percent: 50,
      network_ip: '10.20.0.20',
      network_interface: 'eth0',
      display_count: 2,
      os_version: 'linux 6.8.0',
      hostname: 'player-host',
      battery_percent: 84,
      is_charging: true,
      power_source: 'AC',
    })
    expect(payload.realtime_diagnostics).to.include({
      connection_state: 'OFFLINE',
      reconnect_count: 0,
      reconciliation_failure_count: 0,
    })
    expect(payload.displays).to.deep.equal([
      {
        id: '1',
        width: 1920,
        height: 1080,
        refresh_rate_hz: 60,
        orientation: 'landscape',
        connected: true,
        model: 'Display 1',
      },
      {
        id: '2',
        width: 1080,
        height: 1920,
        refresh_rate_hz: 60,
        orientation: 'portrait',
        connected: true,
        model: 'Display 2',
      },
    ])
    expect(payload.player_uptime_seconds).to.be.a('number')
    expect(payload.player_uptime_seconds).to.be.greaterThan(0)
    expect(payload.install_instance_id).to.match(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
    expect(payload.runtime_session_id).to.match(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
    expect(payload.player_version).to.be.a('string')
    expect(updateStub.callCount).to.equal(2)
    expect(reachableStub.calledOnceWithExactly('heartbeat')).to.equal(true)
    expect(successStub.called).to.equal(false)
    expect(metrics).to.contain('darshan_player_heartbeat_total{result="success"} 1')
    expect(metrics).to.contain('darshan_player_last_successful_heartbeat_unixtime')
  })

  it('detects a deleted screen on the next ordinary 30-second heartbeat when the realtime wake-up is missed', async () => {
    const clock = sandbox.useFakeTimers({
      now: new Date('2026-04-07T10:00:00.000Z'),
      shouldAdvanceTime: false,
    })
    const { DeviceApiError } = require('../../../src/common/types')
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSystemStatsCollector } = require('../../../src/main/services/telemetry/system-stats')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getSecurePlaybackGuard } = require('../../../src/main/services/secure-playback-guard')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')

    const heartbeatService = getHeartbeatService()
    const pairingService = getPairingService()
    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    sandbox.stub(pairingService, 'getInstallInstanceId').resolves('11111111-1111-4111-8111-111111111111')
    sandbox.stub(getSystemStatsCollector(), 'collect').resolves({
      cpuUsage: 1,
      cpuCores: 2,
      cpuLoad1m: 0,
      cpuLoad5m: 0,
      cpuLoad15m: 0,
      memoryUsage: 1,
      memoryTotal: 2,
      memoryFree: 1,
      diskUsage: 1,
      diskTotal: 2,
      diskFree: 1,
      uptime: 60,
      networkInterfaces: [],
      displayCount: 1,
      displays: [],
      hostname: 'player-host',
      osVersion: 'linux',
    })
    const store = getDeviceStateStore()
    const persist = store.update.bind(store)
    let releasePersistence, persistenceStarted
    const persistenceGate = new Promise<void>(resolve => { releasePersistence = resolve })
    const persistenceEntered = new Promise<void>(resolve => { persistenceStarted = resolve })
    sandbox.stub(store, 'update').callsFake(async patch => {
      if (Object.prototype.hasOwnProperty.call(patch, 'lastHeartbeatAt')) {
        persistenceStarted()
        await persistenceGate
      }
      return persist(patch)
    })
    const scheduledHeartbeat = sandbox.spy(heartbeatService, 'runScheduledHeartbeat')
    const guard = getSecurePlaybackGuard()
    sandbox.stub(guard, 'isPlaybackLocked').returns(false)
    sandbox.stub(guard, 'markBackendSuccess')
    const authFailureStub = sandbox.stub(guard, 'markBackendFailure')

    const postStub = sandbox.stub(getHttpClient(), 'post')
    postStub.onFirstCall().resolves({ success: true, timestamp: new Date().toISOString(), commands: [] })
    postStub.onSecondCall().rejects(new DeviceApiError({
      message: 'Screen was deleted',
      status: 404,
      code: 'NOT_FOUND',
    }))
    const runtimeFailures: any[] = []
    const listener = (event: any) => runtimeFailures.push(event)
    getLifecycleEvents().on('runtime-auth-failure', listener)

    try {
      heartbeatService.start()
      await clock.tickAsync(0)
      await persistenceEntered
      expect(postStub.callCount).to.equal(1)
      expect(runtimeFailures).to.have.length(0)
      // A successful POST is not completion of the scheduled single flight:
      // persistence and protected time-health IO still run afterward. Join
      // that actual lifecycle before testing the next ordinary timer edge.
      releasePersistence()
      await scheduledHeartbeat.firstCall.returnValue
      expect(store.getState().lastHeartbeatAt).to.equal('2026-04-07T10:00:00.000Z')

      await clock.tickAsync(29_999)
      expect(postStub.callCount).to.equal(1)
      await clock.tickAsync(1)
      expect(postStub.callCount).to.equal(2)
      await scheduledHeartbeat.secondCall.returnValue
      expect(runtimeFailures).to.have.length(1)
      expect(runtimeFailures[0]).to.deep.include({ source: 'heartbeat' })
      expect(authFailureStub.calledWith('heartbeat-auth-failure')).to.equal(true)
    } finally {
      releasePersistence()
      if (scheduledHeartbeat.firstCall) await scheduledHeartbeat.firstCall.returnValue
      getLifecycleEvents().off('runtime-auth-failure', listener)
      heartbeatService.stop()
    }
  })

  it('coalesces immediate and scheduled heartbeats so only one POST stays in flight', async () => {
    const clock = sandbox.useFakeTimers({
      now: new Date('2026-04-07T10:00:00.000Z'),
      shouldAdvanceTime: false,
    })

    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getSystemStatsCollector } = require('../../../src/main/services/telemetry/system-stats')
    const { getPairingService } = require('../../../src/main/services/pairing-service')
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getPlayerMetrics } = require('../../../src/main/services/telemetry/player-metrics')

    const heartbeatService = getHeartbeatService()
    const httpClient = getHttpClient()
    const statsCollector = getSystemStatsCollector()
    const pairingService = getPairingService()
    const commandProcessor = getCommandProcessor()
    const deviceStateStore = getDeviceStateStore()

    const stats = {
      cpuUsage: 5,
      cpuCores: 4,
      cpuLoad1m: 0.5,
      cpuLoad5m: 0.5,
      cpuLoad15m: 0.5,
      memoryUsage: 512 * 1024 * 1024,
      memoryTotal: 1024 * 1024 * 1024,
      memoryFree: 512 * 1024 * 1024,
      diskUsage: 10 * 1024 * 1024 * 1024,
      diskTotal: 20 * 1024 * 1024 * 1024,
      diskFree: 10 * 1024 * 1024 * 1024,
      uptime: 120,
      networkInterfaces: [],
      primaryNetworkInterface: 'eth0',
      primaryNetworkAddress: '10.0.0.1',
      displayCount: 1,
      displays: [],
      hostname: 'player-host',
      osVersion: 'linux',
    }

    sandbox.stub(pairingService, 'isPairedDevice').returns(true)
    sandbox.stub(pairingService, 'getDeviceId').returns('device-123')
    sandbox.stub(statsCollector, 'collect').resolves(stats)
    sandbox.stub(commandProcessor, 'acceptCommands').resolves()
    sandbox.stub(deviceStateStore, 'update').resolves()

    let resolvePost
    const postPromise = new Promise((resolve) => {
      resolvePost = resolve
    })
    const postStub = sandbox.stub(httpClient, 'post').returns(postPromise)

    heartbeatService.start()
    await clock.tickAsync(0)
    expect(postStub.callCount).to.equal(1)

    const immediatePromise = heartbeatService.sendImmediate()
    expect(postStub.callCount).to.equal(1)

    await clock.tickAsync(30000)
    expect(postStub.callCount).to.equal(1)

    resolvePost({ success: true, timestamp: new Date().toISOString(), commands: [] })
    await immediatePromise

    const metrics = await getPlayerMetrics().renderPrometheusMetrics(async () => stats)
    expect(metrics).to.contain('darshan_player_heartbeat_total{result="skipped_in_flight"} 1')
    expect(metrics).to.contain('darshan_player_heartbeat_skips_total{reason="in_flight"} 1')

    heartbeatService.stop()
  })
})

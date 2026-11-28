const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')
function deferredCommand() { let resolve; const promise = new Promise(yes => { resolve = yes }); return { promise, resolve } }

describe('Command Processor', () => {
  let tempDir: string
  let sandbox: sinon.SinonSandbox

  it('TD-04 never acknowledges an offline fallback as a successful refresh', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')
    sandbox.stub(getSnapshotManager(), 'refreshSnapshotWithOutcome').resolves({ authorityAccepted: false,
      persisted: false, mediaReady: false, superseded: false, error: 'Backend unavailable' })
    sandbox.stub(getDefaultMediaService(), 'refreshNow').resolves({ source: 'NONE', media_id: null })
    const result = await getCommandProcessor().handleRefreshSchedule({ id: 'withdrawal', type: 'REFRESH', params: { reason: 'TAKE_DOWN' } })
    expect(result.success).to.equal(false)
    expect(result.error).to.equal('Backend unavailable')
    expect(result.data.authority_accepted).to.equal(false)
  })

  beforeEach(function () {
    this.timeout(20000)
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('command-processor-test-')

    process.env.HEXMON_CONFIG_PATH = path.join(tempDir, 'config.json')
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
    require('../../../src/main/services/command-processor')
  })

  afterEach(() => {
    sandbox.restore()
    cleanupTempDir(tempDir)
    delete process.env.HEXMON_CONFIG_PATH

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  })

  it('should dedupe commands across heartbeat and poll sources', async () => {
    const { resetDeviceStateStore, getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    resetDeviceStateStore()
    await getDeviceStateStore().clearIdentity()

    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')

    const commandProcessor = getCommandProcessor()
    const snapshotManager = getSnapshotManager()
    const httpClient = getHttpClient()
    const defaultMediaService = getDefaultMediaService()

    const refreshStub = sandbox.stub(snapshotManager, 'refreshSnapshotWithOutcome').resolves({ authorityAccepted: true, persisted: true, mediaReady: true, superseded: false })
    const defaultRefreshStub = sandbox.stub(defaultMediaService, 'refreshNow').resolves({
      source: 'NONE',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })
    sandbox.stub(httpClient, 'post').resolves({ success: true, timestamp: new Date().toISOString() })

    const command = {
      id: 'cmd-1',
      type: 'REFRESH',
      payload: {
        reason: 'publish',
      },
    }

    await commandProcessor.ingestCommands([command], 'heartbeat')
    await commandProcessor.ingestCommands([command], 'poll')

    expect(refreshStub.calledOnce).to.be.true
    expect(defaultRefreshStub.calledOnceWithExactly('refresh-command')).to.be.true
  })

  it('should process consecutive refresh commands without rate limiting default media updates', async () => {
    const { resetDeviceStateStore, getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    resetDeviceStateStore()
    await getDeviceStateStore().clearIdentity()

    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')

    const commandProcessor = getCommandProcessor()
    const snapshotManager = getSnapshotManager()
    const httpClient = getHttpClient()
    const defaultMediaService = getDefaultMediaService()

    const refreshStub = sandbox.stub(snapshotManager, 'refreshSnapshotWithOutcome').resolves({ authorityAccepted: true, persisted: true, mediaReady: true, superseded: false })
    const defaultRefreshStub = sandbox.stub(defaultMediaService, 'refreshNow').resolves({
      source: 'NONE',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })
    sandbox.stub(httpClient, 'post').resolves({ success: true, timestamp: new Date().toISOString() })

    await commandProcessor.ingestCommands(
      [
        {
          id: 'cmd-refresh-1',
          type: 'REFRESH',
          payload: { reason: 'DEFAULT_MEDIA' },
        },
        {
          id: 'cmd-refresh-2',
          type: 'REFRESH',
          payload: { reason: 'DEFAULT_MEDIA' },
        },
      ],
      'poll'
    )

    expect(refreshStub.callCount).to.equal(2)
    expect(defaultRefreshStub.callCount).to.equal(2)
  })

  it('should handle RESYNC as an authoritative REST refresh alias', async () => {
    const { resetDeviceStateStore, getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    resetDeviceStateStore()
    await getDeviceStateStore().clearIdentity()

    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')

    const commandProcessor = getCommandProcessor()
    const snapshotManager = getSnapshotManager()
    const httpClient = getHttpClient()
    const defaultMediaService = getDefaultMediaService()

    const refreshStub = sandbox.stub(snapshotManager, 'refreshSnapshotWithOutcome').resolves({ authorityAccepted: true, persisted: true, mediaReady: true, superseded: false })
    const defaultRefreshStub = sandbox.stub(defaultMediaService, 'refreshNow').resolves({
      source: 'NONE',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })
    const ackStub = sandbox.stub(httpClient, 'post').resolves({ success: true, timestamp: new Date().toISOString() })

    await commandProcessor.ingestCommands(
      [
        {
          id: 'cmd-resync-1',
          type: 'RESYNC',
          deliveryToken: 'delivery-resync-1',
          payload: { reason: 'DESIRED_STATE_RESYNC' },
        },
      ],
      'poll'
    )

    expect(refreshStub.calledOnce).to.equal(true)
    expect(defaultRefreshStub.calledOnceWithExactly('refresh-command')).to.equal(true)
    expect(ackStub.calledOnce).to.equal(true)
    expect(ackStub.firstCall.args[1]).to.include({
      delivery_token: 'delivery-resync-1',
      success: true,
      message: 'Schedule refreshed',
    })
  })

  it('TD-32 joins a redelivered running REFRESH and does not let a delayed older lease replace the newer ACK token', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const processor = getCommandProcessor(), entered = deferredCommand(), release = deferredCommand()
    const execute = sandbox.stub(processor, 'handleRefreshSchedule').callsFake(async () => {
      entered.resolve(); await release.promise
      return { success: true, timestamp: new Date().toISOString() }
    })
    const ack = sandbox.stub(getHttpClient(), 'post').resolves({ success: true })
    const command = (token, attempt) => ({ id: 'long-refresh', type: 'REFRESH', params: { reason: 'TAKE_DOWN' }, delivery_token: token,
      attempt_count: attempt, lease_expires_at: new Date(Date.now() + (3 - attempt) * 60000).toISOString() })
    const first = processor.ingestCommands([command('old-token', 1)], 'poll')
    await entered.promise
    const newer = processor.ingestCommands([command('new-token', 2)], 'heartbeat')
    const delayed = processor.ingestCommands([command('old-token', 1)], 'poll')
    await new Promise(resolve => setImmediate(resolve))
    release.resolve()
    await Promise.all([first, newer, delayed])
    expect(execute.calledOnce).to.equal(true)
    expect(ack.lastCall.args[1].delivery_token).to.equal('new-token')
  })

  it('TD-33 reuses a durable completed screenshot result after restart and a new delivery lease', async () => {
    const commandModule = require('../../../src/main/services/command-processor')
    const state = require('../../../src/main/services/device-state-store')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getRequestQueue } = require('../../../src/main/services/network/request-queue')
    const capture = sandbox.stub(getScreenshotService(), 'captureAndUpload').resolves('screenshots/known-object.png')
    const post = sandbox.stub(getHttpClient(), 'post')
    post.onFirstCall().rejects(new Error('ACK network unavailable'))
    post.onSecondCall().resolves({ success: true })
    sandbox.stub(getRequestQueue(), 'enqueue').resolves(true)
    await commandModule.getCommandProcessor().ingestCommands([{ id: 'screenshot-once', type: 'SCREENSHOT', deliveryToken: 'lease-1' }], 'poll')
    state.resetDeviceStateStore()
    const restarted = new commandModule.CommandProcessor()
    await restarted.ingestCommands([{ id: 'screenshot-once', type: 'SCREENSHOT', deliveryToken: 'lease-2' }], 'poll')
    expect(capture.calledOnce).to.equal(true)
    expect(post.lastCall.args[1]).to.include({ delivery_token: 'lease-2', success: true })
    expect(post.lastCall.args[1].result_payload.objectKey).to.equal('screenshots/known-object.png')
  })

  it('TD-32 repairs a stale legacy token ACK without replaying work or revoking device identity', async () => {
    const processor = require('../../../src/main/services/command-processor').getCommandProcessor()
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getLifecycleEvents } = require('../../../src/main/services/lifecycle-events')
    const { DeviceApiError } = require('../../../src/common/types')
    const entered = deferredCommand(), release = deferredCommand()
    const execute = sandbox.stub(processor, 'handleRefreshSchedule').callsFake(async () => { entered.resolve(); await release.promise; return { success: true, timestamp: new Date().toISOString() } })
    const post = sandbox.stub(getHttpClient(), 'post').callsFake(async (_url, payload) => {
      if (payload.delivery_token !== 'current-token') throw new DeviceApiError({ code: 'NOT_FOUND', status: 404, message: 'Command not found' })
      return { success: true }
    })
    const revoked = sandbox.spy(getLifecycleEvents(), 'emitRuntimeAuthFailure')
    const delivery = token => ({ id: 'legacy-long-refresh', type: 'REFRESH', deliveryToken: token })
    const first = processor.ingestCommands([delivery('old-token')], 'poll')
    await entered.promise
    const second = processor.ingestCommands([delivery('current-token')], 'heartbeat')
    const delayed = processor.ingestCommands([delivery('old-token')], 'poll')
    await new Promise(resolve => setImmediate(resolve)); release.resolve()
    await Promise.all([first, second, delayed])
    expect(execute.calledOnce).to.equal(true)
    expect(post.lastCall.args[1].delivery_token).to.equal('current-token')
    expect(revoked.called).to.equal(false)
  })

  it('TD-33 records uncertainty instead of replaying a nonreentrant legacy command seen before a crash', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    await getDeviceStateStore().recordCommandSeen('reboot-unknown', 'poll', 'old-token')
    const processor = getCommandProcessor()
    const reboot = sandbox.stub(processor, 'handleReboot').returns({ success: true, timestamp: new Date().toISOString() })
    const post = sandbox.stub(getHttpClient(), 'post').resolves({ success: true })
    await processor.ingestCommands([{ id: 'reboot-unknown', type: 'REBOOT', deliveryToken: 'new-token' }], 'poll')
    expect(reboot.called).to.equal(false)
    expect(post.firstCall.args[1].success).to.equal(false)
    expect(post.firstCall.args[1].result_payload.execution_uncertain).to.equal(true)
  })

  it('TD-33 reloads a persisted RUNNING reboot as uncertain and never executes it again', async () => {
    const commandModule = require('../../../src/main/services/command-processor')
    const state = require('../../../src/main/services/device-state-store')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    await state.getDeviceStateStore().recordCommandExecution({ id: 'reboot-running', type: 'REBOOT', deliveryToken: 'old-token', attemptCount: 1 }, 'RUNNING')
    state.resetDeviceStateStore()
    const restarted = new commandModule.CommandProcessor()
    const reboot = sandbox.stub(restarted, 'handleReboot').returns({ success: true, timestamp: new Date().toISOString() })
    const post = sandbox.stub(getHttpClient(), 'post').resolves({ success: true })
    await restarted.ingestCommands([{ id: 'reboot-running', type: 'REBOOT', deliveryToken: 'new-token', attemptCount: 2 }], 'poll')
    expect(reboot.called).to.equal(false)
    expect(post.firstCall.args[1].result_payload.execution_uncertain).to.equal(true)
    expect(state.getDeviceStateStore().getCommandExecution('reboot-running').phase).to.equal('UNCERTAIN')
  })

  it('TD-33 performs no nonreentrant effect when RUNNING persistence fails', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const store = require('../../../src/main/services/device-state-store').getDeviceStateStore()
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const record = store.recordCommandExecution.bind(store)
    sandbox.stub(store, 'recordCommandExecution').callsFake(async (command, phase, result) => {
      if (phase === 'RUNNING') throw new Error('ENOSPC while recording RUNNING')
      return record(command, phase, result)
    })
    const processor = getCommandProcessor()
    const reboot = sandbox.stub(processor, 'handleReboot').returns({ success: true, timestamp: new Date().toISOString() })
    const post = sandbox.stub(getHttpClient(), 'post').resolves({ success: true })
    await processor.ingestCommands([{ id: 'reboot-no-disk', type: 'REBOOT', deliveryToken: 'lease' }], 'poll')
    expect(reboot.called).to.equal(false)
    expect(post.firstCall.args[1].success).to.equal(false)
    expect(post.firstCall.args[1].result_payload.executed).to.equal(false)
  })

  it('TD-32 bounds long accepted work to four active executions and sixty-four queued jobs', async () => {
    const processor = require('../../../src/main/services/command-processor').getCommandProcessor()
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const release = deferredCommand()
    let active = 0, peak = 0
    sandbox.stub(processor, 'handleRefreshSchedule').callsFake(async () => {
      active++; peak = Math.max(peak, active)
      await release.promise; active--
      return { success: true, timestamp: new Date().toISOString() }
    })
    sandbox.stub(getHttpClient(), 'post').resolves({ success: true })
    let rejected
    try {
      await processor.acceptCommands(Array.from({ length: 69 }, (_, index) => ({ id: `bounded-refresh-${index}`, type: 'REFRESH', deliveryToken: `lease-${index}` })), 'heartbeat')
    } catch (error) { rejected = error }
    try {
      expect(rejected?.message).to.equal('Command execution queue is full')
      expect(processor.activeExecutions).to.equal(4)
      expect(processor.pendingExecutions).to.have.length(64)
      expect(processor.commandRuns.size).to.equal(68)
      expect(peak).to.equal(4)
    } finally { release.resolve(); await processor.whenIdle() }
    expect(processor.activeExecutions).to.equal(0)
    expect(processor.commandRuns.size).to.equal(0)
  })

  it('TD-32 heartbeat response acceptance stays live while durably accepted REFRESH work is unfinished', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHeartbeatService } = require('../../../src/main/services/telemetry/heartbeat')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const processor = getCommandProcessor(), entered = deferredCommand(), release = deferredCommand()
    sandbox.stub(processor, 'handleRefreshSchedule').callsFake(async () => { entered.resolve(); await release.promise; return { success: true, timestamp: new Date().toISOString() } })
    sandbox.stub(getHttpClient(), 'post').resolves({ success: true })
    let returned = false
    const consuming = getHeartbeatService().consumeAuthorityAndCommands({ commands: [{ id: 'heartbeat-long-refresh', type: 'REFRESH', deliveryToken: 'lease' }] }, {}, 0)
      .then(() => { returned = true })
    await entered.promise
    await Promise.resolve()
    try { expect(returned).to.equal(true) }
    finally { release.resolve(); await consuming; await processor.whenIdle?.() }
  })

  it('should persist recent command ledger entries for restart safety', async () => {
    const { resetDeviceStateStore, getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    resetDeviceStateStore()
    await getDeviceStateStore().clearIdentity()

    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')
    const { getDefaultMediaService } = require('../../../src/main/services/settings/default-media-service')

    const commandProcessor = getCommandProcessor()
    const snapshotManager = getSnapshotManager()
    const httpClient = getHttpClient()
    const defaultMediaService = getDefaultMediaService()

    sandbox.stub(snapshotManager, 'refreshSnapshotWithOutcome').resolves({ authorityAccepted: true, persisted: true, mediaReady: true, superseded: false })
    sandbox.stub(defaultMediaService, 'refreshNow').resolves({
      source: 'NONE',
      aspect_ratio: null,
      media_id: null,
      media: null,
    })
    sandbox.stub(httpClient, 'post').resolves({ success: true, timestamp: new Date().toISOString() })

    await commandProcessor.ingestCommands(
      [
        {
          id: 'cmd-2',
          type: 'REFRESH',
        },
      ],
      'heartbeat'
    )

    const store = getDeviceStateStore()
    expect(store.hasRecentCommand('cmd-2')).to.equal(true)
  })

  it('uses a deterministic bounded stagger for ordinary refresh commands', () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const commandProcessor = getCommandProcessor()

    const first = (commandProcessor as any).getRefreshCommandStaggerMs('command-stagger-1')
    const repeated = (commandProcessor as any).getRefreshCommandStaggerMs('command-stagger-1')
    const another = (commandProcessor as any).getRefreshCommandStaggerMs('command-stagger-2')

    expect(first).to.equal(repeated)
    expect(first).to.be.at.least(0)
    expect(first).to.be.at.most(750)
    expect(another).to.be.at.least(0)
    expect(another).to.be.at.most(750)
  })

  it('should include the local execution outcome when acknowledging a failed command', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    const commandProcessor = getCommandProcessor()
    const httpClient = getHttpClient()
    const postStub = sandbox.stub(httpClient, 'post').resolves({ success: true, timestamp: new Date().toISOString() })

    const processedAt = new Date().toISOString()
    await (commandProcessor as any).acknowledgeCommand('cmd-failed', 'delivery-1', {
      success: false,
      error: 'Command rate-limited locally',
      timestamp: processedAt,
    })

    expect(postStub.calledOnce).to.equal(true)
    expect(postStub.firstCall.args[0]).to.equal('/api/v1/device/device-1/commands/cmd-failed/ack')
    expect(postStub.firstCall.args[1]).to.deep.equal({
      delivery_token: 'delivery-1',
      success: false,
      error: 'Command rate-limited locally',
      processed_at: processedAt,
    })
  })

  it('should apply screenshot interval commands using interval_seconds and enable capture', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getConfigManager } = require('../../../src/common/config')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')

    const commandProcessor = getCommandProcessor()
    const screenshotService = getScreenshotService()
    const applyPolicySpy = sandbox.spy(screenshotService, 'applyPolicy')

    const result = await commandProcessor.handleSetScreenshotInterval({
      id: 'cmd-interval',
      type: 'SET_SCREENSHOT_INTERVAL',
      params: {
        interval_seconds: 30,
        enabled: true,
      },
    })

    expect(result.success).to.equal(true)
    expect(applyPolicySpy.calledOnceWith({
      enabled: true,
      interval_seconds: 30,
      interval_ms: null,
    })).to.equal(true)
    expect(getConfigManager().getConfig().intervals.screenshotMs).to.equal(30000)
  })

  it('should disable scheduled screenshot capture without requiring an interval', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getConfigManager } = require('../../../src/common/config')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')

    const commandProcessor = getCommandProcessor()
    const screenshotService = getScreenshotService()
    const applyPolicySpy = sandbox.spy(screenshotService, 'applyPolicy')

    const originalInterval = getConfigManager().getConfig().intervals.screenshotMs
    const result = await commandProcessor.handleSetScreenshotInterval({
      id: 'cmd-disable',
      type: 'SET_SCREENSHOT_INTERVAL',
      params: {
        enabled: false,
      },
    })

    expect(result.success).to.equal(true)
    expect(result.message).to.contain('disabled')
    expect(applyPolicySpy.calledOnceWith({
      enabled: false,
      interval_seconds: null,
      interval_ms: null,
    })).to.equal(true)
    expect(getConfigManager().getConfig().intervals.screenshotMs).to.equal(originalInterval)
  })

  it('should reject screenshot interval commands that omit the enabled flag', async () => {
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getScreenshotService } = require('../../../src/main/services/screenshot-service')

    const commandProcessor = getCommandProcessor()
    const screenshotService = getScreenshotService()
    const applyPolicySpy = sandbox.spy(screenshotService, 'applyPolicy')

    const result = await commandProcessor.handleSetScreenshotInterval({
      id: 'cmd-missing-enabled',
      type: 'SET_SCREENSHOT_INTERVAL',
      params: {
        interval_seconds: 30,
      },
    })

    expect(result.success).to.equal(false)
    expect(result.error).to.contain('enabled')
    expect(applyPolicySpy.called).to.equal(false)
    expect(screenshotService.isCaptureEnabled()).to.equal(false)
  })

  it('should keep /commands polling active while heartbeat is still healthy', async () => {
    const clock = sandbox.useFakeTimers({
      now: new Date('2026-04-07T10:00:00.000Z'),
      shouldAdvanceTime: false,
    })
    sandbox.stub(Math, 'random').returns(0.5)
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getConfigManager } = require('../../../src/common/config')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')

    await getDeviceStateStore().update({
      lastHeartbeatAt: new Date('2026-04-07T09:59:59.000Z').toISOString(),
    })

    const commandProcessor = getCommandProcessor()
    const pollStub = sandbox.stub(commandProcessor as any, 'pollCommands').resolves()
    const pollDelayMs = getConfigManager().getConfig().intervals.commandPollMs

    commandProcessor.start()
    await clock.tickAsync(0)
    expect(pollStub.callCount).to.equal(1)

    await clock.tickAsync(pollDelayMs - 1)
    expect(pollStub.callCount).to.equal(1)

    await clock.tickAsync(1)
    expect(pollStub.callCount).to.equal(2)

    commandProcessor.stop()
  })

  it('should suppress command polling while WebSocket and heartbeat delivery are healthy until the safety interval', async () => {
    const clock = sandbox.useFakeTimers({
      now: new Date('2026-04-07T10:00:00.000Z'),
      shouldAdvanceTime: false,
    })
    sandbox.stub(Math, 'random').returns(0.5)
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getConfigManager } = require('../../../src/common/config')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')

    getConfigManager().updateConfig({
      realtime: {
        ...getConfigManager().getConfig().realtime,
        enabled: true,
        commandSafetyPollMs: 30000,
      },
    })

    await getDeviceStateStore().update({
      lastHeartbeatAt: new Date('2026-04-07T09:59:59.000Z').toISOString(),
    })

    const commandProcessor = getCommandProcessor()
    const pollStub = sandbox.stub(commandProcessor as any, 'pollCommands').resolves()

    commandProcessor.setRealtimeHealthy(true)
    commandProcessor.markHeartbeatCommandCheck()
    commandProcessor.start()
    await clock.tickAsync(0)
    expect(pollStub.callCount).to.equal(0)

    await clock.tickAsync(29999)
    expect(pollStub.callCount).to.equal(0)

    await clock.tickAsync(1)
    expect(pollStub.callCount).to.equal(1)

    commandProcessor.stop()
  })

  it('should keep lightweight /commands polling active for passive playback while heartbeat is healthy', async () => {
    const clock = sandbox.useFakeTimers({
      now: new Date('2026-04-07T10:00:00.000Z'),
      shouldAdvanceTime: false,
    })
    sandbox.stub(Math, 'random').returns(0.5)
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getConfigManager } = require('../../../src/common/config')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')

    await getDeviceStateStore().update({
      lastHeartbeatAt: new Date('2026-04-07T09:59:59.000Z').toISOString(),
    })

    const commandProcessor = getCommandProcessor()
    const snapshotManager = getSnapshotManager()
    sandbox.stub(snapshotManager, 'getCurrentPlaylist').returns({
      mode: 'empty',
      items: [],
      scheduleId: undefined,
    })
    const pollStub = sandbox.stub(commandProcessor as any, 'pollCommands').resolves()
    const passivePollDelayMs = getConfigManager().getConfig().intervals.commandPollMs

    commandProcessor.start()
    await clock.tickAsync(0)
    expect(pollStub.callCount).to.equal(1)

    await clock.tickAsync(passivePollDelayMs - 1)
    expect(pollStub.callCount).to.equal(1)

    await clock.tickAsync(1)
    expect(pollStub.callCount).to.equal(2)

    commandProcessor.stop()
  })

  it('should keep /commands polling active during scheduled playback while heartbeat is healthy', async () => {
    const clock = sandbox.useFakeTimers({
      now: new Date('2026-04-07T10:00:00.000Z'),
      shouldAdvanceTime: false,
    })
    sandbox.stub(Math, 'random').returns(0.5)
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getConfigManager } = require('../../../src/common/config')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')

    await getDeviceStateStore().update({
      lastHeartbeatAt: new Date('2026-04-07T09:59:59.000Z').toISOString(),
    })

    const commandProcessor = getCommandProcessor()
    const pollStub = sandbox.stub(commandProcessor as any, 'pollCommands').resolves()
    const pollDelayMs = getConfigManager().getConfig().intervals.commandPollMs

    commandProcessor.start()
    await clock.tickAsync(0)
    expect(pollStub.callCount).to.equal(1)

    await clock.tickAsync(pollDelayMs - 1)
    expect(pollStub.callCount).to.equal(1)

    await clock.tickAsync(1)
    expect(pollStub.callCount).to.equal(2)

    commandProcessor.stop()
  })

  it('should back off fallback polling after poll failures', async () => {
    const clock = sandbox.useFakeTimers({
      now: new Date('2026-04-07T10:00:00.000Z'),
      shouldAdvanceTime: false,
    })
    sandbox.stub(Math, 'random').returns(0.5)
    const { getCommandProcessor } = require('../../../src/main/services/command-processor')
    const { getDeviceStateStore } = require('../../../src/main/services/device-state-store')
    const { getHttpClient } = require('../../../src/main/services/network/http-client')

    await getDeviceStateStore().update({
      lastHeartbeatAt: new Date('2026-04-07T09:58:00.000Z').toISOString(),
    })

    const commandProcessor = getCommandProcessor()
    const httpClient = getHttpClient()
    const getStub = sandbox.stub(httpClient, 'get')
    getStub.onFirstCall().rejects(new Error('poll failed'))
    getStub.onSecondCall().rejects(new Error('poll failed again'))
    getStub.onThirdCall().resolves({ commands: [] })

    commandProcessor.start()
    await clock.tickAsync(0)
    expect(getStub.callCount).to.equal(1)

    await clock.tickAsync(4999)
    expect(getStub.callCount).to.equal(1)

    await clock.tickAsync(1)
    expect(getStub.callCount).to.equal(2)

    await clock.tickAsync(9999)
    expect(getStub.callCount).to.equal(2)

    await clock.tickAsync(1)
    expect(getStub.callCount).to.equal(3)

    commandProcessor.stop()
  })
})

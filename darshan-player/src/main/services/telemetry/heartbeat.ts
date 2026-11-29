/**
 * Heartbeat - Periodic heartbeat sender with backpressure handling
 */

import { getLogger } from '../../../common/logger'
import { getConfigManager } from '../../../common/config'
import { ActiveSlotPlayback, Command, DeviceApiError, HeartbeatPayload, SystemStats } from '../../../common/types'
import { getHttpClient } from '../network/http-client'
import { getRequestQueue } from '../network/request-queue'
import { getPairingService } from '../pairing-service'
import { getDisplayManager } from '../display-manager'
import { getSystemStatsCollector } from './system-stats'
import { getDeviceStateStore } from '../device-state-store'
import { getLifecycleEvents } from '../lifecycle-events'
import { getCommandProcessor } from '../command-processor'
import { getPlayerMetrics } from './player-metrics'
import { getSecurePlaybackGuard } from '../secure-playback-guard'
import { getRealtimeService } from '../realtime-service'
import { getSnapshotManager } from '../snapshot-manager'
import { buildPlayerCapabilities } from '../player-capabilities'
import { getSiteTimeHealth } from '../site-time-health'

const logger = getLogger('heartbeat')

export class HeartbeatService {
  private timer?: NodeJS.Timeout
  private isRunning = false
  private currentScheduleId?: string
  private currentMediaId?: string
  private currentSceneId?: string
  private activeSlots: ActiveSlotPlayback[] = []
  private appliedPublishId?: string
  private appliedSnapshotId?: string
  private inFlightHeartbeat?: Promise<void>
  private followUpRequested = false

  /** Shared by live delivery and offline replay, before any response persistence. */
  async consumeAuthorityAndCommands(response: { playback_control?: unknown; commands?: Command[]; playback_receipt_ack?: { accepted?: boolean } },
    payload: Pick<HeartbeatPayload, 'applied_publish_id' | 'applied_snapshot_id' | 'playback_receipt'>, elapsedMs: number): Promise<void> {
    if (response.playback_control !== undefined) {
      const reported = payload.applied_publish_id && payload.applied_snapshot_id
        ? { publish_id: payload.applied_publish_id, snapshot_id: payload.applied_snapshot_id } : undefined
      try {
        const admissionStarted = performance.now()
        await getSiteTimeHealth().assertHealthy()
        const changed = getSnapshotManager().acceptPlaybackControl(response.playback_control, { elapsedMs: elapsedMs + performance.now() - admissionStarted, reported })
        if (changed) void getRealtimeService().reconcileDesiredState('heartbeat-authority-changed')
      }
      catch (error) {
        if (error instanceof DeviceApiError && error.code === 'TIME_SYNC_REQUIRED') await getSnapshotManager().refreshRevocations()
        logger.warn({ error }, 'Heartbeat connectivity succeeded without usable playback authority')
        void getRealtimeService().reconcileDesiredState('heartbeat-invalid-authority')
      }
    } else if (getSnapshotManager().hasAcceptedPlaybackControl()) {
      void getRealtimeService().reconcileDesiredState('heartbeat-missing-authority')
    }
    if (Array.isArray(response.commands) && response.commands.length > 0) {
      await getCommandProcessor().acceptCommands(response.commands, 'heartbeat')
    }
    getCommandProcessor().markHeartbeatCommandCheck()
    if (response.playback_receipt_ack?.accepted === true && payload.playback_receipt &&
      getSnapshotManager().acknowledgeRendererReceipt(payload.playback_receipt)) {
      void this.sendImmediate()
    }
  }

  /**
   * Start heartbeat service
   */
  start(): void {
    if (this.isRunning) {
      logger.warn('Heartbeat service already running')
      return
    }

    const config = getConfigManager().getConfig()
    const intervalMs = config.intervals.heartbeatMs

    logger.info({ intervalMs }, 'Starting heartbeat service')

    this.isRunning = true
    this.scheduleNextHeartbeat(0)
  }

  /**
   * Stop heartbeat service
   */
  stop(): void {
    if (!this.isRunning) {
      return
    }

    logger.info('Stopping heartbeat service')

    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }

    this.isRunning = false
  }

  async sendImmediate(): Promise<void> {
    await this.sendHeartbeatSingleFlight('immediate')
  }

  private scheduleNextHeartbeat(delayMs: number): void {
    if (!this.isRunning) {
      return
    }

    if (this.timer) {
      clearTimeout(this.timer)
    }

    this.timer = setTimeout(
      () => {
        void this.runScheduledHeartbeat()
      },
      Math.max(0, Math.round(delayMs))
    )
  }

  private async runScheduledHeartbeat(): Promise<void> {
    if (!this.isRunning) {
      return
    }

    const intervalMs = getConfigManager().getConfig().intervals.heartbeatMs
    this.scheduleNextHeartbeat(intervalMs)

    try {
      await this.sendHeartbeatSingleFlight('scheduled')
    } catch (error) {
      logger.error({ error }, 'Failed to send heartbeat')
    }
  }

  private sendHeartbeatSingleFlight(source: 'scheduled' | 'immediate'): Promise<void> {
    if (this.inFlightHeartbeat) {
      // The next payload is assembled immediately before sending. This avoids
      // replaying stale geometry while retaining bounded one-follow-up work.
      // Count the coalesced follow-up once, rather than over-counting every
      // timer/immediate trigger that arrives during the same request.
      if (!this.followUpRequested) {
        this.followUpRequested = true
        getPlayerMetrics().safeRecordHeartbeat('skipped_in_flight', 0)
        logger.debug({ source }, 'Heartbeat changed while one was in flight; queued one current-state follow-up')
      }
      return this.inFlightHeartbeat
    }

    const heartbeatPromise = this.sendHeartbeat().finally(() => {
      if (this.inFlightHeartbeat === heartbeatPromise) {
        this.inFlightHeartbeat = undefined
        if (this.followUpRequested) {
          this.followUpRequested = false
          void this.sendHeartbeatSingleFlight('immediate')
        }
      }
    })
    this.inFlightHeartbeat = heartbeatPromise
    return heartbeatPromise
  }

  private toMegabytes(value: number): number {
    return Math.round((value / (1024 * 1024)) * 10) / 10
  }

  private toGigabytes(value: number): number {
    return Math.round((value / (1024 * 1024 * 1024)) * 100) / 100
  }

  private buildHeartbeatPayload(
    deviceId: string,
    status: 'ONLINE' | 'OFFLINE' | 'ERROR',
    stats: {
      uptime: number
      memoryUsage: number
      memoryTotal: number
      memoryFree: number
      cpuUsage: number
      cpuCores: number
      cpuLoad1m: number
      cpuLoad5m: number
      cpuLoad15m: number
      diskUsage: number
      diskTotal: number
      diskFree: number
      temperature?: number
      primaryNetworkAddress?: string
      primaryNetworkInterface?: string
      displayCount: number
      displays: Array<{
        id?: string
        width: number
        height: number
        refresh_rate_hz?: number
        orientation?: 'portrait' | 'landscape'
        connected?: boolean
        model?: string
      }>
      hostname: string
      osVersion: string
      batteryPercent?: number
      isCharging?: boolean
      powerSource?: 'AC' | 'BATTERY' | 'USB' | 'UNKNOWN'
    },
    identitySession?: {
      installInstanceId?: string
    }
  ): HeartbeatPayload {
    const memoryUsagePercent =
      stats.memoryTotal > 0 ? Math.round((stats.memoryUsage / stats.memoryTotal) * 1000) / 10 : 0
    const diskUsagePercent =
      stats.diskTotal > 0 ? Math.round((stats.diskUsage / stats.diskTotal) * 1000) / 10 : undefined

    return {
      device_id: deviceId,
      playback_receipt: getSnapshotManager().getPlaybackReceipt(),
      status,
      uptime: stats.uptime,
      memory_usage: memoryUsagePercent,
      cpu_usage: Math.round(stats.cpuUsage * 100) / 100,
      request_queue_items: getRequestQueue().getStats().pendingItems,
      request_queue_oldest_age_seconds: getRequestQueue().getOldestAgeSeconds().all,
      temperature: stats.temperature,
      current_schedule_id: this.currentScheduleId,
      current_media_id: this.currentMediaId,
      current_scene_id: this.currentSceneId,
      active_slots: this.activeSlots,
      applied_publish_id: this.appliedPublishId,
      applied_snapshot_id: this.appliedSnapshotId,
      memory_total_mb: this.toMegabytes(stats.memoryTotal),
      memory_used_mb: this.toMegabytes(stats.memoryUsage),
      memory_free_mb: this.toMegabytes(stats.memoryFree),
      cpu_cores: stats.cpuCores,
      cpu_load_1m: Math.round(stats.cpuLoad1m * 100) / 100,
      cpu_load_5m: Math.round(stats.cpuLoad5m * 100) / 100,
      cpu_load_15m: Math.round(stats.cpuLoad15m * 100) / 100,
      cpu_temp_c: stats.temperature,
      disk_total_gb: this.toGigabytes(stats.diskTotal),
      disk_used_gb: this.toGigabytes(stats.diskUsage),
      disk_free_gb: this.toGigabytes(stats.diskFree),
      disk_usage_percent: diskUsagePercent,
      network_ip: stats.primaryNetworkAddress,
      network_interface: stats.primaryNetworkInterface,
      display_count: stats.displayCount,
      displays: stats.displays,
      os_version: stats.osVersion,
      hostname: stats.hostname,
      player_uptime_seconds: Math.round(process.uptime()),
      battery_percent: stats.batteryPercent,
      is_charging: stats.isCharging,
      power_source: stats.powerSource,
      install_instance_id: identitySession?.installInstanceId ?? getDeviceStateStore().getState().installInstanceId,
      runtime_session_id: getPairingService().getRuntimeSessionId(),
      player_capabilities: buildPlayerCapabilities(getConfigManager().getConfig()),
      player_version: getPairingService().getDeviceInfo().appVersion,
      display_profile_v1: getDisplayManager().getProfile(),
      realtime_diagnostics: getRealtimeService().getDiagnostics(),
    }
  }

  /**
   * Send heartbeat to backend
   */
  private async sendHeartbeat(): Promise<void> {
    const startedAt = Date.now()
    let stats: SystemStats | undefined
    const metrics = getPlayerMetrics()

    try {
      const pairingService = getPairingService()
      if (!pairingService.isPairedDevice()) {
        logger.debug('Device not paired, skipping heartbeat')
        metrics.safeRecordHeartbeat('skipped_unpaired', (Date.now() - startedAt) / 1000)
        return
      }

      const deviceId = pairingService.getDeviceId()
      if (!deviceId) {
        logger.warn('No device ID available')
        metrics.safeRecordHeartbeat('missing_device_id', (Date.now() - startedAt) / 1000)
        return
      }

      // Collect system stats
      const statsCollector = getSystemStatsCollector()
      stats = await statsCollector.collect()
      const installInstanceId = await pairingService.getInstallInstanceId()

      // Prepare heartbeat payload
      const payload = this.buildHeartbeatPayload(deviceId, 'ONLINE', stats, { installInstanceId })

      // Send heartbeat
      const httpClient = getHttpClient()
      const authorityRequestStarted = performance.now()
      const requestFingerprint = getDeviceStateStore().getState().fingerprint
      const response = await httpClient.post<{
        playback_control?: unknown
        playback_receipt_ack?: { accepted?: boolean }
        success: boolean
        timestamp?: string
        commands?: Command[]
        duplicate_identity?: {
          active?: boolean
          conflict_id?: string | null
          severity?: 'WARN' | 'BLOCK' | null
          enforcement?: 'warn' | 'block'
          active_session_count?: number
        }
      }>('/api/v1/device/heartbeat', payload, {
        retryPolicy: {
          maxAttempts: 3,
          baseDelayMs: 2000,
          maxDelayMs: 30000,
        },
      })

      if (getPairingService().getDeviceId() !== deviceId || getDeviceStateStore().getState().fingerprint !== requestFingerprint) return
      await this.consumeAuthorityAndCommands(response, payload, performance.now() - authorityRequestStarted)
      await getDeviceStateStore().update({
        lastHeartbeatAt: response.timestamp || new Date().toISOString(),
      })
      const securePlaybackGuard = getSecurePlaybackGuard()
      const timeHealth = await getSiteTimeHealth().refresh()
      if ((!timeHealth.required || timeHealth.status === 'healthy') && securePlaybackGuard.isPlaybackLocked()) {
        // Reachability is not sufficient to resume after a security lock.
        // PlayerFlow must revalidate identity and fetch fresh authority first.
        securePlaybackGuard.markBackendReachable('heartbeat')
      } else if ((!timeHealth.required || timeHealth.status === 'healthy') && response.playback_control === undefined && !getSnapshotManager().hasAcceptedPlaybackControl()) {
        securePlaybackGuard.markBackendSuccess('heartbeat')
      }
      if (response.duplicate_identity?.active) {
        await getDeviceStateStore().update({
          duplicateIdentity: {
            active: true,
            conflictId: response.duplicate_identity.conflict_id ?? null,
            status: 'OPEN',
            severity: response.duplicate_identity.severity ?? 'WARN',
            enforcement: response.duplicate_identity.enforcement ?? 'warn',
            activeSessionCount: response.duplicate_identity.active_session_count ?? 0,
            leaseMs: 0,
            restartGraceMs: 0,
            firstSeenAt: null,
            lastSeenAt: response.timestamp || new Date().toISOString(),
            sessions: [],
            recommendedAction: 'VERIFY_PHYSICAL_PLAYERS_AND_REVOKE_STALE_PAIRING',
          },
        })
      }
      metrics.setLastSuccessfulHeartbeat(response.timestamp || Date.now())

      logger.debug({ deviceId }, 'Heartbeat sent successfully')
      metrics.safeRecordHeartbeat('success', (Date.now() - startedAt) / 1000)
    } catch (error) {
      if (error instanceof DeviceApiError && error.code === 'TIME_SYNC_REQUIRED') await getSnapshotManager().refreshRevocations()
      if (
        error instanceof DeviceApiError &&
        (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND')
      ) {
        getSecurePlaybackGuard().markBackendFailure('heartbeat-auth-failure', error)
        getLifecycleEvents().emitRuntimeAuthFailure({
          source: 'heartbeat',
          error,
        })
        metrics.safeRecordHeartbeat('auth_failure', (Date.now() - startedAt) / 1000)
        return
      }

      logger.error({ error }, 'Failed to send heartbeat')
      getSecurePlaybackGuard().markBackendFailure('heartbeat', error)

      // Queue for later if offline
      const requestQueue = getRequestQueue()
      try {
        const queued = await requestQueue.enqueue({
          method: 'POST',
          url: '/api/v1/device/heartbeat',
          data:
            stats && getPairingService().getDeviceId()
              ? this.buildHeartbeatPayload(getPairingService().getDeviceId() as string, 'OFFLINE', stats)
              : {
                  device_id: getPairingService().getDeviceId(),
                  status: 'OFFLINE',
                  uptime: 0,
                  memory_usage: 0,
                  cpu_usage: 0,
                },
          maxRetries: 3,
        })
        if (!queued) {
          metrics.safeRecordHeartbeat('failed', (Date.now() - startedAt) / 1000)
          throw new Error('Heartbeat retry queue rejected the payload')
        }
        metrics.safeRecordHeartbeat('queued', (Date.now() - startedAt) / 1000)
      } catch (queueError) {
        metrics.safeRecordHeartbeat('failed', (Date.now() - startedAt) / 1000)
        throw queueError
      }
    }
  }

  /**
   * Update current schedule ID
   */
  setCurrentSchedule(scheduleId: string): void {
    this.currentScheduleId = scheduleId
    logger.debug({ scheduleId }, 'Current schedule updated')
  }

  setAppliedSnapshot(publishId: string, snapshotId: string): void {
    this.appliedPublishId = publishId
    this.appliedSnapshotId = snapshotId
    logger.info({ publishId, snapshotId }, 'Applied snapshot delivery state updated')
  }

  clearAppliedSnapshot(): void {
    this.appliedPublishId = undefined
    this.appliedSnapshotId = undefined
    logger.debug('Applied snapshot delivery state cleared')
  }

  /**
   * Update current media ID
   */
  setCurrentMedia(mediaId: string): void {
    this.currentMediaId = mediaId
    logger.debug({ mediaId }, 'Current media updated')
  }

  setActivePlayback(sceneId: string | undefined, activeSlots: ActiveSlotPlayback[]): void {
    this.currentSceneId = sceneId
    this.activeSlots = activeSlots
    if (activeSlots.length > 0) {
      this.currentMediaId = activeSlots[0]?.media_id ?? undefined
    } else if (sceneId) {
      this.currentMediaId = undefined
    }
    logger.debug({ sceneId, activeSlotCount: activeSlots.length }, 'Active scene playback updated')
  }

  /**
   * Clear current schedule and media
   */
  clearCurrent(): void {
    this.currentScheduleId = undefined
    this.currentMediaId = undefined
    this.currentSceneId = undefined
    this.activeSlots = []
    logger.debug('Current schedule and media cleared')
  }

  /**
   * Check if running
   */
  isServiceRunning(): boolean {
    return this.isRunning
  }
}

// Singleton instance
let heartbeatService: HeartbeatService | null = null

export function getHeartbeatService(): HeartbeatService {
  if (!heartbeatService) {
    heartbeatService = new HeartbeatService()
  }
  return heartbeatService
}

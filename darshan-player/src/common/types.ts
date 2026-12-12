/**
 * Common types and interfaces for DARSHAN Player
 */

// ============================================================================
// Configuration Types
// ============================================================================

export type RuntimeMode = 'dev' | 'qa' | 'production'

export interface AppConfig {
  apiBase: string
  wsUrl: string
  deviceId: string
  environment?: PlayerEnvironmentConfig
  runtime: RuntimeConfig
  /** Controlled rollout; capability stays withheld until normal runtime QA. */
  livePlayback?: { enabled: boolean }
  realtime?: RealtimeConfig
  transportTls: TransportTLSConfig
  mtls: MTLSConfig
  cache: CacheConfig
  intervals: IntervalsConfig
  log: LogConfig
  power: PowerConfig
  security: SecurityConfig
  observability: ObservabilityConfig
  pairing?: PairingConfig
  duplicateIdentity?: DuplicateIdentityConfig
  diagnostics?: DiagnosticsConfig
}

export interface PlayerEnvironmentConfig {
  name?: string
  deploymentId?: string
  expectedServerId?: string
  /** Immutable source-free release identity, emitted by the bundle assembler. */
  releaseId?: string
  /** Full Git commit used to build the packaged player artifact. */
  sourceCommit?: string
  /** Cross-component contract generation; mismatches fail closed in production. */
  compatibilityGeneration?: number
}

export interface RuntimeConfig {
  mode: RuntimeMode
}

export interface RealtimeConfig {
  enabled: boolean
  signedAuthEnabled: boolean
  deviceNamespace: string
  commandSafetyPollMs: number
  desiredStatePollMs: number
  degradedStatePollMs: number
  reconnectMinMs: number
  reconnectMaxMs: number
  pingIntervalMs: number
  notificationMaxBytes: number
  wsUrl?: string
}

export interface MTLSConfig {
  enabled: boolean
  certPath: string
  keyPath: string
  caPath: string
  strictCertificateValidation: boolean
  autoRenew: boolean
  renewBeforeDays: number
}

export interface TransportTLSConfig {
  enabled: boolean
  caPath: string
  strictCertificateValidation: boolean
}

export interface CacheConfig {
  path: string
  maxBytes: number
  prefetchConcurrency: number
  bandwidthBudgetMbps: number
}

export interface IntervalsConfig {
  heartbeatMs: number
  commandPollMs: number
  schedulePollMs: number
  defaultMediaPollMs: number
  healthCheckMs: number
  screenshotMs: number
}

export interface LogConfig {
  level: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'
  shipPolicy: 'realtime' | 'batch' | 'manual'
  rotationSizeMb: number
  rotationIntervalHours: number
  compressionEnabled: boolean
}

export interface PowerConfig {
  dpmsEnabled: boolean
  preventBlanking: boolean
  scheduleEnabled: boolean
  onTime?: string // HH:MM format
  offTime?: string // HH:MM format
}

export interface SecurityConfig {
  csp: string
  allowedDomains: string[]
  disableEval: boolean
  contextIsolation: boolean
  nodeIntegration: boolean
  sandbox: boolean
  offlinePlaybackPolicy?: SecureOfflinePlaybackPolicy
  backendRequiredForPlayback?: boolean
  networkSwitchGraceMs?: number
  playbackLeaseMs?: number
  lockAfterOfflineMs?: number
  purgeCacheAfterOfflineMs?: number
  showSecurityLockScreen?: boolean
}

export type SecureOfflinePlaybackPolicy = 'standard' | 'secure' | 'high_security'

export interface ObservabilityConfig {
  enabled: boolean
  metricsEnabled: boolean
  mediaCacheReportingEnabled: boolean
  bindAddress: string
  port: number
  allowRemoteAccess: boolean
  tlsEnabled: boolean
  tlsCertPath: string
  tlsKeyPath: string
  tlsCaPath: string
  requireClientCertificate: boolean
}

export interface PairingConfig {
  offlineValidationGraceMs?: number
  backendFirstRolloutMode?: boolean
}

export interface DuplicateIdentityConfig {
  enabled?: boolean
  enforcement?: 'warn' | 'block'
}

export interface DiagnosticsConfig {
  showEnvironmentIdentity?: boolean
}

// ============================================================================
// Media & Content Types
// ============================================================================

export type MediaType = 'image' | 'video' | 'pdf' | 'url' | 'office' | 'scene' | 'message'
export type FitMode = 'contain' | 'cover' | 'stretch'

export interface LayoutSceneSlotBounds {
  x: number | string
  y: number | string
  w: number | string
  h: number | string
  zIndex?: number
}

export interface LayoutSceneSlot {
  id: string
  bounds: LayoutSceneSlotBounds
  items: TimelineItem[]
}

export interface LayoutScene {
  layoutId?: string
  layoutName?: string
  aspectRatio?: string
  startsAt?: string
  endsAt?: string
  serverTimeOffsetMs?: number
  slots: LayoutSceneSlot[]
}

export interface ActiveSlotPlayback {
  scene_id: string
  slot_id: string
  item_id: string
  media_id: string | null
  cache_key?: string | null
  schedule_id?: string | null
  playback_instance_id: string
  started_at: string
  page_number?: number
}

// CMS default media types
export type DefaultMediaType = 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'WEBPAGE'

export interface DefaultMediaItem {
  sha256?: string
  size?: number
  ready_object_id?: string
  id: string
  name: string
  type: DefaultMediaType
  content_type?: string
  source_content_type?: string
  media_url?: string
  source_url?: string
  fallback_media_url?: string
  fallback_media_revision?: string
  fallback_media_sha256?: string
  fallback_media_captured_at?: string
  webpage_preview_refresh_status?: 'MISSING' | 'REFRESHING' | 'READY' | 'FAILED'
  webpage_preview_last_error?: string
  local_path?: string
  local_url?: string
}

export interface DefaultMediaResponse {
  version?: string
  source?: 'SCREEN' | 'GROUP' | 'ASPECT_RATIO' | 'GLOBAL' | 'NONE'
  aspect_ratio?: string | null
  media_id: string | null
  media: DefaultMediaItem | null
}

export interface ScreenshotPolicyResponse {
  enabled: boolean
  interval_seconds: number | null
}

// Player lifecycle state machine
export type PlayerState =
  | 'BOOT'
  | 'TIME_SYNC_WAITING'
  | 'LOCAL_IDENTITY_PRESENT'
  | 'BOOTSTRAP_AUTH'
  | 'OFFLINE_USING_LAST_VALID_PAIRING'
  | 'SOFT_RECOVERY'
  | 'RECOVERY_REQUIRED'
  | 'HARD_RECOVERY'
  | 'PAIRING_PENDING'
  | 'PAIRING_CONFIRMED'
  | 'PAIRING_COMPLETING'
  | 'PAIRED_RUNTIME'

export type PlaybackMode = 'normal' | 'emergency' | 'default' | 'offline' | 'empty' | 'live'

export interface PlayerStatus {
  state: PlayerState
  mode: PlaybackMode
  online: boolean
  deviceId?: string
  pairingCode?: string
  pairingExpiresAt?: string
  pairingRemainingMs?: number
  hostname?: string
  recoveryReason?: string
  hardRecoveryDeadlineAt?: string
  backendAvailable?: boolean
  awaitingManualRecovery?: boolean
  scheduleId?: string
  currentMediaId?: string
  lastSnapshotAt?: string
  lastHeartbeatAt?: string
  /** Verified, identity-bound default standby only; never a Live/schedule grant. */
  offlineDefaultAllowed?: boolean
  error?: string
  securityLock?: PlayerSecurityLockStatus
  contentEpoch?: string
  contentUnavailableReason?: string
  timeHealth?: import('./site-time-health').SiteTimeHealth
  live?: import('./live-playback').LivePlaybackStatus
}

/**
 * A monotonic state snapshot used to initialise or restore the renderer.
 *
 * The renderer subscribes before reading this value. Its revision prevents an
 * older IPC response from overwriting a newer lifecycle transition that arrived
 * while the renderer was starting.
 */
export interface PlayerPresentationSnapshot {
  revision: number
  status: PlayerStatus
  display?: import('./display-profile').DisplayProfileV1
}

export interface PlayerSecurityLockStatus {
  enabled: boolean
  locked: boolean
  inGrace: boolean
  reason?: string
  lastBackendSuccessAt?: string
  firstBackendFailureAt?: string
  lockedAt?: string
  lockAt?: string
  purgeCacheAfterOfflineMs?: number
  purgeDue?: boolean
  recoveryPhase?: SecurePlaybackRecoveryPhase
}

export type SecurePlaybackRecoveryPhase =
  | 'LOCKED'
  | 'REVALIDATING_IDENTITY'
  | 'FETCHING_CURRENT_SNAPSHOT'
  | 'SYNCING_CONTENT'
  | 'APPLYING_AUTHORITY'
  | 'READY'

export interface TimelineItem {
  id: string
  type: MediaType
  // Preferred identifiers
  mediaId?: string
  remoteUrl?: string
  localPath?: string
  localUrl?: string
  // Legacy fields
  objectKey?: string
  url?: string
  displayMs: number
  fit: FitMode
  muted: boolean
  loop: boolean
  pageNumber?: number
  sha256?: string
  size?: number
  meta?: Record<string, unknown>
  transitionDurationMs: number
}

export interface ScheduleSnapshot {
  id: string
  version: number
  publishedAt: string
  items: TimelineItem[]
  validFrom?: string
  validUntil?: string
}

export interface EmergencyOverride {
  id: string
  active: boolean
  priority: number
  content: TimelineItem
  createdAt: string
  clearedAt?: string
}

// Snapshot payload (device API)
export interface SnapshotScheduleItem {
  id?: string
  presentation_id?: string
  start_at?: string
  end_at?: string
  priority?: number
  screen_ids?: string[]
  screen_group_ids?: string[]
  media_id?: string
  mediaId?: string
  type?: MediaType
  media_type?: MediaType
  display_ms?: number
  displayMs?: number
  duration_ms?: number
  durationMs?: number
  fit?: FitMode
  fit_mode?: FitMode
  muted?: boolean
  transition_ms?: number
  transitionDurationMs?: number
  meta?: Record<string, unknown>
  media_url?: string
  url?: string
  sha256?: string
  presentation?: SnapshotPresentation | null
  source_kind?: 'PRESENTATION' | 'LIVE'
  live_session_id?: string | null
  resolved_screen_ids?: string[]
  live_policy?: unknown
  live_fallback_downloads?: unknown[]
  live_fallback_download_status?: 'AVAILABLE' | 'UNAVAILABLE'
  live_fallback_policy_status?: 'INVALID'
}

export interface SnapshotSchedule {
  id?: string
  version?: number
  timezone?: string | null
  start_at?: string
  end_at?: string
  items?: SnapshotScheduleItem[]
}

export interface SnapshotLayout {
  id?: string
  name?: string
  description?: string | null
  aspect_ratio?: string
  spec?: Record<string, unknown> | { slots?: unknown[] }
}

export interface SnapshotPresentationMedia {
  sha256?: string
  size?: number
  ready_object_sha256?: string | null
  ready_object_created_at?: string | null
  id?: string
  name?: string
  type?: string
  status?: string
  content_type?: string
  source_content_type?: string
  source_url?: string | null
  fallback_url?: string | null
  fallback_revision?: string | null
  fallback_sha256?: string | null
  fallback_captured_at?: string | null
  url?: string | null
  source_bucket?: string
  source_object_key?: string
  ready_object_id?: string | null
  thumbnail_object_id?: string | null
}

export interface SnapshotPresentationItem {
  id?: string
  media_id?: string
  order?: number
  duration_seconds?: number
  page_number?: number
  media?: SnapshotPresentationMedia | null
}

export interface SnapshotPresentationSlotItem {
  id?: string
  slot_id?: string
  media_id?: string
  order?: number
  duration_seconds?: number
  fit_mode?: FitMode | (string & {})
  audio_enabled?: boolean
  loop_enabled?: boolean
  page_number?: number
  media?: SnapshotPresentationMedia | null
}

export interface SnapshotPresentation {
  id?: string
  name?: string
  description?: string | null
  layout?: SnapshotLayout | null
  items?: SnapshotPresentationItem[]
  slots?: SnapshotPresentationSlotItem[]
}

export interface SnapshotMediaUrlMap {
  [mediaId: string]: string
}

export interface SnapshotMediaEntry {
  media_id?: string
  mediaId?: string
  url?: string
  media_url?: string
  source_url?: string | null
  fallback_url?: string | null
  fallback_revision?: string | null
  fallback_sha256?: string | null
  fallback_captured_at?: string | null
  type?: MediaType
  media_type?: MediaType
  content_type?: string
  source_content_type?: string
  sha256?: string
  size?: number
}

export interface DeviceSnapshot {
  id?: string
  snapshot_id?: string
  publish_id?: string
  representation_revision?: string
  content_state?: 'scheduled' | 'default' | 'empty'
  server_time?: string
  schedule?: SnapshotSchedule
  items?: SnapshotScheduleItem[]
  media_urls?: SnapshotMediaUrlMap
  mediaUrls?: SnapshotMediaUrlMap
  media?: SnapshotMediaEntry[]
  emergency?: {
    kind?: 'MESSAGE' | 'MEDIA'
    active?: boolean
    is_active?: boolean
    message?: string
    severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
    version?: string
    expires_at?: string | null
    media_id?: string
    mediaId?: string
    media_url?: string
    url?: string
    source_url?: string | null
    fallback_url?: string | null
    type?: MediaType
    media_type?: MediaType
    content_type?: string
    source_content_type?: string
    display_ms?: number
    displayMs?: number
    fit?: FitMode
    muted?: boolean
    transition_ms?: number
  }
  default_media?: {
    media_id?: string
    mediaId?: string
    media_url?: string
    url?: string
    source_url?: string | null
    fallback_url?: string | null
    type?: MediaType
    media_type?: MediaType
    content_type?: string
    source_content_type?: string
    display_ms?: number
    displayMs?: number
    fit?: FitMode
    muted?: boolean
    transition_ms?: number
  }
  generated_at?: string
  fetched_at?: string
}

// ============================================================================
// Cache Types
// ============================================================================

export interface CacheEntry {
  mediaId: string
  sha256: string
  size: number
  etag?: string
  lastUsedAt: number
  localPath: string
  status: 'pending' | 'downloading' | 'ready' | 'quarantined' | 'error'
  downloadProgress?: number
  errorMessage?: string
}

export interface CacheStats {
  totalBytes: number
  usedBytes: number
  freeBytes: number
  entryCount: number
  quarantinedCount: number
}

// ============================================================================
// Device & Telemetry Types
// ============================================================================

export interface DeviceInfo {
  deviceId: string
  hostname: string
  platform: string
  arch: string
  appVersion: string
  electronVersion: string
  nodeVersion: string
}

export interface SystemStats {
  cpuUsage: number
  cpuCores: number
  cpuLoad1m: number
  cpuLoad5m: number
  cpuLoad15m: number
  memoryUsage: number
  memoryTotal: number
  memoryFree: number
  diskUsage: number
  diskTotal: number
  diskFree: number
  temperature?: number
  uptime: number
  networkInterfaces: NetworkInterface[]
  primaryNetworkInterface?: string
  primaryNetworkAddress?: string
  displayCount: number
  displays: DisplayTelemetry[]
  hostname: string
  osVersion: string
  batteryPercent?: number
  isCharging?: boolean
  powerSource?: PowerSource
}

export interface NetworkInterface {
  name: string
  address: string
  netmask: string
  family: 'IPv4' | 'IPv6'
  internal: boolean
}

export interface DisplayTelemetry {
  id?: string
  width: number
  height: number
  refresh_rate_hz?: number
  orientation?: 'portrait' | 'landscape'
  connected?: boolean
  model?: string
}

export type PowerSource = 'AC' | 'BATTERY' | 'USB' | 'UNKNOWN'

export interface PlayerCapabilities {
  commands: string[]
  features: string[]
  screenshot: boolean
  log_upload: boolean
  offline_startup: boolean
  background_push: boolean
}

export interface HeartbeatPayload {
  playback_receipt?: import('./playback-control').PlaybackReceipt
  device_id: string
  status: 'ONLINE' | 'OFFLINE' | 'ERROR'
  uptime: number
  memory_usage: number
  cpu_usage: number
  request_queue_items?: number
  request_queue_oldest_age_seconds?: number
  temperature?: number
  current_schedule_id?: string
  current_media_id?: string
  current_scene_id?: string
  active_slots?: ActiveSlotPlayback[]
  applied_publish_id?: string
  applied_snapshot_id?: string
  memory_total_mb?: number
  memory_used_mb?: number
  memory_free_mb?: number
  cpu_cores?: number
  cpu_load_1m?: number
  cpu_load_5m?: number
  cpu_load_15m?: number
  cpu_temp_c?: number
  disk_total_gb?: number
  disk_used_gb?: number
  disk_free_gb?: number
  disk_usage_percent?: number
  network_ip?: string
  network_interface?: string
  display_count?: number
  displays?: DisplayTelemetry[]
  os_version?: string
  hostname?: string
  player_uptime_seconds?: number
  install_instance_id?: string
  runtime_session_id?: string
  player_capabilities?: PlayerCapabilities
  display_profile_v1?: import('./display-profile').DisplayProfileV1
  player_version?: string
  battery_percent?: number
  is_charging?: boolean
  power_source?: PowerSource
  realtime_diagnostics?: PlayerRealtimeDiagnostics
}

/**
 * Small, non-secret delivery health report sent with the normal signed
 * heartbeat. It is intentionally diagnostic only: playback state continues
 * to be resolved from the authoritative desired-state REST endpoint.
 */
export interface PlayerRealtimeDiagnostics {
  release_id?: string
  source_commit?: string
  server_release_id?: string
  compatibility_generation?: number | null
  connection_state: 'WSS_HEALTHY' | 'REST_FALLBACK' | 'OFFLINE' | 'VERSION_MISMATCH'
  last_hello_ack_at?: string
  last_event_at?: string
  last_reconciliation_at?: string
  last_fallback_fetch_at?: string
  observed_state_version?: number
  applied_state_version?: number
  reconnect_count: number
  reconciliation_failure_count: number
}

export type RequestQueueCategory = 'heartbeat' | 'screenshot' | 'command-ack' | 'default'

export interface RequestQueueBudget {
  maxItems: number
  maxBytes: number
  replayBatchSize: number
  replayDelayMs: [number, number]
}

export interface RequestQueueCategoryStats {
  pendingItems: number
  pendingBytes: number
  dropped: number
  compacted: number
}

export interface RequestQueueStats {
  pendingItems: number
  pendingBytes: number
  dropped: number
  droppedBytes: number
  compacted: number
  compactedBytes: number
  lastDropReason?: string
  lastDropAt?: string
  lastCompactionReason?: string
  lastCompactionAt?: string
  categories: Record<RequestQueueCategory, RequestQueueCategoryStats>
}

export interface RequestQueueBudgetSnapshot {
  totalMaxItems: number
  totalMaxBytes: number
  categories: Record<RequestQueueCategory, RequestQueueBudget>
}

export interface RequestQueueOldestAgeSeconds {
  all: number
  heartbeat: number
  screenshot: number
  'command-ack': number
  default: number
}

export interface ProofOfPlayReplayStats {
  bufferItems: number
  bufferBytes: number
  spoolFiles: number
  spoolBytes: number
  droppedEvents: number
  droppedBytes: number
  compactedEvents: number
  compactedBytes: number
  lastDropReason?: string
  lastDropAt?: string
  lastCompactionReason?: string
  lastCompactionAt?: string
}

export interface ProofOfPlayReplayBudgetSnapshot {
  maxBufferEvents: number
  maxBufferBytes: number
  maxSpoolFiles: number
  maxSpoolBytes: number
  maxSpoolEventsPerFile: number
  maxReplayBatchSize: number
}

export interface OfflineReplayStatus {
  requestQueue: {
    stats: RequestQueueStats
    budgets: RequestQueueBudgetSnapshot
    oldestAgeSeconds: RequestQueueOldestAgeSeconds
  }
  proofOfPlay: {
    stats: ProofOfPlayReplayStats
    budgets: ProofOfPlayReplayBudgetSnapshot
  }
}

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy'
  appVersion: string
  uptime: number
  lastScheduleSync?: string
  cacheUsage: CacheStats
  offlineReplay: OfflineReplayStatus
  lastErrors: string[]
  systemStats: SystemStats
  timestamp: string
}

// ============================================================================
// Proof-of-Play Types
// ============================================================================

export interface ProofOfPlayEvent {
  device_id: string
  schedule_id: string
  publish_id: string | null
  media_id: string
  playback_instance_id: string
  scene_id?: string
  slot_id?: string
  item_id?: string
  page_number?: number
  start_time: string
  end_time: string
  duration: number
  completed: boolean
}

// ============================================================================
// Device Commands Types
// ============================================================================

export type CommandType =
  | 'REBOOT'
  | 'REFRESH'
  | 'REFRESH_SCHEDULE'
  | 'SCREENSHOT'
  | 'TAKE_SCREENSHOT'
  | 'SET_SCREENSHOT_INTERVAL'
  | 'TEST_PATTERN'
  | 'CLEAR_CACHE'
  | 'PING'
  | 'RESYNC'
  | 'SET_ACTIVE_DISPLAY'

export interface DeviceCommand {
  id: string
  type: CommandType
  payload?: Record<string, unknown>
  createdAt: string
  expiresAt?: string
}

export interface CommandAcknowledgment {
  commandId: string
  deliveryToken?: string
  result: 'success' | 'error'
  message?: string
  data?: Record<string, unknown>
  timestamp: string
}

// Command types for command processor
export interface Command {
  id: string
  type: CommandType
  params?: Record<string, unknown>
  createdAt?: string
  expiresAt?: string
  deliveryToken?: string
  attemptCount?: number
  leaseExpiresAt?: string
}

export interface CommandResult {
  success: boolean
  message?: string
  error?: string
  data?: Record<string, unknown>
  timestamp: string
}

// ============================================================================
// Diagnostics Types
// ============================================================================

export interface DiagnosticsInfo {
  timeHealth?: import('./site-time-health').SiteTimeHealth
  deviceId: string
  ipAddress: string
  ipAddresses?: string[]
  hostname?: string
  wsState: 'connected' | 'disconnected' | 'connecting'
  lastSync: string
  cacheUsage: number
  commandQueueSize: number
  screenMode: string
  uptime: number
  version: string
  dnsResolution?: boolean
  apiReachable?: boolean
  sampledAt?: string
  apiError?: string
  latency?: number
  playerState?: PlayerState
  playbackMode?: PlaybackMode
}

// ============================================================================
// Pairing Types
// ============================================================================

export interface PairingRequest {
  pairing_code: string
  csr: string
  device_id?: string
  completion_request_id?: string
  pairing_credential?: string
  device_info?: DeviceInfo
}

export type ActivePairingMode = 'PAIRING' | 'RECOVERY'

export interface ActivePairingStatus {
  id?: string
  pairing_code?: string
  expires_at?: string
  expires_in?: number
  confirmed: boolean
  mode: ActivePairingMode
  generation?: number | null
}

export interface PairingStatusResponse {
  device_id: string
  paired?: boolean
  confirmed?: boolean
  screen: {
    id: string
    status: string
  } | null
  active_pairing?: ActivePairingStatus | null
  server_time?: string
}

export type BackendPairingValidationStatus =
  | 'VALID'
  | 'VALID_NO_CONTENT'
  | 'UNPAIRED'
  | 'INVALID_TOKEN'
  | 'SCREEN_NOT_FOUND'
  | 'SCREEN_DELETED'
  | 'PAIRING_REVOKED'
  | 'ORPHANED_CREDENTIAL'
  | 'ENVIRONMENT_MISMATCH'
  | 'RECLAIM_REQUIRED'
  | 'BACKEND_REPAIR_REQUIRED'

export interface DuplicateIdentitySessionSample {
  installInstanceSuffix: string | null
  runtimeSessionSuffix: string | null
  machineHash: string | null
  ipHash: string | null
  userAgentHash: string | null
  playerVersion: string | null
  source: string
  firstSeenAt: string
  lastSeenAt: string
  leaseExpiresAt: string
}

export interface DuplicateIdentitySummary {
  active: boolean
  conflictId: string | null
  status: 'OPEN' | 'RESOLVED' | null
  severity: 'WARN' | 'BLOCK' | null
  enforcement: 'warn' | 'block'
  activeSessionCount: number
  leaseMs: number
  restartGraceMs: number
  firstSeenAt: string | null
  lastSeenAt: string | null
  sessions: DuplicateIdentitySessionSample[]
  recommendedAction: string | null
}

export interface ServerIdentity {
  environment: string
  deploymentId: string
  serverId: string
}

export interface BackendPairingStatusResponse {
  status: BackendPairingValidationStatus
  code?: BackendPairingValidationStatus
  message?: string
  deviceId: string
  screenId?: string | null
  screenVisible?: boolean
  screenName?: string | null
  serverIdentity?: ServerIdentity
  pairingGeneration?: number
  certExpiresAt?: string | null
  requiresReclaim?: boolean
  duplicateIdentity?: DuplicateIdentitySummary
  serverTime?: string
}

export type PairingOrientation = 'landscape' | 'portrait'

export interface PairingCodeRequest {
  device_label?: string
  width?: number
  height?: number
  aspect_ratio?: string
  orientation?: PairingOrientation
  model?: string
  codecs?: string[]
  device_info?: {
    os?: string
    [key: string]: unknown
  }
  display_profile_v1?: import('./display-profile').DisplayProfileV1
}

export interface PairingCodeResponse {
  id: string
  device_id: string
  pairing_code: string
  expires_at: string
  expires_in: number
  server_time?: string
  generation?: number
  connected: boolean
  observed_ip?: string
  specs?: Record<string, unknown>
}

export interface PairingResponse {
  device_id: string
  success?: boolean
  certificate?: string
  ca_certificate?: string
  fingerprint?: string
  expires_at?: string
  api_base?: string
  ws_url?: string
}

export type RecoveryKind = 'AUTH_INVALID' | 'DEVICE_NOT_REGISTERED' | 'PARTIAL_IDENTITY' | 'PAIRING_FAILED' | 'UNKNOWN'

export type CommandSource = 'heartbeat' | 'poll' | 'realtime'

export interface RecentCommandRecord {
  id: string
  deliveryToken?: string
  firstSeenAt: string
  lastSeenAt: string
  source: CommandSource
  acknowledgedAt?: string
}

export interface CommandExecutionRecord {
  id: string
  type: CommandType
  phase: 'ACCEPTED' | 'RUNNING' | 'COMPLETED' | 'UNCERTAIN'
  firstSeenAt: string
  updatedAt: string
  startedAt?: string
  completedAt?: string
  uncertainAt?: string
  deliveryToken?: string
  attemptCount?: number
  leaseExpiresAt?: string
  result?: CommandResult
}

export interface DeviceStateRecord {
  offlineDefaultReceipt?: import('./offline-default-receipt').OfflineDefaultReceipt
  playbackAuthority?: import('./playback-control').AuthorityWatermark
  playbackRevocation?: import('./playback-control').PlaybackRevocation
  lifecycleState?: PlayerState
  deviceId?: string
  pairingCode?: string
  pairingExpiresAt?: string
  pairingGeneration?: number
  activePairingId?: string
  pendingRenewalRequestId?: string
  activePairingMode?: ActivePairingMode
  fingerprint?: string
  lastSuccessfulPairingAt?: string
  lastHeartbeatAt?: string
  recoveryReason?: string
  installInstanceId?: string
  duplicateIdentity?: DuplicateIdentitySummary
  hardRecoveryDeadlineAt?: string
  pairingRequestInDoubtAt?: string
  recentCommands?: RecentCommandRecord[]
  commandExecutions?: CommandExecutionRecord[]
  /** Highest desired-state version fetched from the server, even if applying it failed. */
  lastObservedStateVersion?: number
  /** Highest desired-state version fully applied to local resources. */
  lastAppliedStateVersion?: number
  lastDesiredStateVersion?: number
  lastDesiredCommandVersion?: number
  lastDesiredSnapshotId?: string | null
  lastDesiredDefaultMediaVersion?: string | null
  lastDesiredEmergencyVersion?: string | null
  lastDesiredDisplaySelectionVersion?: number
  lastDesiredStateAt?: string
  lastRealtimeConnectedAt?: string
  lastPairingValidationStatus?: BackendPairingValidationStatus
  lastPairingValidatedAt?: string
  lastValidatedDeviceId?: string
  lastValidatedServerIdentity?: ServerIdentity
}

export type BackendErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BAD_REQUEST'
  | 'CA_CERT_MISSING'
  | 'INTERNAL_ERROR'
  | 'NETWORK_ERROR'
  | 'TIME_SYNC_REQUIRED'
  | 'PAIRING_COMPLETION_CONFLICT'
  | 'PAIRING_COMPLETION_REVOKED'
  | BackendPairingValidationStatus

export interface BackendErrorPayload {
  success?: false
  error?: {
    code?: BackendErrorCode
    message?: string
    details?: unknown
    traceId?: string
  }
}

// ============================================================================
// WebSocket Types
// ============================================================================

export type WSMessageType = 'emergency' | 'command' | 'schedule_update' | 'ping' | 'pong'

export interface WSMessage {
  type: WSMessageType
  payload: unknown
  timestamp: string
}

// ============================================================================
// Display Types
// ============================================================================

export interface DisplayInfo {
  id: string
  name: string
  bounds: {
    x: number
    y: number
    width: number
    height: number
  }
  workArea: {
    x: number
    y: number
    width: number
    height: number
  }
  scaleFactor: number
  rotation: number
  internal: boolean
}

// ============================================================================
// Error Types
// ============================================================================

export class AppError extends Error {
  constructor(
    message: string,
    public code: string,
    public details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export class NetworkError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'NETWORK_ERROR', details)
    this.name = 'NetworkError'
  }
}

export class DeviceApiError extends AppError {
  public readonly status?: number
  public readonly traceId?: string
  public readonly transient: boolean
  public readonly detailsPayload?: unknown

  constructor(args: {
    message: string
    code: BackendErrorCode
    status?: number
    traceId?: string
    transient?: boolean
    detailsPayload?: unknown
  }) {
    super(args.message, args.code, { status: args.status, traceId: args.traceId })
    this.name = 'DeviceApiError'
    this.status = args.status
    this.traceId = args.traceId
    this.transient = args.transient ?? false
    this.detailsPayload = args.detailsPayload
  }
}

export function isDeviceApiError(error: unknown): error is DeviceApiError {
  return error instanceof DeviceApiError
}

export class CacheError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'CACHE_ERROR', details)
    this.name = 'CacheError'
  }
}

export class PlaybackError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'PLAYBACK_ERROR', details)
    this.name = 'PlaybackError'
  }
}

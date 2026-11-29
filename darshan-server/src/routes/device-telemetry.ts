import { readPlaybackRevocation } from '@/services/playback-revocation';
import { assertDatabaseTimeHealthy,getRuntimeTimeHealth } from '@/services/database-time-health';
import { assertSiteTimeHealthy } from '@/services/site-time-health';
import { hydrateLiveFallbackItems, liveFallbackDeliveryRevision } from '@/services/live-fallback-delivery';
import { isLiveSnapshotCandidate } from '@/screens/live-snapshot-audience';
import { createHash, randomUUID } from 'crypto';
import { eq, inArray } from 'drizzle-orm';
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { subject } from '@casl/ability';
import { z } from 'zod';
import { config as appConfig } from '@/config';
import { getDatabase, schema } from '@/db';
import { createLogger } from '@/utils/logger';
import { apiEndpoints } from '@/config/apiEndpoints';
import { HTTP_STATUS } from '@/http-status-codes';
import { respondWithError } from '@/utils/errors';
import { extractTokenFromHeader, verifyAccessToken } from '@/auth/jwt';
import { defineAbilityFor } from '@/rbac';
import { resolveDefaultMediaForScreen } from '@/utils/default-media';
import { AppError } from '@/utils/app-error';
import { authenticateDeviceOrThrow } from '@/middleware/device-auth';
import { serializeMediaRecord } from '@/utils/media';
import { resolveMediaAccess } from '@/utils/media-access';
import {
  attachResolvedMediaToScheduleSnapshot,
  buildResolvedMediaAssets,
  buildResolvedMediaMap,
  buildResolvedMediaRepresentation,
  collectFrozenReadyOverrides,
} from '@/utils/resolved-media';
import {
  getActiveEmergencyForScreen as getActiveEmergencyForRuntime,
  getLatestPublishForScreen,
  filterItemsForScreen as filterPublishedItemsForScreen,
} from '@/screens/playback';
import { queueHeartbeatTelemetry, queueProofOfPlayTelemetry, queueScreenshotTelemetry } from '@/jobs';
import {
  buildHeartbeatObjectKey,
  buildProofOfPlayIdempotencyKey,
  buildProofOfPlayObjectKey,
  buildScreenshotObjectKey,
  processHeartbeatTelemetry,
  processProofOfPlayTelemetry,
  processScreenshotTelemetry,
} from '@/jobs/device-telemetry';
import {
  recordDeviceCommandAck,
  recordDeviceCommandClaim,
  recordMediaCacheReport,
  recordPlayerRealtimeDiagnostics,
  recordTelemetryIngest,
} from '@/observability/metrics';
import { queueScreenStateRefresh } from '@/services/screen-state-refresh';
import {
  acknowledgeDeviceCommand,
  claimDeviceCommands,
  createDeviceCommand,
  resolveCommandExpiresAt,
  resolveCommandPriority,
} from '@/services/command-lifecycle-service';
import { getDeviceDesiredState } from '@/services/device-desired-state-service';
import { createMediaCacheReport } from '@/services/media-cache-report-service';
import {
  recordBackendReadinessCheckpoint,
  recordScreenAvailabilityHeartbeat,
} from '@/services/screen-availability';
import {
  extractDeviceIdentitySessionInput,
  recordDeviceIdentitySession,
} from '@/services/device-identity-session-service';
import { recordDisplayProfile } from '@/services/screen-display-state-service';
import { getScreenDisplayState, serializeDisplayState } from '@/services/screen-display-state-service';
import { acknowledgeAppliedPublish } from '@/services/publish-delivery-service';
import { displayProfileV1Schema } from '@/utils/display-profile';
import { playerCapabilitiesSchema } from '@/schemas/player-capabilities';
import { recordPlayerCapabilityReport } from '@/services/player-capabilities';
import { capturePlaybackControl, resolveDefaultMediaControl } from '@/services/playback-control';
import { acceptPlaybackReceipt } from '@/services/playback-control-receipts';
import { recordAuthenticatedAppliedReport } from '@/services/playback-applied-reports';
import { requestRetainedPlaybackRepair } from '@/services/playback-authority-reconciliation';

const logger = createLogger('device-telemetry-routes');
const { CREATED } = HTTP_STATUS;
const DEVICE_SCREENSHOT_BODY_LIMIT_BYTES = 4 * 1024 * 1024;

const activeSlotSchema = z.object({
  scene_id: z.string().min(1),
  slot_id: z.string().min(1),
  item_id: z.string().min(1),
  media_id: z.string().nullable().optional(),
  schedule_id: z.string().nullable().optional(),
  playback_instance_id: z.string().uuid(),
  started_at: z.string().datetime(),
});

const realtimeDiagnosticsSchema = z.object({
  release_id: z.string().trim().min(1).max(128).optional(),
  source_commit: z.string().regex(/^[0-9a-f]{7,64}$/i).optional(),
  server_release_id: z.string().trim().min(1).max(128).optional(),
  connection_state: z.enum(['WSS_HEALTHY', 'REST_FALLBACK', 'OFFLINE', 'VERSION_MISMATCH']),
  last_hello_ack_at: z.string().datetime().optional(),
  last_event_at: z.string().datetime().optional(),
  last_reconciliation_at: z.string().datetime().optional(),
  last_fallback_fetch_at: z.string().datetime().optional(),
  observed_state_version: z.number().int().nonnegative().optional(),
  applied_state_version: z.number().int().nonnegative().optional(),
  reconnect_count: z.number().int().nonnegative().max(1_000_000),
  reconciliation_failure_count: z.number().int().nonnegative().max(1_000_000),
});

const heartbeatSchema = z.object({
  device_id: z.string().min(1),
  status: z.enum(['ONLINE', 'OFFLINE', 'ERROR']),
  uptime: z.number().nonnegative(),
  memory_usage: z.number().nonnegative(),
  cpu_usage: z.number().nonnegative(),
  request_queue_items: z.number().int().nonnegative().optional(),
  request_queue_oldest_age_seconds: z.number().nonnegative().optional(),
  temperature: z.number().optional(),
  current_schedule_id: z.string().optional(),
  current_media_id: z.string().optional(),
  current_scene_id: z.string().optional(),
  applied_publish_id: z.string().uuid().optional(),
  applied_snapshot_id: z.string().uuid().optional(),
  playback_receipt: z.object({
    control: z.record(z.any()), phase: z.enum(['CONTROL_ACCEPTED', 'RENDERER_APPLIED', 'REPLACEMENT_READY']),
    runtime_session_id: z.string().uuid(), content_epoch: z.string().uuid(),
    selection: z.unknown(),
  }).optional(),
  active_slots: z.array(activeSlotSchema).optional(),
  memory_total_mb: z.number().nonnegative().optional(),
  memory_used_mb: z.number().nonnegative().optional(),
  memory_free_mb: z.number().nonnegative().optional(),
  swap_total_mb: z.number().nonnegative().optional(),
  swap_used_mb: z.number().nonnegative().optional(),
  cpu_cores: z.number().int().positive().optional(),
  cpu_load_1m: z.number().nonnegative().optional(),
  cpu_load_5m: z.number().nonnegative().optional(),
  cpu_load_15m: z.number().nonnegative().optional(),
  cpu_temp_c: z.number().optional(),
  gpu_usage: z.number().nonnegative().optional(),
  gpu_temp_c: z.number().optional(),
  disk_total_gb: z.number().nonnegative().optional(),
  disk_used_gb: z.number().nonnegative().optional(),
  disk_free_gb: z.number().nonnegative().optional(),
  disk_usage_percent: z.number().nonnegative().optional(),
  network_ip: z.string().optional(),
  network_interface: z.string().optional(),
  network_rtt_ms: z.number().nonnegative().optional(),
  network_packet_loss_percent: z.number().nonnegative().optional(),
  network_up_mbps: z.number().nonnegative().optional(),
  network_down_mbps: z.number().nonnegative().optional(),
  display_count: z.number().int().nonnegative().optional(),
  displays: z
    .array(
      z.object({
        id: z.string().optional(),
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        refresh_rate_hz: z.number().positive().optional(),
        orientation: z.enum(['portrait', 'landscape']).optional(),
        connected: z.boolean().optional(),
        model: z.string().optional(),
      })
    )
    .optional(),
  audio_output: z.string().optional(),
  volume: z.number().nonnegative().optional(),
  muted: z.boolean().optional(),
  app_version: z.string().optional(),
  player_version: z.string().optional(),
  install_instance_id: z.string().optional(),
  runtime_session_id: z.string().optional(),
  // Legacy serial-only clients retain ordinary heartbeat behavior. Parse this
  // new document only after genuine signature verification; never persist an
  // unauthenticated capability claim or its arbitrary contents as telemetry.
  player_capabilities: z.unknown().optional(),
  os_version: z.string().optional(),
  hostname: z.string().optional(),
  device_model: z.string().optional(),
  device_serial: z.string().optional(),
  player_uptime_seconds: z.number().int().nonnegative().optional(),
  last_error: z.string().optional(),
  crash_count: z.number().int().nonnegative().optional(),
  battery_percent: z.number().nonnegative().optional(),
  is_charging: z.boolean().optional(),
  power_source: z.enum(['AC', 'BATTERY', 'USB', 'UNKNOWN']).optional(),
  metrics: z.record(z.any()).optional(),
  display_profile_v1: displayProfileV1Schema.optional(),
  realtime_diagnostics: realtimeDiagnosticsSchema.optional(),
}).superRefine((value, context) => {
  if (Boolean(value.applied_publish_id) !== Boolean(value.applied_snapshot_id)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'applied_publish_id and applied_snapshot_id must be provided together',
      path: value.applied_publish_id ? ['applied_snapshot_id'] : ['applied_publish_id'],
    });
  }
});

const proofOfPlaySchema = z.object({
  device_id: z.string().min(1),
  media_id: z.string().min(1),
  schedule_id: z.string().min(1),
  publish_id: z.string().uuid().optional(),
  playback_instance_id: z.string().uuid().optional(),
  scene_id: z.string().optional(),
  slot_id: z.string().optional(),
  item_id: z.string().optional(),
  page_number: z.number().int().positive().optional(),
  start_time: z.string().datetime(),
  end_time: z.string().datetime(),
  duration: z.number().int().positive(),
  completed: z.boolean(),
});

const screenshotSchema = z.object({
  device_id: z.string().min(1),
  timestamp: z.string().datetime(),
  image_data: z.string(), // base64 encoded
  mime_type: z.string().optional(),
});

const mediaCacheReportSchema = z.object({
  event_type: z.enum([
    'URL_EXPIRED',
    'DOWNLOAD_FAILED',
    'CHECKSUM_MISMATCH',
    'DISK_FULL',
    'CACHE_EVICTION_FAILED',
    'CACHE_WRITE_FAILED',
    'CACHE_MISS',
    'PLAYBACK_ERROR',
    'UNKNOWN',
  ]),
  severity: z.enum(['INFO', 'WARN', 'ERROR', 'CRITICAL']).default('ERROR'),
  source: z.enum(['SNAPSHOT', 'DEFAULT_MEDIA', 'EMERGENCY', 'PLAYBACK', 'PREFETCH', 'CACHE', 'RENDERER']).optional(),
  media_id: z.string().min(1).max(255).optional(),
  error_code: z.string().min(1).max(80).optional(),
  http_status: z.number().int().positive().optional(),
  message: z.string().max(2000).optional(),
  cache_key: z.string().max(512).optional(),
  url_host: z.string().max(255).optional(),
  url_path_hash: z.string().max(128).optional(),
  snapshot_id: z.string().uuid().optional(),
  schedule_id: z.string().uuid().optional(),
  default_media_version: z.string().max(255).optional(),
  playback_mode: z.enum(['normal', 'emergency', 'default', 'offline', 'empty']).optional(),
  attempt_count: z.number().int().positive().max(1000).optional(),
  metadata: z.record(z.any()).optional(),
  reported_at: z.string().datetime().optional(),
});

const createCommandSchema = z.object({
  type: z.enum([
    'REBOOT',
    'REFRESH',
    'TEST_PATTERN',
    'TAKE_SCREENSHOT',
    'SET_SCREENSHOT_INTERVAL',
    'REFRESH_SCHEDULE',
    'SCREENSHOT',
    'CLEAR_CACHE',
    'PING',
    'RESYNC',
    'SET_ACTIVE_DISPLAY',
  ]),
  payload: z.record(z.any()).optional(),
  priority: z.number().int().optional(),
  expires_at: z.string().datetime().optional(),
  max_attempts: z.number().int().positive().optional(),
  correlation_id: z.string().uuid().optional(),
  idempotency_key: z.string().min(1).max(255).optional(),
  desired_snapshot_id: z.string().uuid().optional(),
  desired_default_media_version: z.string().min(1).max(255).optional(),
  desired_emergency_version: z.string().min(1).max(255).optional(),
});

const snapshotQuerySchema = z.object({
  include_urls: z.string().optional(),
  reported_publish_id: z.string().uuid().optional(),
  reported_snapshot_id: z.string().uuid().optional(),
}).refine(value => Boolean(value.reported_publish_id) === Boolean(value.reported_snapshot_id), {
  message: 'reported_publish_id and reported_snapshot_id must be provided together',
});

const captureReportedControl = (deviceId: string, query: ReturnType<typeof snapshotQuerySchema.parse>) =>
  capturePlaybackControl(deviceId, query.reported_publish_id && query.reported_snapshot_id
    ? { publish_id: query.reported_publish_id, snapshot_id: query.reported_snapshot_id } : undefined);

const ackCommandSchema = z.object({
  delivery_token: z.string().uuid().optional(),
  success: z.boolean().optional(),
  error: z.string().min(1).optional(),
  message: z.string().min(1).optional(),
  result_payload: z.unknown().optional(),
  data: z.unknown().optional(),
  processed_at: z.string().datetime().optional(),
}).optional();

const normalizeEtagToken = (value: string) =>
  value
    .trim()
    .replace(/^W\//i, '')
    .replace(/\\/g, '')
    .replace(/^"+|"+$/g, '')
    .trim();

const getServerIdentity = () => ({
  environment: appConfig.SIGNHEX_ENVIRONMENT_NAME,
  deploymentId: appConfig.SIGNHEX_DEPLOYMENT_ID,
  serverId: appConfig.SIGNHEX_SERVER_ID,
});

function pairingStatusError(statusCode: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return new AppError({
    statusCode,
    code,
    message,
    details: {
      status: code,
      ...details,
    },
  });
}

function getHeaderValue(request: FastifyRequest, names: string[]) {
  for (const name of names) {
    const rawValue = request.headers[name.toLowerCase()];
    const value = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function getEnvironmentMismatchError(request: FastifyRequest) {
  const serverIdentity = getServerIdentity();
  const providedEnvironment = getHeaderValue(request, [
    'x-signhex-environment-name',
    'x-darshan-environment-name',
  ]);
  const providedDeploymentId = getHeaderValue(request, [
    'x-signhex-deployment-id',
    'x-darshan-deployment-id',
  ]);
  const mismatches: Array<{ field: 'environment' | 'deploymentId'; received: string; expected: string }> = [];

  if (providedEnvironment && providedEnvironment !== serverIdentity.environment) {
    mismatches.push({
      field: 'environment',
      received: providedEnvironment,
      expected: serverIdentity.environment,
    });
  }
  if (providedDeploymentId && providedDeploymentId !== serverIdentity.deploymentId) {
    mismatches.push({
      field: 'deploymentId',
      received: providedDeploymentId,
      expected: serverIdentity.deploymentId,
    });
  }

  if (!mismatches.length) {
    return null;
  }

  return pairingStatusError(
    HTTP_STATUS.CONFLICT,
    'ENVIRONMENT_MISMATCH',
    'Player is paired to a different backend environment.',
    {
      serverIdentity,
      mismatches,
    }
  );
}

function normalizePairingStatusError(error: unknown) {
  if (!(error instanceof AppError)) {
    return error;
  }

  const details = error.details && !Array.isArray(error.details) ? error.details : {};
  const reason = typeof details.reason === 'string' ? details.reason : undefined;

  if (reason === 'DEVICE_CREDENTIALS_REVOKED') {
    return pairingStatusError(HTTP_STATUS.GONE, 'PAIRING_REVOKED', 'This screen pairing was revoked. Pair again.');
  }

  if (reason === 'DEVICE_NOT_REGISTERED' && details.credential_present === true) {
    return pairingStatusError(
      HTTP_STATUS.CONFLICT,
      'ORPHANED_CREDENTIAL',
      'This device credential exists but no visible screen record is attached. Pair again or repair the backend record.'
    );
  }

  if (reason === 'DEVICE_NOT_REGISTERED' || error.message === 'Device not registered') {
    return pairingStatusError(
      HTTP_STATUS.NOT_FOUND,
      'SCREEN_NOT_FOUND',
      'This device identity does not map to a visible screen. Pair again.'
    );
  }

  if (
    error.statusCode === HTTP_STATUS.UNAUTHORIZED ||
    error.statusCode === HTTP_STATUS.FORBIDDEN ||
    reason === 'DEVICE_CREDENTIALS_EXPIRED' ||
    reason === 'DEVICE_CREDENTIALS_INVALID' ||
    reason === 'DEVICE_SERIAL_MISMATCH'
  ) {
    return pairingStatusError(
      HTTP_STATUS.UNAUTHORIZED,
      'INVALID_TOKEN',
      'This device identity is no longer valid. Pair again.'
    );
  }

  return error;
}

export function shouldPersistTelemetryInline(
  nodeEnv: string = appConfig.NODE_ENV,
  processRole?: string
) {
  // Inline persistence is a deliberate development-only single-process mode.
  // Do not infer `api` from the ambient environment here: callers that have
  // not established a process role must take the queue path, otherwise a
  // worker-capable deployment can silently run two persistence paths.
  return nodeEnv === 'development' && processRole === 'api';
}

async function enqueueTelemetryWithFallback(params: {
  telemetryType: 'heartbeat' | 'proof_of_play' | 'screenshot';
  label: string;
  enqueue: () => Promise<unknown>;
  fallback: () => Promise<void>;
  heartbeatStatus?: 'ONLINE' | 'OFFLINE' | 'ERROR';
}) {
  const startedAt = process.hrtime.bigint();
  const processRole = process.env.DARSHAN_PROCESS_ROLE?.trim() || process.env.HEXMON_PROCESS_ROLE?.trim();
  if (shouldPersistTelemetryInline(appConfig.NODE_ENV, processRole)) {
    try {
      logger.info({ label: params.label, processRole, env: appConfig.NODE_ENV }, 'Persisting telemetry inline in api-only runtime');
      await params.fallback();
      recordTelemetryIngest({
        telemetryType: params.telemetryType,
        persistMode: 'inline',
        result: 'success',
        heartbeatStatus: params.heartbeatStatus,
        durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000_000,
      });
      return 'inline' as const;
    } catch (error) {
      recordTelemetryIngest({
        telemetryType: params.telemetryType,
        persistMode: 'inline',
        result: 'error',
        heartbeatStatus: params.heartbeatStatus,
        durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000_000,
      });
      throw error;
    }
  }

  try {
    await params.enqueue();
    recordTelemetryIngest({
      telemetryType: params.telemetryType,
      persistMode: 'queue',
      result: 'success',
      heartbeatStatus: params.heartbeatStatus,
      durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000_000,
    });
    return 'queue' as const;
  } catch (error) {
    logger.warn({ error, label: params.label }, 'Telemetry queue unavailable; using inline fallback');
    try {
      await params.fallback();
      recordTelemetryIngest({
        telemetryType: params.telemetryType,
        persistMode: 'fallback',
        result: 'success',
        heartbeatStatus: params.heartbeatStatus,
        durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000_000,
      });
      return 'fallback' as const;
    } catch (fallbackError) {
      recordTelemetryIngest({
        telemetryType: params.telemetryType,
        persistMode: 'fallback',
        result: 'error',
        heartbeatStatus: params.heartbeatStatus,
        durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000_000,
      });
      throw fallbackError;
    }
  }
}

export async function deviceTelemetryRoutes(fastify: FastifyInstance) {
  // This route can only remove exact ordinary authority. Signed request replay
  // cannot grant content, extend a deadline, or claim/ack a command.
  fastify.get('/api/v1/device/:deviceId/revocations', async (request, reply) => {
    try {
      const deviceId = z.string().uuid().parse((request.params as any).deviceId);
      const pair = z.object({publish_id:z.string().uuid(),snapshot_id:z.string().uuid()}).strict().parse(request.query);
      await authenticateDeviceOrThrow(request, deviceId, {requireSignature:true,allowUserToken:false,negativeAuthorityOnly:true});
      const proof = await readPlaybackRevocation(deviceId,pair.publish_id,pair.snapshot_id);
      return reply.send({success:true,playback_revocation:proof,time_health:await getRuntimeTimeHealth()});
    } catch (error) { return respondWithError(reply,error); }
  });

  const timeSensitive=new Set([apiEndpoints.deviceTelemetry.snapshot,apiEndpoints.deviceTelemetry.defaultMedia,apiEndpoints.deviceTelemetry.desiredState]);
  fastify.addHook('preHandler',async request=>{if(request.method==='GET'&&timeSensitive.has(request.routeOptions.url ?? '')){assertSiteTimeHealthy();await assertDatabaseTimeHealthy();}});
  const db = getDatabase();

  const getGroupIdsForScreen = async (screenId: string): Promise<string[]> => {
    const rows = await db
      .select({ group_id: schema.screenGroupMembers.group_id })
      .from(schema.screenGroupMembers)
      .where(eq(schema.screenGroupMembers.screen_id, screenId));
    return rows.map((r) => r.group_id);
  };

  const filterItemsForScreen = filterPublishedItemsForScreen;

  const serializeResolvedDefaultMedia = async (
    resolvedDefaultMedia:
      | Pick<
          Awaited<ReturnType<typeof resolveDefaultMediaForScreen>>,
          'media' | 'source' | 'aspect_ratio'
        >
      | Awaited<ReturnType<typeof resolveDefaultMediaControl>>,
    includeUrls: boolean
  ) => {
    if (!resolvedDefaultMedia.media) {
      return {
        default_media: null,
        default_media_resolution: {
          source: resolvedDefaultMedia.source,
          aspect_ratio: resolvedDefaultMedia.aspect_ratio,
        },
      };
    }

    const captured = 'ready_descriptor' in resolvedDefaultMedia;
    const expected = captured ? resolvedDefaultMedia.ready_descriptor : null;
    const completeDescriptor = Boolean(
      expected?.object_id &&
      typeof expected.sha256 === 'string' &&
      /^[0-9a-f]{64}$/i.test(expected.sha256) &&
      Number.isSafeInteger(expected.size) &&
      Number(expected.size) > 0
    );
    let mediaAccess: Awaited<ReturnType<typeof resolveMediaAccess>> | null = null;
    if (includeUrls) {
      try {
        mediaAccess = await resolveMediaAccess(resolvedDefaultMedia.media, db, {
          audience: 'device',
        });
      } catch {
        // URL delivery must retain the captured database authority without
        // serializing storage errors or credentials to players.
        logger.warn(
          { mediaId: resolvedDefaultMedia.media.id },
          'Default media URL unavailable; playback authority retained'
        );
      }
    }
    if (
      captured &&
      completeDescriptor &&
      includeUrls &&
      (!mediaAccess?.media_url ||
        mediaAccess.is_object_missing ||
        mediaAccess.ready_object_id !== expected!.object_id ||
        mediaAccess.ready_object_sha256?.toLowerCase() !== expected!.sha256 ||
        mediaAccess.size !== expected!.size ||
        (expected!.content_type !== null && mediaAccess.content_type !== expected!.content_type))
    ) {
      // Storage UUIDs can be rewritten between control capture and hydration.
      // A new representation must never inherit the captured version.
      mediaAccess = null;
    }
    const descriptor = mediaAccess
      ? {
          content_type: mediaAccess.content_type,
          source_content_type: mediaAccess.source_content_type,
          size: mediaAccess.size,
          ready_object_id: mediaAccess.ready_object_id,
          ready_object_sha256: mediaAccess.ready_object_sha256,
          ready_object_created_at: mediaAccess.ready_object_created_at,
        }
      : !includeUrls && completeDescriptor
        ? {
            content_type: expected!.content_type,
            size: expected!.size,
            ready_object_id: expected!.object_id,
            ready_object_sha256: expected!.sha256,
          }
        : undefined;
    const raw = serializeMediaRecord(
      captured ? { ...resolvedDefaultMedia.media, source_size: null } : resolvedDefaultMedia.media,
      mediaAccess?.media_url ?? null,
      descriptor
    );
    // Descriptor-less legacy defaults may retain compatibility URLs, but they
    // are not retroactively verified. Captured unavailable bytes stay unknown.
    const serialized =
      captured && (!completeDescriptor || (includeUrls && !mediaAccess))
        ? {
            ...raw,
            sha256: undefined,
            size: undefined,
            ready_object_sha256: undefined,
            ready_object_created_at: undefined,
            ready_object_id: completeDescriptor ? raw.ready_object_id : undefined,
          }
        : raw;
    return {
      default_media: {
        media_id: resolvedDefaultMedia.media.id,
        ...serialized,
        ...buildResolvedMediaRepresentation(serialized),
      },
      default_media_resolution: {
        source: resolvedDefaultMedia.source,
        aspect_ratio: resolvedDefaultMedia.aspect_ratio,
        ...(includeUrls
          ? { availability: mediaAccess?.media_url ? 'AVAILABLE' : 'UNAVAILABLE' }
          : {}),
      },
    };
  };

  fastify.get<{ Params: { deviceId: string } }>(
    apiEndpoints.deviceTelemetry.pairingStatus,
    {
      schema: {
        description: 'Validate whether an authenticated device pairing is still valid and CMS-visible',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const deviceId = (request.params as any).deviceId;
        await authenticateDeviceOrThrow(request, deviceId, { allowUserToken: false });
        const environmentMismatch = getEnvironmentMismatchError(request);
        if (environmentMismatch) {
          throw environmentMismatch;
        }

        const [screen] = await db.select().from(schema.screens).where(eq(schema.screens.id, deviceId)).limit(1);
        if (!screen) {
          throw pairingStatusError(
            HTTP_STATUS.NOT_FOUND,
            'SCREEN_NOT_FOUND',
            'This device identity does not map to a visible screen. Pair again.'
          );
        }

        const certificateId = request.device?.certificateId;
        const [certificate] = certificateId
          ? await db
              .select({ expires_at: schema.deviceCertificates.expires_at })
              .from(schema.deviceCertificates)
              .where(eq(schema.deviceCertificates.id, certificateId))
              .limit(1)
          : [];
        const emergency = await getActiveEmergencyForRuntime(deviceId, { db, includeUrls: false });
        const latest = await getLatestPublishForScreen(deviceId, db);
        const resolvedDefaultMedia = await resolveDefaultMediaForScreen(screen, db);
        const hasContent = Boolean(emergency || latest?.snapshot_id || resolvedDefaultMedia.media_id);
        const duplicateIdentity = await recordDeviceIdentitySession(
          extractDeviceIdentitySessionInput(request, {
            deviceId,
            source: 'pairing_status',
          })
        );

        if (duplicateIdentity.active && appConfig.DUPLICATE_IDENTITY_ENFORCEMENT === 'block') {
          throw pairingStatusError(
            HTTP_STATUS.CONFLICT,
            'RECLAIM_REQUIRED',
            'Duplicate player identity conflict detected. Admin review is required.',
            {
              duplicateIdentity,
            }
          );
        }

        return reply.send({
          status: hasContent ? 'VALID' : 'VALID_NO_CONTENT',
          deviceId,
          screenId: screen.id,
          screenVisible: true,
          screenName: screen.name,
          serverIdentity: getServerIdentity(),
          certExpiresAt: certificate?.expires_at?.toISOString?.() ?? null,
          requiresReclaim: false,
          duplicateIdentity,
          serverTime: new Date().toISOString(),
        });
      } catch (error) {
        const normalized = normalizePairingStatusError(error);
        logger.warn(
          {
            code: normalized instanceof AppError ? normalized.code : undefined,
            statusCode: normalized instanceof AppError ? normalized.statusCode : undefined,
          },
          'Device pairing status validation failed'
        );
        return respondWithError(reply, normalized);
      }
    }
  );

  fastify.get<{ Params: { deviceId: string } }>(
    apiEndpoints.deviceTelemetry.screenshotPolicy,
    {
      schema: {
        description: 'Return screenshot capture policy for an authenticated device',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const deviceId = (request.params as any).deviceId;
        await authenticateDeviceOrThrow(request, deviceId, { allowUserToken: true });

        const [screen] = await db.select().from(schema.screens).where(eq(schema.screens.id, deviceId)).limit(1);
        if (!screen) {
          throw AppError.notFound('Device not registered');
        }

        return reply.send({
          enabled: screen.screenshot_enabled === true,
          interval_seconds:
            typeof screen.screenshot_interval_seconds === 'number' ? screen.screenshot_interval_seconds : null,
        });
      } catch (error) {
        logger.error(error, 'Device screenshot policy error');
        return respondWithError(reply, error);
      }
    }
  );

  fastify.get<{ Params: { deviceId: string } }>(
    apiEndpoints.deviceTelemetry.defaultMedia,
    {
      schema: {
        description: 'Resolve target-based default media for a device',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const deviceId = (request.params as any).deviceId;
        await authenticateDeviceOrThrow(request, deviceId, { allowUserToken: true });
        const [screen] = await db.select().from(schema.screens).where(eq(schema.screens.id, deviceId)).limit(1);
        if (!screen) {
          throw AppError.notFound('Device not registered');
        }

        const resolvedDefaultMedia = await resolveDefaultMediaControl(screen, db);
        const payload = await serializeResolvedDefaultMedia(resolvedDefaultMedia, true);
        const serializedDefaultMedia = payload.default_media;
        return reply.send({
          source: resolvedDefaultMedia.source,
          aspect_ratio: resolvedDefaultMedia.aspect_ratio,
          media_id: resolvedDefaultMedia.media_id,
          default_media_version: resolvedDefaultMedia.version,
          media: serializedDefaultMedia
            ? {
                ...serializedDefaultMedia,
              }
            : null,
        });
      } catch (error) {
        logger.error(error, 'Get resolved device default media error');
        return respondWithError(reply, error);
      }
    }
  );

  // Latest publish snapshot for device (device auth required; CMS JWT allowed)
  fastify.get<{ Params: { deviceId: string }; Querystring: typeof snapshotQuerySchema._type }>(
    apiEndpoints.deviceTelemetry.snapshot,
    {
      schema: {
        description: 'Get latest publish snapshot targeting this device',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const deviceId = (request.params as any).deviceId;
        await authenticateDeviceOrThrow(request, deviceId, { allowUserToken: true });
        const query = snapshotQuerySchema.parse(request.query);
        const includeUrls = query.include_urls?.toLowerCase() === 'true';
        const ifNoneMatchHeader = typeof request.headers['if-none-match'] === 'string' ? request.headers['if-none-match'] : '';
        const ifNoneMatchValues = ifNoneMatchHeader
          .split(',')
          .map(normalizeEtagToken)
          .filter(Boolean);
        const [screen] = await db.select().from(schema.screens).where(eq(schema.screens.id, deviceId)).limit(1);
        if (!screen) {
          throw AppError.notFound('Device not registered');
        }

        const frame = await captureReportedControl(deviceId, query);
        // The control frame is fixed before URL/media access. Never select again
        // when a captured frame deliberately has no scheduled publication.
        const emergency = frame ? frame.emergencyRow ? await getActiveEmergencyForRuntime(deviceId, {
          db, includeUrls, groupIds: frame.groups, activeEmergencies: [frame.emergencyRow],
        }) : null : await getActiveEmergencyForRuntime(deviceId, { db, includeUrls });
        const resolvedDefaultMedia = frame ? frame.fallback : await resolveDefaultMediaForScreen(screen, db);
        const defaultMediaPayload = await serializeResolvedDefaultMedia(resolvedDefaultMedia, includeUrls);

        const latest = frame ? frame.latest : await getLatestPublishForScreen(deviceId, db);
        const groupIds = (frame ? frame.groups : await getGroupIdsForScreen(deviceId)).sort();
        const rawPayload = (latest?.payload as any) || {};
        const representationMediaIds = new Set<string>();
        const collectRepresentationMediaIds = (value: any) => {
          if (!value || typeof value !== 'object') return;
          if (typeof value.media_id === 'string') representationMediaIds.add(value.media_id);
          if (Array.isArray(value.items)) value.items.forEach(collectRepresentationMediaIds);
          if (Array.isArray(value.slots)) value.slots.forEach(collectRepresentationMediaIds);
          if (value.presentation) collectRepresentationMediaIds(value.presentation);
        };
        collectRepresentationMediaIds(rawPayload);
        if (resolvedDefaultMedia.media_id) representationMediaIds.add(resolvedDefaultMedia.media_id);
        if (emergency?.media_id) representationMediaIds.add(emergency.media_id);
        const representationMedia = representationMediaIds.size > 0
          ? await db
              .select({ id: schema.media.id, status: schema.media.status, updated_at: schema.media.updated_at })
              .from(schema.media)
              .where(inArray(schema.media.id, Array.from(representationMediaIds) as any))
          : [];
        let representationRevision = createHash('sha256')
          .update(JSON.stringify({
            authority: frame ? { generation: frame.control.generation, epoch: frame.control.epoch, revision: frame.control.revision, selection: frame.control.selection } : null,
            snapshot_id: latest?.snapshot_id ?? null,
            reservation_version: (latest as any)?.reservation_version ?? null,
            reservation_start_at: (latest as any)?.reservation_start_at ?? null,
            reservation_end_at: (latest as any)?.reservation_end_at ?? null,
            groups: groupIds,
            emergency: emergency
              ? { id: emergency.id, version: emergency.version, expires_at: emergency.expires_at }
              : null,
            default_media: {
              id: resolvedDefaultMedia.media_id,
              source: resolvedDefaultMedia.source,
              updated_at: resolvedDefaultMedia.media?.updated_at ?? null,
            },
            media: representationMedia
              .map((media) => ({ id: media.id, status: media.status, updated_at: media.updated_at }))
              .sort((left, right) => left.id.localeCompare(right.id)),
            include_urls: includeUrls,
          }))
          .digest('hex');
        const schedule = rawPayload.schedule || {};
        const filteredItems = latest ? await hydrateLiveFallbackItems(
          filterItemsForScreen(schedule.items || [], deviceId, groupIds, { scheduleId: schedule.id }),
          { publishId: latest.publish_id, scheduleId: schedule.id, screenId: deviceId, includeUrls, db }
        ) : [];
        if (Array.isArray(schedule.items) && schedule.items.some(isLiveSnapshotCandidate)) {
          representationRevision = liveFallbackDeliveryRevision(representationRevision, filteredItems);
        }
        reply.header('ETag', `W/"${representationRevision}"`);
        if (frame) reply.header('x-darshan-playback-control', Buffer.from(JSON.stringify(frame.control)).toString('base64url'));
        if (ifNoneMatchValues.includes('*') || ifNoneMatchValues.includes(representationRevision)) {
          return reply.status(304).send();
        }

        if (!latest) {
          return reply.send({
            device_id: deviceId,
            content_state: defaultMediaPayload.default_media ? 'default' : 'empty',
            server_time: new Date().toISOString(),
            representation_revision: representationRevision,
            ...(frame ? { playback_control: frame.control, default_media_version: frame.fallback.version } : {}),
            publish: null,
            snapshot: null,
            media_urls: undefined,
            media_assets: undefined,
            emergency,
            ...defaultMediaPayload,
          });
        }

        let filteredSnapshot = {
          ...rawPayload,
          schedule: { ...schedule, items: filteredItems },
        };
        const hasFilteredScheduledContent =
          filteredItems.length > 0 || (Array.isArray(rawPayload.items) && rawPayload.items.length > 0);

        let mediaUrls: Record<string, string | null> | undefined;
        let mediaAssets: ReturnType<typeof buildResolvedMediaAssets> | undefined;
        if (includeUrls) {
          const scheduleItems: any[] = filteredItems;
          const mediaIds = new Set<string>();

          const collectMediaIds = (obj: any) => {
            if (!obj) return;
            if (obj.media_id) mediaIds.add(obj.media_id);
            if (Array.isArray(obj.items)) obj.items.forEach(collectMediaIds);
            if (Array.isArray(obj.slots)) obj.slots.forEach(collectMediaIds);
          };

          scheduleItems.forEach((it) => collectMediaIds(it.presentation));

          const ids = Array.from(mediaIds);
          if (ids.length > 0) {
            const resolvedMediaMap = await buildResolvedMediaMap(ids, db, 'device', {frozenReadyOverrides:collectFrozenReadyOverrides(filteredSnapshot)});
            filteredSnapshot = attachResolvedMediaToScheduleSnapshot(filteredSnapshot, resolvedMediaMap);
            mediaAssets = buildResolvedMediaAssets(resolvedMediaMap);
            mediaUrls = {};
            for (const [mediaId, media] of resolvedMediaMap.entries()) {
              mediaUrls[mediaId] =
                media.type === 'WEBPAGE' ? null : media.media_url ?? null;
            }
          }
        }

        return reply.send({
          device_id: deviceId,
          content_state: hasFilteredScheduledContent ? 'scheduled' : defaultMediaPayload.default_media ? 'default' : 'empty',
          server_time: new Date().toISOString(),
          representation_revision: representationRevision,
          ...(frame ? { playback_control: frame.control, default_media_version: frame.fallback.version } : {}),
          publish: {
            publish_id: latest.publish_id,
            schedule_id: latest.schedule_id,
            snapshot_id: latest.snapshot_id,
            published_at: latest.published_at.toISOString?.() ?? latest.published_at,
            reservation_version: (latest as any).reservation_version ?? null,
            selection_reason: (latest as any).selection_reason ?? null,
          },
          snapshot: filteredSnapshot,
          media_urls: mediaUrls,
          media_assets: mediaAssets,
          emergency,
          ...defaultMediaPayload,
        });
      } catch (error) {
        logger.error(error, 'Get device snapshot error');
        return respondWithError(reply, error);
      }
    }
  );

  // Create command for device (admin)
  fastify.post<{ Params: { deviceId: string }; Body: typeof createCommandSchema._type }>(
    apiEndpoints.deviceTelemetry.commands,
    {
      schema: {
        description: 'Create a device command (admin only)',
        tags: ['Device Telemetry'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) throw AppError.unauthorized('Missing authorization header');
        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);
        if (!ability.can('update', 'Screen')) throw AppError.forbidden('Forbidden');

        const data = createCommandSchema.parse(request.body);
        const screenId = (request.params as any).deviceId;

        const [screen] = await db.select().from(schema.screens).where(eq(schema.screens.id, screenId));
        if (!screen) throw AppError.notFound('Screen not found');

        if (!ability.can('update', subject('Screen', screen) as never)) throw AppError.forbidden('Forbidden');
        const command = await createDeviceCommand({
          screenId,
          type: data.type,
          payload: data.payload,
          priority: resolveCommandPriority(
            typeof data.payload?.reason === 'string' ? data.payload.reason : null,
            data.priority ?? null
          ),
          expiresAt: data.expires_at
            ? new Date(data.expires_at)
            : resolveCommandExpiresAt(typeof data.payload?.reason === 'string' ? data.payload.reason : null),
          maxAttempts: data.max_attempts,
          correlationId: data.correlation_id ?? null,
          idempotencyKey: data.idempotency_key ?? null,
          desiredSnapshotId: data.desired_snapshot_id,
          desiredDefaultMediaVersion: data.desired_default_media_version,
          desiredEmergencyVersion: data.desired_emergency_version,
          createdBy: payload.sub,
        });

        return reply.status(CREATED).send({
          id: command.id,
          screen_id: command.screen_id,
          type: command.type,
          payload: command.payload,
          status: command.status,
          priority: command.priority,
          expires_at: command.expires_at?.toISOString?.() ?? command.expires_at,
          max_attempts: command.max_attempts,
          correlation_id: command.correlation_id,
          idempotency_key: command.idempotency_key,
          created_at: command.created_at?.toISOString?.() ?? command.created_at,
        });
      } catch (error) {
        logger.error(error, 'Create device command error');
        return respondWithError(reply, error);
      }
    }
  );

  // Device heartbeat (device auth required)
  fastify.post<{ Body: typeof heartbeatSchema._type }>(
    apiEndpoints.deviceTelemetry.heartbeat,
    {
      schema: {
        description: 'Device heartbeat (device auth required)',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const data = heartbeatSchema.parse(request.body);
        const identity = await authenticateDeviceOrThrow(request, data.device_id);
        const capabilities = identity.type === 'device' && identity.authMethod === 'signature' && data.player_capabilities !== undefined
          ? playerCapabilitiesSchema.parse(data.player_capabilities) : undefined;
        if (capabilities || data.playback_receipt) {
          z.string().uuid().parse(data.runtime_session_id);
          const runtimeHeader = request.headers['x-darshan-runtime-session-id'] ?? request.headers['x-signhex-runtime-session-id'];
          if (runtimeHeader !== undefined && runtimeHeader !== data.runtime_session_id) throw AppError.badRequest('Runtime session header does not match the signed heartbeat.');
        }
        const timeHealth=await getRuntimeTimeHealth();
        const playbackReceiptAck = timeHealth.status==='healthy' && data.playback_receipt && identity.type === 'device' && identity.authMethod === 'signature'
          ? await acceptPlaybackReceipt(data.device_id, data.runtime_session_id, data.playback_receipt as Parameters<typeof acceptPlaybackReceipt>[2])
          : undefined;
        if (capabilities) data.player_capabilities = capabilities;
        else delete data.player_capabilities;
        const receivedAt = new Date();
        if (identity.type === 'device' && identity.authMethod === 'signature' && data.applied_publish_id && data.applied_snapshot_id) {
          // Capture before the telemetry Screen row lock: report/withdrawal
          // both acquire target-reference ownership first.
          await recordAuthenticatedAppliedReport({screenId:data.device_id,publishId:data.applied_publish_id,snapshotId:data.applied_snapshot_id,
            authMethod:identity.authMethod,certificateId:request.device?.certificateId,runtimeSessionId:data.runtime_session_id,receivedAt});
        }
        const receivedAtIso = receivedAt.toISOString();
        const storageObjectId = randomUUID();
        const objectKey = buildHeartbeatObjectKey(data.device_id, receivedAtIso, data as unknown as Record<string, unknown>);
        const heartbeatJob = {
          deviceId: data.device_id,
          status: data.status,
          payload: data as unknown as Record<string, unknown>,
          receivedAt: receivedAtIso,
          objectKey,
          storageObjectId,
        };

        const screenStatus =
          data.status === 'ONLINE' ? 'ACTIVE' : data.status === 'OFFLINE' ? 'OFFLINE' : 'INACTIVE';

        const duplicateIdentity = await db.transaction(async (tx) => {
          const [screen] = await tx
            .select({ id: schema.screens.id, lastHeartbeatAt: schema.screens.last_heartbeat_at })
            .from(schema.screens)
            .where(eq(schema.screens.id, data.device_id))
            .for('update');
          if (!screen) throw AppError.notFound('Device not registered');

          const duplicateIdentity = await recordDeviceIdentitySession(
            extractDeviceIdentitySessionInput(request, {
              deviceId: data.device_id, source: 'heartbeat', body: data as unknown as Record<string, unknown>,
            }), tx
          );
          if (capabilities) await recordPlayerCapabilityReport({ deviceId: data.device_id, capabilities,
            authMethod: 'signature', source: 'REST', runtimeSessionId: data.runtime_session_id, receivedAt }, tx);

          await recordScreenAvailabilityHeartbeat(tx, {
            screenId: data.device_id,
            status: data.status,
            receivedAt,
            previousLastHeartbeatAt: screen.lastHeartbeatAt,
          });
          await recordBackendReadinessCheckpoint(receivedAt, tx);
          await tx
            .update(schema.screens)
            .set({
              status: screenStatus as any,
              last_heartbeat_at: receivedAt,
              current_schedule_id: data.current_schedule_id ?? null,
              current_media_id: data.current_media_id ?? null,
              current_scene_id: data.current_scene_id ?? null,
              active_slots: data.active_slots ?? [],
              updated_at: receivedAt,
            })
            .where(eq(schema.screens.id, data.device_id));
          return duplicateIdentity;
        });

        const publishDeliveryAck = data.applied_publish_id && data.applied_snapshot_id
          ? await acknowledgeAppliedPublish({
              screenId: data.device_id,
              publishId: data.applied_publish_id,
              snapshotId: data.applied_snapshot_id,
              receivedAt,
              db,
            })
          : null;

        if (publishDeliveryAck?.status === 'REJECTED') {
          void requestRetainedPlaybackRepair(data.device_id);
        }
        if (data.display_profile_v1) {
          const displayWrite = await recordDisplayProfile(data.device_id, data.display_profile_v1);
          if (!displayWrite.applied) {
            logger.debug({ deviceId: data.device_id, reason: displayWrite.reason }, 'Ignored stale display profile observation');
          }
        }

        if (data.realtime_diagnostics) {
          recordPlayerRealtimeDiagnostics({
            connectionState: data.realtime_diagnostics.connection_state,
            playerReleaseId: data.realtime_diagnostics.release_id,
            serverReleaseId: data.realtime_diagnostics.server_release_id,
          });
        }

        queueScreenStateRefresh(data.device_id);

        await enqueueTelemetryWithFallback({
          telemetryType: 'heartbeat',
          label: 'heartbeat',
          enqueue: () => queueHeartbeatTelemetry(heartbeatJob),
          fallback: () => processHeartbeatTelemetry(heartbeatJob),
          heartbeatStatus: data.status,
        });

        logger.info(
          {
            deviceId: data.device_id,
            status: data.status,
            memoryUsage: data.memory_usage,
            cpuUsage: data.cpu_usage,
          },
          'Device heartbeat received'
        );

        const currentTimeHealth=await getRuntimeTimeHealth();
        const pendingCommands = currentTimeHealth.status==='healthy' ? await claimDeviceCommands(data.device_id) : [];
        recordDeviceCommandClaim('heartbeat', pendingCommands.length);
        const frame = currentTimeHealth.status==='healthy' ? await capturePlaybackControl(data.device_id, data.applied_publish_id && data.applied_snapshot_id
          ? { publish_id: data.applied_publish_id, snapshot_id: data.applied_snapshot_id } : undefined) : null;

        return reply.send({
          success: true,
          ...(frame ? { playback_control: frame.control } : {}),
          time_health: currentTimeHealth,
          ...(playbackReceiptAck ? { playback_receipt_ack: playbackReceiptAck } : {}),
          timestamp: new Date().toISOString(),
          publish_delivery_ack: publishDeliveryAck,
          duplicate_identity: duplicateIdentity.active
            ? {
                active: true,
                conflict_id: duplicateIdentity.conflictId,
                severity: duplicateIdentity.severity,
                enforcement: duplicateIdentity.enforcement,
                active_session_count: duplicateIdentity.activeSessionCount,
              }
            : undefined,
          commands: pendingCommands.map((command) => ({
            id: command.id,
            type: command.type,
            payload: command.payload,
            delivery_token: command.deliveryToken,
            expires_at: command.expiresAt?.toISOString?.() ?? command.expiresAt ?? null,
            lease_expires_at: command.leaseExpiresAt?.toISOString?.() ?? command.leaseExpiresAt ?? null,
            attempt_count: command.attemptCount,
            timestamp: new Date(command.createdAt).toISOString(),
          })),
        });
      } catch (error) {
        logger.error(error, 'Heartbeat error');
        return respondWithError(reply, error);
      }
    }
  );

  // Proof of Play (PoP) report (device auth required)
  fastify.post<{ Body: typeof proofOfPlaySchema._type }>(
    apiEndpoints.deviceTelemetry.proofOfPlay,
    {
      schema: {
        description: 'Report proof of play (device auth required)',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const data = proofOfPlaySchema.parse(request.body);
        await authenticateDeviceOrThrow(request, data.device_id);

        const receivedAt = new Date();
        const idempotencyKey = buildProofOfPlayIdempotencyKey({
          deviceId: data.device_id,
          mediaId: data.media_id,
          scheduleId: data.schedule_id,
          publishId: data.publish_id ?? null,
          playbackInstanceId: data.playback_instance_id ?? null,
          startTime: data.start_time,
          endTime: data.end_time,
          duration: data.duration,
          completed: data.completed,
          pageNumber: data.page_number ?? null,
        });
        const proofOfPlayJob = {
          deviceId: data.device_id,
          mediaId: data.media_id,
          scheduleId: data.schedule_id,
          publishId: data.publish_id ?? null,
          playbackInstanceId: data.playback_instance_id ?? randomUUID(),
          sceneId: data.scene_id ?? null,
          slotId: data.slot_id ?? null,
          itemId: data.item_id ?? null,
          pageNumber: data.page_number ?? null,
          startTime: data.start_time,
          endTime: data.end_time,
          duration: data.duration,
          completed: data.completed,
          receivedAt: receivedAt.toISOString(),
          idempotencyKey,
          objectKey: buildProofOfPlayObjectKey(data.device_id, idempotencyKey),
        };

        await enqueueTelemetryWithFallback({
          telemetryType: 'proof_of_play',
          label: 'proof-of-play',
          enqueue: () => queueProofOfPlayTelemetry(proofOfPlayJob),
          fallback: () => processProofOfPlayTelemetry(proofOfPlayJob),
        });

        logger.info(
          {
            deviceId: data.device_id,
            mediaId: data.media_id,
            duration: data.duration,
            completed: data.completed,
          },
          'Proof of play received'
        );

        return reply.status(CREATED).send({
          success: true,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        logger.error(error, 'Proof of play error');
        return respondWithError(reply, error);
      }
    }
  );

  // Device screenshot (device auth required)
  fastify.post<{ Body: typeof screenshotSchema._type }>(
    apiEndpoints.deviceTelemetry.screenshot,
    {
      bodyLimit: DEVICE_SCREENSHOT_BODY_LIMIT_BYTES,
      schema: {
        description: 'Upload device screenshot (device auth required)',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const data = screenshotSchema.parse(request.body);
        await authenticateDeviceOrThrow(request, data.device_id);
        const storageObjectId = randomUUID();
        const objectKey = buildScreenshotObjectKey(
          data.device_id,
          data.timestamp,
          storageObjectId,
          data.mime_type || 'image/png'
        );
        const screenshotJob = {
          deviceId: data.device_id,
          timestamp: data.timestamp,
          imageData: data.image_data,
          mimeType: data.mime_type || 'image/png',
          objectKey,
          storageObjectId,
        };

        await enqueueTelemetryWithFallback({
          telemetryType: 'screenshot',
          label: 'screenshot',
          enqueue: () => queueScreenshotTelemetry(screenshotJob),
          fallback: () => processScreenshotTelemetry(screenshotJob),
        });

        logger.info(
          {
            deviceId: data.device_id,
            objectKey,
            size: Buffer.byteLength(data.image_data, 'base64'),
          },
          'Device screenshot uploaded'
        );

        return reply.status(CREATED).send({
          success: true,
          object_key: objectKey,
          storage_object_id: storageObjectId,
          timestamp: data.timestamp,
        });
      } catch (error) {
        logger.error(error, 'Screenshot upload error');
        return respondWithError(reply, error);
      }
    }
  );

  // Device media/cache failure report (device auth required)
  fastify.post<{ Params: { deviceId: string }; Body: z.infer<typeof mediaCacheReportSchema> }>(
    apiEndpoints.deviceTelemetry.mediaCacheReport,
    {
      schema: {
        description: 'Report media/cache failure metadata for an authenticated device',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      let mediaReportEventType = 'UNKNOWN';
      let mediaReportSeverity = 'ERROR';
      try {
        const deviceId = (request.params as any).deviceId;
        const data = mediaCacheReportSchema.parse(request.body);
        mediaReportEventType = data.event_type;
        mediaReportSeverity = data.severity;
        await authenticateDeviceOrThrow(request, deviceId);

        if (!appConfig.DARSHAN_MEDIA_CACHE_REPORTING_ENABLED) {
          recordMediaCacheReport({
            eventType: mediaReportEventType,
            severity: mediaReportSeverity,
            result: 'disabled',
          });
          return reply.status(HTTP_STATUS.ACCEPTED).send({
            success: true,
            accepted: false,
            disabled: true,
            timestamp: new Date().toISOString(),
          });
        }

        const [screen] = await db
          .select({ id: schema.screens.id })
          .from(schema.screens)
          .where(eq(schema.screens.id, deviceId))
          .limit(1);
        if (!screen) {
          throw AppError.notFound('Device not registered');
        }

        const report = await createMediaCacheReport({
          screenId: deviceId,
          mediaId: data.media_id ?? null,
          eventType: data.event_type,
          severity: data.severity,
          source: data.source ?? null,
          errorCode: data.error_code ?? null,
          httpStatus: data.http_status ?? null,
          message: data.message ?? null,
          cacheKey: data.cache_key ?? null,
          urlHost: data.url_host ?? null,
          urlPathHash: data.url_path_hash ?? null,
          snapshotId: data.snapshot_id ?? null,
          scheduleId: data.schedule_id ?? null,
          defaultMediaVersion: data.default_media_version ?? null,
          playbackMode: data.playback_mode ?? null,
          attemptCount: data.attempt_count ?? null,
          metadata: data.metadata ?? null,
          reportedAt: data.reported_at ? new Date(data.reported_at) : null,
        });

        logger.warn(
          {
            deviceId,
            reportId: report.id,
            eventType: report.event_type,
            severity: report.severity,
            mediaId: report.media_id,
          },
          'Device media/cache failure report received'
        );

        recordMediaCacheReport({
          eventType: mediaReportEventType,
          severity: mediaReportSeverity,
          result: 'accepted',
        });

        return reply.status(CREATED).send({
          success: true,
          id: report.id,
          received_at: report.received_at?.toISOString?.() ?? report.received_at,
        });
      } catch (error) {
        recordMediaCacheReport({
          eventType: mediaReportEventType,
          severity: mediaReportSeverity,
          result: 'error',
        });
        logger.error(error, 'Media/cache report error');
        return respondWithError(reply, error);
      }
    }
  );

  // Get desired state for device reconciliation (device auth required)
  fastify.get<{ Params: { deviceId: string } }>(
    apiEndpoints.deviceTelemetry.desiredState,
    {
      schema: {
        description: 'Get desired state versions for device reconciliation',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const deviceId = (request.params as any).deviceId;
        await authenticateDeviceOrThrow(request, deviceId);

        const query = snapshotQuerySchema.parse(request.query);
        const frame = await captureReportedControl(deviceId, query);
        const state = await getDeviceDesiredState(deviceId);
        const displayState = await getScreenDisplayState(deviceId);

        return reply.send({
          device_id: deviceId,
          server_time: new Date().toISOString(),
          ...(frame ? { playback_control: frame.control } : {}),
          state: state
            ? {
                state_version: Number(state.state_version ?? 0),
                command_version: Number(state.command_version ?? 0),
                snapshot_id: frame ? frame.control.selection.kind === 'scheduled' ? frame.control.selection.snapshot_id : null : state.snapshot_id ?? null,
                default_media_version: frame ? frame.fallback.version : state.default_media_version ?? null,
                emergency_version: frame ? frame.emergency?.version ?? null : state.emergency_version ?? null,
                live_version: state.live_version ?? null,
                last_command_id: state.last_command_id ?? null,
                last_command_type: state.last_command_type ?? null,
                last_command_reason: state.last_command_reason ?? null,
                last_changed_reason: state.last_changed_reason ?? null,
                updated_at: state.updated_at?.toISOString?.() ?? state.updated_at ?? null,
              }
            : {
                state_version: 0,
                command_version: 0,
                snapshot_id: frame?.control.selection.kind === 'scheduled' ? frame.control.selection.snapshot_id : null,
                default_media_version: frame?.fallback.version ?? null,
                emergency_version: frame?.emergency?.version ?? null,
                live_version: null,
                last_command_id: null,
                last_command_type: null,
                last_command_reason: null,
                last_changed_reason: null,
                updated_at: null,
              },
          resources: {
            commands: apiEndpoints.deviceTelemetry.commands.replace(':deviceId', deviceId),
            snapshot: `${apiEndpoints.deviceTelemetry.snapshot.replace(':deviceId', deviceId)}?include_urls=true`,
            default_media: apiEndpoints.deviceTelemetry.defaultMedia.replace(':deviceId', deviceId),
          },
          display: {
            desired_selection: displayState.desired_selection,
            selection_version: displayState.selection_version,
            profile_revision: displayState.profile_revision,
            placement: displayState.placement,
            active_display_key: displayState.active_display_key,
            state: serializeDisplayState(displayState),
          },
        });
      } catch (error) {
        logger.error(error, 'Get desired state error');
        return respondWithError(reply, error);
      }
    }
  );

  // Get pending commands for device (device auth required)
  fastify.get<{ Params: { deviceId: string } }>(
    apiEndpoints.deviceTelemetry.commands,
    {
      schema: {
        description: 'Get pending commands for device (device auth required)',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const deviceId = (request.params as any).deviceId;
        await authenticateDeviceOrThrow(request, deviceId);

        const pendingCommands = await claimDeviceCommands(deviceId);
        recordDeviceCommandClaim('poll', pendingCommands.length);

        logger.info({ deviceId }, 'Fetching pending commands');

        return reply.send({
          commands: pendingCommands.map((command) => ({
            id: command.id,
            type: command.type,
            payload: command.payload,
            delivery_token: command.deliveryToken,
            expires_at: command.expiresAt?.toISOString?.() ?? command.expiresAt ?? null,
            lease_expires_at: command.leaseExpiresAt?.toISOString?.() ?? command.leaseExpiresAt ?? null,
            attempt_count: command.attemptCount,
            timestamp: new Date(command.createdAt).toISOString(),
          })),
        });
      } catch (error) {
        logger.error(error, 'Get commands error');
        return respondWithError(reply, error);
      }
    }
  );

  // Acknowledge command (device auth required)
  fastify.post<{ Params: { deviceId: string; commandId: string }; Body: z.infer<typeof ackCommandSchema> }>(
    apiEndpoints.deviceTelemetry.ackCommand,
    {
      schema: {
        description: 'Acknowledge command execution (device auth required)',
        tags: ['Device Telemetry'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const ackStart = process.hrtime.bigint();
      try {
        const { deviceId, commandId } = request.params as any;
        const ackBody = ackCommandSchema.parse(request.body);
        await authenticateDeviceOrThrow(request, deviceId);

        const acknowledgedAt = new Date();
        const updatedCommand = await acknowledgeDeviceCommand(deviceId, commandId, ackBody);

        logger.info(
          { deviceId, commandId, status: updatedCommand.status, alreadyAcknowledged: updatedCommand.alreadyAcknowledged },
          'Command acknowledged'
        );

        recordDeviceCommandAck(
          updatedCommand.status === 'COMPLETED' || updatedCommand.status === 'ACKED_SUCCESS' ? 'success' : 'failure',
          Number(process.hrtime.bigint() - ackStart) / 1_000_000_000
        );

        return reply.send({
          success: true,
          status: updatedCommand.status,
          already_acknowledged: updatedCommand.alreadyAcknowledged,
          timestamp: acknowledgedAt.toISOString(),
        });
      } catch (error) {
        recordDeviceCommandAck('error', Number(process.hrtime.bigint() - ackStart) / 1_000_000_000);
        logger.error(error, 'Acknowledge command error');
        return respondWithError(reply, error);
      }
    }
  );
}

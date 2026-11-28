import { createHash } from 'node:crypto';
import { and, eq, gt, gte, inArray, isNull, or } from 'drizzle-orm';
import { getDatabase, schema } from '@/db';
import { createDeviceCommandsInTransaction } from '@/services/command-lifecycle-service';
import { lockScreenTargetReferences } from './screen-deletion-guard';
import { getActiveEmergencyForScreen, getLatestPublishByScreenId } from '@/screens/playback';

export type PlaybackRefreshReason =
  'PUBLISH' | 'EMERGENCY' | 'GROUP_MEMBERSHIP' | 'TAKE_DOWN' | 'DEFAULT_MEDIA';

export type PlaybackRefreshCommandBatch = {
  reason: PlaybackRefreshReason;
  screenIds: string[];
  createdBy: string;
  publishId?: string | null;
  snapshotId?: string | null;
  defaultMediaVersion?: string | null;
  emergencyVersion?: string | null;
};

export const REFRESH_COMMAND_DEDUPE_MS = 60_000;

function matchesRefreshTransition(
  payload: unknown,
  params: PlaybackRefreshCommandBatch,
  desiredVersions: {
    snapshotId: string | null | undefined;
    defaultMediaVersion: string | null | undefined;
    emergencyVersion: string | null | undefined;
  }
) {
  if (!payload || typeof payload !== 'object') return false;
  const value = payload as Record<string, unknown>;
  if (value.reason !== params.reason) return false;

  switch (params.reason) {
    case 'PUBLISH':
      return value.snapshot_id === (desiredVersions.snapshotId ?? null);
    case 'EMERGENCY':
      return value.emergency_version === (desiredVersions.emergencyVersion ?? null);
    case 'DEFAULT_MEDIA':
      return value.default_media_version === (desiredVersions.defaultMediaVersion ?? null);
    case 'TAKE_DOWN':
      return value.publish_id === (params.publishId ?? null);
    case 'GROUP_MEMBERSHIP':
      return true;
  }
}

function buildRefreshIdempotencyKey(params: {
  reason: PlaybackRefreshReason;
  transitionVersion: string | null;
}) {
  const digest = createHash('sha256')
    .update(JSON.stringify(params))
    .digest('hex');
  return `refresh:${digest}`;
}

export async function createPlaybackRefreshCommands(params: PlaybackRefreshCommandBatch) {
  const db = getDatabase();
  const resolvedScreenIds = Array.from(new Set((params.screenIds || []).filter(Boolean)));
  const requestedAt = new Date().toISOString();
  const desiredSnapshotId =
    params.reason === 'PUBLISH'
      ? (params.snapshotId ?? null)
      : params.reason === 'TAKE_DOWN'
        ? null
        : undefined;
  const desiredDefaultMediaVersion =
    params.reason === 'DEFAULT_MEDIA' ? (params.defaultMediaVersion ?? requestedAt) : undefined;
  const desiredEmergencyVersion =
    params.reason === 'EMERGENCY' ? (params.emergencyVersion ?? requestedAt) : undefined;

  if (resolvedScreenIds.length === 0) {
    return {
      resolvedScreenIds,
      queuedScreenIds: [] as string[],
      commandsCreated: 0,
    };
  }

  const screenIdsToQueue =
    params.reason === 'TAKE_DOWN' || params.reason === 'DEFAULT_MEDIA'
      ? resolvedScreenIds
      : await (async () => {
          const dedupeCutoff = new Date(Date.now() - REFRESH_COMMAND_DEDUPE_MS);
          const activeLeaseCutoff = new Date(Date.now() - REFRESH_COMMAND_DEDUPE_MS);
          const existingRefreshes = await db
            .select({
              screen_id: schema.deviceCommands.screen_id,
              payload: schema.deviceCommands.payload,
            })
            .from(schema.deviceCommands)
            .where(
              and(
                inArray(schema.deviceCommands.screen_id, resolvedScreenIds as string[]),
                eq(schema.deviceCommands.type, 'REFRESH'),
                or(
                  and(
                    eq(schema.deviceCommands.status, 'PENDING'),
                    gte(schema.deviceCommands.created_at, dedupeCutoff)
                  ),
                  and(
                    eq(schema.deviceCommands.status, 'SENT'),
                    isNull(schema.deviceCommands.acknowledged_at),
                    gte(schema.deviceCommands.claimed_at, activeLeaseCutoff)
                  ),
                  and(
                    eq(schema.deviceCommands.status, 'LEASED'),
                    isNull(schema.deviceCommands.acknowledged_at),
                    gte(schema.deviceCommands.lease_expires_at, activeLeaseCutoff)
                  )
                )
              )
            );

          const blockedScreenIds = new Set(
            existingRefreshes
              .filter((row) =>
                matchesRefreshTransition(row.payload, params, {
                  snapshotId: desiredSnapshotId,
                  defaultMediaVersion: desiredDefaultMediaVersion,
                  emergencyVersion: desiredEmergencyVersion,
                })
              )
              .map((row) => row.screen_id)
          );
          return resolvedScreenIds.filter((screenId) => !blockedScreenIds.has(screenId));
        })();

  if (screenIdsToQueue.length === 0) {
    return {
      resolvedScreenIds,
      queuedScreenIds: [] as string[],
      commandsCreated: 0,
    };
  }

  const transitionVersion =
    params.reason === 'PUBLISH'
      ? desiredSnapshotId ?? params.publishId ?? null
      : params.reason === 'EMERGENCY'
        ? desiredEmergencyVersion ?? null
        : params.reason === 'DEFAULT_MEDIA'
          ? desiredDefaultMediaVersion ?? null
          : params.reason === 'TAKE_DOWN'
            ? params.publishId ?? null
            : null;
  const idempotencyKey = buildRefreshIdempotencyKey({ reason: params.reason, transitionVersion });

  const inserted = await db.transaction(async tx => {
    await lockScreenTargetReferences(tx);
    // A job may run after withdrawal or after B supersedes A. Its payload is
    // a wake-up cause, never permission to reinstall the old snapshot.
    const current = params.reason === 'PUBLISH' || params.reason === 'TAKE_DOWN'
      ? await getLatestPublishByScreenId(screenIdsToQueue, tx as any) : null;
    const emergencyVersions = new Map<string, string | null>();
    if (params.reason === 'EMERGENCY') {
      const active = await tx.select().from(schema.emergencies).where(and(eq(schema.emergencies.is_active, true),
        isNull(schema.emergencies.cleared_at), or(isNull(schema.emergencies.expires_at), gt(schema.emergencies.expires_at, new Date()))));
      const members = await tx.select().from(schema.screenGroupMembers).where(inArray(schema.screenGroupMembers.screen_id, screenIdsToQueue));
      for (const screenId of screenIdsToQueue) {
        const emergency = await getActiveEmergencyForScreen(screenId, { db: tx as any, includeUrls: false, activeEmergencies: active,
          groupIds: members.filter(row => row.screen_id === screenId).map(row => row.group_id) });
        emergencyVersions.set(screenId, emergency?.version ?? null);
      }
    }
    return createDeviceCommandsInTransaction(tx, screenIdsToQueue.map((screenId) => ({
      screenId,
      type: 'REFRESH',
      createdBy: params.createdBy,
      correlationId: params.publishId ?? null,
      idempotencyKey,
      desiredSnapshotId: current ? current.get(screenId)?.snapshot_id ?? null : desiredSnapshotId,
      desiredDefaultMediaVersion,
      desiredEmergencyVersion: params.reason === 'EMERGENCY' ? emergencyVersions.get(screenId) ?? null : desiredEmergencyVersion,
      payload: {
        reason: params.reason,
        publish_id: params.publishId ?? null,
        snapshot_id: params.snapshotId ?? null,
        default_media_version: desiredDefaultMediaVersion ?? null,
        emergency_version: params.reason === 'EMERGENCY' ? emergencyVersions.get(screenId) ?? null : desiredEmergencyVersion ?? null,
        transition_emergency_version: params.reason === 'EMERGENCY' ? desiredEmergencyVersion ?? null : undefined,
        requested_at: requestedAt,
      },
    })),
    { ignoreIdempotencyConflicts: true });
  });

  return {
    resolvedScreenIds,
    queuedScreenIds: inserted.map((command) => command.screen_id),
    commandsCreated: inserted.length,
  };
}

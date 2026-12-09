import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDatabase, schema, type DbExecutor } from '@/db';
import { AppError } from '@/utils/app-error';
import { extractDefaultMediaTargets, isReadyMedia, selectDefaultMediaTargetAssignment } from '@/utils/default-media';
import { resolveAspectRatio } from '@/utils/aspect-ratio';
import { getActiveEmergencyForScreen, getGroupIdsForScreen, getLatestPublishForScreen, filterItemsForScreen } from '@/screens/playback';
import { createScheduleReservationRepository } from '@/db/repositories/schedule-reservation';
import { ordinaryAuthorityEnabled, assertOrdinaryAuthorityReady } from './ordinary-authority-epoch';
import { signPlaybackControl } from './playback-control-receipts';

export type ReportedPublication = { publish_id: string; snapshot_id: string };
type Selection = { kind: 'scheduled'; publish_id: string; snapshot_id: string } |
  { kind: 'default'; media_id: string; version: string } | { kind: 'emergency'; emergency_id: string; version: string } | { kind: 'empty' };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idFromSetting = (value: any): string | null => typeof value === 'string' ? value : typeof value?.media_id === 'string' ? value.media_id : null;

/** Default authority is derived solely from PostgreSQL; URL signing is separate. */
export async function resolveDefaultMediaControl(
  screen: typeof schema.screens.$inferSelect,
  tx: DbExecutor
) {
  const settings = await tx
    .select()
    .from(schema.settings)
    .where(
      inArray(schema.settings.key, [
        'default_media_id',
        'default_media_variants',
        'default_media_targets',
      ])
    );
  const byKey = new Map(settings.map((row) => [row.key, row.value]));
  const targets = extractDefaultMediaTargets(byKey.get('default_media_targets'));
  const variants = byKey.get('default_media_variants') as any;
  const aspect = resolveAspectRatio(screen),
    variant = idFromSetting(variants?.[aspect ?? '']);
  const global = idFromSetting(byKey.get('default_media_id'));
  const ids = [
    ...new Set(
      [...targets.map((row) => row.media_id), variant, global].filter((id): id is string =>
        Boolean(id)
      )
    ),
  ];
  const media = ids.length
    ? await tx.select().from(schema.media).where(inArray(schema.media.id, ids))
    : [];
  const mediaById = new Map(media.map((row) => [row.id, row]));
  const groupIds = await getGroupIdsForScreen(screen.id, tx as any);
  const assignment = selectDefaultMediaTargetAssignment(
    targets.map((row) => ({ ...row, media: mediaById.get(row.media_id) ?? null, media_url: null })),
    {
      screenId: screen.id,
      aspectRatio: aspect,
      groupIds,
    }
  );
  const selected =
    assignment?.media ??
    (variant && isReadyMedia(mediaById.get(variant)) ? mediaById.get(variant)! : null) ??
    (global && isReadyMedia(mediaById.get(global)) ? mediaById.get(global)! : null);
  // Stable storage UUIDs can be upserted by processing. Bind the selection
  // version to the delivered representation, independently of media.updated_at.
  const [ready] = selected?.ready_object_id
    ? await tx
        .select()
        .from(schema.storageObjects)
        .where(eq(schema.storageObjects.id, selected.ready_object_id))
    : [];
  const ready_descriptor = selected
    ? {
        object_id: selected.ready_object_id ?? null,
        sha256: ready?.sha256?.toLowerCase() ?? null,
        size: ready?.size ?? null,
        media_type: selected.type,
        content_type: ready?.content_type ?? null,
      }
    : null;
  const version = hash({
    configuration: settings.map((row) => [row.key, row.value]).sort(),
    media_id: selected?.id ?? null,
    media_updated_at: selected?.updated_at?.toISOString() ?? null,
    ready_representation: ready_descriptor,
  });
  return {
    source: assignment?.media
      ? assignment.target_type
      : selected && selected.id === variant
        ? 'ASPECT_RATIO'
        : selected
          ? 'GLOBAL'
          : 'NONE',
    aspect_ratio: aspect,
    media_id: selected?.id ?? null,
    media: selected,
    media_url: null,
    version,
    ready_descriptor,
  };
}

/** Captures revision + selection together before any optional media hydration. */
export async function capturePlaybackControl(deviceId: string, reported?: ReportedPublication) {
  if (!ordinaryAuthorityEnabled()) return null;
  return getDatabase().transaction(tx => capturePlaybackControlInTransaction(tx, deviceId, reported));
}

/** Worker callers must commit boundary selection and durable wake together. */
export async function capturePlaybackControlInTransaction(tx: DbExecutor, deviceId: string, reported?: ReportedPublication) {
    if (!ordinaryAuthorityEnabled()) return null;
    // Fence selection references against mutations without excluding LIVE
    // readers. The per-screen authority row below serializes revision writes.
    await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('darshan_screen_target_references_v1'))`);
    const witness = await assertOrdinaryAuthorityReady(tx);
    const [screen] = await tx.select().from(schema.screens).where(eq(schema.screens.id, deviceId));
    if (!screen) throw AppError.notFound('Device not registered');
    await tx.insert(schema.playbackAuthority).values({ screen_id: deviceId, revision: 0n }).onConflictDoNothing();
    const [authority] = await tx.select().from(schema.playbackAuthority).where(eq(schema.playbackAuthority.screen_id, deviceId)).for('update');
    const now = new Date();
    const groups = await getGroupIdsForScreen(deviceId, tx as any);
    const latest = await getLatestPublishForScreen(deviceId, tx as any, { now, skipReservationExpiry: true });
    const items = latest ? filterItemsForScreen((latest.payload as any)?.schedule?.items ?? [], deviceId, groups,
      { scheduleId: latest.schedule_id ?? undefined }) : [];
    const active = items.filter((item: any) => Date.parse(item.start_at) <= now.getTime() && Date.parse(item.end_at) > now.getTime());
    const ordinary: Selection | null = latest && active.length ? { kind: 'scheduled', publish_id: latest.publish_id, snapshot_id: latest.snapshot_id } : null;
    const fallback = await resolveDefaultMediaControl(screen, tx);
    const emergency = await getActiveEmergencyForScreen(deviceId, { db: tx as any, includeUrls: false, groupIds: groups });
    const [emergencyRow] = emergency ? await tx.select().from(schema.emergencies).where(eq(schema.emergencies.id, emergency.id)) : [];
    const selection: Selection = emergency ? { kind: 'emergency', emergency_id: emergency.id, version: emergency.version } : ordinary ??
      (fallback.media_id ? { kind: 'default', media_id: fallback.media_id, version: fallback.version } : { kind: 'empty' });
    const upcoming = emergency ? null : await createScheduleReservationRepository().findUpcomingPublishedForScreen(deviceId, now, tx);
    let next = upcoming ? { selection: { kind: 'scheduled', publish_id: upcoming.publish_id!, snapshot_id: upcoming.snapshot_id } as Selection,
      starts_at: upcoming.start_at.toISOString(), ends_at: upcoming.end_at.toISOString() } : null;
    if (!emergency && !next && latest) {
      const item = [...items].filter((item: any) => Date.parse(item.start_at) > now.getTime()).sort((a: any, b: any) => Date.parse(a.start_at) - Date.parse(b.start_at))[0] as any;
      if (item) next = { selection: { kind: 'scheduled', publish_id: latest.publish_id, snapshot_id: latest.snapshot_id }, starts_at: new Date(item.start_at).toISOString(), ends_at: new Date(item.end_at).toISOString() };
    }
    // Ordinary windows cannot revoke an independently selected emergency.
    // Its actual expiry is the next selection boundary; an indefinite alert
    // requires another authenticated control change, not an ordinary timer.
    const boundaries = (emergency ? [emergency.expires_at ? Date.parse(emergency.expires_at) : NaN] :
      [...active.map((item: any) => Date.parse(item.end_at)), next ? Date.parse(next.starts_at) : NaN])
      .filter(value => Number.isFinite(value) && value > now.getTime());
    const boundary = boundaries.length ? new Date(Math.min(...boundaries)).toISOString() : null;
    const fingerprint = hash({ selection, next, boundary, default_version: fallback.version });
    const changed = authority.selection_fingerprint !== fingerprint;
    const [accepted] = await tx.update(schema.playbackAuthority).set({ selection_fingerprint: fingerprint,
      revision: changed ? sql`${schema.playbackAuthority.revision} + 1` : authority.revision,
      next_check_at: new Date(Math.min(now.getTime() + 30_000, boundary ? Date.parse(boundary) : Infinity)), updated_at: now,
    }).where(eq(schema.playbackAuthority.screen_id, deviceId)).returning();
    const unsignedControl = { version: 1 as const, complete: true as const, device_id: deviceId, ...witness,
      revision: accepted.revision.toString(), issued_at: now.toISOString(), valid_until: new Date(now.getTime() + 120_000).toISOString(),
      selection, next_selection: next, next_transition_at: boundary,
      reported_publication: reported ? { ...reported, authorized: ordinary?.kind === 'scheduled' && ordinary.publish_id === reported.publish_id && ordinary.snapshot_id === reported.snapshot_id } : null };
    const control = { ...unsignedControl, receipt_token: signPlaybackControl(unsignedControl) };
    if (Buffer.byteLength(JSON.stringify(control)) > 4096) throw new AppError({ statusCode: 503, code: 'PLAYBACK_CONTROL_BUDGET', message: 'Complete playback control exceeds its bounded representation.' });
    return { control, latest, fallback, emergency, emergencyRow, groups, screen, changed };
}

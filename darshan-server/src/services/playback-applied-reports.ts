import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDatabase, schema, type DbExecutor } from '@/db';
import { lockScreenTargetReferences } from './screen-deletion-guard';

type AppliedReport = {
  screenId: string;
  publishId: string;
  snapshotId: string;
  authMethod: string;
  certificateId?: string;
  runtimeSessionId?: string;
  receivedAt: Date;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Caller passes actual middleware identity, never client auth labels. HTTP v1
 * authenticates identity/transport; it does not sign this report's body. */
export async function recordAuthenticatedAppliedReport(
  input: AppliedReport,
  executor?: DbExecutor
): Promise<{ recorded: boolean; materializedTargets: number }> {
  const ignored = { recorded: false, materializedTargets: 0 };
  if (
    input.authMethod !== 'signature' ||
    !input.certificateId ||
    ![input.certificateId, input.screenId, input.publishId, input.snapshotId].every((value) =>
      uuid.test(value)
    ) ||
    !Number.isFinite(input.receivedAt.getTime())
  )
    return ignored;
  if (!executor)
    return getDatabase().transaction((tx) => recordAuthenticatedAppliedReport(input, tx));
  const tx = executor;
  await tx.execute(sql`SAVEPOINT authenticated_applied_report_guard`);
  await tx.execute(sql`RELEASE SAVEPOINT authenticated_applied_report_guard`);
  await lockScreenTargetReferences(tx);
  const [certificate] = await tx
    .select({ id: schema.deviceCertificates.id })
    .from(schema.deviceCertificates)
    .where(
      and(
        eq(schema.deviceCertificates.id, input.certificateId),
        eq(schema.deviceCertificates.screen_id, input.screenId),
        eq(schema.deviceCertificates.is_revoked, false),
        isNull(schema.deviceCertificates.revoked_at),
        gt(schema.deviceCertificates.expires_at, new Date())
      )
    )
    .for('share');
  const [screen] = await tx
    .select({ id: schema.screens.id })
    .from(schema.screens)
    .where(eq(schema.screens.id, input.screenId));
  if (!certificate || !screen) return ignored;
  const [publication] = await tx
    .select()
    .from(schema.publishes)
    .where(eq(schema.publishes.id, input.publishId))
    .for('share');
  if (!publication || publication.snapshot_id !== input.snapshotId.toLowerCase()) return ignored;
  const runtime =
    input.runtimeSessionId && uuid.test(input.runtimeSessionId) ? input.runtimeSessionId : null;
  const receivedUtc = sql`(${input.receivedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  await tx.execute(sql`INSERT INTO playback_applied_reports(publish_id,snapshot_id,screen_id,first_received_at,last_received_at,
    first_certificate_id,last_certificate_id,first_runtime_session_id,last_runtime_session_id)
    VALUES(${input.publishId},${input.snapshotId},${input.screenId},${receivedUtc},${receivedUtc},${input.certificateId},${input.certificateId},${runtime},${runtime})
    ON CONFLICT(publish_id,snapshot_id,screen_id) DO UPDATE SET
      last_received_at=GREATEST(playback_applied_reports.last_received_at,excluded.last_received_at),
      last_certificate_id=CASE WHEN excluded.last_received_at>=playback_applied_reports.last_received_at THEN excluded.last_certificate_id ELSE playback_applied_reports.last_certificate_id END,
      last_runtime_session_id=CASE WHEN excluded.last_received_at>=playback_applied_reports.last_received_at THEN excluded.last_runtime_session_id ELSE playback_applied_reports.last_runtime_session_id END`);
  if (publication.status !== 'TAKEN_DOWN' && !publication.taken_down_at)
    return { recorded: true, materializedTargets: 0 };
  const operations = await tx
    .select()
    .from(schema.playbackTransitions)
    .where(
      sql`${schema.playbackTransitions.publish_ids} @> ${sql.param([input.publishId])}::uuid[]`
    )
    .limit(2)
    .for('update');
  // Ambiguous/absent legacy business identity requires inventory review. A
  // report cannot invent an operation or resolve a parent's authorization.
  if (operations.length !== 1) return { recorded: true, materializedTargets: 0 };
  const operation = operations[0];
  const [authority] = await tx
    .select()
    .from(schema.playbackAuthority)
    .where(eq(schema.playbackAuthority.screen_id, input.screenId))
    .for('update');
  const generations = [...new Set([0, operation.latest_generation])];
  const added = await tx
    .insert(schema.playbackTransitionTargets)
    .values(
      generations.map((generation) => ({
        operation_id: operation.id,
        screen_id: input.screenId,
        generation,
        required_revision: authority?.revision ?? 0n,
        provenance: ['authenticated_applied_report'],
        status: 'PENDING',
      }))
    )
    .onConflictDoNothing()
    .returning();
  return { recorded: true, materializedTargets: added.length };
}

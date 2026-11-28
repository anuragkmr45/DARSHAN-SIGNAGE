import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, isNull, lte } from 'drizzle-orm';
import { config } from '@/config';
import { getDatabase, schema } from '@/db';
import { assertOrdinaryAuthorityReady, ordinaryAuthorityEnabled } from './ordinary-authority-epoch';

function canonical(value: any): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export function signPlaybackControl(control: Record<string, unknown>): string {
  const { receipt_token: _ignored, ...unsigned } = control;
  return createHmac('sha256', config.JWT_SECRET).update('darshan/ordinary-playback-control/v1\0').update(canonical(unsigned)).digest('base64url');
}
export type PlaybackReceipt = {
  control: Record<string, any>;
  phase: 'CONTROL_ACCEPTED' | 'RENDERER_APPLIED' | 'REPLACEMENT_READY';
  runtime_session_id: string;
  content_epoch: string;
  selection: unknown;
};

/** Authenticated device route only. A command ACK never enters this path. */
export async function acceptPlaybackReceipt(deviceId: string, runtimeSessionId: string | undefined, receipt: PlaybackReceipt) {
  const rejected = { accepted: false, updated_targets: 0 };
  if (!ordinaryAuthorityEnabled() || runtimeSessionId !== receipt.runtime_session_id || !runtimeSessionId ||
      typeof receipt.content_epoch !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(receipt.content_epoch) ||
      Buffer.byteLength(JSON.stringify(receipt.control)) > 4096) return rejected;
  const control = receipt.control;
  if (typeof control.receipt_token !== 'string' || control.device_id !== deviceId || control.version !== 1 || control.complete !== true ||
      typeof control.revision !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(control.revision) ||
      !Number.isFinite(Date.parse(control.issued_at)) || !Number.isFinite(Date.parse(control.valid_until)) ||
      Date.parse(control.issued_at) > Date.now() + 5000 || Date.parse(control.valid_until) < Date.now() ||
      Date.parse(control.valid_until) - Date.parse(control.issued_at) > 120000 ||
      (canonical(control.selection) !== canonical(receipt.selection) &&
        !(receipt.phase === 'RENDERER_APPLIED' && canonical(receipt.selection) === canonical({ kind: 'empty' })))) return rejected;
  const expected = Buffer.from(signPlaybackControl(control));
  const supplied = Buffer.from(control.receipt_token);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return rejected;
  return getDatabase().transaction(async tx => {
    const identity = await assertOrdinaryAuthorityReady(tx);
    if (identity.deployment_id !== control.deployment_id || identity.generation !== control.generation || identity.epoch !== control.epoch) return rejected;
    const [authority] = await tx.select().from(schema.playbackAuthority).where(eq(schema.playbackAuthority.screen_id, deviceId)).for('update');
    if (!authority || BigInt(control.revision) > authority.revision) return rejected;
    const candidates = await tx.select({ target: schema.playbackTransitionTargets, operation: schema.playbackTransitions })
      .from(schema.playbackTransitionTargets).innerJoin(schema.playbackTransitions, eq(schema.playbackTransitionTargets.operation_id, schema.playbackTransitions.id))
      .where(and(eq(schema.playbackTransitionTargets.screen_id, deviceId),
        lte(schema.playbackTransitionTargets.required_revision, BigInt(control.revision)),
        inArray(schema.playbackTransitionTargets.status, receipt.phase === 'CONTROL_ACCEPTED' ? ['PENDING'] :
          receipt.phase === 'RENDERER_APPLIED' ? ['PENDING', 'CONTROL_ACCEPTED'] : ['PENDING', 'CONTROL_ACCEPTED', 'RENDERER_APPLIED']),
        receipt.phase === 'REPLACEMENT_READY' ? isNull(schema.playbackTransitionTargets.replacement_ready_at) : undefined))
      .orderBy(schema.playbackTransitionTargets.created_at, schema.playbackTransitionTargets.operation_id).limit(100);
    let updated = 0;
    for (const { target, operation } of candidates) {
      // A superseding authority receipt is evidence only when its exact rendered
      // selection excludes every publication withdrawn by this operation.
      if (control.selection?.kind === 'scheduled' && operation.publish_ids.includes(control.selection.publish_id)) continue;
      if (receipt.phase === 'CONTROL_ACCEPTED' && target.status !== 'PENDING') continue;
      const renderer = receipt.phase === 'RENDERER_APPLIED';
      await tx.insert(schema.playbackTransitionReceipts).values({ operation_id: target.operation_id, screen_id: deviceId,
        generation: target.generation, phase: receipt.phase, authority_generation: BigInt(identity.generation),
        authority_epoch: identity.epoch, authority_revision: BigInt(control.revision), runtime_session_id: runtimeSessionId,
        content_epoch: receipt.content_epoch, selection: receipt.selection, observed_at: new Date(),
      }).onConflictDoNothing();
      await tx.update(schema.playbackTransitionTargets).set({
        status: renderer || target.status === 'RENDERER_APPLIED' ? 'RENDERER_APPLIED' : 'CONTROL_ACCEPTED',
        control_accepted_at: target.control_accepted_at ?? new Date(),
        ...(renderer ? { renderer_applied_at: target.renderer_applied_at ?? new Date() } : {}),
        ...(receipt.phase === 'REPLACEMENT_READY' ? { replacement_ready_at: target.replacement_ready_at ?? new Date() } : {}),
      }).where(and(eq(schema.playbackTransitionTargets.operation_id, target.operation_id),
        eq(schema.playbackTransitionTargets.screen_id, deviceId), eq(schema.playbackTransitionTargets.generation, target.generation)));
      updated++;
    }
    return { accepted: true, updated_targets: updated };
  });
}

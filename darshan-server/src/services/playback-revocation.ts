import { createPrivateKey, createSign, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { config } from '@/config';
import { getDatabase, schema } from '@/db';
import { assertOrdinaryAuthorityReady } from './ordinary-authority-epoch';
import { lockScreenTargetReferences } from './screen-deletion-guard';

/** A durable negative fact, never a selection, lease, or permission to continue. */
export async function readPlaybackRevocation(deviceId: string, publishId: string, snapshotId: string) {
  return getDatabase().transaction(async tx => {
    await lockScreenTargetReferences(tx);
    const witness = await assertOrdinaryAuthorityReady(tx);
    const [publication] = await tx.select({ status: schema.publishes.status }).from(schema.publishes)
      .where(and(eq(schema.publishes.id, publishId), eq(schema.publishes.snapshot_id, snapshotId)));
    if (publication?.status !== 'TAKEN_DOWN') return null;
    const [authority] = await tx.select({ revision: schema.playbackAuthority.revision }).from(schema.playbackAuthority)
      .where(eq(schema.playbackAuthority.screen_id, deviceId));
    if (!authority) return null;
    const proof = { version: 1 as const, device_id: deviceId, ...witness,
      revision: authority.revision.toString(), publish_id: publishId, snapshot_id: snapshotId, revoked: true as const };
    const key = createPrivateKey(readFileSync(config.CA_KEY_PATH));
    if (!new X509Certificate(readFileSync(config.CA_CERT_PATH)).checkPrivateKey(key)) throw new Error('Playback revocation signing key mismatch');
    const signer = createSign('RSA-SHA256');
    signer.update('darshan/playback-revocation/v1\0' + JSON.stringify([1, deviceId, witness.deployment_id,
      witness.generation, witness.epoch, proof.revision, publishId, snapshotId, true]));
    signer.end();
    return { ...proof, signature_algorithm: 'RSA-SHA256' as const, signature: signer.sign(key, 'base64') };
  });
}

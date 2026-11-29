import { X509Certificate, verify } from 'crypto'
import type { AuthorityWatermark, PlaybackRevocation } from '../../common/playback-control'
export type { PlaybackRevocation } from '../../common/playback-control'
export function playbackRevocationBytes(proof: Omit<PlaybackRevocation, 'signature' | 'signature_algorithm'>): Buffer {
  return Buffer.from('darshan/playback-revocation/v1\0' + JSON.stringify([1, proof.device_id, proof.deployment_id,
    proof.generation, proof.epoch, proof.revision, proof.publish_id, proof.snapshot_id, true]), 'utf8')
}
export function validatePlaybackRevocation(value: unknown, context: {
  deviceId: string; deploymentId: string; publishId: string; snapshotId: string
  watermark?: AuthorityWatermark; caCertificate: string | Buffer
}): PlaybackRevocation {
  const proof = value as PlaybackRevocation
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  const decimal = /^(0|[1-9][0-9]{0,38})$/
  const keys = new Set(['version', 'device_id', 'deployment_id', 'generation', 'epoch', 'revision', 'publish_id', 'snapshot_id', 'revoked', 'signature_algorithm', 'signature'])
  if (!proof || typeof proof !== 'object' || Buffer.byteLength(JSON.stringify(proof), 'utf8') > 8192 ||
    Object.keys(proof).some(key => !keys.has(key)) || proof.version !== 1 || proof.revoked !== true ||
    proof.device_id !== context.deviceId || proof.deployment_id !== context.deploymentId ||
    proof.publish_id !== context.publishId || proof.snapshot_id !== context.snapshotId ||
    !uuid.test(proof.device_id) || !uuid.test(proof.publish_id) || !uuid.test(proof.snapshot_id) || !uuid.test(proof.epoch) ||
    typeof proof.generation !== 'string' || typeof proof.revision !== 'string' || !decimal.test(proof.generation) || !decimal.test(proof.revision) ||
    proof.signature_algorithm !== 'RSA-SHA256' || typeof proof.signature !== 'string' || proof.signature.length > 2048 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(proof.signature)) throw new Error('Invalid negative playback authority')
  if (context.watermark && (proof.generation !== context.watermark.generation || proof.epoch !== context.watermark.epoch ||
    BigInt(proof.revision) < BigInt(context.watermark.revision))) throw new Error('Stale negative playback authority')
  const signature = Buffer.from(proof.signature, 'base64')
  const key = new X509Certificate(context.caCertificate).publicKey
  if (signature.toString('base64') !== proof.signature || key.asymmetricKeyType !== 'rsa' ||
    !verify('RSA-SHA256', playbackRevocationBytes(proof), key, signature)) throw new Error('Invalid negative playback authority signature')
  return proof
}

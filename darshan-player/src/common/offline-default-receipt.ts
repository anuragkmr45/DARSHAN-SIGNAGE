import { createHash } from 'crypto'
import type { AuthorityWatermark } from './playback-control'
import type { DefaultMediaResponse } from './types'
import { immutableMediaDescriptor } from './media-integrity'

/** This permits only a previously accepted default. It is never a lease. */
export interface OfflineDefaultReceipt {
  schemaVersion: 1
  identitySha256: string
  authority: AuthorityWatermark
  mediaId: string
  version: string
  definitionSha256: string
}
export const OFFLINE_DEFAULT_RECEIPT_FILE = '.offline-default-receipt-v1.json'

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sha = /^[a-f0-9]{64}$/
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const decimal = /^(0|[1-9][0-9]{0,38})$/
export function sameDefaultAuthority(a?: AuthorityWatermark, b?: AuthorityWatermark): boolean {
  return Boolean(a && b && typeof a.generation === 'string' && typeof a.epoch === 'string' && typeof a.revision === 'string' &&
    decimal.test(a.generation) && uuid.test(a.epoch) && decimal.test(a.revision) &&
    a.generation === b.generation && a.epoch === b.epoch && a.revision === b.revision)
}

export function defaultDefinitionSha256(value: DefaultMediaResponse): string | undefined {
  const media = value.media, descriptor = immutableMediaDescriptor(media)
  if (!media || media.type === 'WEBPAGE' || !descriptor || !uuid.test(value.media_id ?? '') ||
    media.id !== value.media_id || typeof value.version !== 'string' || value.version.length < 1 || value.version.length > 255) return undefined
  // URLs and physical paths expire or relocate; neither can authorize bytes.
  return hash([value.source, value.aspect_ratio ?? null, value.media_id, value.version,
    media.type, media.content_type, descriptor.sha256, descriptor.size])
}

export function makeOfflineDefaultReceipt(identitySha256: string, authority: AuthorityWatermark,
  value: DefaultMediaResponse): OfflineDefaultReceipt | undefined {
  const definitionSha256 = defaultDefinitionSha256(value)
  if (!sha.test(identitySha256) || !sameDefaultAuthority(authority, authority) || !definitionSha256) return undefined
  return { schemaVersion: 1, identitySha256, authority: { generation: authority.generation, epoch: authority.epoch, revision: authority.revision },
    mediaId: value.media_id!, version: value.version!, definitionSha256 }
}

export function matchesOfflineDefaultReceipt(value: unknown, identitySha256: string,
  authority: AuthorityWatermark | undefined, payload: DefaultMediaResponse): value is OfflineDefaultReceipt {
  if (!isOfflineDefaultReceipt(value)) return false
  const receipt = value
  return receipt.identitySha256 === identitySha256 &&
    sameDefaultAuthority(receipt.authority, authority) && receipt.mediaId === payload.media_id && receipt.version === payload.version &&
    receipt.definitionSha256 === defaultDefinitionSha256(payload)
}

export function isOfflineDefaultReceipt(value: unknown): value is OfflineDefaultReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const receipt = value as OfflineDefaultReceipt
  return Object.keys(receipt).sort().join(',') === 'authority,definitionSha256,identitySha256,mediaId,schemaVersion,version' &&
    Boolean(receipt.authority) && Object.keys(receipt.authority).sort().join(',') === 'epoch,generation,revision' &&
    receipt.schemaVersion === 1 && sha.test(receipt.identitySha256) && sha.test(receipt.definitionSha256) &&
    uuid.test(receipt.mediaId) && typeof receipt.version === 'string' && receipt.version.length > 0 && receipt.version.length <= 255 &&
    sameDefaultAuthority(receipt.authority, receipt.authority)
}

export type PlaybackSelection =
  | { kind: 'scheduled'; publish_id: string; snapshot_id: string }
  | { kind: 'default'; media_id: string; version: string }
  | { kind: 'emergency'; emergency_id: string; version: string }
  | { kind: 'empty' }

export interface PlaybackControl {
  version: 1; complete: true; device_id: string; deployment_id: string
  generation: string; epoch: string; revision: string; issued_at: string; valid_until: string
  selection: PlaybackSelection
  next_selection: null | { selection: PlaybackSelection; starts_at: string; ends_at: string }
  next_transition_at: string | null
  reported_publication: null | { publish_id: string; snapshot_id: string; authorized: boolean }
  receipt_token?: string
}
export interface PlaybackReceipt {
  control: PlaybackControl
  phase: 'CONTROL_ACCEPTED' | 'RENDERER_APPLIED' | 'REPLACEMENT_READY'
  runtime_session_id: string
  content_epoch: string
  selection: PlaybackSelection
}
export interface RendererAuthorityRequest { requestId: string; contentEpoch: string }
export interface RendererAuthorityObservation extends RendererAuthorityRequest {
  selection: PlaybackSelection; ready: boolean; itemId?: string; mediaId?: string; renderToken?: string
}
export function isPlaybackSelection(value: unknown): value is PlaybackSelection { return selection(value) }
export interface AuthorityWatermark { generation: string; epoch: string; revision: string }
export interface PlaybackRevocation extends AuthorityWatermark {
  version: 1; device_id: string; deployment_id: string; publish_id: string; snapshot_id: string; revoked: true
  signature_algorithm: 'RSA-SHA256'; signature: string
}
export function playbackSelectionKey(value: PlaybackSelection): string {
  switch (value.kind) {
    case 'scheduled': return JSON.stringify([value.kind, value.publish_id, value.snapshot_id])
    case 'default': return JSON.stringify([value.kind, value.media_id, value.version])
    case 'emergency': return JSON.stringify([value.kind, value.emergency_id, value.version])
    case 'empty': return 'empty'
  }
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const decimal = /^(0|[1-9][0-9]{0,38})$/
const opaque = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 255
function selection(value: any): value is PlaybackSelection {
  if (!value || typeof value !== 'object') return false
  switch (value.kind) {
    case 'scheduled': return uuid.test(value.publish_id) && uuid.test(value.snapshot_id)
    case 'default': return uuid.test(value.media_id) && opaque(value.version)
    case 'emergency': return uuid.test(value.emergency_id) && opaque(value.version)
    case 'empty': return true
    default: return false
  }
}
const utcTime = (value: unknown): value is string => typeof value === 'string' && /Z$/.test(value) && Number.isFinite(Date.parse(value))

/** Pure validation: callers must bind this authenticated response to its own request. */
export function validatePlaybackControl(value: unknown, context: {
  deviceId: string; deploymentId?: string; reported?: { publish_id: string; snapshot_id: string }
  previous?: AuthorityWatermark; requestElapsedMs: number; nowMs: number
}): { control: PlaybackControl; leaseRemainingMs: number } {
  if (!value || typeof value !== 'object' || Buffer.byteLength(JSON.stringify(value), 'utf8') > 32768) throw new Error('Invalid playback control budget')
  const c = value as PlaybackControl
  if (c.receipt_token !== undefined && (typeof c.receipt_token !== 'string' || c.receipt_token.length > 256 || c.receipt_token.length < 32)) throw new Error('Invalid receipt token')
  if (c.version !== 1 || c.complete !== true || c.device_id !== context.deviceId || !opaque(c.deployment_id) ||
    (context.deploymentId && c.deployment_id !== context.deploymentId) || typeof c.generation !== 'string' || typeof c.revision !== 'string' || !decimal.test(c.generation) || !decimal.test(c.revision) ||
    !uuid.test(c.epoch) || !selection(c.selection) || !utcTime(c.issued_at) || !utcTime(c.valid_until)) throw new Error('Invalid playback control')
  if (c.next_selection !== null && (!c.next_selection || !selection(c.next_selection.selection) || !utcTime(c.next_selection.starts_at) ||
    !utcTime(c.next_selection.ends_at) || Date.parse(c.next_selection.ends_at) <= Date.parse(c.next_selection.starts_at))) throw new Error('Invalid next selection')
  if (c.next_transition_at !== null && !utcTime(c.next_transition_at)) throw new Error('Invalid boundary')
  if (context.reported) {
    if (!c.reported_publication || c.reported_publication.publish_id !== context.reported.publish_id ||
      c.reported_publication.snapshot_id !== context.reported.snapshot_id || typeof c.reported_publication.authorized !== 'boolean' ||
      !uuid.test(c.reported_publication.publish_id) || !uuid.test(c.reported_publication.snapshot_id)) throw new Error('Reported publication mismatch')
    if (!c.reported_publication.authorized && c.selection.kind === 'scheduled' && c.selection.publish_id === context.reported.publish_id &&
      c.selection.snapshot_id === context.reported.snapshot_id) throw new Error('Contradictory playback control')
  } else if (c.reported_publication !== null) throw new Error('Unsolicited publication control')
  const old = context.previous
  if (old && (BigInt(c.generation) < BigInt(old.generation) || (c.generation === old.generation &&
    (c.epoch !== old.epoch || BigInt(c.revision) < BigInt(old.revision))))) throw new Error('Stale playback authority')
  const validity = Date.parse(c.valid_until) - Date.parse(c.issued_at)
  if (!Number.isFinite(context.requestElapsedMs) || context.requestElapsedMs < 0 || context.requestElapsedMs > 10000 ||
    validity <= 0 || validity > 120000 || Math.abs(context.nowMs - Date.parse(c.issued_at)) > context.requestElapsedMs + 5000) throw new Error('Expired playback authority')
  const leaseRemainingMs = Math.min(validity - context.requestElapsedMs - 5000, Date.parse(c.valid_until) - context.nowMs - 5000, 120000)
  if (leaseRemainingMs <= 0) throw new Error('Expired playback authority')
  return { control: c, leaseRemainingMs }
}

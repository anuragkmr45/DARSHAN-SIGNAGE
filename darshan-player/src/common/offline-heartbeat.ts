import type { PlayerStatus } from './types'

/** Show the last acknowledged heartbeat, never a fabricated current timestamp. */
export function offlineHeartbeatLabel(
  status: PlayerStatus,
  format: (date: Date) => string = (date) => date.toLocaleString()
): string | undefined {
  if (!['PAIRED_RUNTIME', 'OFFLINE_USING_LAST_VALID_PAIRING', 'SOFT_RECOVERY'].includes(status.state)) return undefined
  if (status.online && status.backendAvailable !== false) return undefined
  const timestamp = status.lastHeartbeatAt ? Date.parse(status.lastHeartbeatAt) : NaN
  return `Last heartbeat: ${Number.isFinite(timestamp) ? format(new Date(timestamp)) : 'unavailable'}`
}

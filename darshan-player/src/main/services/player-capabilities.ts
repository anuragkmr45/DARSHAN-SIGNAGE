import type { AppConfig, PlayerCapabilities } from '../../common/types'
import { developmentLiveCapability } from '../live-development-profile'

/** Production opt-in uses the installed runtime and authenticated declaration;
 * no development marker or weakened transport is needed or accepted. */
export function productionLiveCapability(config: AppConfig): boolean {
  if (config.runtime.mode !== 'production' || config.livePlayback?.enabled !== true || config.transportTls?.strictCertificateValidation !== true) return false
  try {
    const api = new URL(config.apiBase), socket = new URL(config.wsUrl)
    return api.protocol === 'https:' && socket.protocol === 'wss:' &&
      [api, socket].every(url => !url.username && !url.password && !url.search && !url.hash)
  } catch { return false }
}

/** The same current declaration travels over authenticated REST and HELLO.
 * Keep sending the no-LIVE declaration after disabling the gate so the server
 * cannot retain a capability from an earlier configuration indefinitely. */
export function buildPlayerCapabilities(config: AppConfig, env: NodeJS.ProcessEnv = process.env): PlayerCapabilities {
  return {
    commands: ['REFRESH', 'REFRESH_SCHEDULE', 'RESYNC', 'REBOOT', 'SCREENSHOT', 'TAKE_SCREENSHOT', 'CLEAR_CACHE', 'PING'],
    screenshot: true, log_upload: true, offline_startup: true, background_push: false,
    features: ['message_emergency_v1', 'webcontents_view_v1', 'pdf_page_selection_v1',
      ...(productionLiveCapability(config) || developmentLiveCapability(config, env) ? ['live_broadcast_v1'] : [])],
  }
}

import type { BrowserWindow, IpcMainEvent } from 'electron'
import { isPlaybackSelection, type PlaybackControl, type RendererAuthorityObservation } from '../../../common/playback-control'
import type { ContentOwner } from './content-owner'

export type PendingAuthorityObservation = { requestId: string; contentEpoch: string; senderId: number; control: PlaybackControl; key: string; lastObservation?: string }

/** Reopen the retained main process without racing initial window/service setup. */
export function restoreOrCreateMainWindow(deps: {
  getWindow: () => BrowserWindow | null
  canCreate: () => boolean
  createWindow: () => void
}): void {
  const window = deps.getWindow()
  if (window && !window.isDestroyed() && window.isMinimized()) window.restore()
  const current = deps.getWindow()
  if (current && !current.isDestroyed()) current.focus()
  else if (deps.canCreate()) deps.createWindow()
}

/** Ordinary withdrawal disposal, bound to the exact current window/epoch. */
export function createOrdinaryDisposalHandler(deps: {
  getWindow: () => BrowserWindow | null
  owner: ContentOwner
  hasCurrentRendererEvidence: (epoch: string) => boolean
  acknowledgeDisposal: (control: PlaybackControl, epoch: string) => boolean
  sendHeartbeat: () => Promise<unknown>
  recoverWindow: (window: BrowserWindow) => void
  onError: (error: unknown) => void
}): (control: PlaybackControl | undefined) => Promise<void> {
  return async control => {
    try {
      const window = deps.getWindow()
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return
      const disposed = deps.owner.disposeRenderer(window, 1500, 'ordinary')
      const epoch = deps.owner.getEpoch()
      const accepted = await disposed
      if (window !== deps.getWindow() || window.isDestroyed() || window.webContents.isDestroyed()) return
      if (!accepted) {
        // A newer ordinary disposal owns its own ACK/deadline. Security's
        // blocked epoch is different: it cancels IPC without clearing pixels.
        if (deps.owner.getEpoch() !== epoch && deps.owner.getOwner() !== 'blocked') return
        if (deps.owner.getOwner() === 'live-fallback') return
        // A current renderer observation may already prove the old surface is
        // gone even when this particular disposal ACK did not arrive. A new
        // blocked epoch alone (e.g. security expiry) proves no such clearance.
        if (deps.hasCurrentRendererEvidence(deps.owner.getEpoch())) return
        if (deps.owner.getOwner() !== 'blocked') deps.owner.advance('blocked')
        deps.recoverWindow(window)
        return
      }
      if (deps.owner.getEpoch() !== epoch) return
      window.webContents.setAudioMuted(false)
      if (control && deps.acknowledgeDisposal(control, epoch)) await deps.sendHeartbeat()
    } catch (error) { deps.onError(error) }
  }
}

/** Revalidate the actual window after every asynchronous service boundary. */
export function createAuthorityObservationHandler(deps: {
  getWindow: () => BrowserWindow | null
  getPending: () => PendingAuthorityObservation | undefined
  owner: ContentOwner
  loadSnapshot: () => Promise<{ acknowledgeRendererSelection: (control: PlaybackControl, epoch: string, selection: RendererAuthorityObservation['selection'], ready: boolean) => boolean }>
  loadDefault: () => Promise<{ getCurrent: () => { media_id?: string | null; version?: string | null } }>
  matchesItem: (observation: RendererAuthorityObservation) => boolean
  sendHeartbeat: () => Promise<unknown>
  onError: (error: unknown) => void
}): (event: IpcMainEvent, value: unknown) => Promise<void> {
  return async (event, value) => {
    try {
      const window = deps.getWindow()
      const pending = deps.getPending()
      const current = () => !!window && window === deps.getWindow() && !window.isDestroyed() && !window.webContents.isDestroyed() &&
        event.sender === window.webContents && deps.getPending() === pending && !!pending && deps.owner.accepts(event.sender.id, pending.contentEpoch)
      if (!pending || !value || typeof value !== 'object' || !current()) return
      const observation = value as RendererAuthorityObservation
      if (pending.senderId !== event.sender.id || observation.requestId !== pending.requestId || observation.contentEpoch !== pending.contentEpoch ||
        !isPlaybackSelection(observation.selection) || typeof observation.ready !== 'boolean' ||
        Object.keys(observation).some(key => !['requestId', 'contentEpoch', 'selection', 'ready', 'itemId', 'mediaId', 'renderToken'].includes(key))) return
      const snapshot = await deps.loadSnapshot()
      if (!current()) return
      if (observation.selection.kind === 'scheduled' || observation.selection.kind === 'emergency') {
        if (!deps.matchesItem(observation)) return
      } else if (observation.selection.kind === 'default') {
        const service = await deps.loadDefault()
        if (!current()) return
        const actual = service.getCurrent()
        if (actual.media_id !== observation.selection.media_id || actual.version !== observation.selection.version) return
      }
      if (!current()) return
      const key = JSON.stringify([observation.selection, observation.ready, observation.renderToken])
      if (pending.lastObservation === key) return
      if (!snapshot.acknowledgeRendererSelection(pending.control, observation.contentEpoch, observation.selection, observation.ready)) return
      pending.lastObservation = key
      await deps.sendHeartbeat()
    } catch (error) { deps.onError(error) }
  }
}

/** Stale window events cannot revoke a replacement renderer's content owner. */
export function fenceLostRenderer(window: BrowserWindow, current: BrowserWindow | null, owner: ContentOwner, clearPending: () => void): boolean {
  if (window !== current) return false
  clearPending()
  owner.advance('blocked')
  return true
}

export function registerRendererWindowLifecycle(window: BrowserWindow, deps: {
  getWindow: () => BrowserWindow | null
  owner: ContentOwner
  clearPending: () => void
  onClosed: () => void
  onCrash: (details: Electron.RenderProcessGoneDetails) => void
}): void {
  window.on('closed', () => {
    if (fenceLostRenderer(window, deps.getWindow(), deps.owner, deps.clearPending)) deps.onClosed()
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    if (fenceLostRenderer(window, deps.getWindow(), deps.owner, deps.clearPending)) deps.onCrash(details)
  })
}

export function scheduleRendererRestart(delay: number, deps: {
  getWindow: () => BrowserWindow | null
  clearWindow: () => void
  createWindow: () => void
  retireImmediately?: boolean
}): NodeJS.Timeout {
  const expectedWindow = deps.getWindow()
  // Retirement is a main-process operation, independent of the hung renderer
  // and restart backoff. Keep muted withdrawn pixels off-screen while waiting.
  if (deps.retireImmediately && expectedWindow && expectedWindow === deps.getWindow() && !expectedWindow.isDestroyed()) expectedWindow.hide()
  return setTimeout(() => {
    const window = deps.getWindow()
    if (window !== expectedWindow) return
    if (window) { window.destroy(); deps.clearWindow() }
    deps.createWindow()
  }, delay)
}

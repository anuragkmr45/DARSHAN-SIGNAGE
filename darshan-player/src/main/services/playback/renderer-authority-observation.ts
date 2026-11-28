import type { BrowserWindow, IpcMainEvent } from 'electron'
import { isPlaybackSelection, type PlaybackControl, type RendererAuthorityObservation } from '../../../common/playback-control'
import type { ContentOwner } from './content-owner'

export type PendingAuthorityObservation = { requestId: string; contentEpoch: string; senderId: number; control: PlaybackControl; key: string; lastObservation?: string }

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

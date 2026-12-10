/**
 * Default Media Player - Render CMS fallback content in renderer
 */

import type { DefaultMediaResponse, DefaultMediaItem } from '../common/types'
import type { PlaybackSelection } from '../common/playback-control'
import { createPdfPlaybackElement } from './pdf-playback'
import {
  resolveDefaultMediaSource,
  teardownDefaultMediaElementTree,
  type DisposableDefaultMediaNode,
} from './default-media-helpers'

export { resolveDefaultMediaSource, teardownDefaultMediaElementTree } from './default-media-helpers'

export function createNoContentAssignedElement(): HTMLElement {
  const container = document.createElement('div')
  container.className = 'darshan-standby'

  const artwork = document.createElement('img')
  artwork.className = 'darshan-standby-artwork'
  artwork.src = './standby-artwork.svg'
  artwork.alt = ''
  artwork.draggable = false

  const logo = document.createElement('div')
  logo.className = 'darshan-standby-name'
  logo.textContent = 'DARSHAN'

  const message = document.createElement('div')
  message.className = 'darshan-standby-message'
  message.textContent = 'No content assigned'

  container.appendChild(artwork)
  container.appendChild(logo)
  container.appendChild(message)
  return container
}

export interface DefaultMediaPlayerOptions {
  getContentEpoch?: () => string | undefined
  debugOverlay?: boolean
  onRefreshRequested?: (reason: string) => void
  onReadinessChanged?: () => void
  onLog?: (level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void
}

export class DefaultMediaPlayer {
  private container: HTMLElement
  private content: HTMLElement
  private debugOverlay: HTMLElement
  private statusOverlay: HTMLElement
  private current: DefaultMediaResponse = { media_id: null, media: null }
  private visible = false
  private retryTimer?: number
  private retryAttempt = 0
  private debugEnabled = false
  private onRefreshRequested?: (reason: string) => void
  private lastMediaKey?: string
  private renderGeneration = 0
  private ready = false
  private onReadinessChanged?: () => void

  constructor(container: HTMLElement, options: DefaultMediaPlayerOptions = {}) {
    this.container = container
    this.onRefreshRequested = options.onRefreshRequested
    this.onReadinessChanged = options.onReadinessChanged
    this.debugEnabled = options.debugOverlay === true

    this.content = document.createElement('div')
    this.content.style.position = 'absolute'
    this.content.style.top = '0'
    this.content.style.left = '0'
    this.content.style.width = '100%'
    this.content.style.height = '100%'
    this.content.style.display = 'flex'
    this.content.style.alignItems = 'center'
    this.content.style.justifyContent = 'center'

    this.statusOverlay = document.createElement('div')
    this.statusOverlay.style.position = 'absolute'
    this.statusOverlay.style.bottom = '24px'
    this.statusOverlay.style.right = '24px'
    this.statusOverlay.style.padding = '10px 16px'
    this.statusOverlay.style.borderRadius = '999px'
    this.statusOverlay.style.background = 'rgba(255, 255, 255, 0.12)'
    this.statusOverlay.style.fontSize = '12px'
    this.statusOverlay.style.fontWeight = '600'
    this.statusOverlay.style.letterSpacing = '0.08em'
    this.statusOverlay.style.textTransform = 'uppercase'
    this.statusOverlay.style.display = 'none'

    this.debugOverlay = document.createElement('div')
    this.debugOverlay.style.position = 'absolute'
    this.debugOverlay.style.bottom = '24px'
    this.debugOverlay.style.left = '24px'
    this.debugOverlay.style.padding = '10px 14px'
    this.debugOverlay.style.borderRadius = '10px'
    this.debugOverlay.style.background = 'rgba(0, 0, 0, 0.6)'
    this.debugOverlay.style.fontSize = '12px'
    this.debugOverlay.style.fontWeight = '600'
    this.debugOverlay.style.letterSpacing = '0.04em'
    this.debugOverlay.style.display = this.debugEnabled ? 'block' : 'none'

    this.container.appendChild(this.content)
    this.container.appendChild(this.statusOverlay)
    this.container.appendChild(this.debugOverlay)
  }

  setDebugOverlayEnabled(enabled: boolean): void {
    this.debugEnabled = enabled
    this.debugOverlay.style.display = enabled ? 'block' : 'none'
  }

  getInstalledPlayback(): { selection: PlaybackSelection; ready: boolean } {
    if (!this.visible) return { selection: { kind: 'empty' }, ready: true }
    if (this.ready && this.current.media_id && this.current.media && this.current.version) {
      return { selection: { kind: 'default', media_id: this.current.media_id, version: this.current.version }, ready: true }
    }
    return { selection: { kind: 'empty' }, ready: this.ready && !this.current.media_id }
  }

  setMedia(payload: DefaultMediaResponse | null | undefined): void {
    this.current = payload && typeof payload === 'object' ? payload : { media_id: null, media: null }
    const nextKey = this.current.media
      ? `${this.current.media.id}:${this.current.media.fallback_media_revision || ''}:${this.current.media.media_url || ''}:${this.current.media.fallback_media_url || ''}:${this.current.media.source_url || ''}`
      : 'none'
    if (nextKey !== this.lastMediaKey) {
      this.lastMediaKey = nextKey
      this.resetRetry()
    }

    if (this.visible) {
      this.render()
    }
  }

  show(): void {
    if (this.visible) {
      return
    }
    this.visible = true
    this.container.style.display = 'flex'
    this.render()
  }

  hide(): void {
    if (!this.visible) {
      return
    }
    this.visible = false
    this.container.style.display = 'none'
    this.clearContent()
    this.hideStatus()
    this.clearRetryTimer()
  }

  private render(): void {
    this.clearContent()

    const media = this.current.media
    if (!media) {
      this.renderIdle()
      this.updateDebugOverlay(null)
      return
    }

    let element: HTMLElement
    switch (media.type) {
      case 'IMAGE':
        element = this.renderImage(media)
        break
      case 'VIDEO':
        element = this.renderVideo(media)
        break
      case 'DOCUMENT':
        element = this.renderDocument(media)
        break
      default:
        element = this.renderUnsupported(media)
        break
    }

    this.content.appendChild(element)
    this.updateDebugOverlay(media)
  }

  private renderImage(media: DefaultMediaItem): HTMLElement {
    const generation = this.renderGeneration
    const source = resolveDefaultMediaSource(media)
    const img = document.createElement('img')
    img.src = source || ''
    img.style.width = '100%'
    img.style.height = '100%'
    img.style.objectFit = 'contain'
    img.style.background = '#000'

    img.onload = () => {
      if (!this.visible || generation !== this.renderGeneration || this.content.firstChild !== img) return
      this.markHealthy()
    }

    img.onerror = () => {
      if (!this.visible || generation !== this.renderGeneration) return
      this.handlePlaybackError('image-error')
    }

    return img
  }

  private renderVideo(media: DefaultMediaItem): HTMLElement {
    const generation = this.renderGeneration
    const source = resolveDefaultMediaSource(media)
    const video = document.createElement('video')
    video.src = source || ''
    video.autoplay = true
    video.loop = true
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.style.width = '100%'
    video.style.height = '100%'
    video.style.objectFit = 'contain'

    video.onloadeddata = () => {
      if (!this.visible || generation !== this.renderGeneration || this.content.firstChild !== video) return
      void video.play().then(() => {
        if (this.visible && generation === this.renderGeneration && this.content.firstChild === video) this.markHealthy()
      }).catch(() => {
        if (this.visible && generation === this.renderGeneration) this.handlePlaybackError('video-play-error')
      })
    }

    video.onerror = () => {
      if (!this.visible || generation !== this.renderGeneration) return
      this.handlePlaybackError('video-error')
    }

    return video
  }

  private renderDocument(media: DefaultMediaItem): HTMLElement {
    if (this.isPdf(media)) {
      const source = resolveDefaultMediaSource(media)
      const pdf = createPdfPlaybackElement(source)
      const generation = this.renderGeneration
      pdf.addEventListener('darshan-pdf-rendered', () => {
        if (this.visible && generation === this.renderGeneration && this.content.firstChild === pdf) this.markHealthy()
      }, { once: true })
      pdf.addEventListener('darshan-pdf-error', () => {
        if (this.visible && generation === this.renderGeneration) this.handlePlaybackError('pdf-error')
      }, { once: true })
      return pdf
    }

    return this.renderUnsupported(media)
  }

  private renderUnsupported(media: DefaultMediaItem): HTMLElement {
    const container = document.createElement('div')
    container.style.display = 'flex'
    container.style.flexDirection = 'column'
    container.style.alignItems = 'center'
    container.style.justifyContent = 'center'
    container.style.width = '100%'
    container.style.height = '100%'
    container.style.background = '#000'
    container.style.color = '#fff'
    container.style.textAlign = 'center'

    const title = document.createElement('div')
    title.textContent = 'Document playback not implemented yet'
    title.style.fontSize = '24px'
    title.style.fontWeight = '600'
    title.style.marginBottom = '12px'

    const subtitle = document.createElement('div')
    subtitle.textContent = this.getDocumentLabel(media)
    subtitle.style.fontSize = '16px'
    subtitle.style.opacity = '0.8'

    container.appendChild(title)
    container.appendChild(subtitle)

    this.resetRetry()
    this.hideStatus()

    return container
  }

  private renderIdle(): void {
    if (this.current.media_id || (this.current.source && this.current.source !== 'NONE')) {
      const unavailable = document.createElement('div')
      unavailable.className = 'darshan-default-unavailable'
      const title = document.createElement('h1')
      title.textContent = 'Content unavailable'
      const guidance = document.createElement('p')
      guidance.textContent = 'The assigned default content could not be loaded. Contact your DARSHAN administrator.'
      unavailable.append(title, guidance)
      this.content.appendChild(unavailable)
      this.hideStatus()
      return
    }

    this.content.appendChild(createNoContentAssignedElement())
    this.markHealthy()
  }

  private isPdf(media: DefaultMediaItem): boolean {
    const contentType = media.content_type?.toLowerCase() || media.source_content_type?.toLowerCase() || ''
    if (contentType.includes('pdf')) {
      return true
    }

    return [media.local_url, media.media_url, media.fallback_media_url].some(
      (value) => typeof value === 'string' && /\.pdf(\?|#|$)/i.test(value)
    )
  }

  private getDocumentLabel(media: DefaultMediaItem): string {
    const name = media.name || 'Untitled document'
    const type = media.content_type || media.source_content_type || media.type
    return `${name} (${type})`
  }

  private updateDebugOverlay(media: DefaultMediaItem | null): void {
    if (!this.debugEnabled) {
      return
    }

    if (!media) {
      this.debugOverlay.textContent = 'DEFAULT MEDIA: none'
      return
    }

    this.debugOverlay.textContent = `DEFAULT MEDIA: ${media.name} (${media.type})`
  }

  private clearContent(): void {
    this.renderGeneration++
    this.ready = false
    while (this.content.firstChild) {
      teardownDefaultMediaElementTree(this.content.firstChild as DisposableDefaultMediaNode)
    }
    this.onReadinessChanged?.()
  }

  private handlePlaybackError(reason: string): void {
    this.showStatus('Reconnecting...')
    this.scheduleRefresh(reason)
  }

  private scheduleRefresh(reason: string): void {
    if (this.retryTimer) {
      return
    }

    const delay = Math.min(30000, 1000 * Math.pow(2, this.retryAttempt))
    this.retryAttempt = Math.min(this.retryAttempt + 1, 6)

    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = undefined
      if (this.onRefreshRequested) {
        this.onRefreshRequested(reason)
      }
    }, delay)
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      window.clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
  }

  private resetRetry(): void {
    this.retryAttempt = 0
    this.clearRetryTimer()
  }

  private showStatus(message: string): void {
    this.statusOverlay.textContent = message
    this.statusOverlay.style.display = 'block'
  }

  private hideStatus(): void {
    this.statusOverlay.style.display = 'none'
  }

  private markHealthy(): void {
    this.ready = true
    this.resetRetry()
    this.hideStatus()
    this.onReadinessChanged?.()
  }
}

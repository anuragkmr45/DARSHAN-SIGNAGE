import type { PairingCodeRequest, PlayerPresentationSnapshot, PlayerStatus } from '../common/types'
import type { DisplayProfileV1 } from '../common/display-profile'
import './types'

class PairingScreen {
  private pairingCodeElement: HTMLElement | null = null
  private pairingTitleElement: HTMLElement | null = null
  private pairingInstructionsElement: HTMLElement | null = null
  private pairingExpiryElement: HTMLElement | null = null
  private hostnameElement: HTMLElement | null = null
  private refreshButton: HTMLButtonElement | null = null
  private completeButton: HTMLButtonElement | null = null
  private statusElement: HTMLElement | null = null
  private diagnosticsList: HTMLElement | null = null
  private pairingScreenElement: HTMLElement | null = null
  private deviceIdElement: HTMLElement | null = null
  private deviceLabelInput: HTMLInputElement | null = null
  private resolutionElement: HTMLElement | null = null
  private modelElement: HTMLElement | null = null
  private recoveryOverlay: HTMLElement | null = null
  private recoveryTitle: HTMLElement | null = null
  private recoveryReason: HTMLElement | null = null
  private recoveryMeta: HTMLElement | null = null
  private recoveryRetryButton: HTMLButtonElement | null = null
  private recoveryRepairButton: HTMLButtonElement | null = null
  private connectivityBanner: HTMLElement | null = null
  private countdownTimer?: number
  private pairingCountdown?: { remainingMs: number; receivedAt: number }
  private refreshInFlight = false
  private labelEdited = false
  private currentStatus: PlayerStatus | null = null
  private latestPresentationRevision = -1
  private currentDisplay: DisplayProfileV1 | undefined
  private viewportFrame?: number
  private layoutObserver?: ResizeObserver
  private lastViewportSignature = ''
  private diagnosticsInFlight = false
  private diagnosticsGeneration = 0
  private diagnosticsDisposed = false
  private diagnosticsTimer?: number
  private diagnosticsContext = ''

  constructor() {
    this.initializeElements()
    this.installViewportReporting()
    this.setupEventListeners()
    this.populateDeviceInfo().catch((error) => {
      console.error('[Pairing] Failed to populate device info', error)
    })
    this.bootstrap().catch((error) => {
      console.error('[Pairing] Bootstrap failed', error)
    })
    this.runDiagnostics().catch((error) => {
      console.error('[Pairing] Diagnostics failed', error)
    })
    this.diagnosticsTimer = window.setInterval(() => { void this.runDiagnostics() }, 15000)
    window.addEventListener('beforeunload', () => {
      this.diagnosticsDisposed = true
      this.diagnosticsGeneration++
      window.clearInterval(this.diagnosticsTimer)
    }, { once: true })
  }

  private initializeElements(): void {
    this.pairingScreenElement = document.getElementById('pairing-screen')
    this.pairingTitleElement = document.getElementById('pairing-title')
    this.pairingInstructionsElement = document.getElementById('pairing-instructions')
    this.pairingCodeElement = document.getElementById('pairing-code')
    this.pairingExpiryElement = document.getElementById('pairing-expiry')
    this.hostnameElement = document.getElementById('pairing-hostname')
    this.refreshButton = document.getElementById('pairing-refresh') as HTMLButtonElement
    this.completeButton = document.getElementById('pairing-complete') as HTMLButtonElement
    this.statusElement = document.getElementById('pairing-status')
    this.diagnosticsList = document.getElementById('diagnostics-list')
    this.deviceIdElement = document.getElementById('pairing-device-id')
    this.deviceLabelInput = document.getElementById('device-label') as HTMLInputElement
    this.resolutionElement = document.getElementById('device-resolution')
    this.modelElement = document.getElementById('device-model')
    this.recoveryOverlay = document.getElementById('recovery-overlay')
    this.recoveryTitle = document.getElementById('recovery-title')
    this.recoveryReason = document.getElementById('recovery-reason')
    this.recoveryMeta = document.getElementById('recovery-meta')
    this.recoveryRetryButton = document.getElementById('recovery-retry') as HTMLButtonElement
    this.recoveryRepairButton = document.getElementById('recovery-repair') as HTMLButtonElement
    this.connectivityBanner = document.getElementById('connectivity-banner')
  }

  private setupEventListeners(): void {
    this.deviceLabelInput?.addEventListener('input', () => { this.labelEdited = true })
    this.refreshButton?.addEventListener('click', async () => {
      if (this.refreshInFlight) return
      this.refreshInFlight = true
      if (this.refreshButton) this.refreshButton.disabled = true
      try {
        await window.darshan.playerAction('refresh-pairing', this.buildPairingRequestPayload())
      } finally {
        this.refreshInFlight = false
        if (this.refreshButton) this.refreshButton.disabled = false
      }
    })

    this.completeButton?.addEventListener('click', () => {
      void window.darshan.completePairing()
    })

    this.recoveryRetryButton?.addEventListener('click', () => {
      void window.darshan.playerAction('retry-recovery')
    })

    this.recoveryRepairButton?.addEventListener('click', () => {
      void window.darshan.playerAction('re-pair', this.buildPairingRequestPayload())
    })
  }

  private async bootstrap(): Promise<void> {
    // Subscribe first so an OTP replacement cannot be missed while the
    // renderer is fetching its initial state.
    window.darshan.onPlayerPresentation((presentation) => this.applyPresentation(presentation))
    const initialPresentation = await window.darshan.getPlayerPresentation()
    this.applyPresentation(initialPresentation)
    const appConfig = await window.darshan.getConfig()
    document.body.dataset['runtimeMode'] = appConfig.runtime.mode
    this.scheduleViewportReport()
  }

  private applyPresentation(presentation: PlayerPresentationSnapshot): void {
    if (!presentation || !presentation.status || presentation.revision < this.latestPresentationRevision) {
      return
    }

    this.latestPresentationRevision = presentation.revision
    this.currentDisplay = presentation.display
    this.render(presentation.status)
    const context = `${presentation.status.state}:${presentation.status.pairingCode || ''}`
    if (context !== this.diagnosticsContext) {
      this.diagnosticsContext = context
      this.diagnosticsGeneration++
      void this.runDiagnostics()
    }
  }

  private async populateDeviceInfo(): Promise<void> {
    const info = await window.darshan.getDeviceInfo()
    if (this.deviceLabelInput && info && typeof info === 'object') {
      const hostname = (info as { hostname?: string }).hostname || ''
      this.deviceLabelInput.value = hostname
      if (this.hostnameElement) this.hostnameElement.textContent = hostname || 'Unavailable'
    }

    this.renderDisplayInfo()

    if (this.modelElement && info && typeof info === 'object') {
      const typedInfo = info as { platform?: string; arch?: string }
      this.modelElement.textContent = `${typedInfo.platform || 'Unknown'} ${typedInfo.arch || ''}`.trim()
    }
  }

  private render(status: PlayerStatus): void {
    this.currentStatus = status
    document.body.dataset['playerState'] = status.state
    this.renderPairingState(status)
    this.renderRecoveryState(status)
    this.renderConnectivity(status)
    this.renderSharedFields(status)
    this.renderDisplayInfo()
    this.startCountdowns()
    this.scheduleViewportReport()
  }

  private installViewportReporting(): void {
    const observe = () => this.scheduleViewportReport()
    window.addEventListener('resize', observe, { passive: true })
    this.layoutObserver = new ResizeObserver(observe)
    this.layoutObserver.observe(document.documentElement)
  }

  private scheduleViewportReport(): void {
    if (this.viewportFrame !== undefined) window.cancelAnimationFrame(this.viewportFrame)
    this.viewportFrame = window.requestAnimationFrame(() => {
      this.viewportFrame = undefined
      const root = document.documentElement
      const pairing = this.pairingScreenElement
      const width = Math.max(1, Math.round(window.innerWidth))
      const height = Math.max(1, Math.round(window.innerHeight))
      const initialDensity: 'FULL' | 'COMPACT' | 'MINIMAL' =
        width < 600 || height < 460 ? 'MINIMAL' : width < 900 || height < 720 ? 'COMPACT' : 'FULL'
      if (pairing) pairing.dataset['density'] = initialDensity
      // Re-evaluate after density rules take effect. If that first measure
      // overflows, force the minimal surface and take a second measure before
      // reporting an unfit kiosk. This avoids publishing a transient result
      // while CSS is still applying.
      window.requestAnimationFrame(() => {
        const publishMeasurement = (density: 'FULL' | 'COMPACT' | 'MINIMAL') => {
          const overflowing = root.scrollHeight > height + 1 || root.scrollWidth > width + 1
          const payload = {
            width_css_px: width,
            height_css_px: height,
            device_pixel_ratio: window.devicePixelRatio || 1,
            density,
            conformant: !overflowing,
            omitted_regions: density === 'MINIMAL' ? ['DIAGNOSTICS', 'OPERATOR_CONTROLS'] : [],
          }
          const signature = JSON.stringify(payload)
          if (signature !== this.lastViewportSignature) {
            this.lastViewportSignature = signature
            window.darshan.reportViewport(payload)
          }
        }
        const initiallyOverflowing = root.scrollHeight > height + 1 || root.scrollWidth > width + 1
        if (initiallyOverflowing && initialDensity !== 'MINIMAL') {
          if (pairing) pairing.dataset['density'] = 'MINIMAL'
          window.requestAnimationFrame(() => publishMeasurement('MINIMAL'))
          return
        }
        publishMeasurement(initialDensity)
      })
    })
  }

  private renderPairingState(status: PlayerStatus): void {
    const showConfigurationRequired =
      status.state === 'BOOT' &&
      typeof status.error === 'string' &&
      status.error.toLowerCase().includes('configuration required')
    const showPairing =
      showConfigurationRequired || ['TIME_SYNC_WAITING', 'PAIRING_PENDING', 'PAIRING_CONFIRMED', 'PAIRING_COMPLETING'].includes(status.state)

    this.pairingScreenElement?.classList.toggle('hidden', !showPairing)
    if (this.pairingScreenElement) {
      this.pairingScreenElement.dataset['configurationRequired'] = String(showConfigurationRequired)
    }
    if (this.pairingTitleElement) {
      this.pairingTitleElement.textContent = status.state === 'TIME_SYNC_WAITING' ? 'Waiting for site time' : showConfigurationRequired ? 'Player setup required' : 'Connect this screen'
    }
    if (this.pairingInstructionsElement) {
      this.pairingInstructionsElement.textContent = showConfigurationRequired
        ? 'Ask your DARSHAN administrator to correct this player’s configuration, then restart it.'
        : 'In DARSHAN CMS, open Screens, choose Pair Device, and enter this code.'
    }

    if (!showPairing) {
      return
    }

    if (status.state === 'TIME_SYNC_WAITING') {
      this.updatePairingCode('------')
      this.setPairingCountdown(undefined)
      this.showStatus(status.error || 'Waiting for site time synchronization. Retrying automatically.', 'error')
      if (this.pairingInstructionsElement) this.pairingInstructionsElement.textContent = 'The configured local time source must be healthy before pairing or playback can resume. Identity is preserved; retry is automatic.'
      if (this.refreshButton) this.refreshButton.disabled = false
      this.enableCompleteButton(false)
      return
    }

    if (showConfigurationRequired) {
      this.updatePairingCode('------')
      this.setPairingCountdown(undefined)
      this.showStatus(status.error || 'Backend IP configuration is required before pairing.', 'error')
      if (this.refreshButton) {
        this.refreshButton.disabled = true
      }
      this.enableCompleteButton(false)
      return
    }

    if (this.refreshButton) {
      this.refreshButton.disabled = this.refreshInFlight
    }

    this.updatePairingCode(status.pairingCode || '------')
    this.setPairingCountdown(status.pairingRemainingMs)

    switch (status.state) {
      case 'PAIRING_PENDING':
        this.showStatus(status.error || 'Waiting for admin approval...', '')
        this.enableCompleteButton(false)
        break
      case 'PAIRING_CONFIRMED':
        this.showStatus(status.error || 'Pairing confirmed. Provisioning credentials...', 'success')
        this.enableCompleteButton(true)
        break
      case 'PAIRING_COMPLETING':
        this.showStatus(status.error || 'Completing pairing...', '')
        this.enableCompleteButton(false)
        break
      default:
        this.enableCompleteButton(false)
        break
    }
  }

  private renderRecoveryState(status: PlayerStatus): void {
    const showRecovery = status.state === 'RECOVERY_REQUIRED' || status.state === 'HARD_RECOVERY'
    this.recoveryOverlay?.classList.toggle('hidden', !showRecovery)

    if (!showRecovery) {
      return
    }

    if (this.recoveryTitle) {
      this.recoveryTitle.textContent = status.state === 'HARD_RECOVERY' ? 'Fresh Pairing Required' : 'Recovery Required'
    }

    if (this.recoveryReason) {
      this.recoveryReason.textContent =
        status.recoveryReason || status.error || 'Runtime authentication requires attention.'
    }

    if (this.recoveryRetryButton) {
      this.recoveryRetryButton.disabled = status.state === 'HARD_RECOVERY'
    }

    if (this.recoveryMeta) {
      if (status.state === 'HARD_RECOVERY' && status.hardRecoveryDeadlineAt) {
        this.recoveryMeta.textContent = this.formatDeadline(status.hardRecoveryDeadlineAt, 'Fresh pairing starts in')
      } else if (status.lastHeartbeatAt) {
        this.recoveryMeta.textContent = `Last heartbeat: ${new Date(status.lastHeartbeatAt).toLocaleString()}`
      } else {
        this.recoveryMeta.textContent = 'Playback continues from cached content when available.'
      }
    }
  }

  private renderConnectivity(status: PlayerStatus): void {
    if (!this.connectivityBanner) {
      return
    }

    const runtime = ['PAIRED_RUNTIME', 'OFFLINE_USING_LAST_VALID_PAIRING', 'SOFT_RECOVERY'].includes(status.state)
    const disconnected = status.online === false || status.backendAvailable === false
    const authorizedDefault = status.mode === 'default' && status.offlineDefaultAllowed === true
    const brandedEmpty = status.mode === 'empty' || (
      status.mode === 'offline' && status.offlineDefaultAllowed !== true && status.securityLock?.locked === true &&
      ['PAIRED_RUNTIME', 'OFFLINE_USING_LAST_VALID_PAIRING'].includes(status.state)
    )
    if (runtime && disconnected && (authorizedDefault || brandedEmpty)) {
      // The public surface already shows the accepted default or branded empty
      // state and last acknowledged heartbeat. Keep operational lock reasons in
      // status/diagnostics; this does not change content authorization.
      this.connectivityBanner.classList.add('hidden')
      return
    }

    if (status.state === 'BOOT') {
      this.connectivityBanner.textContent = status.error || 'Starting player...'
      this.connectivityBanner.classList.remove('hidden')
      return
    }

    if (status.state === 'BOOTSTRAP_AUTH' || status.state === 'TIME_SYNC_WAITING') {
      this.connectivityBanner.textContent = status.error || 'Validating device pairing with backend...'
      this.connectivityBanner.classList.remove('hidden')
      return
    }

    if (status.state === 'LOCAL_IDENTITY_PRESENT') {
      this.connectivityBanner.textContent = status.error || 'Pairing validation required before playback can start.'
      this.connectivityBanner.classList.remove('hidden')
      return
    }

    if (status.state === 'OFFLINE_USING_LAST_VALID_PAIRING') {
      this.connectivityBanner.textContent =
        status.error || 'Backend unavailable. Playback continues from last validated pairing.'
      this.connectivityBanner.classList.remove('hidden')
      return
    }

    if (status.state === 'SOFT_RECOVERY') {
      this.connectivityBanner.textContent =
        status.error || 'Backend unavailable. Retrying while cached playback continues.'
      this.connectivityBanner.classList.remove('hidden')
      return
    }

    if (status.backendAvailable === false && status.state === 'PAIRED_RUNTIME') {
      this.connectivityBanner.textContent = 'Backend unavailable. Playback continues from cached content.'
      this.connectivityBanner.classList.remove('hidden')
      return
    }

    this.connectivityBanner.classList.add('hidden')
  }

  private renderSharedFields(status: PlayerStatus): void {
    if (this.hostnameElement && status.hostname) {
      this.hostnameElement.textContent = status.hostname
      if (this.deviceLabelInput && !this.labelEdited) this.deviceLabelInput.value = status.hostname
    }
    if (this.deviceIdElement) {
      this.deviceIdElement.textContent = status.deviceId || '-'
    }
  }

  private renderDisplayInfo(): void {
    if (!this.resolutionElement) return
    const output = this.currentDisplay?.output
    if (!output) {
      this.resolutionElement.textContent = 'Detecting display'
      return
    }
    const { width, height } = output.estimated_backing_px
    const placement = this.currentDisplay?.placement === 'VERIFIED' ? '' : ' · unverified'
    this.resolutionElement.textContent = `${width} × ${height}${placement}`
  }

  private buildPairingRequestPayload(): Partial<PairingCodeRequest> {
    if (this.labelEdited && document.body.dataset['runtimeMode'] === 'dev') {
      return { device_label: this.deviceLabelInput?.value?.trim() || undefined }
    }
    return {}
  }

  private updatePairingCode(code: string): void {
    if (!this.pairingCodeElement) return
    this.pairingCodeElement.textContent = code.split('').join(' ')
  }

  private setPairingCountdown(remainingMs?: number): void {
    this.pairingCountdown = remainingMs === undefined
      ? undefined
      : { remainingMs, receivedAt: performance.now() }
    this.drawPairingCountdown()
  }

  private drawPairingCountdown(): void {
    if (!this.pairingExpiryElement) return
    if (!this.pairingCountdown) {
      this.pairingExpiryElement.textContent = 'Checking expiry with server...'
      return
    }
    const remainingMs = Math.max(0, this.pairingCountdown.remainingMs -
      (performance.now() - this.pairingCountdown.receivedAt))
    if (remainingMs <= 0) {
      this.pairingExpiryElement.textContent = 'Expired; checking server...'
      return
    }
    const totalSeconds = Math.floor(remainingMs / 1000)
    this.pairingExpiryElement.textContent =
      `Expires in ${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`
  }

  private startCountdowns(): void {
    if (this.countdownTimer) {
      window.clearInterval(this.countdownTimer)
      this.countdownTimer = undefined
    }

    this.countdownTimer = window.setInterval(() => {
      if (!this.currentStatus) {
        return
      }
      this.drawPairingCountdown()
      if (
        this.recoveryMeta &&
        this.currentStatus.state === 'HARD_RECOVERY' &&
        this.currentStatus.hardRecoveryDeadlineAt
      ) {
        this.recoveryMeta.textContent = this.formatDeadline(
          this.currentStatus.hardRecoveryDeadlineAt,
          'Fresh pairing starts in'
        )
      }
    }, 1000)
  }

  private formatDeadline(deadline: string, prefix: string): string {
    const target = Date.parse(deadline)
    if (Number.isNaN(target)) {
      return `${prefix} --:--`
    }

    const remainingMs = target - Date.now()
    if (remainingMs <= 0) {
      return `${prefix} 0:00`
    }

    const totalSeconds = Math.floor(remainingMs / 1000)
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = totalSeconds % 60
    return `${prefix} ${minutes}:${seconds.toString().padStart(2, '0')}`
  }

  private showStatus(message: string, type: 'success' | 'error' | ''): void {
    if (!this.statusElement) return
    this.statusElement.textContent = message
    this.statusElement.className = `pairing-status ${type}`
  }

  private enableCompleteButton(enabled: boolean): void {
    if (!this.completeButton) return
    this.completeButton.disabled = !enabled
  }

  private async runDiagnostics(): Promise<void> {
    if (!this.diagnosticsList || this.diagnosticsDisposed || this.diagnosticsInFlight) return
    this.diagnosticsInFlight = true
    const generation = this.diagnosticsGeneration

    try {
      const diagnostics = await window.darshan.getDiagnostics()
      if (this.diagnosticsDisposed || generation !== this.diagnosticsGeneration) return
      const items: string[] = []
      items.push(this.createDiagnosticItem('Hostname', diagnostics.hostname || 'Unknown', true))
      items.push(
        this.createDiagnosticItem('IP Address', diagnostics.ipAddresses?.join(', ') || diagnostics.ipAddress, true)
      )
      items.push(
        this.createDiagnosticItem(
          'DNS Resolution',
          diagnostics.dnsResolution ? 'OK' : 'Failed',
          diagnostics.dnsResolution ?? false
        )
      )
      items.push(
        this.createDiagnosticItem(
          'API Reachable',
          diagnostics.apiReachable ? 'OK' : 'Failed',
          diagnostics.apiReachable ?? false
        )
      )
      if (typeof diagnostics.latency === 'number') {
        items.push(this.createDiagnosticItem('Latency', `${diagnostics.latency}ms`, true))
      }
      if (diagnostics.sampledAt) {
        items.push(this.createDiagnosticItem('Measured at', diagnostics.sampledAt, true))
      }
      if (!diagnostics.apiReachable && diagnostics.apiError) {
        items.push(this.createDiagnosticItem('API result', diagnostics.apiError, false))
      }
      this.diagnosticsList.innerHTML = items.join('')
    } catch {
      if (!this.diagnosticsDisposed && generation === this.diagnosticsGeneration) {
        this.diagnosticsList.innerHTML = '<li>Failed to run diagnostics; retrying automatically</li>'
      }
    } finally {
      this.diagnosticsInFlight = false
      // A newer pairing/recovery state invalidates an older measurement. Join
      // the existing call, then measure again instead of publishing stale data.
      if (!this.diagnosticsDisposed && generation !== this.diagnosticsGeneration) void this.runDiagnostics()
    }
  }

  private createDiagnosticItem(label: string, value: string, status: boolean): string {
    const indicator = status ? 'online' : 'offline'
    const escape = (text: string) => String(text ?? '').replace(/[&<>"']/g,
      (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
    return `
      <li>
        <span><span class="status-indicator ${indicator}"></span>${escape(label)}:</span>
        <span>${escape(value)}</span>
      </li>
    `
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    new PairingScreen()
  })
} else {
  new PairingScreen()
}

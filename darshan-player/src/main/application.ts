/**
 * Main process entry point for DARSHAN Player
 * Orchestrates all services and manages application lifecycle
 */

console.log('=== DARSHAN Player Starting ===')
console.log('NODE_ENV:', process.env['NODE_ENV'])
console.log('__dirname:', __dirname)

import { app, BrowserWindow, Menu, powerMonitor } from 'electron'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { getConfigManager } from '../common/config'
import { getLogger } from '../common/logger'
import {
  redactUrlForDiagnostics,
  redactUrlOrPathForDiagnostics,
  sanitizeLogPayloadForDiagnostics,
} from '../common/redaction'
import { ExponentialBackoff } from '../common/utils'
import type { ActiveSlotPlayback, AppConfig, PlayerPresentationSnapshot, PlayerStatus } from '../common/types'
import type { PlaybackProgressIdentity } from '../common/playback-policy'
import { parseOperatorCommand, runOperatorCommand } from './cli'
import { getRuntimeMode, getRuntimeWindowPolicy } from './runtime-mode'
import { ensureAutostartRegistration } from './services/autostart'
import { getSecurePlaybackGuard } from './services/secure-playback-guard'
import { randomUUID } from 'crypto'
import { playbackSelectionKey, type PlaybackControl } from '../common/playback-control'
import { createAuthorityObservationHandler, createOrdinaryDisposalHandler, registerRendererWindowLifecycle, restoreOrCreateMainWindow, scheduleRendererRestart } from './services/playback/renderer-authority-observation'
import { registerNormalProfileAutostart } from './live-development-profile'
import { getDisplayManager } from './services/display-manager'
import { RendererReadinessGate } from './services/renderer-readiness-gate'
import { getPlaybackEngine } from './services/playback/playback-engine'
import { getContentOwner } from './services/playback/content-owner'
import { getPlayerFlow } from './services/player-flow'
import { getProofOfPlayService } from './services/pop-service'
import { getCacheManager } from './services/cache/cache-manager'
import { getTelemetryService } from './services/telemetry/telemetry-service'

console.log('Initializing logger...')
const logger = getLogger('main')
console.log('Logger initialized')
const config = getConfigManager()
const operatorCommand = parseOperatorCommand(process.argv)
let previousLiveConfig = config.getConfig()

config.onChange((nextConfig) => {
  getPlayerFlow().reconfigureLive(previousLiveConfig, nextConfig)
  previousLiveConfig = nextConfig
  applyConfigToNetworkClients(nextConfig)
  void applyConfigToPowerManager(nextConfig)
  broadcastConfigUpdate(nextConfig)
})

// Single instance lock
const gotTheLock = operatorCommand ? true : app.requestSingleInstanceLock()

if (!gotTheLock) {
  console.warn('DARSHAN Player is already running. Exiting this second instance.')
  logger.warn('Another instance is already running. Exiting.')
  app.quit()
} else if (!operatorCommand) {
  app.on('second-instance', () => {
    logger.warn('Attempted to start second instance')
    restoreOrCreateMainWindow({ getWindow: () => mainWindow, canCreate: () => initialStartupFinished && app.isReady(), createWindow })
  })
}

let mainWindow: BrowserWindow | null = null
const restartBackoff = new ExponentialBackoff(1000, 60000, 10)
// The renderer reports its first measured viewport through the preload bridge.
// A bounded fallback is required for a crashed/old renderer, but normal kiosk
// startup must not expose a partially laid out pairing or recovery surface.
const RENDERER_LAYOUT_ACK_TIMEOUT_MS = 5_000
let lastBlockedInputLogAt = 0
let startupConfigError: string | null = null
let lastReportedActiveSlots = new Map<string, ActiveSlotPlayback>()
let requestRendererAuthorityObservation = (): void => {}
let authorityObservation: { requestId: string; contentEpoch: string; senderId: number; control: PlaybackControl; key: string; lastObservation?: string } | undefined
getContentOwner().on('invalidated', () => {
  const slots = lastReportedActiveSlots
  lastReportedActiveSlots = new Map()
  for (const id of slots.keys()) getProofOfPlayService().recordEnd(id, false)
  getCacheManager().replaceNowPlaying([])
  getTelemetryService().clearCurrentPlayback()
  queueMicrotask(() => requestRendererAuthorityObservation())
})
let servicesInitialized = false
let initialStartupFinished = false
let readyToShowWindow: BrowserWindow | null = null
let rendererLayoutAcknowledgedWindow: BrowserWindow | null = null
const rendererReadinessGate = new RendererReadinessGate<BrowserWindow>()
let rendererLayoutAckTimer: NodeJS.Timeout | undefined

function restorePlaybackAfterRendererLoad(window: BrowserWindow | undefined): void {
  if (!window || window.isDestroyed() || mainWindow !== window) return

  void import('./services/player-flow.js')
    .then(({ getPlayerFlow }) => {
      if (mainWindow === window && !window.isDestroyed()) {
        getPlayerFlow().initialize(window)
      }
    })
    .catch((error) => {
      rendererReadinessGate.releaseClaim(window)
      logger.error({ error }, 'Failed to restore playback after renderer load')
    })
}

function clearRendererLayoutAckTimer(): void {
  if (rendererLayoutAckTimer) clearTimeout(rendererLayoutAckTimer)
  rendererLayoutAckTimer = undefined
}

function showWindowAfterRendererLayout(window: BrowserWindow, source: 'viewport-ack' | 'safe-timeout'): void {
  if (window.isDestroyed() || readyToShowWindow !== window) return
  clearRendererLayoutAckTimer()
  readyToShowWindow = null
  window.show()
  logger.info({ source }, 'Main window shown after kiosk layout gate')
  restartBackoff.reset()
}

function buildStartupConfigStatus(): PlayerStatus {
  return {
    state: 'BOOT',
    mode: 'offline',
    online: false,
    deviceId: config.getConfig().deviceId || undefined,
    backendAvailable: false,
    error: startupConfigError || 'Backend configuration is required before this player can pair or start playback.',
  }
}

function buildStartupPresentationSnapshot(): PlayerPresentationSnapshot {
  return {
    revision: 0,
    status: buildStartupConfigStatus(),
    display: getDisplayManager().getProfile(),
  }
}

function broadcastPlayerStatus(status: PlayerStatus): void {
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('player-status', status)
      win.webContents.send('player-presentation', { revision: 0, status, display: getDisplayManager().getProfile() })
    }
  })
}

function shouldHardenDebugSurfaces(appConfig?: AppConfig): boolean {
  const runtimeMode = appConfig ? getRuntimeMode(appConfig) : undefined
  return (
    app.isPackaged || process.env['NODE_ENV'] === 'production' || runtimeMode === 'production' || runtimeMode === 'qa'
  )
}

function isDevToolsShortcut(input: Electron.Input): boolean {
  const key = String(input.key || '').toLowerCase()
  const code = String(input.code || '').toLowerCase()
  const commandOrControl = Boolean(input.control || input.meta)

  if (key === 'f12' || code === 'f12') {
    return true
  }

  if (commandOrControl && input.shift && (key === 'i' || key === 'j' || key === 'c')) {
    return true
  }

  if (commandOrControl && (key === 'u' || key === 'r')) {
    return true
  }

  return false
}

function applyDebugSurfacePolicy(window: BrowserWindow, appConfig: AppConfig): void {
  if (!shouldHardenDebugSurfaces(appConfig)) {
    return
  }

  window.setMenuBarVisibility(false)
  window.removeMenu()
  window.webContents.setIgnoreMenuShortcuts(true)

  window.webContents.on('context-menu', (event) => {
    event.preventDefault()
  })

  window.webContents.on('devtools-opened', () => {
    logger.warn('Blocked DevTools opening in production runtime')
    window.webContents.closeDevTools()
  })

  window.webContents.on('before-input-event', (event, input) => {
    if (isDevToolsShortcut(input)) {
      logger.warn(
        {
          key: input.key,
          code: input.code,
          control: input.control,
          shift: input.shift,
          alt: input.alt,
          meta: input.meta,
        },
        'Blocked DevTools or source-view shortcut in production runtime'
      )
      event.preventDefault()
    }
  })
}

function resolveSafeCachedPdfPath(source: string): string | null {
  try {
    const parsed = new URL(source)
    if (parsed.protocol !== 'file:') {
      return null
    }

    const filePath = path.resolve(fileURLToPath(parsed))
    if (!filePath.toLowerCase().endsWith('.pdf')) {
      return null
    }

    const mediaCacheRoot = path.resolve(config.getConfig().cache.path, 'media')
    if (filePath !== mediaCacheRoot && !filePath.startsWith(`${mediaCacheRoot}${path.sep}`)) {
      return null
    }

    return filePath
  } catch {
    return null
  }
}

function getAppIconPath(): string | undefined {
  const electronProcess = process as NodeJS.Process & { resourcesPath?: string }
  const candidates = [
    electronProcess.resourcesPath ? path.join(electronProcess.resourcesPath, 'icon.png') : undefined,
    path.join(app.getAppPath(), 'resources', 'icon.png'),
    path.join(process.cwd(), 'resources', 'icon.png'),
  ].filter((candidate): candidate is string => Boolean(candidate))

  return candidates.find((candidate) => {
    try {
      return fs.existsSync(candidate)
    } catch {
      return false
    }
  })
}

function broadcastConfigUpdate(nextConfig?: AppConfig): void {
  const payload = nextConfig || config.getConfig()
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('config:changed', payload)
    }
  })
}

function applyConfigToNetworkClients(nextConfig: AppConfig): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getHttpClient } = require('./services/network/http-client')
    const httpClient = getHttpClient()
    if (typeof httpClient.applyConfig === 'function') {
      httpClient.applyConfig(nextConfig)
    } else if (typeof httpClient.setBaseURL === 'function') {
      httpClient.setBaseURL(nextConfig.apiBase)
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to apply config to HTTP client')
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getWebSocketClient } = require('./services/network/websocket-client')
    const wsClient = getWebSocketClient()
    if (typeof wsClient.applyConfig === 'function') {
      wsClient.applyConfig(nextConfig)
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to apply config to WebSocket client')
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getRealtimeService } = require('./services/realtime-service')
    const realtimeService = getRealtimeService()
    if (nextConfig.realtime?.enabled && realtimeService.getState() === 'disabled') {
      realtimeService.start()
    } else if (!nextConfig.realtime?.enabled && realtimeService.getState() !== 'disabled') {
      realtimeService.stop()
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to apply config to realtime service')
  }
}

async function applyConfigToPowerManager(nextConfig: AppConfig): Promise<void> {
  try {
    const { getPowerManager } = await import('./services/power-manager.js')
    await getPowerManager().initialize(nextConfig.power)
  } catch (error) {
    logger.warn({ error }, 'Failed to apply config to power manager')
  }
}

// Disable hardware acceleration if needed for stability
// app.disableHardwareAcceleration()

function applyRuntimeInteractionPolicy(window: BrowserWindow, appConfig: AppConfig): void {
  const mode = getRuntimeMode(appConfig)
  const policy = getRuntimeWindowPolicy(mode)

  if (policy.disableInput) {
    window.setMenuBarVisibility(false)
    window.removeMenu()
    window.webContents.setIgnoreMenuShortcuts(true)
    window.webContents.on('before-input-event', (event, input) => {
      const now = Date.now()
      if (now - lastBlockedInputLogAt >= 5000) {
        lastBlockedInputLogAt = now
        logger.warn(
          {
            mode,
            type: input.type,
            key: input.key,
            code: input.code,
            control: input.control,
            shift: input.shift,
            alt: input.alt,
            meta: input.meta,
          },
          'Blocked local input while runtime lock was active'
        )
      }
      event.preventDefault()
    })
  }

  const shouldHideCursor =
    policy.hideCursor || process.env['DARSHAN_HIDE_CURSOR'] === 'true' || process.env['HEXMON_HIDE_CURSOR'] === 'true'
  if (shouldHideCursor) {
    const pointerRules = policy.disableInput ? 'pointer-events: none !important;' : ''
    window.webContents
      .insertCSS(
        `
        * {
          cursor: none !important;
          ${pointerRules}
        }
      `
      )
      .catch((error) => {
        logger.error({ error, mode }, 'Failed to apply runtime interaction policy')
      })
  }
}

/**
 * Create the main browser window using the configured runtime mode.
 */
function createWindow(): void {
  const appConfig = config.getConfig()
  const mode = getRuntimeMode(appConfig)
  const windowPolicy = getRuntimeWindowPolicy(mode)
  const initialBounds = getDisplayManager().getInitialWindowBounds()
  const windowWidth = windowPolicy.kiosk ? initialBounds.width : Math.min(initialBounds.width, 1440)
  const windowHeight = windowPolicy.kiosk ? initialBounds.height : Math.min(initialBounds.height, 900)
  const iconPath = getAppIconPath()

  logger.info(
    { width: windowWidth, height: windowHeight, mode, kiosk: windowPolicy.kiosk, iconConfigured: Boolean(iconPath) },
    'Creating main window'
  )

  rendererLayoutAcknowledgedWindow = null
  clearRendererLayoutAckTimer()
  mainWindow = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: windowWidth,
    height: windowHeight,
    icon: iconPath,
    center: false,
    fullscreen: windowPolicy.fullscreen,
    kiosk: windowPolicy.kiosk,
    frame: windowPolicy.frame,
    movable: windowPolicy.movable,
    resizable: windowPolicy.resizable,
    minimizable: windowPolicy.minimizable,
    maximizable: windowPolicy.maximizable,
    closable: windowPolicy.closable,
    show: false,
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, '../../renderer/preload/index.js'),
      nodeIntegration: appConfig.security.nodeIntegration,
      contextIsolation: appConfig.security.contextIsolation,
      sandbox: appConfig.security.sandbox,
      devTools: !shouldHardenDebugSurfaces(appConfig),
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      enableBlinkFeatures: undefined,
    },
  })

  // Set Content Security Policy
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [appConfig.security.csp],
      },
    })
  })

  // Load the renderer
  // Main process is at dist/main/main/index.js, renderer is at dist/renderer/index.html
  const rendererPath = path.join(__dirname, '../../renderer/index.html')
  logger.info({ rendererPath }, 'Loading renderer HTML')

  if (!fs.existsSync(rendererPath)) {
    logger.error(
      {
        rendererPath,
        hint: 'Run `npm run prepare:dev` or `npm run build` before launching Electron.',
      },
      'Renderer HTML not found'
    )
    const message = encodeURIComponent(
      `Renderer not built.\n\nExpected:\n${rendererPath}\n\nRun:\n- npm run prepare:dev\nor\n- npm run build`
    )
    void mainWindow.loadURL(`data:text/plain,${message}`)
  } else {
    mainWindow
      .loadFile(rendererPath)
      .then(() => {
        logger.info('Renderer HTML loaded successfully')
        if (mainWindow && !mainWindow.isDestroyed()) {
          restorePlaybackAfterRendererLoad(rendererReadinessGate.markRendererLoaded(mainWindow))
        }
      })
      .catch((error) => {
        logger.error({ error, rendererPath }, 'Failed to load renderer')
      })
  }

  // The renderer must finish its first density/overflow measurement before a
  // kiosk becomes visible. Older or failed renderers remain recoverable via a
  // deliberate safety timeout instead of leaving a black display indefinitely.
  mainWindow.once('ready-to-show', () => {
    const window = mainWindow
    if (!window || window.isDestroyed()) return
    readyToShowWindow = window
    if (rendererLayoutAcknowledgedWindow === window) {
      showWindowAfterRendererLayout(window, 'viewport-ack')
      return
    }
    rendererLayoutAckTimer = setTimeout(() => {
      showWindowAfterRendererLayout(window, 'safe-timeout')
    }, RENDERER_LAYOUT_ACK_TIMEOUT_MS)
  })

  const createdWindow = mainWindow
  // Handle window closed
  registerRendererWindowLifecycle(createdWindow, {
    getWindow: () => mainWindow,
    owner: getContentOwner(),
    clearPending: () => { authorityObservation = undefined },
    onClosed: () => {
      getPlayerFlow().interruptLive('WINDOW_CLOSED')
      if (readyToShowWindow === mainWindow) {
        readyToShowWindow = null
        clearRendererLayoutAckTimer()
      }
      if (rendererLayoutAcknowledgedWindow === mainWindow) rendererLayoutAcknowledgedWindow = null
      if (mainWindow) rendererReadinessGate.clear(mainWindow)
      getDisplayManager().detachWindow(mainWindow ?? undefined)
      mainWindow = null
      logger.info('Main window closed')
    },
    // Handle crashes - use render-process-gone instead of deprecated 'crashed'
    onCrash: details => {
      getPlayerFlow().interruptLive('RENDERER_CRASHED')
      logger.error({ reason: details.reason, exitCode: details.exitCode }, 'Renderer process gone')
      handleCrash()
    },
  })
  mainWindow.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) {
      getPlayerFlow().interruptLive('RENDERER_NAVIGATION')
    }
  })

  // Prevent navigation away from the app
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const currentUrl = mainWindow?.webContents.getURL()

    if (currentUrl && url !== currentUrl) {
      logger.warn({ url: redactUrlOrPathForDiagnostics(url) }, 'Prevented navigation')
      event.preventDefault()
    }
  })

  // Prevent new window creation
  mainWindow.webContents.setWindowOpenHandler(() => {
    logger.warn('Prevented new window creation')
    return { action: 'deny' }
  })

  applyRuntimeInteractionPolicy(mainWindow, appConfig)
  applyDebugSurfacePolicy(mainWindow, appConfig)
  getDisplayManager().attachWindow(mainWindow)
}

/**
 * Handle application crash with bounded exponential backoff
 */
function handleCrash(retireImmediately = false): void {
  const delay = restartBackoff.getDelay()
  logger.info({ delay, attempt: restartBackoff.getAttempt() }, 'Scheduling restart after crash')

  scheduleRendererRestart(delay, {
    getWindow: () => mainWindow,
    clearWindow: () => { mainWindow = null },
    createWindow,
    retireImmediately,
  })
}

/**
 * Initialize all services
 */
async function initializeServices(): Promise<void> {
  logger.info('Initializing services...')

  try {
    // Validate configuration
    const validation = config.validateConfig()
    if (!validation.valid) {
      startupConfigError = 'Configuration required: ' + validation.errors.join(', ')
      logger.error({ errors: validation.errors }, 'Invalid configuration')
      broadcastPlayerStatus(buildStartupConfigStatus())
      return
    }
    startupConfigError = null

    await logBackendConnectivity()

    const { getPlayerFlow } = await import('./services/player-flow.js')
    const { getSnapshotManager } = await import('./services/snapshot-manager.js')
    const snapshots = getSnapshotManager()
    requestRendererAuthorityObservation = () => {
      const window = mainWindow
      const control = snapshots.getPlaybackControl()
      if (!window || window.isDestroyed() || window.webContents.isDestroyed() || !control?.receipt_token) return
      const contentEpoch = getContentOwner().getEpoch()
      const key = JSON.stringify([control.generation, control.epoch, control.revision, playbackSelectionKey(control.selection), contentEpoch, window.webContents.id])
      if (authorityObservation?.key === key) { authorityObservation.control = control; return }
      authorityObservation = { requestId: randomUUID(), contentEpoch, senderId: window.webContents.id, control, key }
      window.webContents.send('playback-control:observe', { requestId: authorityObservation.requestId, contentEpoch })
    }
    snapshots.on('authority-accepted', () => queueMicrotask(() => requestRendererAuthorityObservation()))
    snapshots.on('playlist-updated', () => queueMicrotask(() => requestRendererAuthorityObservation()))
    snapshots.on('authority-fenced', createOrdinaryDisposalHandler({
      getWindow: () => mainWindow,
      owner: getContentOwner(),
      hasCurrentRendererEvidence: epoch => {
        const receipt = snapshots.getPlaybackReceipt()
        return Boolean(receipt && receipt.phase !== 'CONTROL_ACCEPTED' && receipt.content_epoch === epoch)
      },
      acknowledgeDisposal: (control, epoch) => snapshots.acknowledgeOrdinaryDisposal(control, epoch),
      sendHeartbeat: async () => (await import('./services/telemetry/heartbeat.js')).getHeartbeatService().sendImmediate(),
      recoverWindow: () => {
        logger.warn('Ordinary renderer did not acknowledge disposal; scheduling current-window recovery')
        handleCrash(true)
      },
      onError: error => logger.warn({ error }, 'Could not report renderer disposal'),
    }))
    const playerFlow = getPlayerFlow()

    if (mainWindow) {
      playerFlow.initialize(mainWindow)
    }

    await playerFlow.start()
    servicesInitialized = true
    restorePlaybackAfterRendererLoad(rendererReadinessGate.markServicesReady())
    logger.info('All services initialized successfully')
  } catch (error) {
    logger.fatal({ error }, 'Failed to initialize services')
    throw error
  }
}

async function logBackendConnectivity(): Promise<void> {
  const appConfig = config.getConfig()
  logger.info(
    {
      apiBase: redactUrlForDiagnostics(appConfig.apiBase),
      wsUrl: redactUrlForDiagnostics(appConfig.wsUrl),
      deviceId: appConfig.deviceId || 'unpaired',
      configPath: config.getConfigPath(),
    },
    'Resolved backend configuration'
  )

  const networkAddresses = getNetworkAddresses()
  if (networkAddresses.length > 0) {
    logger.info({ addresses: networkAddresses }, 'Detected network interfaces')
  }

  try {
    const { hostname } = new URL(appConfig.apiBase)
    const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
    const isPrivateIp = isPrivateIpv4(hostname)
    logger.info({ hostname, isLocalhost, isPrivateIp }, 'Backend host classification')
  } catch (error) {
    logger.warn(
      {
        error: error instanceof Error ? error.message : String(error),
        apiBase: redactUrlForDiagnostics(appConfig.apiBase),
      },
      'Failed to parse backend URL'
    )
  }

  const { getHttpClient } = await import('./services/network/http-client.js')
  const httpClient = getHttpClient()
  const result = await httpClient.checkConnectivityDetailed()

  if (result.ok) {
    logger.info({ endpoint: result.endpoint, status: result.status }, 'Backend reachable')
  } else {
    logger.error({ endpoint: result.endpoint, error: result.error }, 'Backend unreachable')
  }
}

function getNetworkAddresses(): string[] {
  const interfaces = os.networkInterfaces()
  const addresses: string[] = []

  for (const name of Object.keys(interfaces)) {
    const iface = interfaces[name]
    if (!iface) continue
    for (const addr of iface) {
      if (addr.family === 'IPv4' && !addr.internal) {
        addresses.push(addr.address)
      }
    }
  }

  return addresses
}

function isPrivateIpv4(hostname: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return false
  const parts = hostname.split('.')
  if (parts.length !== 4) return false
  const a = parseInt(parts[0] || '', 10)
  const b = parseInt(parts[1] || '', 10)
  if (Number.isNaN(a) || Number.isNaN(b)) return false
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/**
 * Setup IPC handlers
 */
function setupIPCHandlers(): void {
  const { ipcMain } = require('electron')
  ipcMain.handle('live-receiver:grant', (event: Electron.IpcMainInvokeEvent) => getPlayerFlow().getLiveReceiverGrant(event.sender.id))
  ipcMain.handle('live-receiver:lease', (event: Electron.IpcMainInvokeEvent) => getPlayerFlow().getLiveReceiverLease(event.sender.id))
  ipcMain.on('live-receiver:observation', (event: Electron.IpcMainEvent, value: unknown) => getPlayerFlow().reportLiveReceiver(event.sender.id, value))
  ipcMain.on('playback-owner:disposed', (event: Electron.IpcMainEvent, value: unknown) => getContentOwner().acknowledge(event.sender.id, value))
  ipcMain.on('playback-control:observed', createAuthorityObservationHandler({
    getWindow: () => mainWindow,
    getPending: () => authorityObservation,
    owner: getContentOwner(),
    loadSnapshot: async () => (await import('./services/snapshot-manager.js')).getSnapshotManager(),
    loadDefault: async () => (await import('./services/settings/default-media-service.js')).getDefaultMediaService(),
    matchesItem: observation => getPlaybackEngine().matchesRendererItem(observation),
    sendHeartbeat: async () => (await import('./services/telemetry/heartbeat.js')).getHeartbeatService().sendImmediate(),
    onError: error => logger.warn({ error }, 'Renderer authority observation failed'),
  }))

  ipcMain.handle('config:get', async () => config.getConfig())

  ipcMain.handle('config:set', async (_event: any, updates: Partial<AppConfig>) => {
    config.updateConfig(updates || {})
    return config.getConfig()
  })

  ipcMain.handle('get-config', async () => config.getConfig())

  ipcMain.handle('update-config', async (_event: any, updates: Partial<AppConfig>) => {
    config.updateConfig(updates || {})
    return config.getConfig()
  })

  // Pairing
  ipcMain.handle('pairing-request', async (_event: any, payload?: any) => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    return await getPlayerFlow().requestPairingCode(payload)
  })

  ipcMain.handle('pairing-status', async () => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    return await getPlayerFlow().checkPairingStatus()
  })

  ipcMain.handle('pairing-complete', async (_event: any, code?: string) => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    void code
    return await getPlayerFlow().completePairing()
  })

  // Backwards compatibility
  ipcMain.handle('submit-pairing', async (_event: any, code: string) => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    void code
    return await getPlayerFlow().completePairing()
  })

  ipcMain.handle('get-pairing-status', async () => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    return await getPlayerFlow().checkPairingStatus()
  })

  ipcMain.handle('request-pairing-code', async (_event: any, payload?: any) => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    return await getPlayerFlow().requestPairingCode(payload)
  })

  ipcMain.handle('player-action', async (_event: any, action: string, payload?: any) => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    if (
      action === 'retry-recovery' ||
      action === 're-pair' ||
      action === 'reset-doubtful-pairing' ||
      action === 'refresh-pairing'
    ) {
      await getPlayerFlow().performAction(action, payload)
      return getPlayerFlow().getStatus()
    }
    throw new Error(`Unsupported player action: ${action}`)
  })

  ipcMain.handle('get-player-status', async () => {
    if (startupConfigError) {
      return buildStartupConfigStatus()
    }

    const { getPlayerFlow } = await import('./services/player-flow.js')
    return getPlayerFlow().getStatus()
  })

  ipcMain.handle('get-player-presentation', async () => {
    if (startupConfigError) {
      return buildStartupPresentationSnapshot()
    }

    const { getPlayerFlow } = await import('./services/player-flow.js')
    return getPlayerFlow().getPresentationSnapshot()
  })

  ipcMain.handle('default-media:get', async (_event: any, options?: { refresh?: boolean }) => {
    const { getDefaultMediaService } = await import('./services/settings/default-media-service.js')
    return await getDefaultMediaService().getDefaultMedia(options)
  })

  ipcMain.handle('media:read-pdf', async (_event: any, source: string) => {
    const filePath = resolveSafeCachedPdfPath(source)
    if (!filePath) {
      throw new Error('PDF source is not an allowed cached file')
    }

    const buffer = await fs.promises.readFile(filePath)
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
  })

  ipcMain.handle('get-player-state', async () => {
    const { getPlayerFlow } = await import('./services/player-flow.js')
    return getPlayerFlow().getState()
  })

  ipcMain.handle('get-device-info', async () => {
    const { getPairingService } = await import('./services/pairing-service.js')
    return getPairingService().getDeviceInfo()
  })

  // Diagnostics
  ipcMain.handle('get-diagnostics', async () => {
    const { getPairingService } = await import('./services/pairing-service.js')
    const { getSnapshotManager } = await import('./services/snapshot-manager.js')
    const { getRequestQueue } = await import('./services/network/request-queue.js')
    const { getPlayerFlow } = await import('./services/player-flow.js')

    const pairingService = getPairingService()
    const snapshotManager = getSnapshotManager()
    const requestQueue = getRequestQueue()
    const playerFlow = getPlayerFlow()

    const diagnostics = await pairingService.runDiagnostics()
    const playlist = snapshotManager.getCurrentPlaylist()

    return {
      deviceId: pairingService.getDeviceId() || 'Not paired',
      hostname: diagnostics.hostname,
      ipAddress: diagnostics.ipAddresses.join(', '),
      wsState: 'disconnected',
      lastSync: playlist?.lastSnapshotAt,
      commandQueueSize: requestQueue.getSize(),
      screenMode: config.getConfig().runtime.mode,
      uptime: process.uptime(),
      version: app.getVersion(),
      dnsResolution: diagnostics.dnsResolution,
      apiReachable: diagnostics.apiReachable,
      sampledAt: new Date().toISOString(),
      apiError: diagnostics.apiReachable ? undefined : (
        typeof diagnostics.apiStatus === 'number' ? `HTTP ${diagnostics.apiStatus}` :
          /^[A-Z0-9_\-]{1,80}$/.test(diagnostics.apiError || '') ? diagnostics.apiError : 'REQUEST_FAILED'
      ),
      latency: diagnostics.latency,
      playerState: playerFlow.getState(),
      playbackMode: playerFlow.getStatus().mode,
    }
  })

  // Health
  ipcMain.handle('get-health', async () => {
    // Health server is available but not used directly here
    // This would return health status - simplified for now
    return {
      status: 'healthy',
      appVersion: app.getVersion(),
      uptime: process.uptime(),
    }
  })

  ipcMain.on(
    'player-active-playback',
    async (event: any, payload: { contentEpoch?: string; sceneId?: string; activeSlots?: ActiveSlotPlayback[] }) => {
      if (!getContentOwner().accepts(event.sender.id, payload?.contentEpoch)) return
      try {
        const { getTelemetryService } = await import('./services/telemetry/telemetry-service.js')
        const { getProofOfPlayService } = await import('./services/pop-service.js')
        const { getCacheManager } = await import('./services/cache/cache-manager.js')
        if (!getContentOwner().accepts(event.sender.id, payload?.contentEpoch)) return

        const sceneId = typeof payload?.sceneId === 'string' ? payload.sceneId : undefined
        const activeSlots = Array.isArray(payload?.activeSlots) ? payload.activeSlots : []
        const nextSlots = new Map(activeSlots.map((slot) => [slot.playback_instance_id, slot]))

        const popService = getProofOfPlayService()
        for (const playbackInstanceId of lastReportedActiveSlots.keys()) {
          if (!nextSlots.has(playbackInstanceId)) {
            popService.recordEnd(playbackInstanceId, true)
          }
        }

        for (const [playbackInstanceId, slot] of nextSlots.entries()) {
          if (lastReportedActiveSlots.has(playbackInstanceId)) {
            continue
          }
          getPlaybackEngine().recordRenderedLayoutPlayback(slot)
        }

        lastReportedActiveSlots = nextSlots
        getTelemetryService().setActivePlayback(sceneId, activeSlots)
        getCacheManager().replaceNowPlaying(
          activeSlots
            .map((slot) => slot.cache_key || slot.media_id)
            .filter((mediaId): mediaId is string => Boolean(mediaId))
        )
      } catch (error) {
        logger.warn({ error }, 'Failed to process active playback update from renderer')
      }
    }
  )

  ipcMain.handle(
    'player-media-started',
    async (event: any, payload: { contentEpoch?: string; itemId?: string; mediaId?: string; renderToken?: string; pageNumber?: number }) => {
      if (!getContentOwner().accepts(event.sender.id, payload?.contentEpoch)) return { accepted: false }
      const accepted = getPlaybackEngine().confirmRenderedPlayback({
        itemId: typeof payload?.itemId === 'string' ? payload.itemId : '',
        mediaId: typeof payload?.mediaId === 'string' ? payload.mediaId : '',
        renderToken: typeof payload?.renderToken === 'string' ? payload.renderToken : '',
        pageNumber: typeof payload?.pageNumber === 'number' ? payload.pageNumber : undefined,
      })
      return { accepted }
    }
  )

  ipcMain.on('player-playback-progress', async (event: any, payload: unknown) => {
    const input = payload as Record<string, unknown> | null
    if (!getContentOwner().accepts(event.sender.id, input?.['contentEpoch'])) return
    try {
      const { getPlaybackProgressStore } = await import('./services/playback-progress-store.js')
      if (!getContentOwner().accepts(event.sender.id, input?.['contentEpoch'])) return
      const { contentEpoch: _epoch, ...progress } = input!
      await getPlaybackProgressStore().record(progress)
    } catch (error) {
      logger.warn({ error }, 'Failed to persist playback progress update from renderer')
    }
  })

  ipcMain.on('player-viewport', (event: any, payload: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return
    getDisplayManager().reportViewport((payload || {}) as Record<string, unknown>)
    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    if (senderWindow && senderWindow === mainWindow) {
      rendererLayoutAcknowledgedWindow = senderWindow
      showWindowAfterRendererLayout(senderWindow, 'viewport-ack')
    }
  })

  ipcMain.handle('player-playback-resume-state', async (event: any, expected?: PlaybackProgressIdentity) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return null
    try {
      const { getPlaybackProgressStore } = await import('./services/playback-progress-store.js')
      return getPlaybackProgressStore().getLatest(expected)
    } catch (error) {
      logger.warn({ error }, 'Failed to read playback resume state for renderer')
      return null
    }
  })

  // Renderer logging
  ipcMain.on('renderer-log', (_event: any, { level, message, data }: any) => {
    const rendererLogger = getLogger('renderer')
    const logMethod = rendererLogger[level as keyof typeof rendererLogger] as any
    const safeData = sanitizeLogPayloadForDiagnostics(data)
    if (safeData && typeof safeData === 'object') {
      logMethod.call(rendererLogger, safeData, message)
    } else {
      logMethod.call(rendererLogger, message)
    }
  })

  logger.info('IPC handlers setup complete')
}

/**
 * Cleanup on exit
 */
async function cleanup(): Promise<void> {
  logger.info('Cleaning up...')

  try {
    getPlayerFlow().interruptLive('APPLICATION_QUIT')
    const { getPlayerFlow: resolvePlayerFlow } = await import('./services/player-flow.js')
    const { getProofOfPlayService } = await import('./services/pop-service.js')
    const { getCacheManager } = await import('./services/cache/cache-manager.js')
    const { getPowerManager } = await import('./services/power-manager.js')

    const playerFlow = resolvePlayerFlow()
    await playerFlow.stop()

    const popService = getProofOfPlayService()
    for (const playbackInstanceId of lastReportedActiveSlots.keys()) {
      popService.recordEnd(playbackInstanceId, false)
    }
    lastReportedActiveSlots = new Map()
    await popService.cleanup()

    const cacheManager = getCacheManager()
    await cacheManager.cleanup()

    getPowerManager().cleanup()
    getDisplayManager().stop()

    logger.info('Cleanup completed')
  } catch (error) {
    logger.error({ error }, 'Error during cleanup')
  } finally {
    const { disposeHttpClient } = await import('./services/network/http-client.js')
    disposeHttpClient()
  }
}

// ============================================================================
// Application Lifecycle
// ============================================================================

app.on('ready', async () => {
  logger.info({ version: app.getVersion(), electron: process.versions.electron }, 'Application starting')
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.darshan.player')
  }

  try {
    if (operatorCommand) {
      const exitCode = await runOperatorCommand(operatorCommand)
      app.exit(exitCode)
      return
    }

    await registerNormalProfileAutostart(ensureAutostartRegistration)
    if (shouldHardenDebugSurfaces(config.getConfig())) {
      Menu.setApplicationMenu(null)
    }
    await applyConfigToPowerManager(config.getConfig())
    const displayManager = getDisplayManager()
    displayManager.start()
    displayManager.onChange(() => {
      getPlayerFlow().interruptLive('DISPLAY_CHANGED')
      if (servicesInitialized) {
        void import('./services/player-flow.js')
          .then(({ getPlayerFlow }) => getPlayerFlow().refreshPresentation())
          .catch((error) => logger.warn({ error }, 'Failed to publish display state to renderer'))
        void import('./services/telemetry/heartbeat.js')
          .then(({ getHeartbeatService }) => getHeartbeatService().sendImmediate())
          .catch((error) => logger.warn({ error }, 'Failed to send updated display profile heartbeat'))
      }
      getPlayerFlow().resumeLive()
    })
    powerMonitor.on('suspend', () => {
      getSecurePlaybackGuard().invalidatePlaybackAuthority('player-suspended')
      getPlayerFlow().interruptLive('PLAYER_SUSPENDED')
    })
    powerMonitor.on('resume', () => {
      getPlayerFlow().resumeLive()
      void import('./services/realtime-service.js').then(({ getRealtimeService }) =>
        getRealtimeService().reconcileDesiredState('resume-authority-refresh'))
        .catch(error => logger.warn({ error }, 'Could not refresh resumed playback authority'))
    })
    setupIPCHandlers()
    createWindow()
    await initializeServices()
    initialStartupFinished = true
    // A close/second launch during startup must not create a duplicate early
    // window, or leave the retained process permanently without a window.
    if (!mainWindow || mainWindow.isDestroyed()) {
      restoreOrCreateMainWindow({ getWindow: () => mainWindow, canCreate: () => app.isReady(), createWindow })
    }
  } catch (error) {
    console.error('DARSHAN Player startup failed:', sanitizeLogPayloadForDiagnostics(error))
    logger.fatal({ error }, 'Failed to start application')
    app.quit()
  }
})

app.on('web-contents-created', (_event, contents) => {
  if (shouldHardenDebugSurfaces(config.getConfig())) {
    contents.on('context-menu', (event) => {
      event.preventDefault()
    })
    contents.on('devtools-opened', () => {
      logger.warn({ type: contents.getType() }, 'Blocked DevTools opening in production runtime')
      contents.closeDevTools()
    })
    contents.on('before-input-event', (event, input) => {
      if (isDevToolsShortcut(input)) {
        event.preventDefault()
      }
    })
  }

})

app.on('window-all-closed', () => {
  // Keep the process alive so unattended signage playback can recover its window.
  logger.info('All windows closed, but keeping app running')
})

app.on('activate', () => {
  // On macOS, re-create window when dock icon is clicked
  if (mainWindow === null) {
    createWindow()
  }
})

app.on('before-quit', async (event) => {
  if (operatorCommand) {
    return
  }
  event.preventDefault()
  await cleanup()
  app.exit(0)
})

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.fatal({ error }, 'Uncaught exception')
  // Don't exit immediately, let the app try to recover
})

process.on('unhandledRejection', (reason) => {
  logger.error({ reason }, 'Unhandled promise rejection')
})

// Log startup complete
logger.info('Main process initialized')

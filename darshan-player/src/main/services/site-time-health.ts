import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { EventEmitter } from 'events'
import { getConfigManager } from '../../common/config'
import { DeviceApiError, type RuntimeMode } from '../../common/types'
import type { SiteTimeConfig, SiteTimeSnapshot, SiteTimeHealth } from '../../common/site-time-health'
export type { SiteTimeConfig, SiteTimeSnapshot, SiteTimeHealth } from '../../common/site-time-health'

const execFileAsync = promisify(execFile)
export interface SiteTimeHealthOptions {
  mode?: () => RuntimeMode
  configPath?: () => string | undefined
  readProtectedJson?: (filename: string) => Promise<unknown>
  bootId?: () => Promise<string>
  uptimeMs?: () => number
  wallNow?: () => number
}
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 512
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const nonnegative = (value: unknown): value is number => finite(value) && value >= 0
const utcSample = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0, 19) === value.slice(0, 19)

export function validateSiteTimeConfig(value: unknown): SiteTimeConfig {
  const config = value as SiteTimeConfig
  if (!config || config.schema_version !== 1 || !text(config.revision) || !text(config.site_id) ||
    !text(config.expected_source) || !/^[a-z0-9.:%_-]+$/i.test(config.expected_source) ||
    !text(config.health_file) || !path.isAbsolute(config.health_file) ||
    !finite(config.max_offset_ms) || config.max_offset_ms <= 0 || config.max_offset_ms > 500 ||
    !finite(config.max_error_bound_ms) || config.max_error_bound_ms <= 0 || config.max_error_bound_ms > 500 ||
    !finite(config.max_sample_age_ms) || config.max_sample_age_ms <= 0 || config.max_sample_age_ms > 90000) {
    throw new Error('Invalid protected site-time configuration')
  }
  return config
}

export function evaluateSiteTimeSnapshot(value: unknown, config: SiteTimeConfig, bootId: string, uptimeMs: number): SiteTimeHealth {
  const snapshot = value as SiteTimeSnapshot
  const result: SiteTimeHealth = { required: true, status: 'unavailable', reason: 'INVALID_HEALTH_SNAPSHOT',
    expected_source: config.expected_source, actual_source: null, offset_ms: null, error_bound_ms: null,
    sample_age_ms: null, utc_accuracy: 'unknown', config_revision: config.revision, site_id: config.site_id }
  if (!snapshot || snapshot.schema_version !== 1 || !['healthy', 'waiting', 'unavailable'].includes(snapshot.status) ||
    !['site-relative', 'verified', 'unknown'].includes(snapshot.utc_accuracy) || !text(snapshot.reason) ||
    !utcSample(snapshot.sampled_at_utc) ||
    !nonnegative(snapshot.sampled_uptime_ms) || !nonnegative(uptimeMs)) return result
  result.actual_source = text(snapshot.actual_source) ? snapshot.actual_source : null
  result.offset_ms = finite(snapshot.offset_ms) ? snapshot.offset_ms : null
  result.error_bound_ms = nonnegative(snapshot.error_bound_ms) ? snapshot.error_bound_ms : null
  result.utc_accuracy = snapshot.utc_accuracy
  if (snapshot.config_revision !== config.revision || snapshot.expected_source !== config.expected_source) {
    result.reason = 'CONFIGURATION_MISMATCH'; return result
  }
  if (!text(bootId) || snapshot.host_boot_id !== bootId) { result.reason = 'BOOT_MISMATCH'; return result }
  const age = uptimeMs - snapshot.sampled_uptime_ms
  result.sample_age_ms = age
  if (age < 0 || age > config.max_sample_age_ms) { result.status = 'waiting'; result.reason = 'STALE_TIME_SAMPLE'; return result }
  if (snapshot.status !== 'healthy') { result.status = snapshot.status; result.reason = snapshot.reason; return result }
  if (snapshot.actual_source !== config.expected_source) { result.reason = 'TIME_SOURCE_MISMATCH'; return result }
  if (result.offset_ms === null || result.error_bound_ms === null ||
    Math.abs(result.offset_ms) > config.max_offset_ms || result.error_bound_ms > config.max_error_bound_ms ||
    Math.abs(result.offset_ms) + result.error_bound_ms > config.max_offset_ms) {
    result.status = 'waiting'; result.reason = 'TIME_OFFSET_UNCERTAIN'; return result
  }
  result.status = 'healthy'; result.reason = snapshot.reason
  return result
}

/** Read only. Provisioning, OS time changes and privileged sync remain external. */
async function readProtectedJson(filename: string): Promise<unknown> {
  if (!path.isAbsolute(filename)) throw new Error('Site-time paths must be absolute')
  if (process.platform === 'win32') {
    const script = `$ErrorActionPreference='Stop'; $p=$env:DARSHAN_SITE_TIME_READ_PATH; $f=$p; $depth=0;
while($f){
  $i=Get-Item -LiteralPath $f -Force;
  if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-ne 0){throw 'Untrusted site-time link'};
  if($depth -eq 0 -and ($i.PSIsContainer -or $i.Length -gt 16384)){throw 'Invalid site-time file budget'};
  $a=Get-Acl -LiteralPath $f;
  $o=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;
  if($o -notin @('S-1-5-18','S-1-5-32-544') -and -not($depth -gt 1 -and $o -eq 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')){throw 'Untrusted site-time owner'};
  $mask=if($depth -le 1){[int64]0xD0156}else{[int64]0xD0040};
  foreach($r in $a.Access){if($r.AccessControlType -eq 'Allow' -and (($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)-eq 0) -and (([int64]$r.FileSystemRights -band $mask)-ne 0)){
    $s=$r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value;
    if($s -notin @('S-1-5-18','S-1-5-32-544') -and -not($depth -gt 1 -and $s -eq 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')){throw 'Untrusted site-time writer'}
  }};
  $parent=Split-Path -Parent $f; if(!$parent -or $parent -eq $f){break}; $f=$parent; $depth++
}; [Console]::Write([IO.File]::ReadAllText($p))`
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 10000, maxBuffer: 16384, windowsHide: true,
      env: { ...process.env, DARSHAN_SITE_TIME_READ_PATH: filename },
    })
    return JSON.parse(stdout.replace(/^\uFEFF/, ''))
  }
  for (let target = filename; ; target = path.dirname(target)) {
    const stat = await fs.promises.lstat(target)
    const protectedStickyAncestor = target !== filename && target !== path.dirname(filename) && stat.isDirectory() && (stat.mode & 0o1000) !== 0
    if (stat.isSymbolicLink() || stat.uid !== 0 || ((stat.mode & 0o022) !== 0 && !protectedStickyAncestor)) throw new Error('Untrusted site-time owner or permissions')
    if (path.dirname(target) === target) break
  }
  const handle = await fs.promises.open(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022) !== 0 || stat.size > 16384) throw new Error('Untrusted site-time file')
    return JSON.parse(await handle.readFile('utf8'))
  } finally { await handle.close() }
}
async function currentBootId(): Promise<string> {
  if (process.platform === 'linux') return (await fs.promises.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "[Console]::Write('windows:'+(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o'))"],
    { timeout: 10000, maxBuffer: 1024, windowsHide: true })
    return stdout.trim()
  }
  throw new Error('Site time is unsupported on this platform')
}

export class SiteTimeHealthService extends EventEmitter {
  private readonly options: SiteTimeHealthOptions
  private pending?: Promise<SiteTimeHealth>
  private lastClock?: { wall: number; uptime: number }
  private jumpUptime?: number
  private readUptime?: number
  private verifiedSample?: { uptime: number; maxAge: number; wall: number; maxDrift: number }
  private status: SiteTimeHealth = { required: true, status: 'unavailable', reason: 'NOT_CHECKED', expected_source: null,
    actual_source: null, offset_ms: null, error_bound_ms: null, sample_age_ms: null, utc_accuracy: 'unknown' }
  private timer?: NodeJS.Timeout
  constructor(options: SiteTimeHealthOptions = {}) { super(); this.options = options }
  getStatus(): SiteTimeHealth { return { ...this.status } }
  async refresh(): Promise<SiteTimeHealth> {
    if (this.pending) return await this.pending
    const work = this.readHealth()
    this.pending = work
    try {
      const next = await work
      this.readUptime = (this.options.uptimeMs ?? (() => os.uptime() * 1000))()
      const changed = JSON.stringify(next) !== JSON.stringify(this.status)
      this.status = next
      if (changed) this.emit('changed', this.getStatus())
      return this.getStatus()
    } finally { if (this.pending === work) this.pending = undefined }
  }
  private async readHealth(): Promise<SiteTimeHealth> {
    const explicit = this.options.configPath ? this.options.configPath() : process.env['DARSHAN_SITE_TIME_CONFIG']?.trim()
    const programData = process.env['PROGRAMDATA']?.trim()
    const filename = explicit || (process.platform === 'win32' && programData
      ? path.join(programData, 'DARSHAN', 'site-time', 'config.json') : '/etc/darshan/site-time.json')
    const required = !!explicit || (this.options.mode?.() ?? getConfigManager().getConfig().runtime.mode) !== 'dev'
    const unavailable: SiteTimeHealth = { required, status: 'unavailable', reason: 'NOT_CONFIGURED', expected_source: null,
      actual_source: null, offset_ms: null, error_bound_ms: null, sample_age_ms: null, utc_accuracy: 'unknown' }
    const uptime = (this.options.uptimeMs ?? (() => os.uptime() * 1000))()
    const wall = (this.options.wallNow ?? Date.now)()
    if (this.lastClock && Math.abs((wall - this.lastClock.wall) - (uptime - this.lastClock.uptime)) > 500) this.jumpUptime = uptime
    this.lastClock = { wall, uptime }
    try {
      const reader = this.options.readProtectedJson ?? readProtectedJson
      const config = validateSiteTimeConfig(await reader(filename))
      unavailable.required = true
      unavailable.expected_source = config.expected_source
      unavailable.config_revision = config.revision
      unavailable.site_id = config.site_id
      const snapshot = await reader(config.health_file)
      const boot = await (this.options.bootId ?? currentBootId)()
      const endUptime = (this.options.uptimeMs ?? (() => os.uptime() * 1000))()
      const endWall = (this.options.wallNow ?? Date.now)()
      if (Math.abs((endWall - wall) - (endUptime - uptime)) > 500) this.jumpUptime = endUptime
      this.lastClock = { wall: endWall, uptime: endUptime }
      const result = evaluateSiteTimeSnapshot(snapshot, config, boot, endUptime)
      const candidateSample = nonnegative((snapshot as SiteTimeSnapshot)?.sampled_uptime_ms)
        ? { uptime: (snapshot as SiteTimeSnapshot).sampled_uptime_ms, maxAge: config.max_sample_age_ms,
          wall: Date.parse((snapshot as SiteTimeSnapshot).sampled_at_utc), maxDrift: Math.min(config.max_offset_ms, 500) } : undefined
      if (result.status === 'healthy' && candidateSample &&
        Math.abs((endWall - candidateSample.wall) - (endUptime - candidateSample.uptime)) > candidateSample.maxDrift) this.jumpUptime = endUptime
      if (this.jumpUptime !== undefined && (!nonnegative((snapshot as SiteTimeSnapshot)?.sampled_uptime_ms) ||
        (snapshot as SiteTimeSnapshot).sampled_uptime_ms <= this.jumpUptime)) {
        result.status = 'waiting'; result.reason = 'CLOCK_JUMP_REQUIRES_FRESH_SAMPLE'
      } else if (result.status === 'healthy') this.jumpUptime = undefined
      if (result.status === 'healthy') this.verifiedSample = candidateSample
      return result
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      if (!missing) unavailable.required = true
      unavailable.reason = missing ? unavailable.expected_source ? 'HEALTH_UNAVAILABLE' : 'NOT_CONFIGURED' : 'UNTRUSTED_OR_INVALID_TIME_HEALTH'
      return unavailable
    }
  }
  async assertHealthy(): Promise<void> {
    const uptime = (this.options.uptimeMs ?? (() => os.uptime() * 1000))()
    const wall = (this.options.wallNow ?? Date.now)()
    if (this.lastClock && Math.abs((wall - this.lastClock.wall) - (uptime - this.lastClock.uptime)) > 500) {
      this.jumpUptime = uptime
      this.status = { ...this.status, status: 'waiting', reason: 'CLOCK_JUMP_REQUIRES_FRESH_SAMPLE' }
    }
    this.lastClock = { wall, uptime }
    // A verified, boot-bound sample keeps its ORIGINAL age/clock budget while
    // protected config/ACL/CIM checks refresh asynchronously. OS IO must not
    // delay a warm Take Down fence; neither this reuse nor a failed refresh
    // can extend the sample or the independent playback authority lease.
    let health = this.getStatus()
    const warmVerified = health.status === 'healthy' && this.verifiedSample !== undefined
    if (!warmVerified) {
      health = this.readUptime !== undefined && uptime >= this.readUptime && uptime - this.readUptime < 5000
        ? health : await this.refresh()
    }
    if (health.status === 'healthy' && this.verifiedSample) {
      const currentUptime = (this.options.uptimeMs ?? (() => os.uptime() * 1000))()
      const currentWall = (this.options.wallNow ?? Date.now)()
      const age = currentUptime - this.verifiedSample.uptime
      health = { ...health, sample_age_ms: age }
      if (age < 0 || age > this.verifiedSample.maxAge) health = { ...health, status: 'waiting', reason: 'STALE_TIME_SAMPLE' }
      if (Math.abs((currentWall - this.verifiedSample.wall) - age) > this.verifiedSample.maxDrift) this.jumpUptime = currentUptime
      if (this.jumpUptime !== undefined && this.verifiedSample.uptime <= this.jumpUptime) {
        health = { ...health, status: 'waiting', reason: 'CLOCK_JUMP_REQUIRES_FRESH_SAMPLE' }
      }
      this.status = health
    }
    if (warmVerified && (this.readUptime === undefined || uptime - this.readUptime >= 5000)) {
      void this.refresh().catch(() => { /* readHealth publishes unavailable on protected-read failures. */ })
    }
    if (health.required && health.status !== 'healthy') throw new DeviceApiError({ code: 'TIME_SYNC_REQUIRED', status: 503,
      message: 'Waiting for healthy site time synchronization', transient: true,
      detailsPayload: { time_health: health, retry_after_ms: 5000 } })
  }
  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.refresh() }, 5000)
    this.timer.unref?.()
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined }
}
let instance: SiteTimeHealthService | undefined
export function getSiteTimeHealth(): SiteTimeHealthService { return instance ??= new SiteTimeHealthService() }

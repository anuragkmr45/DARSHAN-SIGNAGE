import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'

export type CacheReadLease = {
  held(): boolean
  matches(stat: fs.BigIntStats): boolean
  release(): Promise<void>
}
function helperPath(): string {
  const packed = __dirname.match(/^(.*[\\/])app\.asar[\\/]/i)
  if (packed) return path.join(packed[1]!, 'native/windows-cache-read-guard.exe')
  const compiled = path.resolve(__dirname, '../../../../native/windows-cache-read-guard.exe')
  return fs.existsSync(compiled) ? compiled : path.resolve(__dirname, '../../../../dist/native/windows-cache-read-guard.exe')
}

/** Windows timestamps can coalesce across different bytes. The held OS handle,
 * not another timestamp/hash memo, excludes writes while a receipt is trusted.
 * The helper has no authority: an unavailable/exited helper only revokes ready. */
export class WindowsCacheReadGuard {
  private child?: ChildProcessWithoutNullStreams
  private starting?: Promise<void>
  private dead = false
  private requests = new Map<string, { resolve(value: any): void; reject(error: Error): void; timer: NodeJS.Timeout }>()
  private tokens = new Set<string>()
  private releases = new Set<Promise<void>>()
  constructor(private readonly root: string, private readonly executable = helperPath()) {}
  get failed(): boolean { return this.dead }
  private unavailable(): Error { return new Error('CACHE_READ_GUARD_UNAVAILABLE') }
  private fail(): void {
    this.dead = true; this.tokens.clear()
    for (const request of this.requests.values()) { clearTimeout(request.timer); request.reject(this.unavailable()) }
    this.requests.clear()
    this.child?.kill()
  }
  private start(): Promise<void> {
    if (this.starting) return this.starting
    this.starting = new Promise<void>((resolve, reject) => {
      let ready = false, buffer = ''
      const timer = setTimeout(() => { this.fail(); reject(this.unavailable()) }, 10000)
      const child = this.child = spawn(this.executable, [this.root], { windowsHide: true, stdio: 'pipe' })
      // Parent exit closes stdin; the dedicated broker then closes all handles.
      child.unref(); (child.stdin as any).unref?.(); (child.stdout as any).unref?.(); (child.stderr as any).unref?.()
      child.stderr.resume()
      child.once('error', () => { clearTimeout(timer); this.fail(); reject(this.unavailable()) })
      child.once('exit', () => { clearTimeout(timer); this.fail(); if (!ready) reject(this.unavailable()) })
      child.stdin.on('error', () => this.fail())
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk
        let end: number
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
          try {
            const value = JSON.parse(line)
            if (!ready) {
              if (value.kind !== 'ready' || value.version !== 1 || value.pid !== child.pid) throw this.unavailable()
              ready = true; clearTimeout(timer); resolve(); continue
            }
            const pending = this.requests.get(value.id)
            if (!pending) throw this.unavailable()
            this.requests.delete(value.id); clearTimeout(pending.timer)
            if (value.ok === true) pending.resolve(value); else pending.reject(this.unavailable())
          } catch { clearTimeout(timer); this.fail(); reject(this.unavailable()); return }
        }
        if (buffer.length > 16384) { clearTimeout(timer); this.fail(); reject(this.unavailable()) }
      })
    })
    return this.starting
  }
  private async request(command: string, fields: Record<string, string> = {}): Promise<any> {
    await this.start()
    if (this.dead) throw this.unavailable()
    return new Promise((resolve, reject) => {
      const id = randomUUID(), line = JSON.stringify({ id, command, ...fields }) + '\n'
      if (line.length > 16384) { reject(this.unavailable()); return }
      const timer = setTimeout(() => this.fail(), 10000)
      this.requests.set(id, { resolve, reject, timer })
      this.child!.stdin.write(line, error => { if (error) this.fail() })
    })
  }
  async acquire(file: string): Promise<CacheReadLease> {
    const value = await this.request('lock', { path: file })
    if (![value.dev, value.ino, value.size].every(n => typeof n === 'string' && /^\d+$/.test(n))) { this.fail(); throw this.unavailable() }
    const token: string = value.id
    this.tokens.add(token)
    let active = true, closing: Promise<void> | undefined
    const held = (): boolean => {
      if (!active || this.dead || !this.tokens.has(token) || !this.child?.pid || this.child.exitCode !== null) return false
      try { process.kill(this.child.pid, 0); return true } catch { this.fail(); return false }
    }
    return {
      held,
      matches: stat => held() && stat.isFile() && !stat.isSymbolicLink() && stat.dev === BigInt(value.dev) && stat.ino === BigInt(value.ino) && stat.size === BigInt(value.size),
      release: () => {
        if (closing) return closing
        active = false; this.tokens.delete(token)
        closing = this.dead ? this.close() : this.request('release', { token }).then(() => undefined).catch(async () => { this.fail(); await this.close() })
        this.releases.add(closing)
        void closing.finally(() => this.releases.delete(closing!)).catch(() => this.fail())
        return closing
      },
    }
  }
  async close(): Promise<void> {
    if (!this.child) return
    const child = this.child
    if (!child.pid) return // A failed spawn never opened a native handle.
    const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>(resolve => child.once('exit', () => resolve()))
    try { if (!this.dead) await this.request('close') } catch { this.fail() }
    child.stdin.end()
    let timeout: NodeJS.Timeout | undefined
    try {
      await Promise.race([exited, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(this.unavailable()), 10000) })])
    } finally { if (timeout) clearTimeout(timeout) }
    this.dead = true; this.tokens.clear()
  }
}

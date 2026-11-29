import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { getConfigManager } from '../../common/config'

export interface PendingPairingCompletion {
  version: 1
  device_id: string
  completion_request_id: string
  pairing_code: string
  csr?: string
  public_key_sha256?: string
  pairing_id?: string
  pairing_generation?: number
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
/** Exact retry data belongs beside the private pairing credential, never in diagnostics/device-state. */
export class PairingCompletionStore {
  private readonly filename: string
  constructor(filename?: string) { this.filename = filename ?? path.join(path.dirname(getConfigManager().getConfigPath()), 'pairing-completion.json') }
  private readFile(filename: string): PendingPairingCompletion | undefined {
    if (!fs.existsSync(filename)) return undefined
    const link = fs.lstatSync(filename)
    if (!link.isFile() || link.isSymbolicLink() || link.nlink !== 1) throw new Error('Unsafe pairing completion record')
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32768) throw new Error('Invalid pairing completion record')
      if (process.platform !== 'win32') fs.fchmodSync(fd, 0o600)
      const record = JSON.parse(fs.readFileSync(fd, 'utf8')) as PendingPairingCompletion
      if (record.version !== 1 || !uuid.test(record.device_id) || !uuid.test(record.completion_request_id) ||
        !/^[A-Z0-9]{6}$/.test(record.pairing_code) || (record.pairing_id !== undefined && !uuid.test(record.pairing_id)) ||
        (record.pairing_generation !== undefined && (!Number.isSafeInteger(record.pairing_generation) || record.pairing_generation < 0)) ||
        ((record.csr !== undefined || record.public_key_sha256 !== undefined) && (typeof record.csr !== 'string' || record.csr.length > 20000 ||
        !record.csr.includes('-----BEGIN CERTIFICATE REQUEST-----') || !/^[a-f0-9]{64}$/.test(record.public_key_sha256 || '')))) {
        throw new Error('Damaged pairing completion record; preserve identity for operator recovery')
      }
      return record
    } finally { fs.closeSync(fd) }
  }
  private readyPath(id: string): string { return `${this.filename}.${id}.ready.json` }
  read(): PendingPairingCompletion | undefined {
    const reserved = this.readFile(this.filename)
    if (!reserved || reserved.csr) return reserved
    const ready = this.readFile(this.readyPath(reserved.completion_request_id))
    if (!ready) return reserved
    if (ready.completion_request_id !== reserved.completion_request_id || ready.device_id !== reserved.device_id ||
      ready.pairing_code !== reserved.pairing_code || !ready.csr || !ready.public_key_sha256) throw new Error('Pairing completion reservation conflict')
    return ready
  }
  private publish(filename: string, record: PendingPairingCompletion): void {
    fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 })
    const temporary = `${filename}.${randomUUID()}.tmp`
    let fd: number | undefined
    try {
      fd = fs.openSync(temporary, 'wx', 0o600)
      fs.writeFileSync(fd, JSON.stringify(record))
      fs.fsyncSync(fd)
      fs.closeSync(fd); fd = undefined
      try { fs.linkSync(temporary, filename) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    }
  }
  reserve(record: PendingPairingCompletion): PendingPairingCompletion {
    const previous = this.read()
    if (previous) return previous
    this.publish(this.filename, { version: 1, device_id: record.device_id, completion_request_id: record.completion_request_id, pairing_code: record.pairing_code,
      ...(record.pairing_id ? { pairing_id: record.pairing_id } : {}),
      ...(record.pairing_generation !== undefined ? { pairing_generation: record.pairing_generation } : {}) })
    const installed = this.read()
    if (!installed) throw new Error('Pairing completion record did not persist')
    return installed
  }
  create(record: PendingPairingCompletion): PendingPairingCompletion {
    const reserved = this.read()
    if (!reserved || reserved.device_id !== record.device_id || reserved.pairing_code !== record.pairing_code ||
      reserved.completion_request_id !== record.completion_request_id || !record.csr || !record.public_key_sha256) throw new Error('Pairing completion reservation changed')
    this.publish(this.readyPath(record.completion_request_id), record)
    const ready = this.read()
    if (!ready || ready.completion_request_id !== record.completion_request_id || ready.csr !== record.csr ||
      ready.public_key_sha256 !== record.public_key_sha256) throw new Error('Concurrent pairing completion CSR conflict')
    return ready
  }
  supersede(expectedId: string, next: PendingPairingCompletion): PendingPairingCompletion {
    if (this.read()?.completion_request_id !== expectedId) throw new Error('Pending pairing completion changed during recovery')
    this.clear()
    const reserved = this.reserve(next)
    if (reserved.device_id !== next.device_id || reserved.pairing_code !== next.pairing_code) throw new Error('New pairing approval reservation conflict')
    return reserved
  }
  clear(): void {
    if (!fs.existsSync(this.filename)) return
    const record = this.read() // Never unlink an unknown symlink or damaged unrelated file.
    fs.unlinkSync(this.filename)
    if (record && fs.existsSync(this.readyPath(record.completion_request_id))) fs.unlinkSync(this.readyPath(record.completion_request_id))
  }
}
let store: PairingCompletionStore | undefined
export function getPairingCompletionStore(): PairingCompletionStore { return store ??= new PairingCompletionStore() }

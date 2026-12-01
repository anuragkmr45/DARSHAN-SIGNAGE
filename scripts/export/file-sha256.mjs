import crypto from 'node:crypto'
import fs from 'node:fs'

/** Hash offline image/archive files with constant application memory. */
export function sha256File(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const hash = crypto.createHash('sha256')
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let count
    while ((count = fs.readSync(fd, chunk, 0, chunk.length, null)) !== 0) hash.update(chunk.subarray(0, count))
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}

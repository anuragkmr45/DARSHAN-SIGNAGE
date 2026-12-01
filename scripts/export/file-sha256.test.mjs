import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { sha256File } from './file-sha256.mjs'

test('hashes empty files and the final partial chunk exactly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-hash-'))
  try {
    const file = path.join(dir, 'payload')
    for (const bytes of [Buffer.alloc(0), Buffer.alloc(1024 * 1024 + 13, 0xa5)]) {
      fs.writeFileSync(file, bytes)
      assert.equal(sha256File(file), crypto.createHash('sha256').update(bytes).digest('hex'))
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('large archive hashing stays below 128 MiB RSS in a separate Node process', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-hash-'))
  try {
    const file = path.join(dir, 'large-sparse.tar')
    const fd = fs.openSync(file, 'wx')
    try { fs.ftruncateSync(fd, 192 * 1024 * 1024) } finally { fs.closeSync(fd) }
    const hash = crypto.createHash('sha256'), zeros = Buffer.alloc(1024 * 1024)
    for (let i = 0; i < 192; i++) hash.update(zeros)
    const module = new URL('./file-sha256.mjs', import.meta.url).href
    const code = `import {sha256File} from ${JSON.stringify(module)}; const hash=sha256File(process.argv[1]); console.log(JSON.stringify({hash,maxRSS:process.resourceUsage().maxRSS}))`
    const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code, file], { encoding: 'utf8' }))
    assert.equal(result.hash, hash.digest('hex'))
    // Linux reports KiB. Whole-file allocation necessarily exceeds this bound.
    if (process.platform === 'linux') assert.ok(result.maxRSS < 128 * 1024, JSON.stringify(result))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

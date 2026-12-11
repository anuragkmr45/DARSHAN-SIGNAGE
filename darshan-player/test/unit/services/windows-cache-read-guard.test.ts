const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { WindowsCacheReadGuard } = require('../../../src/main/services/cache/windows-cache-read-guard')

;(process.platform === 'win32' ? describe : describe.skip)('Native Windows cache read guard', () => {
  let root: string, file: string, guard: any
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-owned-read-guard-'))
    file = path.join(root, 'fallback.bin')
    fs.writeFileSync(file, 'exact approved fallback')
    guard = new WindowsCacheReadGuard(root)
  })
  afterEach(async () => { await guard.close(); fs.rmSync(root, { force: true, recursive: true }) })

  it('binds exact native identity, permits readers, and denies write/delete/replace until confirmed release', async () => {
    const lease = await guard.acquire(file)
    expect(lease.held()).to.equal(true)
    expect(lease.matches(fs.lstatSync(file, { bigint: true }))).to.equal(true)
    expect(fs.readFileSync(file, 'utf8')).to.equal('exact approved fallback')
    expect(() => fs.writeFileSync(file, 'different approved size')).to.throw()
    expect(() => fs.unlinkSync(file)).to.throw()
    expect(() => fs.renameSync(file, file + '.replaced')).to.throw()
    await lease.release()
    expect(lease.held()).to.equal(false)
    fs.writeFileSync(file, 'write after actual close')
    expect(fs.readFileSync(file, 'utf8')).to.equal('write after actual close')
  })

  it('refuses a pre-existing writer rather than trusting metadata, then permits a fresh guarded acquisition', async () => {
    const writer = fs.openSync(file, 'r+')
    try { await guard.acquire(file).then(() => { throw new Error('Unexpected guarded writer') }, error => expect(error.message).to.equal('CACHE_READ_GUARD_UNAVAILABLE')) }
    finally { fs.closeSync(writer) }
    const lease = await guard.acquire(file)
    expect(lease.held()).to.equal(true)
    await lease.release()
  })

  it('does not unlock another owner of the same file', async () => {
    const one = await guard.acquire(file), two = await guard.acquire(file)
    await one.release()
    expect(() => fs.writeFileSync(file, 'cannot overwrite second pin')).to.throw()
    expect(two.held()).to.equal(true)
    await two.release()
    fs.writeFileSync(file, 'all owners released')
  })

  it('preserves Unicode cache paths through its fixed UTF-8 protocol', async () => {
    const unicode = path.join(root, 'चित्र-α.png')
    fs.writeFileSync(unicode, 'owned image bytes')
    const lease = await guard.acquire(unicode)
    expect(lease.matches(fs.lstatSync(unicode, { bigint: true }))).to.equal(true)
    await lease.release()
  })

  it('guards valid revision paths longer than MAX_PATH without changing machine policy', async () => {
    const folder = path.join(root, 'long-segment-'.repeat(12))
    const long = path.join(folder, 'revision'.repeat(12) + '.png')
    expect(long.length).to.be.greaterThan(260)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(long, 'owned long-path bytes')
    const lease = await guard.acquire(long)
    expect(lease.matches(fs.lstatSync(long, { bigint: true }))).to.equal(true)
    expect(() => fs.writeFileSync(long, 'cannot replace')).to.throw()
    await lease.release()
    fs.writeFileSync(long, 'released')
  })

  it('revokes readiness on helper death and leaves no locked file after exit', async () => {
    const lease = await guard.acquire(file)
    const child = guard.child
    const exited = new Promise<void>(resolve => child.once('exit', resolve))
    child.kill()
    await exited
    expect(lease.held()).to.equal(false)
    fs.writeFileSync(file, 'after native process exit')
  })

  it('parent-pipe EOF closes every native handle without an orphan broker', async () => {
    const lease = await guard.acquire(file)
    const child = guard.child
    const exited = new Promise<void>(resolve => child.once('exit', resolve))
    child.stdin.end()
    await exited
    expect(lease.held()).to.equal(false)
    fs.unlinkSync(file)
  })

  it('fails closed when the packaged helper is absent', async () => {
    await guard.close()
    guard = new WindowsCacheReadGuard(root, path.join(root, 'absent-helper.exe'))
    await guard.acquire(file).then(() => { throw new Error('Unexpected metadata fallback') }, error => expect(error.message).to.equal('CACHE_READ_GUARD_UNAVAILABLE'))
  })

  it('rejects paths outside its cache and directory reparse points', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-outside-read-guard-'))
    try {
      const target = path.join(outside, 'not-cache.bin')
      fs.writeFileSync(target, 'unrelated file')
      await guard.acquire(target).then(() => { throw new Error('Unexpected outside read') }, error => expect(error.message).to.equal('CACHE_READ_GUARD_UNAVAILABLE'))
      fs.symlinkSync(outside, path.join(root, 'junction'), 'junction')
      await guard.acquire(path.join(root, 'junction', 'not-cache.bin')).then(() => { throw new Error('Unexpected linked read') }, error => expect(error.message).to.equal('CACHE_READ_GUARD_UNAVAILABLE'))
      fs.rmdirSync(path.join(root, 'junction'))
      expect(fs.readFileSync(target, 'utf8')).to.equal('unrelated file')
    } finally { fs.rmSync(outside, { force: true, recursive: true }) }
  })
})

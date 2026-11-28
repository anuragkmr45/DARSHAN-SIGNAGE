const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const sinon = require('sinon')

describe('logger URL redaction', () => {
  let previousNodeEnv
  let logDir

  beforeEach(() => {
    previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-logger-redaction-'))
  })

  afterEach(async () => {
    process.env.NODE_ENV = previousNodeEnv
    const { destroyAllLoggers } = require('../../../src/common/logger')
    await destroyAllLoggers()
    fs.rmSync(logDir, { recursive: true, force: true })
    delete require.cache[require.resolve('../../../src/common/logger')]
  })

  function readLogs() {
    const files = fs.readdirSync(logDir).filter((file) => file.endsWith('.log'))
    return files.map((file) => fs.readFileSync(path.join(logDir, file), 'utf8')).join('\n')
  }

  it('redacts credentialed URLs in message strings and structured payloads', () => {
    const { getLogger } = require('../../../src/common/logger')
    const logger = getLogger(`logger-redaction-${Date.now()}`, logDir)

    logger.info(
      'Fetching https://user:password@backend.internal:3000/api?token=abc#secret failed'
    )
    logger.warn(
      { uploadUrl: 'https://user:password@backend.internal:3000/logs?password=def#fragment' },
      'Uploading to https://user:password@backend.internal:3000/logs?access_key=ghi#fragment'
    )

    const output = readLogs()

    expect(output).to.contain('https://backend.internal:3000/api')
    expect(output).to.contain('https://backend.internal:3000/logs')
    expect(output).not.to.contain('user')
    expect(output).not.to.contain('password')
    expect(output).not.to.contain('token')
    expect(output).not.to.contain('access_key')
    expect(output).not.to.contain('abc')
    expect(output).not.to.contain('def')
    expect(output).not.to.contain('ghi')
    expect(output).not.to.contain('secret')
    expect(output).not.to.contain('fragment')
  })
  it('closes the owned file exactly once and children do not open another destination', async () => {
    const pino = require('pino')
    const captured = []
    const originalDestination = pino.destination
    const destinationStub = sinon.stub(pino, 'destination').callsFake((...args) => {
      const stream = originalDestination(...args)
      const record = { stream, closed: false }
      stream.once('close', () => { record.closed = true })
      captured.push(record)
      return stream
    })
    try {
      const { getLogger } = require('../../../src/common/logger')
      const parent = getLogger('owned-file-close', logDir)
      const child = parent.child({ child: true })
      expect(captured.length, 'child must share the actual parent destination').to.equal(1)
      child.info('child uses parent stream')
      await child.destroy()
      parent.info('parent remains usable after child destroy')
      const destination = captured[0].stream
      let closes = 0
      destination.on('close', () => { closes += 1 })
      const nativeClose = fs.close.bind(fs)
      const ownedFd = destination.fd
      let releaseClose
      let closeObserved
      const closeBlocked = new Promise(resolve => { closeObserved = resolve })
      const closeStub = sinon.stub(fs, 'close').callsFake((fd, callback) => {
        if (fd !== ownedFd) return nativeClose(fd, callback)
        releaseClose = () => nativeClose(fd, callback)
        closeObserved()
      })
      try {
        // Pino can initiate shutdown first: destroyed is not closed on Windows.
        destination.destroy()
        await closeBlocked
        let settled = false
        const first = Promise.resolve(parent.destroy()).then(() => { settled = true })
        const second = parent.destroy()
        await Promise.resolve()
        expect(destination.destroyed).to.equal(true)
        expect(settled, 'shutdown must await the actual OS close callback').to.equal(false)
        releaseClose()
        releaseClose = undefined
        await Promise.all([first, second])
      } finally {
        if (releaseClose) releaseClose()
        closeStub.restore()
      }
      expect(closes).to.equal(1)
      expect(captured[0].closed).to.equal(true)
      expect(readLogs()).to.contain('child uses parent stream')
      expect(readLogs()).to.contain('parent remains usable after child destroy')
      const renamed = parent.getCurrentLogFile() + '.closed'
      fs.renameSync(parent.getCurrentLogFile(), renamed)
      fs.unlinkSync(renamed)
    } finally {
      destinationStub.restore()
      // Own fixture destinations even for the intentionally restored old-source
      // red run; cleanup never hides the semantic assertions above.
      await Promise.all(captured.map(({ stream, closed }) => closed ? undefined : new Promise((resolve, reject) => {
        stream.once('close', resolve)
        stream.once('error', reject)
        if (!stream.destroyed) stream.end()
      })))
    }
  })
})

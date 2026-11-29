const { expect } = require('chai')
const path = require('path')
const { SiteTimeHealthService, evaluateSiteTimeSnapshot, validateSiteTimeConfig } = require('../../../src/main/services/site-time-health')

describe('Protected site time health', () => {
  const config = { schema_version: 1, revision: 'site-1', site_id: 'offline-site', expected_source: '10.20.0.2',
    health_file: path.resolve('owned-health.json'), max_offset_ms: 500, max_error_bound_ms: 500, max_sample_age_ms: 90000 }
  const snapshot = () => ({ schema_version: 1, config_revision: 'site-1', expected_source: '10.20.0.2', actual_source: '10.20.0.2',
    offset_ms: 12, error_bound_ms: 8, sampled_at_utc: '2026-11-29T00:00:00.000Z', host_boot_id: 'owned-boot',
    sampled_uptime_ms: 10000, status: 'healthy', reason: 'SYNCHRONIZED', utc_accuracy: 'site-relative' })
  it('accepts bounded current-boot site-relative health without claiming UTC accuracy', () => {
    expect(evaluateSiteTimeSnapshot(snapshot(), validateSiteTimeConfig(config), 'owned-boot', 10020)).to.include({
      status: 'healthy', sample_age_ms: 20, utc_accuracy: 'site-relative' })
  })
  for (const [reason, change, uptime] of [
    ['BOOT_MISMATCH', { host_boot_id: 'previous-boot' }, 10020],
    ['CONFIGURATION_MISMATCH', { config_revision: 'previous' }, 10020],
    ['TIME_SOURCE_MISMATCH', { actual_source: 'public.pool.invalid' }, 10020],
    ['STALE_TIME_SAMPLE', {}, 100001],
    ['STALE_TIME_SAMPLE', {}, 9999],
    ['TIME_OFFSET_UNCERTAIN', { offset_ms: 400, error_bound_ms: 101 }, 10020],
    ['TIME_OFFSET_UNCERTAIN', { offset_ms: null }, 10020],
    ['INVALID_HEALTH_SNAPSHOT', { sampled_at_utc: '2026-02-31T00:00:00.000Z' }, 10020],
    ['INVALID_HEALTH_SNAPSHOT', { sampled_at_utc: 'yesterday' }, 10020],
  ]) it(`rejects ${reason} with ${JSON.stringify(change)}`, () => {
    expect(evaluateSiteTimeSnapshot({ ...snapshot(), ...change }, config, 'owned-boot', uptime)).to.include({ reason })
    expect(evaluateSiteTimeSnapshot({ ...snapshot(), ...change }, config, 'owned-boot', uptime).status).not.to.equal('healthy')
  })
  it('requires a post-jump collector sample and never treats an old healthy file as recovery', async () => {
    let uptime = 10020, wall = Date.parse('2026-11-29T00:00:00.000Z') + 20
    let health = snapshot()
    const service = new SiteTimeHealthService({ mode: () => 'production', configPath: () => path.resolve('owned-config.json'),
      readProtectedJson: async (filename: string) => filename === config.health_file ? health : config,
      bootId: async () => 'owned-boot', uptimeMs: () => uptime, wallNow: () => wall })
    expect((await service.refresh()).status).to.equal('healthy')
    uptime += 1000; wall -= 60000
    expect(await service.refresh()).to.include({ status: 'waiting', reason: 'CLOCK_JUMP_REQUIRES_FRESH_SAMPLE' })
    let caught: any
    try { await service.assertHealthy() } catch (error) { caught = error }
    expect(caught).to.include({ code: 'TIME_SYNC_REQUIRED', status: 503, transient: true })
    health = { ...snapshot(), sampled_uptime_ms: uptime + 1, sampled_at_utc: new Date(wall + 1).toISOString() }
    uptime += 2; wall += 2
    expect((await service.refresh()).status).to.equal('healthy')
  })
  it('production missing protected policy is unavailable; optional dev remains explicitly not configured', async () => {
    const missing = async () => { throw Object.assign(new Error('owned missing fixture'), { code: 'ENOENT' }) }
    for (const mode of ['production', 'qa', 'dev']) {
      const service = new SiteTimeHealthService({ mode: () => mode, configPath: () => undefined, readProtectedJson: missing })
      expect(await service.refresh()).to.include({ required: mode !== 'dev', status: 'unavailable', reason: 'NOT_CONFIGURED' })
    }
  })
  it('reuses a recent protected read on the admission path but still rejects clock jumps immediately', async () => {
    let reads = 0, uptime = 10020, wall = Date.parse('2026-11-29T00:00:00.000Z') + 20
    const service = new SiteTimeHealthService({ mode: () => 'production', configPath: () => path.resolve('owned-config.json'),
      readProtectedJson: async (filename: string) => { reads++; return filename === config.health_file ? snapshot() : config },
      bootId: async () => 'owned-boot', uptimeMs: () => uptime, wallNow: () => wall })
    await service.assertHealthy()
    for (let index = 0; index < 10; index++) { uptime++; wall++; await service.assertHealthy() }
    expect(reads).to.equal(2)
    wall += 10000
    let failure: any
    try { await service.assertHealthy() } catch (error) { failure = error }
    expect(failure.code).to.equal('TIME_SYNC_REQUIRED')
    expect(reads).to.equal(2)
  })
  it('rejects cumulative small clock corrections against the same collector sample', async () => {
    let uptime = 10020, wall = Date.parse('2026-11-29T00:00:00.000Z') + 20
    const service = new SiteTimeHealthService({ mode: () => 'production', configPath: () => path.resolve('owned-config.json'),
      readProtectedJson: async (filename: string) => filename === config.health_file ? snapshot() : config,
      bootId: async () => 'owned-boot', uptimeMs: () => uptime, wallNow: () => wall })
    await service.assertHealthy()
    let failure: any
    for (let index = 0; index < 6; index++) {
      uptime += 5000; wall += 5100 // Each correction is below the per-call jump threshold.
      try { await service.assertHealthy() } catch (error) { failure = error; break }
    }
    expect(failure, 'the retained sample must detect accumulated drift, not only each small step').not.to.equal(undefined)
    expect(failure.code).to.equal('TIME_SYNC_REQUIRED')
    expect(service.getStatus().reason).to.equal('CLOCK_JUMP_REQUIRES_FRESH_SAMPLE')
  })
  it('warm admission does not wait for a held 400ms protected refresh, but the same sample still expires', async () => {
    let uptime = 10020, wall = Date.parse('2026-11-29T00:00:00.000Z') + 20, blocking = false
    let release!: () => void, enter!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const entered = new Promise<void>(resolve => { enter = resolve })
    const service = new SiteTimeHealthService({ mode: () => 'production', configPath: () => path.resolve('owned-config.json'),
      readProtectedJson: async (filename: string) => { if (blocking) { enter(); await held }; return filename === config.health_file ? snapshot() : config },
      bootId: async () => 'owned-boot', uptimeMs: () => uptime, wallNow: () => wall })
    await service.assertHealthy()
    uptime += 6000; wall += 6000
    blocking = true
    const refresh = service.refresh()
    await entered
    let admitted = false, expiredAdmitted = false, expired: Promise<void> | undefined
    const warm = service.assertHealthy().then(() => { admitted = true })
    try {
      await Promise.resolve(); await Promise.resolve()
      expect(admitted, 'warm authority fencing must not wait behind protected OS IO').to.equal(true)
      uptime += 400; wall += 400
      uptime = 100001; wall = Date.parse('2026-11-29T00:00:00.000Z') + 90001
      expired = service.assertHealthy().then(() => { expiredAdmitted = true }, error => { expect(error.code).to.equal('TIME_SYNC_REQUIRED') })
      await Promise.resolve(); await Promise.resolve()
      expect(expiredAdmitted).to.equal(false)
      release(); await expired
      expect(expiredAdmitted, 'refresh completion cannot make an unchanged expired sample fresh').to.equal(false)
    } finally { release(); await Promise.allSettled([refresh, warm, ...(expired ? [expired] : [])]) }
  })

  it('the real protected reader rejects an owned but writable policy file', async () => {
    const fs = require('fs'), os = require('os')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'darshan-time-untrusted-'))
    const filename = path.join(root, 'config.json')
    fs.writeFileSync(filename, JSON.stringify(config), { mode: 0o666 })
    fs.chmodSync(filename, 0o666)
    try {
      const service = new SiteTimeHealthService({ mode: () => 'production', configPath: () => filename })
      expect(await service.refresh()).to.include({ required: true, status: 'unavailable', reason: 'UNTRUSTED_OR_INVALID_TIME_HEALTH' })
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
})

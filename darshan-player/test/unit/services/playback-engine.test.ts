const { normalizeModulePath } = require('../../helpers/module-paths.cjs')
const { expect } = require('chai')
const sinon = require('sinon')
const { createTempDir, cleanupTempDir } = require('../../helpers/test-utils.ts')

// Shape captured from the ordinary paired Windows three-slot scene IPC. The
// fixture keeps its immutable descriptor/layout fields but uses public example
// URLs, generic identities and owned example paths, never captured credentials.
function makePresignedThreeSlotPlaylist() {
  const layout = {
    id: 'layout-grid',
    name: 'PDF image video grid',
    aspect_ratio: '16:9',
    spec: { slots: [
      { id: 'slot-1', x: 0, y: 0, w: 0.5, h: 1 },
      { id: 'slot-2', x: 0.5, y: 0, w: 0.5, h: 0.5 },
      { id: 'slot-3', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ] },
  }
  const occurrence = {
    source: 'schedule', scheduleId: 'schedule-grid', snapshotId: 'snapshot-grid',
    publishId: 'publish-grid', presentationId: 'presentation-grid',
    presentationName: 'Three immutable ready assets',
  }
  const slots = ['pdf', 'image', 'video'].map((type, index) => {
    const mediaId = `media-${type}`
    const sha256 = String(index + 1).repeat(64)
    const bounds = layout.spec.slots[index]
    const sourceUrl = new URL(`https://storage.example.invalid/ready/${mediaId}`)
    for (const [key, value] of Object.entries({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
      'X-Amz-Credential': 'qa/20261205/us-east-1/s3/aws4_request',
      'X-Amz-Date': '20261205T072459Z',
      'X-Amz-Expires': '600',
      'X-Amz-Signature': 'a'.repeat(64),
      'X-Amz-SignedHeaders': 'host',
      'response-content-disposition': 'inline',
      'response-content-type': type === 'pdf' ? 'application/pdf' : `${type}/${type === 'image' ? 'png' : 'mp4'}`,
      'x-amz-checksum-mode': 'ENABLED',
      'x-id': 'GetObject',
    })) sourceUrl.searchParams.set(key, value)
    return {
      id: bounds.id,
      bounds: { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h },
      items: [{
        id: `item-${type}`, mediaId, type, displayMs: 10000, fit: 'contain',
        muted: true, loop: type === 'video', ...(type === 'pdf' ? { pageNumber: 1 } : {}),
        sha256, size: 1000 + index, transitionDurationMs: 0,
        localPath: `C:\\owned-qa\\cache\\${mediaId}`, localUrl: `file:///C:/owned-qa/cache/${mediaId}`,
        meta: {
          ...occurrence, layout, slotId: bounds.id, name: `${type} ready asset`,
          content_type: type === 'pdf' ? 'application/pdf' : `${type}/${type === 'image' ? 'png' : 'mp4'}`,
          source_url: sourceUrl.toString(),
          cache_key: `${mediaId}:${sha256}`, scheduleWindowId: 'window-grid',
          scheduleWindowStartsAt: '2026-12-05T07:25:00.000Z',
          scheduleWindowEndsAt: '2026-12-05T07:29:00.000Z', serverTimeOffsetMs: 0,
        },
      }],
    }
  })
  return {
    mode: 'normal', scheduleId: occurrence.scheduleId, snapshotId: occurrence.snapshotId,
    publishId: occurrence.publishId,
    items: [{
      id: 'scene:window-grid', type: 'scene', displayMs: 239000, fit: 'contain',
      muted: true, loop: false, transitionDurationMs: 0,
      meta: {
        ...occurrence, layout,
        scene: {
          layoutId: layout.id, layoutName: layout.name, aspectRatio: '16:9',
          startsAt: '2026-12-05T07:25:00.000Z', endsAt: '2026-12-05T07:29:00.000Z',
          serverTimeOffsetMs: 0, slots,
        },
      },
    }],
  }
}

describe('Playback Engine', () => {
  let sandbox
  let tempDir
  let originalRuntimeRoot

  beforeEach(() => {
    sandbox = sinon.createSandbox()
    tempDir = createTempDir('playback-engine-test-')
    originalRuntimeRoot = process.env.DARSHAN_RUNTIME_ROOT
    process.env.DARSHAN_RUNTIME_ROOT = tempDir

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services/playback') || normalizeModulePath(key).includes('src/main/services/snapshot-manager') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  })

  afterEach(() => {
    sandbox.restore()
    if (originalRuntimeRoot === undefined) {
      delete process.env.DARSHAN_RUNTIME_ROOT
    } else {
      process.env.DARSHAN_RUNTIME_ROOT = originalRuntimeRoot
    }
    cleanupTempDir(tempDir)

    Object.keys(require.cache).forEach((key) => {
      if (normalizeModulePath(key).includes('src/main/services/playback') || normalizeModulePath(key).includes('src/main/services/snapshot-manager') || normalizeModulePath(key).includes('src/common')) {
        delete require.cache[key]
      }
    })
  })

  it('emits a clear-active playback update when playback stops', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getTelemetryService } = require('../../../src/main/services/telemetry/telemetry-service')

    const send = sandbox.spy()
    const clearCurrentPlayback = sandbox.spy(getTelemetryService(), 'clearCurrentPlayback')
    const engine = getPlaybackEngine()
    engine.initialize({
      webContents: {
        send,
      },
    })

    engine.stop()

    expect(send.calledWithExactly('playback-update', {
      contentEpoch: require('../../../src/main/services/playback/content-owner').getContentOwner().getEpoch(),
      type: 'clear-active',
      reason: 'timeline-stopped',
    })).to.equal(true)
    expect(clearCurrentPlayback.calledOnce).to.equal(true)
  })

  it('clears an active layout scene when its authoritative timeline ends', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const send = sandbox.spy()
    const engine = getPlaybackEngine()
    engine.initialize({ webContents: { send } })
    engine.currentItem = {
      id: 'scene:window-1',
      type: 'scene',
      displayMs: 30_000,
      fit: 'contain',
      muted: true,
      loop: false,
      transitionDurationMs: 0,
    }

    engine.scheduler.emit('timeline-complete')

    expect(send.calledWithExactly('playback-update', {
      contentEpoch: require('../../../src/main/services/playback/content-owner').getContentOwner().getEpoch(),
      type: 'clear-active',
      reason: 'scene-window-complete',
    })).to.equal(true)
  })

  it('clears a native looping video when its authoritative schedule boundary ends', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const send = sandbox.spy()
    const engine = getPlaybackEngine()
    engine.initialize({ webContents: { send } })
    engine.currentItem = {
      id: 'looping-video',
      type: 'video',
      displayMs: 2000,
      fit: 'contain',
      muted: true,
      loop: true,
      transitionDurationMs: 0,
    }

    engine.scheduler.emit('timeline-complete', { willRepeat: false, authorityEnded: true })

    expect(send.calledWithExactly('playback-update', {
      contentEpoch: require('../../../src/main/services/playback/content-owner').getContentOwner().getEpoch(),
      type: 'clear-active',
      reason: 'timeline-authority-ended',
    })).to.equal(true)
  })

  it('preserves one-item retry behavior when restoring the current renderer item', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const send = sandbox.spy()
    const engine = getPlaybackEngine()
    engine.initialize({ webContents: { send } })
    engine.currentPlaylistItemCount = 1
    engine.currentScheduleId = 'schedule-1'
    engine.currentItem = {
      id: 'only-video',
      type: 'video',
      displayMs: 5000,
      fit: 'contain',
      muted: true,
      loop: false,
      transitionDurationMs: 0,
    }

    expect(engine.restoreCurrentItemInRenderer()).to.equal(true)
    expect(send.calledWith('media-change', sinon.match({
      scheduleId: 'schedule-1',
      restored: true,
      singleItemFrame: true,
    }))).to.equal(true)
  })

  it('ignores equivalent timeline playlist updates when only presigned asset urls changed', async () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')

    const engine = getPlaybackEngine()
    sandbox.stub(engine, 'stop')
    const startPlaylistStub = sandbox.stub(engine, 'startPlaylist').resolves()

    const basePlaylist = {
      mode: 'emergency',
      scheduleId: 'schedule-1',
      snapshotId: 'snapshot-1',
      items: [
        {
          id: 'item-1',
          type: 'url',
          mediaId: 'media-1',
          remoteUrl: 'https://status.example.com/dashboard?view=ops',
          displayMs: 10000,
          fit: 'contain',
          muted: true,
          loop: false,
          transitionDurationMs: 0,
          meta: {
            source_url: 'https://status.example.com/dashboard?view=ops',
            fallback_url: 'https://cdn.example.com/webpage-fallback.png?X-Amz-Signature=one',
          },
        },
      ],
    }

    engine.state = 'emergency'
    engine.currentTimelineFingerprint = engine.fingerprintPlaylist(basePlaylist)

    getSnapshotManager().emit('playlist-updated', {
      ...basePlaylist,
      snapshotId: 'snapshot-2',
      items: [
        {
          ...basePlaylist.items[0],
          meta: {
            ...basePlaylist.items[0].meta,
            fallback_url: 'https://cdn.example.com/webpage-fallback.png?X-Amz-Signature=two',
          },
        },
      ],
    })

    await Promise.resolve()

    expect(engine.stop.called).to.equal(false)
    expect(startPlaylistStub.called).to.equal(false)
  })

  it('changes the playlist fingerprint when only the selected PDF page changes', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const engine = getPlaybackEngine()
    const base = {
      mode: 'normal',
      scheduleId: 'schedule-1',
      items: [{
        id: 'pdf-item', type: 'pdf', mediaId: 'media-pdf', remoteUrl: 'https://cdn.example/doc.pdf',
        displayMs: 10000, fit: 'contain', muted: true, loop: false, transitionDurationMs: 0,
        pageNumber: 1,
      }],
    }

    const pageOne = engine.fingerprintPlaylist(base)
    const pageTwo = engine.fingerprintPlaylist({
      ...base,
      items: [{ ...base.items[0], pageNumber: 2 }],
    })
    const legacyPageOne = engine.fingerprintPlaylist({
      ...base,
      items: [{ ...base.items[0], pageNumber: undefined }],
    })

    expect(pageOne).not.to.equal(pageTwo)
    expect(pageOne).to.equal(legacyPageOne)
  })

  it('records direct timeline proof-of-play only after the renderer confirms display', async () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getProofOfPlayService } = require('../../../src/main/services/pop-service')
    const engine = getPlaybackEngine()
    const recordStart = sandbox.stub(getProofOfPlayService(), 'recordStart')
    engine.currentScheduleId = 'schedule-1'
    engine.currentPublishId = 'publish-1'
    const send = sandbox.spy()
    engine.mainWindow = { webContents: { send } }

    const now = Date.now()
    await engine.handlePlayItem({
      item: {
        id: 'pdf-item',
        type: 'pdf',
        mediaId: 'media-pdf',
        remoteUrl: 'https://cdn.example/doc.pdf',
        displayMs: 10000,
        fit: 'contain',
        muted: true,
        loop: false,
        transitionDurationMs: 0,
        pageNumber: 3,
      },
      startTime: now,
      endTime: now + 10000,
      index: 0,
    })

    expect(recordStart.called).to.equal(false)
    const renderToken = send.firstCall.args[1].renderToken
    expect(engine.confirmRenderedPlayback({
      itemId: 'pdf-item',
      mediaId: 'media-pdf',
      renderToken,
      pageNumber: 3,
    })).to.equal(true)
    expect(recordStart.calledWithMatch({
      scheduleId: 'schedule-1',
      publishId: 'publish-1',
      mediaId: 'media-pdf',
      pageNumber: 3,
    })).to.equal(true)
    expect(engine.confirmRenderedPlayback({
      itemId: 'pdf-item',
      mediaId: 'media-pdf',
      renderToken,
      pageNumber: 3,
    })).to.equal(false)
  })

  it('records layout proof-of-play with the authoritative applied publish identity', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getProofOfPlayService } = require('../../../src/main/services/pop-service')
    const engine = getPlaybackEngine()
    engine.currentPublishId = 'publish-layout-1'
    engine.currentScheduleId = 'schedule-1'
    engine.currentItem = {
      id: 'scene-1',
      type: 'scene',
      displayMs: 10000,
      fit: 'contain',
      muted: true,
      loop: false,
      transitionDurationMs: 0,
    }
    const recordStart = sandbox.stub(getProofOfPlayService(), 'recordStart')

    expect(engine.recordRenderedLayoutPlayback({
      scene_id: 'scene-1',
      slot_id: 'slot-1',
      item_id: 'item-1',
      media_id: 'media-1',
      schedule_id: 'schedule-1',
      playback_instance_id: 'layout-instance-1',
      started_at: '2000-01-01T00:00:00.000Z',
    })).to.equal(true)

    expect(recordStart.calledWithMatch({
      scheduleId: 'schedule-1',
      publishId: 'publish-layout-1',
      mediaId: 'media-1',
      playbackInstanceId: 'layout-instance-1',
    })).to.equal(true)
    expect(recordStart.firstCall.args[0].startedAt).not.to.equal('2000-01-01T00:00:00.000Z')
  })

  it('rejects a delayed renderer confirmation after the scheduled occurrence completed', async () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getProofOfPlayService } = require('../../../src/main/services/pop-service')
    const engine = getPlaybackEngine()
    const recordStart = sandbox.stub(getProofOfPlayService(), 'recordStart')
    engine.currentScheduleId = 'schedule-1'
    const send = sandbox.spy()
    engine.mainWindow = { webContents: { send } }
    const item = {
      id: 'late-image', type: 'image', mediaId: 'media-late', remoteUrl: 'https://cdn.example/late.png',
      displayMs: 1000, fit: 'contain', muted: true, loop: false, transitionDurationMs: 0,
    }
    const scheduledItem = { item, startTime: Date.now(), endTime: Date.now() + 1000, index: 0 }

    await engine.handlePlayItem(scheduledItem)
    const renderToken = send.firstCall.args[1].renderToken
    engine.handleItemComplete(scheduledItem)

    expect(engine.confirmRenderedPlayback({
      itemId: item.id,
      mediaId: item.mediaId,
      renderToken,
    })).to.equal(false)
    expect(recordStart.called).to.equal(false)
  })

  it('ignores equivalent scene playlist updates when only remaining scene time changed', async () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')

    const engine = getPlaybackEngine()
    sandbox.stub(engine, 'stop')
    const startPlaylistStub = sandbox.stub(engine, 'startPlaylist').resolves()

    const sceneMeta = {
      source: 'schedule',
      scheduleId: 'schedule-1',
      scene: {
        startsAt: '2026-06-19T11:38:00.000Z',
        endsAt: '2026-06-19T12:30:00.000Z',
        serverTimeOffsetMs: 100,
        slots: [
          {
            id: 'slot-1',
            bounds: { x: 0, y: 0, w: 1, h: 1 },
            items: [
              {
                id: 'slot-item-1',
                type: 'video',
                mediaId: 'media-1',
                remoteUrl: 'https://cdn.example.com/video.mp4?signature=one',
                displayMs: 464000,
                fit: 'cover',
                muted: false,
                loop: false,
                transitionDurationMs: 0,
              },
            ],
          },
        ],
      },
    }

    const basePlaylist = {
      mode: 'normal',
      scheduleId: 'schedule-1',
      snapshotId: 'snapshot-1',
      items: [
        {
          id: 'scene:window-1',
          type: 'scene',
          displayMs: 2_400_000,
          fit: 'contain',
          muted: true,
          loop: false,
          transitionDurationMs: 0,
          meta: sceneMeta,
        },
      ],
    }

    engine.state = 'playing'
    engine.currentTimelineFingerprint = engine.fingerprintPlaylist(basePlaylist)

    getSnapshotManager().emit('playlist-updated', {
      ...basePlaylist,
      snapshotId: 'snapshot-2',
      items: [
        {
          ...basePlaylist.items[0],
          displayMs: 2_100_000,
          meta: {
            ...sceneMeta,
            scene: {
              ...sceneMeta.scene,
              serverTimeOffsetMs: 500,
            },
          },
        },
      ],
    })

    await Promise.resolve()

    expect(engine.stop.called).to.equal(false)
    expect(startPlaylistStub.called).to.equal(false)
  })

  for (const [index, type] of ['pdf', 'image', 'video'].entries()) {
    it(`ignores immutable scene ${type} source presigning query rotation`, async () => {
      const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
      const { getSnapshotManager } = require('../../../src/main/services/snapshot-manager')
      const engine = getPlaybackEngine()
      sandbox.stub(engine, 'stop')
      const startPlaylist = sandbox.stub(engine, 'startPlaylist').resolves()
      const before = makePresignedThreeSlotPlaylist()
      const after = structuredClone(before)
      const item = after.items[0].meta.scene.slots[index].items[0]
      const source = new URL(item.meta.source_url)
      source.searchParams.set('X-Amz-Date', '20261205T072502Z')
      source.searchParams.set('X-Amz-Signature', 'b'.repeat(64))
      item.meta.source_url = source.toString()
      const withoutTransportChange = structuredClone(after)
      withoutTransportChange.items[0].meta.scene.slots[index].items[0].meta.source_url =
        before.items[0].meta.scene.slots[index].items[0].meta.source_url
      expect(withoutTransportChange).to.deep.equal(before)

      engine.state = 'playing'
      engine.currentTimelineFingerprint = engine.fingerprintPlaylist(before)
      getSnapshotManager().emit('playlist-updated', after)
      await Promise.resolve()

      expect(engine.stop.called).to.equal(false)
      expect(startPlaylist.called).to.equal(false)
    })
  }

  it('retains scene asset, geometry, cache-path and genuine webpage query distinctions', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const engine = getPlaybackEngine()
    const before = makePresignedThreeSlotPlaylist()
    const fingerprint = engine.fingerprintPlaylist(before)
    const changed = (mutate) => {
      const after = structuredClone(before)
      mutate(after)
      expect(engine.fingerprintPlaylist(after)).not.to.equal(fingerprint)
    }
    changed((value) => { value.items[0].meta.scene.slots[0].items[0].mediaId = 'different-media' })
    changed((value) => { value.items[0].meta.scene.slots[0].items[0].sha256 = 'f'.repeat(64) })
    changed((value) => { value.items[0].meta.scene.slots[0].items[0].size++ })
    changed((value) => { value.items[0].meta.scene.slots[0].items[0].type = 'image' })
    changed((value) => { value.items[0].meta.scene.slots[0].items[0].localPath += '-different' })
    changed((value) => { value.items[0].meta.scene.slots[0].items[0].localUrl += '-different' })
    changed((value) => { value.items[0].meta.scene.slots[0].bounds.w = 0.4 })
    changed((value) => { value.items[0].meta.publishId = 'different-publication' })
    changed((value) => { value.items[0].meta.snapshotId = 'different-snapshot' })
    changed((value) => {
      const item = value.items[0].meta.scene.slots[0].items[0]
      const source = new URL(item.meta.source_url)
      source.pathname += '-different'
      item.meta.source_url = source.toString()
    })
    changed((value) => {
      const item = value.items[0].meta.scene.slots[0].items[0]
      const source = new URL(item.meta.source_url)
      source.searchParams.set('versionId', 'different-object-version')
      item.meta.source_url = source.toString()
    })

    const webpage = structuredClone(before)
    const urlItem = webpage.items[0].meta.scene.slots[0].items[0]
    urlItem.type = 'url'
    urlItem.remoteUrl = 'https://status.example.invalid/dashboard?view=ops'
    urlItem.meta.source_url = urlItem.remoteUrl
    const webpageFingerprint = engine.fingerprintPlaylist(webpage)
    const differentPage = structuredClone(webpage)
    differentPage.items[0].meta.scene.slots[0].items[0].meta.source_url =
      'https://status.example.invalid/dashboard?view=engineering'
    expect(engine.fingerprintPlaylist(differentPage)).not.to.equal(webpageFingerprint)
    const differentRemotePage = structuredClone(webpage)
    differentRemotePage.items[0].meta.scene.slots[0].items[0].remoteUrl =
      'https://status.example.invalid/dashboard?view=engineering'
    expect(engine.fingerprintPlaylist(differentRemotePage)).not.to.equal(webpageFingerprint)

    const directPage = { mode: 'normal', scheduleId: 'schedule-webpage', items: [urlItem] }
    const differentDirectPage = structuredClone(directPage)
    differentDirectPage.items[0].meta.source_url = 'https://status.example.invalid/dashboard?view=engineering'
    expect(engine.fingerprintPlaylist(differentDirectPage)).not.to.equal(engine.fingerprintPlaylist(directPage))
  })

  it('preserves source queries for unknown, unverified, uncached and unrecognized-signing sources', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const engine = getPlaybackEngine()
    for (const makeUntrusted of [
      (item) => { item.type = 'unknown' },
      (item) => { delete item.type },
      (item) => { delete item.sha256 },
      (item) => { item.sha256 = 'invalid-descriptor' },
      (item) => { item.sha256 = 'A'.repeat(64) },
      (item) => { delete item.size },
      (item) => { item.size = 0 },
      (item) => { item.size = -1 },
      (item) => { delete item.localPath },
      (item) => { delete item.localPath; delete item.localUrl },
      (item) => { item.meta.source_url = 'https://storage.example.invalid/ready/pdf?token=one' },
    ]) {
      const before = makePresignedThreeSlotPlaylist()
      makeUntrusted(before.items[0].meta.scene.slots[0].items[0])
      const after = structuredClone(before)
      const item = after.items[0].meta.scene.slots[0].items[0]
      const source = new URL(item.meta.source_url)
      const key = source.searchParams.has('token') ? 'token' : 'X-Amz-Signature'
      source.searchParams.set(key, key === 'token' ? 'two' : 'b'.repeat(64))
      item.meta.source_url = source.toString()
      expect(engine.fingerprintPlaylist(after)).not.to.equal(engine.fingerprintPlaylist(before))
    }
  })

  it('retains direct immutable media size and local cache paths during signing renewal', () => {
    const { getPlaybackEngine } = require('../../../src/main/services/playback/playback-engine')
    const engine = getPlaybackEngine()
    for (const index of [0, 1, 2]) {
      const item = makePresignedThreeSlotPlaylist().items[0].meta.scene.slots[index].items[0]
      const before = { mode: 'normal', scheduleId: 'schedule-direct', items: [item] }
      const beforeFingerprint = engine.fingerprintPlaylist(before)
      for (const mutate of [
        (value) => { value.size++ },
        (value) => { value.localPath += '-changed' },
        (value) => { value.localUrl += '-changed' },
      ]) {
        const after = structuredClone(before)
        const nextItem = after.items[0]
        const source = new URL(nextItem.meta.source_url)
        source.searchParams.set('X-Amz-Date', '20261205T072502Z')
        source.searchParams.set('X-Amz-Signature', 'b'.repeat(64))
        nextItem.meta.source_url = source.toString()
        mutate(nextItem)
        expect(engine.fingerprintPlaylist(after)).not.to.equal(beforeFingerprint)
      }
    }
  })
})

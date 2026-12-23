# DARSHAN video and Live architecture roadmap

[Project overview](../../README.md) · [Current network](../../README.md#architecture-and-network) · [Engineering results](../../README.md#engineering-results) · [Rollout and acceptance](#rollout-and-acceptance)

**Design proposal · 23 December 2026**

The review covers application code at `8b9487d3` and the linked QA records. Each test applies to its own build and environment. Proposed features, capacity estimates and acceptance targets need runtime verification.

**Can every assigned screen show the right picture at the scheduled time?** Today a player can receive the correct schedule and still miss the video. In a local HTTPS test a healthy download stopped after 30 seconds, with 93% of the file sent. Start by making delivery reliable and showing operators which screens are at risk.

| Phase | Decision | Evidence to collect |
|---|---|---|
| [P0 · Reliable playback](#p0-reliable-playback) | Separate slow transfers from stalled ones. Prepare the next clip and keep a verified backup ready for Live. | Arrival before airtime, first picture, transition gap, freezes and recovery time |
| [P1 · Intelligent processing](#p1-intelligent-processing) | Choose between reusing, repackaging and encoding a video for its actual screen. | Bytes transferred, processing time, text legibility and playback quality |
| [P2 · Adaptive Live and monitoring](#p2-adaptive-live-and-monitoring) | Adapt the stream per receiver and test every delivery path after installation. | Picture delay, audible output, failed renewals and fallback by audience size |
| [P3 · New sources and displays](#p3-new-sources-and-displays) | Add new inputs and display modes behind explicit permissions. | Source compatibility, timing between screens and safe recovery |

## Proposed architecture

Keep the [existing deployment roles](../../README.md#one-command-offline-deployment). Add preparation decisions to the backend, reuse the job queue for media work and let the player own downloads and display transitions. This keeps the system usable on a private network and allows a site to start with a single VM.

```mermaid
flowchart TB
    accTitle: Proposed division of work between server and player
    accDescr: The player uses its verified cache for recorded content and LiveKit for broadcasts. The authorized schedule controls the visible picture. Playback and Live reports show the outcome.
    Jobs["FFmpeg workers"] <-->|Originals and outputs| Store["MinIO"]
    Store -->|Signed HTTPS via gateway| Local["Verified player cache"]
    CMS["React CMS"] -->|Approve schedule| API["Fastify and PostgreSQL"]
    API -->|HTTPS and WSS| Plan["Player schedule"]
    Presenter["Presenter"] -->|WebRTC| SFU["LiveKit"]
    SFU -->|WebRTC| Receiver["Live receiver"]
    Local -->|Recorded or backup| View["Display approved content"]
    Plan -->|Current permission| View
    Receiver -->|Decoded frame| View
    View --> Quality["Playback and Live reports"]
    classDef recorded fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e
    classDef control fill:#f1f5f9,stroke:#475569,color:#1e293b
    classDef live fill:#ffedd5,stroke:#c2410c,color:#7c2d12
    classDef screen fill:#ccfbf1,stroke:#0f766e,color:#134e4a
    class Jobs,Store,Local recorded
    class CMS,API,Plan control
    class Presenter,SFU,Receiver live
    class View,Quality screen
```

| Responsibility | Current foundation | Proposed change |
|---|---|---|
| Decide what may play | [PostgreSQL stores the schedule and command outbox](enterprise-realtime-sync.md). Valkey distributes notifications. WSS wakes a player and HTTPS reconciles the schedule. | Issue a separate list of files the player may prepare. Check current permission again before showing anything. |
| Prepare recorded video | The [upload API](../../darshan-server/src/routes/media.ts#L296) queues one High MP4 and a thumbnail. | Run analysis, encoding and thumbnail generation against one verified local source. Store immutable, approved versions. |
| Deliver and play | The [Electron cache](../../darshan-player/src/main/services/cache/cache-manager.ts) verifies files. The [renderer](../../darshan-player/src/renderer/player.ts) handles schedule changes. | Share transfer mechanics between ordinary and backup files. Keep their authorization checks separate. Prepare the next decoder only when the device has capacity. |
| Deliver Live | [LiveKit](../../darshan-media/README.md) forwards a presenter's screen and optional audio. The [player](../../darshan-player/src/main/services/live-playback-coordinator.ts) controls the switch to the backup. | Measure each renewal step, then test multiple video quality levels. Keep the fallback playable throughout. |
| Explain failures | The CMS already has [proof of play](../../darshan-server/src/routes/proof-of-play.ts) and [Live target reports](../contracts/live-target-reports.md). | Show file readiness, permission, frame progress and recovery separately. Link them to the same scheduled occurrence. |

**Why keep MP4 for recorded content?** A loop can reuse the same verified bytes hundreds of times. A file sized for the screen cuts repeated transfer costs and works with the existing cache. Live needs a different strategy because new frames arrive continuously. Keep WebRTC for low-delay events and evaluate external HLS feeds separately in P3.

## P0. Reliable playback

[Transfer deadlines](#large-downloads) · [Safe resume](#safe-resume) · [Preparation](#prepare-before-airtime) · [Transitions and freezes](#smooth-transitions-and-freeze-detection) · [Live recovery](#live-recovery)

### Large downloads

**Observed.** The [ordinary verified download](../../darshan-player/src/main/services/cache/cache-manager.ts#L942) sets a 30 s abort timer and a 30 s HTTP client timeout. Progress does not reset the abort timer. Failure removes the private partial file. The [Live backup download](../../darshan-player/src/main/services/cache/cache-manager.ts#L612) allows 600 s total and 30 s idle. The backup is a stored file delivered over HTTPS.

In the [local transfer experiment](../../README.md#why-the-download-deadline-matters), the same 9,926,949-byte MP4 ran through both paths. The fast control verified in **73 ms**. The paced ordinary transfer failed at **30.02 s** after the server wrote **9,228,961 bytes**. No incomplete file became playable. The paced backup verified in **32.16 s**. The test excluded the production gateway, Electron rendering and physical displays.

**Planning calculation.** Ideal seconds = file bytes × 8 ÷ available bits per second. Here 500 MiB is the size of the *playback file*. The default 500 MiB upload limit applies to the source. The output size can change.

| Available to one transfer | 5 Mbps | 10 Mbps | 25 Mbps | 50 Mbps | 100 Mbps | 150 Mbps |
|---|---:|---:|---:|---:|---:|---:|
| Ideal time for 500 MiB | 839 s | 419 s | 168 s | 84 s | 42 s | 28 s |
| Fits the current 30 s limit | No | No | No | No | No | Barely |

Even the backup path's 600 s default is too short for a 500 MiB file at 5 Mbps. Test backup sizing and readiness separately. A backup required in ten minutes needs a smaller approved file or an earlier download on that link.

**Proposed change.** Replace both ordinary time limits together. Use the same streaming, disk reservation, cancellation and integrity checks for both paths. Preserve the backup's separate policy and the [Windows read locks](../../darshan-player/docs/windows-cache-read-guard.md). Keep legacy assets without a verified size and checksum out of the resume path.

| Timer | Starting value for trials | Behavior |
|---|---:|---|
| Connect and first response | 10 s | Bound connection setup and time to response headers. Record which step failed. |
| No byte progress | 30 s | Restart the idle timer only when the transfer advances. Report a stalled connection separately from a slow one. |
| Overall ordinary transfer | 2–60 min | Estimate remaining time from measured throughput. Allow 1.5 × that estimate plus 30 s, with a 2 min initial minimum and a hard 60 min ceiling from the first attempt. Include retries in the ceiling. |
| Scheduling risk | Per occurrence | Warn when queue time, download and verification are likely to cross airtime. Prioritize the endangered screen or request an already approved smaller version. |

Use a conservative initial throughput estimate until bytes arrive. Recalculate against the original hard stop. Retry transient failures with a small attempt limit and randomized delay so a site outage does not restart every screen at once. See [AWS guidance on timeouts and retries](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/).

**Authorization stays independent.** The [ordinary](../../darshan-server/src/utils/media-access.ts#L200) and [backup](../../darshan-server/src/services/live-fallback-delivery.ts#L38) paths request signed URLs valid for **3,600 s**. The [secure production lock](../implementation/player-secure-offline-playback-lock.md) requires authenticated backend contact within **120 s**. Continue heartbeats during a long download. On lock, cancel pending writes and purge partial and complete media as required. A longer transfer budget, a renewed URL or a cached file cannot extend playback permission.

### Safe resume

```mermaid
sequenceDiagram
    accTitle: Proposed recovery of an interrupted file
    accDescr: The player rechecks authorization, reads the durable prefix, and asks the gateway for the rest of the same version. Only a matching partial response can extend the file. Full verification precedes cache publication.
    participant API as Backend
    participant P as Player
    participant G as HTTPS gateway
    participant D as Private disk
    P->>API: Recheck permission and file identity
    API-->>P: Current descriptor and signed URL
    P->>D: Recheck saved prefix and offset
    P->>G: Request remaining bytes with validator
    alt Matching 206 and Content-Range
        G-->>P: Remaining bytes
        P->>D: Append to private partial file
    else Full 200 response
        G-->>P: Entire file
        P->>D: Start a new file at byte zero
    end
    P->>D: Verify full size and SHA-256
    P->>API: Reconcile current permission
    API-->>P: Confirm current assignment
    P->>D: Publish only if all checks pass
```

1. **Keep partial files private.** Reserve disk space first. Save a checkpoint every 4–8 MiB as a trial. Bind it to the device, authorized owner, immutable revision, expected length, SHA-256 and strong HTTP validator. Store no credentials or signed URLs. Keep partial files outside the playable index.
2. **Confirm identity after a restart.** Check the current assignment, read and hash the durable prefix again and discard inconsistent checkpoints. A changed signature alone can refer to the same object. An ETag identifies a representation for the HTTP request. Use the approved SHA-256 for file integrity.
3. **Verify the deployed gateway.** Test a single `Range: bytes=N-` request with a strong `If-Match` validator through [Nginx and MinIO](cms-object-storage-gateway.md). Preserve the signed host, path and query and request identity encoding. Restart cleanly if the endpoint cannot guarantee the same representation.
4. **Publish atomically.** Recheck the entire file, the current owner and the cache write generation before exposing it. On withdrawal, identity change or expiry, cancel that owner's work, invalidate late writes and remove unreferenced partial files. Keep valid pins held by other authorized owners.

| Response or event | Required action |
|---|---|
| `206` partial | Require the expected start, end, total length, validator, encoding and byte count. Reject a mismatched range. |
| `200` full | Start at zero in fresh staging. Never append a full body to an existing prefix. |
| `401` or `403` | Recheck permission. Request a new URL once if still eligible. Stop on denial. |
| `412` precondition failed | Discard the stale prefix and resolve the current approved version. |
| `416` unsatisfied range | If the local file has the exact expected length, verify it from disk. Otherwise restart with a current descriptor. |
| Hash mismatch, disk full or interrupted write | Keep the bad file out of the playable cache, report the cause and protect current playback. |

The response rules follow [HTTP range semantics](https://www.rfc-editor.org/rfc/rfc9110.html#section-14) and [S3 GetObject conditions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html). Actual conditional requests through the [production proxy](../../scripts/bundle/assemble-runtime-bundle.sh#L5100) still need an integration test.

**Production transport.** The [CMS endpoint policy](../../darshan-server/src/config/index.ts#L217) requires HTTPS in production. A [backup URL parser](../../darshan-player/src/main/services/cache/cache-manager.ts#L731) accepts either HTTP or HTTPS. Audit the entire call chain, enforce trusted HTTPS and WSS at production boundaries and reject insecure redirects. Preserve isolated local QA behavior.

### Prepare before airtime

**Risk found in code.** The [server selects the active publication first](../../darshan-server/src/screens/playback.ts#L374), although [the next selection](../../darshan-server/src/services/playback-control.ts#L137) can belong to another publication. The player’s [next-item lookup](../../darshan-player/src/main/services/snapshot-manager.ts#L1061) expects matching publication and snapshot IDs. It also [prepares Live backups in sequence](../../darshan-player/src/main/services/snapshot-manager.ts#L864) before ordinary prefetch in that path. A later event can therefore compete with an earlier clip, and an upcoming publication may start with a cold cache. Reproduce both cases before changing the scheduler.

**Proposed design.** The backend sends a small, preparation-only manifest for the next authorized occurrence. Include the target screen, publication, snapshot, time window, object revision, size and SHA-256. It permits downloading the approved file. Only current playback authority can make that file visible or audible.

| Work waiting on the player | Scheduling rule |
|---|---|
| Emergency or withdrawal | Apply the command immediately. Cancel invalid work and suppress stale render events. |
| Missing current content and required Live backup | Reserve capacity first. Protect the active file and current fallback from eviction. |
| Upcoming ordinary and Live windows | Serve the smallest remaining time margin first. Combine requests for the same verified revision across schedule refreshes. |
| Later downloads | Stagger starts across screens. Back off when Live quality or free disk space drops. |

The [player defaults](../../darshan-player/src/common/config.ts#L212) allow **10 GiB** of cache and **3** concurrent prefetches. The configured **50 Mbps** budget is not enforced by the download path. Trial a shared player limit across 1–3 transfers and a site limit across players.

**What counts as ready?** Have the player report the assignment it received, bytes remaining, verification result and estimated finish time. Show **Ready for airtime** only when every required file for that screen and occurrence is verified and protected from eviction. At airtime, show **Playing** only after the visible renderer reports a frame for that occurrence. For Live, report backup readiness separately from receiving a picture.

> **Example for a 10:00 start.** If 25 screens each need a new 500 MiB copy over one 100 Mbps link, the site must move 12,500 MiB. That takes at least **17 min 29 s**. Reserving 20% of the link for other traffic increases the minimum to **21 min 51 s**. Start before **09:38**, with extra time for queueing, retries and verification. Starting all 25 downloads together cannot reduce the site total.

This borrows two proven ideas from other players. [BrightSign’s file pool](https://docs.brightsign.biz/technical/web-folder-mechanics) reuses content across presentations. [Media3’s preload manager](https://developer.android.com/media/media3/exoplayer/preloading-media/preloadmanager/concepts) prioritizes likely next items. DARSHAN can use the scheduled start time and approved object identity to decide what to prepare.

### Smooth transitions and freeze detection

**Current behavior.** The [scheduled player](../../darshan-player/src/renderer/scheduled-video-lifecycle.ts) retries startup after 250 ms and 1 s, allows 15 s for loading and watches for 10 s stalls after media events. The [transition handler](../../darshan-player/src/renderer/player.ts#L1141) records IDs and duration. Having a file on disk still leaves decoder startup work at the boundary.

**Proposed handover.** While clip A plays, prepare clip B in a muted, hidden element if the next item is authorized for preparation and the device can sustain two decoders. Recheck the current selection, time window and render token at the switch. Transfer audio ownership once. If B is late, stop A at its authorized end and use the permitted fallback or unavailable state. Cancel hidden work on a new schedule, emergency or lock. On low-capacity devices, prefetch only the bytes.

| Symptom | What the player should check | Response |
|---|---|---|
| Clock stops while a clip should play | Compare media time, buffering events, visibility, seeks and the scheduled end. | Retry from the correct schedule position, then report an interruption if progress fails. |
| Clock advances while frames stop | Compare frame callback timestamps, presented frames and decoder errors over multiple expected frame intervals. | Recreate the affected video once, then use the approved recovery path. |
| Live slide stays still | Check track state, subscription, receiver health and renderer responses. A presenter can leave a slide visible for minutes. | Keep a healthy static slide visible. Avoid restarting solely because pixels match. |
| Motion becomes jerky | Measure dropped frames divided by total frames over the same window. Correlate with simultaneous regions and hardware decode. | Suspend speculative decoding first. Report persistent device limits. |

Use [frame callbacks](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) and [playback quality counters](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/getVideoPlaybackQuality) where available. Cover [default video](../../darshan-player/src/renderer/default-media-player.ts), scheduled regions and [Live health](../../darshan-player/src/renderer/live-video-health.ts) separately. Treat unavailable counters as unknown.

[Windows loop QA](../../qa-artifacts/evidence/native-video-loop-20261205/verification.json) recorded **28 loops** and **1,030 frame callbacks** with an **83.6 ms** longest callback gap across a wrap. A [handover retest](../../qa-artifacts/evidence/initial-handover-20261205/verification.json) found full opacity in **127 samples** after removing an implicit fade. Use a high-speed camera or captured display output to check independent clips for black frames.

### Live recovery

The [9 December investigation](../qa/2026-12-live-fallback-network.md#latest-strict-tls-renewal-retest--9-december-2026-utcist) recorded **five renewal timeouts** and a fallback. The [10 December Windows retest](../../outputs/cms-issues-20261205-r2/live-reply-cause-20261210-r3/ANALYSIS.json) observed **one receiver for 15 min 29.5 s**, **1,834 healthy samples** and **zero unexpected fallbacks**. Across that run 348 renewals succeeded, one was rejected after Take Down and none timed out. The earlier fault remains unresolved.

```mermaid
sequenceDiagram
    accTitle: Current Live renewal and where to measure delay
    accDescr: A player renewal invokes the backend, the media service and a callback to the backend. Measure the whole round trip and stop showing Live when authorization ends.
    participant P as Player
    participant A as Backend
    participant M as Media service
    P->>A: Renew current admission
    A->>A: Check schedule and reserve revision
    A->>M: Validate active run
    M->>A: Check current authority
    A-->>M: Allow or deny
    M-->>A: Return remaining lease
    A->>A: Recheck revision and time window
    A-->>P: Fresh grant or rejection
```

The [player request](../../darshan-player/src/main/services/live-authority-client.ts#L71), [backend call](../../darshan-server/src/services/live-media-client.ts#L72) and [media callback](../../darshan-media/src/backend-authority.js#L7) each have a **1.5 s** timeout. The outer request includes the inner calls. The [server](../../darshan-server/src/services/live-runtime.ts#L617) requests renewal after **3 s** and limits the lease to **10 s**. The [coordinator](../../darshan-player/src/main/services/live-playback-coordinator.ts#L195) watches for a first frame within **15 s**, a renderer response within **4 s** and media health within **5 s**.

**Investigate before tuning.** Correlate client send and receipt, connection reuse, database waits, media callback, final permission check and bytes returned. The [callback opens a fresh HTTPS connection](../../darshan-media/src/backend-authority.js#L43). Benchmark connection reuse with the same certificate checks. Pass the remaining request budget to each nested call. Preserve the [3 s cleanup reserve](../../darshan-player/src/main/services/live-playback-coordinator.ts#L435) and reject stale responses.

The retest found **208 ms median** and **642 ms maximum** for correlated control requests. Two slower successes each recorded 55 queries. Measure query frequency across the full workload before attributing the failure to the database.

Keep the verified backup visible until a current, authorized receiver decodes a frame. On loss, record both time to detect the failure and time to restore the backup. A new ticket or socket alone cannot restore the picture. An explicit stop, emergency or Take Down supersedes reconnect attempts.

## P1. Intelligent processing

[Encoding decisions](#decide-what-to-encode) · [Benchmarks](#encoding-trials) · [Worker efficiency](#reduce-processing-cost) · [Approvals](#version-identity-and-approval) · [CMS tools](#operator-workflow)

### Decide what to encode

**Current behavior.** [CMS uploads](../../darshan-cms/src/lib/mediaUploadFlow.ts) accept MP4 and MOV with a configurable **500 MiB** default. At **100 MiB**, uploads switch to **16 MiB** parts with up to **3** in flight and a **24 h** session. Upload resume already exists. P0 addresses the separate download from storage to the screen.

The [current encoder](../../darshan-server/src/jobs/video-transcode.ts) produces H.264/AAC MP4 with Fast Start, rotation handling, even dimensions and `yuv420p`. Normal uploads use High at CRF 20, the slower preset and 192 kbps audio. They have no automatic resolution or frame-rate cap. WebM and six-second HLS output paths exist separately.

**Proposed decision.** Start with a rules-based analysis that tells the operator why a version was chosen. A 4K advertisement assigned to a 720p region can justify a smaller file. A menu with fine text may need the original resolution even when almost nothing moves.

```mermaid
flowchart TB
    accTitle: Choosing the least expensive acceptable version
    accDescr: Inspect the source and target. Reuse an approved match, repackage compatible streams or encode only the required output. Every new version must pass checks and approval before publication.
    Probe["Inspect file and screen"] -->|Approved match| Reuse["Reuse verified version"]
    Probe -->|Compatible streams| Copy["Repackage as MP4"]
    Probe -->|Conversion needed| Encode["Encode for the screen"]
    Copy --> Check["Check picture, sound and size"]
    Encode --> Check
    Check -->|Pass| Approve["Approve new version"]
    Check -->|Fail| Review["Hold for review"]
    Reuse --> Bind["Pin version in schedule"]
    Approve --> Bind
    classDef recorded fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e
    classDef approved fill:#ccfbf1,stroke:#0f766e,color:#134e4a
    classDef review fill:#ffedd5,stroke:#c2410c,color:#7c2d12
    class Probe,Copy,Encode,Check recorded
    class Reuse,Approve,Bind approved
    class Review review
```

1. **Inspect the file.** Use [FFprobe](https://ffmpeg.org/ffprobe.html) for codecs, profile, level, dimensions, orientation, duration, timestamps, frame rate, bitrate, pixel format and audio channels. Sample the start, middle and end as well as high-motion sections. Use [FFmpeg filters](https://ffmpeg.org/ffmpeg-filters.html) to flag black frames, silence, unexpected freezes and changes in motion. Mark intentional pauses for review.
2. **Inspect the destination.** Extend the [display profile and capability heartbeat](../../darshan-player/src/main/services/telemetry/heartbeat.ts#L256) with tested decoder limits, simultaneous video regions and effective throughput. Treat [browser decoding estimates](https://developer.mozilla.org/en-US/docs/Web/API/MediaCapabilities/decodingInfo) as hints. Verify hardware decoding on representative devices.
3. **Choose the cheapest acceptable operation.** Match a previously approved version first. Try [stream copying](https://ffmpeg.org/ffmpeg.html#Streamcopy) when codec, rotation, timestamps, sound and bitrate already fit. Otherwise compare a small number of encodes. Generate extra sizes only for actual assignments. Preserve the original.
4. **Validate the delivered output.** Decode it, inspect real dimensions and duration, check audio synchronization and compare size and quality. Use SSIM or [VMAF](https://github.com/Netflix/vmaf) alongside human checks of ticker speed, small text, QR codes, fine lines and cropping. Reject unreadable versions even when similarity scores are high.

[Netflix per-title encoding](https://netflixtechblog.com/per-title-encode-optimization-7e99442b62a2) and [MediaConvert automated ABR](https://docs.aws.amazon.com/mediaconvert/latest/ug/auto-abr.html) adapt encoding to video complexity. For signage the additional constraint is known placement. The scheduler already knows the audience and layout, so the server can choose an approved file before playback.

### Encoding trials

**Measured locally.** The [45-trial benchmark](../../README.md#encoding-trade-offs) used FFmpeg 7.1 on an Apple M4 with three inputs, five recipes and three runs each. The motion sample was a generated 10 s, 1080p, 30 fps clip. Time is median FFmpeg wall time. It excludes queueing, transfer, thumbnail and separate verification.

| Motion clip | Output | Time | SSIM | Decision to test |
|---|---:|---:|---:|---|
| High, CRF 20 slower | 9.93 MB | 6.79 s | 0.9979 | Current reference |
| CRF 20 fast | 10.53 MB | 2.24 s | 0.9978 | Save CPU time when bandwidth allows a larger file |
| Medium, CRF 24 fast | 7.06 MB | 2.10 s | 0.9945 | Check whether the visible result justifies the smaller file |
| Low, CRF 30 veryfast | 2.72 MB | 1.08 s | 0.9839 | Check loss of fine detail on smaller regions |
| Copy streams | 12.48 MB | 0.029 s | 1.0000 | Keep compatible streams when the original size is acceptable |

Medium saved **28.9%** of bytes and **69%** of processing time versus High on this sample. Across 25 first downloads that saves about **71.65 MB**. On a separate two-second fixture High increased size by **18.1%**. A single default cannot guarantee savings. Compare proposed versions with both the original and High.

**Starting points for trials.** These are proposed video bitrate ranges. The existing CRF settings allow bitrate to vary. Use the source frame rate and resolution as ceilings unless an explicit display requirement justifies conversion.

| Content | Candidate output | Video bitrate to evaluate |
|---|---|---:|
| Static announcement | 1080p at 10–15 fps | 0.5–1.5 Mbps |
| Digital menu | 1080p at 15–24 fps | 1–2 Mbps |
| Scrolling text or presentation | 1080p at 25–30 fps | 2–4 Mbps |
| Landscape or portrait advertisement | 1920 × 1080 or 1080 × 1920 at 30 fps | 3–6 Mbps |
| High motion | 1080p at 30–60 fps | 5–10 Mbps |
| Large 4K display | 2160p at 30 fps | 12–25 Mbps |
| Small layout region | 480p–720p at 15–30 fps | 0.5–2 Mbps |

### Reduce processing cost

The [upload finalizer](../../darshan-server/src/routes/media.ts#L990) hashes staging and promoted objects. The [conversion worker](../../darshan-server/src/jobs/index.ts#L858) and [thumbnail worker](../../darshan-server/src/jobs/index.ts#L1025) each read the entire source into memory. Conversion also [buffers the complete output](../../darshan-server/src/jobs/index.ts#L944) before upload.

| Backend reads from storage for one 500 MiB source | Current path | Proposed path |
|---|---:|---:|
| Verify staging and promoted source | 1,000 MiB | 1,000 MiB |
| Prepare video and thumbnail | 1,000 MiB | 500 MiB |
| **Total source reads** | **2,000 MiB** | **1,500 MiB** |

This is byte accounting for one successful pass, excluding the storage-side copy, output, retries and later variants. It predicts **50% fewer source bytes for the two processing jobs** and **25% fewer across these four reads**. Measure peak memory separately.

- **One job owns a private workspace.** Stream the source once to a size-limited temporary file, verify it, then run inspection, conversion and thumbnail steps. Record each result independently so thumbnail retries can reuse an existing approved MP4. Release temporary files on success, cancellation or failure.
- **Stream finished artifacts.** Reuse the [file upload helper](../../darshan-server/src/s3/index.ts#L146) and the [Live fallback worker's conditional write pattern](../../darshan-server/src/services/live-fallback-preparation.ts#L240). Limit concurrent encodes by disk, memory and CPU. Reserve resources for API calls and Live renewals during heavy uploads.
- **Benchmark hardware acceleration.** Compare CPU and GPU encodes at similar perceived quality under parallel playback and Live load. Record queue delay, peak memory and energy or CPU time per minute. Keep a tested software path.
- **Isolate maintenance work.** The [FFmpeg wrapper is deprecated](https://github.com/fluent-ffmpeg/node-fluent-ffmpeg). Plan a tested replacement using explicit, validated process arguments. Qualify a [supported Node.js runtime](https://nodejs.org/en/about/previous-releases) separately so runtime changes do not obscure encoder comparisons.

### Version identity and approval

**Migration risk.** The normal worker writes `<mediaId>/ready.mp4`. The [publisher](../../darshan-server/src/routes/schedule-publish-helper.ts#L191) freezes the ready object and checksum. The [resolver](../../darshan-server/src/utils/resolved-media.ts#L15) rejects conflicting versions of the same media ID within a snapshot. Generating two outputs under the existing key could change what an approved schedule plays.

| Proposed record | Minimum information | Responsibility |
|---|---|---|
| Source revision | Owner, source object, SHA-256, size, probe results | Keep the original and avoid duplicate work within authorized scope. |
| Playback version | Source revision, encoding recipe and version, output object, hash, size, dimensions, duration, approval | Deduplicate jobs by source and recipe. Store each result under a new immutable key. |
| Placement | Publication, occurrence, region, audience and approved playback version | Bind the exact version at publish time. Refresh signed URLs without changing this identity. |
| Readiness report | Screen, occurrence, version, stage, timestamp and reason | Ignore old reports after a schedule revision, reassignment or Take Down. |

First allow one selected version per media ID in each compatible snapshot. Before supporting different versions in two regions, add a versioned placement reference and negotiate player support. Preserve the existing approved MP4 for older players. Extend [orphan cleanup](../../darshan-server/src/jobs/index.ts#L595) and deletion checks to cover all published references. A failed candidate must leave the last approved output intact.

### Operator workflow

| Step | Proposed CMS change | Measure |
|---|---|---|
| Upload | Bulk upload, duplicate detection within the user's permissions, larger files after load tests, resumable progress and separate processing estimates | Completion rate, retry bytes, queue time and ETA error |
| Browse | [Library cards](../../darshan-cms/src/pages/MediaLibrary.tsx#L486) currently request video metadata. Show authorized JPEG thumbnails first. Load a preview on demand. Add tags, folders and custom thumbnails. | Requests and bytes before the first preview |
| Edit | Non-destructive trim points, reusable playlists, drag-and-drop timelines, captions, volume, crop warnings and full-layout preview | Time to publish and number of last-minute layout corrections |
| Approve | Compare source and output, explain the selected profile and show screens at risk. Treat media replacement as a new revision. | Eligible screens with an approved version verified before airtime |

## P2. Adaptive Live and monitoring

[First frame](#change-quality-without-losing-the-first-frame) · [Capacity](#live-capacity) · [Operator dashboard](#what-the-operator-should-see) · [Deployment checks](#deployment-checks)

### Change quality without losing the first frame

The [presenter](../../darshan-cms/src/lib/livePresenterMedia.ts#L72) publishes a single VP8 screen-share layer. The [receiver](../../darshan-player/src/renderer/live-receiver.ts#L86) disables adaptive streaming. The [Electron view](../../darshan-player/src/main/services/live-view-manager.ts#L60) starts hidden while the player waits for [a decoded frame](../../darshan-player/src/renderer/live-receiver.ts#L111). Both clients pin LiveKit JS 2.23.0 in the [CMS](../../darshan-cms/package.json) and [player](../../darshan-player/package.json).

**Risk to test.** [LiveKit adaptive subscriptions](https://docs.livekit.io/transport/media/subscribe/#adaptive-stream) can pause a hidden video. Enabling them at startup could leave the receiver waiting for a frame that the service has paused. Verify the specific Electron view and SDK behavior in a controlled test.

```mermaid
flowchart TB
    accTitle: Proposed Live handover with a verified backup
    accDescr: Keep the backup on screen while joining. Show Live only on a current grant and a decoded frame. Recover to an eligible backup after failure. Stop and emergency commands always override the receiver.
    Backup["Show verified backup"] --> Join["Join with video enabled"]
    Join -->|Valid grant and first frame| Show["Show Live and adapt quality"]
    Join -->|Timeout or denial| Recover["Stop receiver and recheck permission"]
    Show -->|Lost media or lease| Recover
    Recover -->|Eligible to retry| Backup
    Recover -->|Ended or revoked| Schedule["Apply current schedule or default"]
    Show -->|Emergency or Take Down| Override["Stop Live and apply new instructions"]
    classDef recorded fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e
    classDef live fill:#ffedd5,stroke:#c2410c,color:#7c2d12
    classDef control fill:#f1f5f9,stroke:#475569,color:#1e293b
    class Backup,Schedule recorded
    class Join,Show live
    class Recover,Override control
```

1. **Establish a baseline.** Log resolution, delivered bitrate, packet loss, decoded frames and audible output with the current single layer. Exercise a static slide, a moving demo, a screen-share video and a change of window.
2. **Trial simulcast.** Publish two VP8 resolutions first. Confirm actual layers in WebRTC statistics. Select a known layer while the receiver is hidden. Preserve the verified backup and switch only after a current frame.
3. **Adapt after handover.** Reduce quality during sustained congestion and wait for a stable recovery before increasing it. Test [Dynacast](https://docs.livekit.io/transport/media/advanced/) separately to stop sending layers no receiver uses. Measure publisher CPU and upload bandwidth.
4. **Rehearse with operators.** Add a countdown, authorized instant starts, microphone and shared-audio checks, backup source selection, captions and interruption reports. If no eligible fallback is available, show the existing unavailable state. Keep an explicit stop in force until the operator restarts.

### Live capacity

The [scheduler](../../darshan-server/src/services/live-scheduling.ts#L309) permits **1–25 distinct screens** per event and [up to 10 overlaps](../../darshan-server/src/services/live-scheduling.ts#L379). These are software limits. Qualify the actual host, LAN and receiver mix before committing to an audience.

Trial combined picture and sound rates of **0.8 Mbps at 480p**, **2 Mbps at 720p**, **4 Mbps at 1080p** and **6–8 Mbps for high motion**. Outgoing traffic is the sum of the rates delivered to receivers. The following estimates exclude protocol overhead, retransmission and other services.

| Scenario | Outgoing media | Decimal GB per hour |
|---|---:|---:|
| 1 receiver at 4 Mbps | 4 Mbps | 1.8 |
| 10 receivers at 4 Mbps | 40 Mbps | 18 |
| 25 receivers at 4 Mbps | 100 Mbps | 45 |
| 25 mixed receivers at 5 × 0.8, 12 × 2 and 8 × 4 Mbps | 60 Mbps | 27 |
| 10 full events at 4 Mbps per receiver | 1,000 Mbps | 450 |

The mixed example saves **40%** of outgoing media bytes compared with 25 full-HD receivers. It assumes each lower-resolution stream remains readable. A nominal 1 Gbps link has no spare capacity for the final row.

**Control load matters too.** At a nominal three-second renewal interval, 250 receivers and 10 presenters would request roughly **87 renewals per second**. Actual timing depends on completion time and retries. Measure API latency, database queries, media callbacks and simultaneous reconnects separately from media throughput. Use [LiveKit’s load-testing guidance](https://docs.livekit.io/transport/self-hosting/benchmark/) for synthetic load, then repeat with physical players.

### What the operator should see

**Proposed dashboard for a site with several events.** These illustrative rows show why a single green connection indicator can hide a problem.

| Example screen | Recorded file | Live | Recommended action |
|---|---|---|---|
| Reception | Verified and ready | Backup ready, presenter absent | Keep the welcome loop until the event starts. |
| Lobby | 62% downloaded, ETA 10:03 for a 10:00 start | Backup missing | Prioritize remaining bytes and warn the operator about the predicted miss. |
| Auditorium | Verified | WSS connected, no decoded frames | Check the media path and subscription while showing the approved backup. |
| Meeting room | Last report 45 s ago | Unknown | Check device reachability before claiming playback. |

Use these [production ports](../../README.md#architecture-and-network) as defaults. Custom deployments may differ.

| Layer | Signals to collect | What the evidence establishes |
|---|---|---|
| HTTPS API and private control · TCP 443, 3000, 18784 | TLS validation, request outcome, time to first byte, renewal time remaining | The player can reach an authorized service and get a response. |
| HTTPS objects · TCP 443, internal 9000 | Signed GET, transfer rate, resume attempts, disk space and SHA-256 | The correct bytes reached the player. |
| WSS notifications · TCP 443, 3000 | Last command, reconnects, acknowledgement and reconciliation delay | New work reached the device. Confirm the applied revision over HTTPS. |
| WSS Live signaling · TCP 18780 | Join, ticket and subscription result | The receiver negotiated a session. |
| WebRTC media · UDP 18783 or TCP 18782 | Selected route, received bitrate, loss, jitter, frame counters and audio | Media packets arrived and the receiver could decode them. |
| Player and display | First frame, visible region, freezes, dropped frames, audio state, CPU/GPU, memory and proof of play | The application reports rendering. Verify the physical display and speakers independently. |

Use [WebRTC statistics](https://www.w3.org/TR/webrtc-stats/) where supported. Preserve the [10 s Live freshness rule](../contracts/live-target-reports.md) and show stale evidence as **Unknown**. Keep per-screen history behind existing access controls. Use bounded labels such as operation, outcome and transport for [Prometheus metrics](https://prometheus.io/docs/practices/naming/). Keep unique screen IDs, media IDs and request IDs out of metric labels. Never log signed URLs or credentials.

**Test each failure independently.** Renew certificates, expire a signed URL, drop the WSS connection, block UDP in the test network and interrupt media delivery. The [production Live template](../../README.md#live-streaming) has no external TURN relay configured. Verify TCP recovery on each intended network segment.

### Deployment checks

The [one-command installer](../../README.md#one-command-offline-deployment) coordinates **six roles and 13 fresh-install steps** for the Live-enabled single-VM package. The [initial sizing guide](../runbooks/single-vm-deployment.md) proposes **24 vCPU, 24 GiB RAM and 200 GiB disk for 10–15 players**. The [staging assessment](../runbooks/single-vm-fresh-rebuild-assessment-20261213.md) recorded Data and Media startup timeouts. [Full package qualification](../../deployment/package/README.md) remains open.

**Proposed verification after installation.** Run against designated test screens and approved fixtures. Keep it separate from ordinary service startup so verification cannot take over customer screens.

| Check | Required evidence |
|---|---|
| Server | Signed package verified, configured roles healthy, FFmpeg and FFprobe available, database and storage accessible, trusted TLS in both directions of the control flow |
| Recorded video | Upload a known 1080p fixture, inspect output and thumbnail, notify over WSS, verify HTTPS download and hash, observe the first displayed frame and proof-of-play report |
| Recovery | Interrupt a transfer, resume the same version, then change the assignment and prove the old version cannot play |
| Live | With Live enabled, join from a paired player, receive a frame, check audible microphone and shared audio, interrupt the stream, observe backup, reconnect and end the event |
| Audience | Repeat with 1, 5, 10, 15 and 25 receivers while encoding and downloading. Identify real devices separately from simulated subscribers. |

Report each check independently as **Pass**, **Fail**, **Not run** or **Disabled**. A healthy server can coexist with untested physical playback. Store the build, hardware, test duration, audience size, conditions and redacted evidence with the result.

## P3. New sources and displays

Treat these as independent experiments. Each needs a test fixture, an authorization policy and a safe way back to the normal schedule.

| Experiment | Proposed integration | What to verify before enabling |
|---|---|---|
| Webcam, mobile or HDMI capture | Extend the presenter preview, permissions and [server-side publishing grants](../../darshan-media/src/livekit-adapter.js#L21). Current grants cover screen share and allowed audio. | Explicit consent, device selection, unplugging, camera switching, intentional stop and single audio owner |
| OBS and external broadcasters | Evaluate [LiveKit Ingress](https://docs.livekit.io/transport/self-hosting/ingress/) for RTMP or WHIP. Bind an authorized source to one scheduled event. | Stream credential expiry, rejected unauthorized feeds, reconnect behavior and resource limits |
| CCTV, RTSP, SRT, HLS and IPTV | Pilot an isolated gateway such as [MediaMTX](https://mediamtx.org/docs/features/publish-and-read) for compatible protocols. Define separate adapters for unsupported channel formats. | Source allowlist, camera credentials, latency, codec conversion and fallback during loss |
| Recording and replay | Evaluate [LiveKit Egress](https://docs.livekit.io/transport/self-hosting/egress/). Return approved recordings through the normal media review process. | Consent, storage quota, retention, access controls, audit and deletion |
| Live within layouts | Give each region an explicit source and fallback. Test picture-in-picture, multiple cameras, ads and a ticker alongside Live. | Simultaneous decoder limits, audio priority, failure of one region and full-screen emergency takeover |
| Synchronized screens and video walls | Start independent screens from a common clock and correct measured drift. Evaluate dedicated wall hardware and clock synchronization separately. | Measure inter-screen offset using a shared filmed timecode. Check seams and frame alignment on actual panels. |
| [AI-assisted scene analysis](ai-and-llm-roadmap.md#feature-priorities) | Explore scene markers, suggested thumbnails and highlights after the [early pilot for text and layout review](ai-and-llm-roadmap.md#pilot-and-success-measures). | Human approval, false positive rate, processing overhead and handling of sensitive footage |

Ingress and Egress add services and messaging dependencies to the offline package. Qualify them separately before assuming the existing Valkey deployment can support them. For a tiled wall, even **100 ms** of skew is **three frames at 30 fps**. Use [BrightSign’s video wall architecture](https://docs.brightsign.biz/technical/video-wall-sync-architecture) as a reference for clock and display synchronization.

## Rollout and acceptance

**First change to ship.** Reproduce the paced 32 s failure in a deterministic [cache regression test](../../darshan-player/test/unit/services/cache-manager.test.ts). Replace the ordinary transfer deadline and add distinct results for stall, cancellation, expired URL and checksum failure. Confirm uninterrupted downloads, revocation and secure purge before enabling resume. This isolates the immediate customer problem from the later storage and player changes.

| Order | Test on representative hardware | Proposed acceptance target |
|---|---|---|
| 1 · Delivery | 500 MiB at 5, 10, 25, 50 and 100 Mbps. Disconnect at 10%, 50% and 95%. Repeat with an expired URL, changed file, low disk and security lock. | All healthy transfers verify. Supported resumes preserve the valid prefix. Zero partial, corrupt or withdrawn files become playable. |
| 2 · Recorded playback | Run 72 h with at least 1,000 loops, changes between different files, multiple regions, defaults, schedule changes and emergencies. | Cached startup p95 below **500 ms**, transition gap p95 below **100 ms**, dropped frames below **1%**, audio drift below **100 ms** and no visible black flash in captured transitions. |
| 3 · Live reliability | Interrupt HTTPS, WSS and WebRTC separately. Include idle slides, motion, audio, late joins, deliberate stop and Take Down. | No playback beyond authorization. Report every unexpected fallback. Target **under 2 s** from Live loss to visible backup and **under 2 s** from emergency issuance to visible takeover on healthy screens. |
| 4 · Processing | Compare against High on real menus, portraits, ads, fast motion, 4K and small regions with concurrent Live traffic. | Trial **20–40%** smaller outputs where quality passes. One source download for processing. Record regressions and retain better existing versions. |
| 5 · Adaptive Live | Test 1–25 physical receivers in steps. Add synthetic multi-event loads of 50, 100 and 250 subscribers separately. | Target LAN picture delay p95 below **1 s**. Report first frame, loss, freezes, sound, fallback and effect on other screens. |
| 6 · New sources and sync | Exercise each source independently, then test simultaneous regions and timecoded displays. | Under **100 ms** skew for independent synchronized screens. Set a separate frame-alignment requirement for tiled walls. |

**Measurement rules.** p95 is the value at or below which 95% of observations fall. Record sample counts and failures alongside it. Time cached startup from an authorized play request to the first presented frame. Measure a transition from the last visible frame of A to the first visible frame of B. For Live, film a shared source clock and the receiving display together. Report time to detect a failure, time to restore the backup and total interruption. Meeting the 2 s goal requires earlier evidence of loss than the current 4–5 s watchdogs can provide on their own.

**Release strategy.** Use independent feature flags, additive data changes and a small test group. Restore the previous transfer policy, single approved MP4 or single-layer VP8 independently if a trial regresses. Keep previously approved revisions readable. Preserve lock, emergency and withdrawal behavior across rollback.

### Where to start testing

| Area | Existing tests to extend |
|---|---|
| Transfer, preparation and display | [Cache](../../darshan-player/test/unit/services/cache-manager.test.ts) · [Snapshots](../../darshan-player/test/unit/services/snapshot-manager.test.ts) · [Scheduled video](../../darshan-player/test/unit/renderer/scheduled-video-lifecycle.test.ts) · [Loop evidence checker](../../scripts/qa/native-video-loop-evidence.README.md) |
| Encoding and publishing | [Upload flow](../../darshan-cms/src/lib/mediaUploadFlow.test.ts) · [Media routes](../../darshan-server/src/routes/media.test.ts) · [FFmpeg integration](../../darshan-server/src/jobs/video-transcode.integration.test.ts) · [Backup preparation](../../darshan-server/src/services/live-fallback-preparation.unit.test.ts) |
| Live and installation | [Renewal and fallback](../../darshan-player/test/unit/services/live-playback-coordinator.test.ts) · [Video health](../../darshan-player/test/unit/renderer/live-video-health.test.ts) · [Gateway TLS](../../darshan-media/test/gateway-tls.test.js) · [Installer command](../../deployment/tests/test_public_command.py) |

[Back to future updates](../../README.md#future-updates) · [Current architecture](product-architecture.md) · [Runtime evidence rules](../governance/runtime-evidence-governance.md)

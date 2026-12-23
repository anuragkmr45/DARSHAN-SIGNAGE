# DARSHAN — Video-first digital signage and live streaming

DARSHAN lets a team schedule videos, broadcast a presenter’s screen and check playback across displays on a private network. The content management system (CMS) handles approvals and scheduling. Each player downloads recorded videos in advance and replays them locally. During a Live event, a verified backup stays on screen until the first video frame arrives.

**`release-02`** includes the React CMS, Fastify API, FFmpeg workers, Electron player, optional LiveKit service and one-command Ubuntu installer. The [engineering results](#engineering-results) cover video processing, download behavior and a Windows Live session.

[Video playback](#recorded-video) · [Live streaming](#live-streaming) · [Architecture](#architecture-and-network) · [One-command deployment](#one-command-offline-deployment) · [Measurements](#engineering-results) · [Roadmap](#future-updates) · [Developer guide](#working-with-the-source)

| Example campus broadcast | What the screen does |
|---|---|
| Before a lecture | Plays a cached welcome video next to a PDF timetable. The operator chooses which region has sound. |
| During the lecture | Shows the approved backup until the first Live frame arrives, then switches to the presenter. |
| If the stream drops | Returns to the verified backup while the player tries to reconnect within the approved window. |
| After the event | Resumes the applicable schedule or default presentation. An emergency can interrupt either mode. |

| Schedule a Live broadcast | Review proof of play |
|---|---|
| [![CMS screen for scheduling a broadcast and choosing a presenter](qa-artifacts/evidence/product-ui-live-page/live-1440.png)](qa-artifacts/evidence/product-ui-live-page/live-1440.png) | [![Playback report with start times, end times, outcomes and CSV export](qa-artifacts/evidence/product-ui-proof-of-play/proof-of-play-1440.png)](qa-artifacts/evidence/product-ui-proof-of-play/proof-of-play-1440.png) |

*CMS screenshots from QA with example data. Open either image for the full view.*

## Recorded video

| Step | What DARSHAN does | Implementation |
|---|---|---|
| Upload | Accepts MP4 and MOV. The browser hashes the video in chunks and uploads the original through the HTTPS gateway using signed URLs. Selecting the same file can resume a saved multipart session. | [CMS upload](darshan-cms/src/lib/mediaUploadFlow.ts) · [Upload policy](darshan-server/src/routes/media.ts) |
| Prepare | Keeps the original, queues FFmpeg conversion to H.264/AAC MP4 and generates a JPEG thumbnail separately. Operators can track pending, processing, ready and failed items. | [Processing workers](darshan-server/src/jobs/index.ts) · [Media library](darshan-cms/src/pages/MediaLibrary.tsx) |
| Compose | Preview a full-screen sequence or mix videos, images and PDFs in portrait or landscape regions. Set duration, looping and one audio region. **Contain** shows the whole frame. **Cover** fills the region and can crop the edges. | [Layout controls](darshan-cms/src/components/schedule-creator/StepMediaAssign.tsx) |
| Schedule | Target displays or groups, check conflicts, review, approve and publish. Players switch at the scheduled time. Operators can reuse a schedule or withdraw a publication with Take Down. | [Schedule editor](darshan-cms/src/pages/ScheduleCreator.tsx) · [Scheduling rules](docs/contracts/scheduling-and-emergency-spec.md) |
| Play locally | Players prefetch upcoming files, combine duplicate requests and verify file size and SHA-256. The cache protects active and pinned media and evicts the least recently used eligible files first. | [Cache manager](darshan-player/src/main/services/cache/cache-manager.ts) · [Playback engine](darshan-player/src/main/services/playback/playback-engine.ts) |
| Report | Inspect device health, screenshots, cache failures and playback records. The player queues reports offline. Operators can export proof of play as CSV. | [Screen operations](docs/support/screen-operations-runbook.md) · [Proof of play](darshan-server/src/routes/proof-of-play.ts) |

**Playback priority.** [Emergency takeover](docs/contracts/emergency-takeover-contract.md) has first priority, followed by the active published schedule, including Live. The [default selector](darshan-server/src/utils/default-media.ts) tries the screen, group, aspect ratio and global default in that order. Default videos loop muted.

**How long can a screen run offline?** The [secure production policy](docs/implementation/player-secure-offline-playback-lock.md) requires an authenticated backend response within **120 seconds**. At expiry, the player locks playback and purges cached media. To resume, it revalidates its identity and fetches the current schedule. An offline installation can operate without public internet while players remain connected to the site server.

### Video settings

| Setting | Default or behavior |
|---|---|
| Source file limit | **500 MiB** per upload, configurable with [`MAX_UPLOAD_MB`](darshan-server/src/config/index.ts). The encoded file can be larger or smaller. |
| Multipart upload | Starts at **100 MiB**, with **16 MiB** parts, up to **3** in flight and a **24-hour** session. |
| Normal output | **1 MP4** at the High setting. Fast Start places playback metadata at the front of the file. There is no automatic resolution or frame rate cap. The worker also has WebM and HLS paths with a 6-second HLS segment target. |
| [Player cache](darshan-player/src/common/config.ts) | **10 GiB** and **3** concurrent prefetches by default. The **50 Mbps** budget is a configuration value without an enforced download rate limit. |

**Bandwidth example.** A 100 MB clip played 100 times on one display needs 100 MB of video transfer if the same copy stays cached and authorized. Fetching it on every play would use 10 GB. The saving in this example is **99%**.

<details>
<summary>How DARSHAN handles encoding, playback interruptions and media changes</summary>

- The [encoder][encoder] applies rotation metadata, pads odd dimensions by at most one pixel per axis, uses `yuv420p` and reads the finished file's dimensions and duration with FFprobe.
- The [verified cache][cache] streams immutable media to disk, checks the file size and SHA-256 before publishing it, and protects pinned files. Windows adds [native read locks](darshan-player/docs/windows-cache-read-guard.md) for verified pins.
- The [video player][lifecycle] seeks to the scheduled position, loops within the assigned time slot and retries startup after **250 ms** and **1 s**. It detects a load timeout at **15 s** and a stall at **10 s**. Renewing a URL for the same media preserves playback.
- Operators can [restore eligible deleted media][restore] and [select PDF pages][pages] for a presentation. [Content ownership][ownership] survives account removal.

</details>

## Live streaming

A presenter shares one screen using the VP8 video codec. The [LiveKit media service](darshan-media/README.md) forwards the stream to approved players on the site network. With Live enabled on the backend and players, each paired display can join the scheduled broadcast automatically in full screen.

1. **Schedule the event.** Choose a presenter, time window, screens or groups, audio permissions and a required backup presentation. The [scheduler][schedule] allows **1 presenter**, **1–25 distinct screens per broadcast** and **10 overlapping broadcasts**. These are admission limits. Fleet capacity still needs measurement.
2. **Preview and start.** The [CMS checks permissions and media capacity][presenter]. The presenter selects a screen, window or supported browser tab, reviews a muted preview and starts explicitly. Microphone and captured audio are optional and depend on permission, browser and OS support.
3. **Wait for a picture.** The [receiver][receiver] keeps the verified backup visible until it decodes a frame. The backup can contain videos, images and documents. Existing eligible [HLS backups][hls] can be repackaged as MP4 without encoding the video again.
4. **Handle interruption.** The [player][coordinator] can restore the backup and retry while authorized. A missing or damaged backup produces **Content unavailable**. An administrator can stop and re-enable an event. Take Down withdraws the publication. An intentional stop requires an explicit restart.
5. **Check each screen.** [Receiver reports][reports] distinguish connection, subscription, decoded frames, audio and backup readiness. Missing reports and reports older than **10 s** show **Unknown**. Proof of play records player activity. It cannot establish what a person saw on a physical display.

<details>
<summary>Live authorization, recovery and quality settings</summary>

[Authorization requests][authority] have a **1.5 s** deadline. The server requests renewal after **3 s** and grants a lease of at most **10 s**. The player watches for **15 s** without an initial frame, **4 s** without a renderer response and **5 s** without healthy media. These timers detect failures and do not predict viewer latency.

The [publisher][publisher] and [receiver][receiver] use a single video layer. Simulcast, adaptive stream selection and dynacast are disabled. The production template has no external TURN relay. Test the actual network path before scheduling an event across subnets.

</details>

## Architecture and network

In the [production network][network], HTTPS carries files through the CMS gateway. Secure WebSockets (WSS) carry notifications and Live signaling. WebRTC carries the continuous Live picture and sound. The diagram shows the main paths with Live enabled.

```mermaid
flowchart LR
    CMS["React CMS"] -->|HTTPS| API["Fastify API"]
    API --> DB["PostgreSQL"]
    DB -->|pg-boss jobs| FF["FFmpeg worker"]
    CMS -->|Upload| GW["CMS HTTPS gateway"]
    GW <-->|HTTPS| S3["MinIO"]
    FF <-->|Original and MP4| S3
    API -->|WSS notification| P["Electron player"]
    P -->|HTTPS schedule and reports| API
    GW -->|Signed MP4| P
    P -->|Playback| TV["Display"]
    CMS -->|WebRTC screen share| LK["LiveKit"]
    LK -->|WebRTC video and audio| P
```

**How an update survives a missed notification.** PostgreSQL stores the schedule snapshots, device commands, command outbox and desired state. Valkey distributes wake-ups across API instances. A WSS notification tells a player to check for work. The player fetches the authoritative state and acknowledges it over HTTPS. Heartbeats and REST polling reconcile missed changes after reconnect. See [realtime architecture](docs/architecture/enterprise-realtime-sync.md) and [delivery verification](docs/runbooks/realtime-delivery-verification.md).

| Connection | Default ports in the production bundle | What travels over it |
|---|---|---|
| HTTPS and WSS | TCP **443** | CMS, signed uploads and downloads through the gateway, dashboard notifications |
| HTTPS and WSS | TCP **3000** | Player authentication, schedules, acknowledgements, telemetry and wake-ups |
| Internal HTTPS | TCP **9000** | Gateway and worker access to MinIO |
| Live WSS | TCP **18780** | Presenter and receiver signaling to establish the session |
| Live WebRTC | UDP **18783** preferred, TCP **18782** alternative | Encrypted audio and video |
| Internal HTTPS | TCP **18784** | Backend control of the media server |

The [production bundle][bundle] provisions certificates. The [CMS gateway][gateway] accepts TLS 1.2 and 1.3. The [player transport][tls] checks server trust, and the backend authenticates signed device requests. Keep storage and control services private. A connected WSS socket only confirms the signaling path. To verify video delivery, check for a decoded frame on the receiver. See the [Live network guide][ports].

**Planning example.** At an assumed **4 Mbps per receiver**, 25 screens require **100 Mbps** of outgoing media traffic, or **45 GB per hour** before overhead. Ten full broadcasts would total **250 receiver connections** and **1 Gbps**. Measure the server and LAN under load before committing to that audience.

## One-command offline deployment

The [unified Ubuntu installer][installer] starts a single-VM installation with one command from a prepared, signed offline package. It verifies the package, site authorization and host prerequisites, then coordinates **6 roles** across [**13 fresh-install steps**][steps]. The workflow stages offline images, prepares storage, starts services in order, checks their health and records restart policies.

> **Release status.** The [package generator](deployment/package/README.md) still blocks a production handoff pending full Linux and Windows qualification. The [December staging assessment][assessment] records Data and Media startup timeouts. Fresh installation, recovery and multi-screen playback still need end-to-end testing.

| Role | Responsibility |
|---|---|
| Data | PostgreSQL and MinIO hold schedules, originals, playback copies and thumbnails. |
| Valkey | Distributes real-time notifications across backend processes. |
| Backend | Serves APIs, runs database initialization and processes media with FFmpeg. |
| CMS | Serves the operator interface and HTTPS gateway. |
| Media | Runs LiveKit. The installer checks Media readiness before enabling Live. |
| Observability | Provides Prometheus metrics, Grafana dashboards and alerts. |

The general builder defaults to split VMs with Live disabled. The [six-role configuration][single] uses `DEPLOYMENT_TOPOLOGY=single-vm` and `INCLUDE_LIVE_MEDIA=true`. Its starting test allocation is **24 vCPU, 24 GiB RAM and 200 GiB disk for 10–15 players**. The signed package defines the actual host requirements. Windows devices use a separate [`Deploy-Player.exe` workflow][windows] and pairing step.

### Fresh installation example

Use an approved empty Ubuntu target. Independently verify the bootstrap hash before running it. From the **signed package directory**, provide the approved manifest hash, external public key path, SHA-256 of its DER encoding, site authorization reference and transaction ID. The variables below represent those inputs. Administrator input may still be required locally.

```bash
sudo bash ./deploy.sh --operation fresh \
  --package "$PWD" \
  --expected-manifest-sha256 "$MANIFEST_SHA256" \
  --trust-anchor "$EXTERNAL_PUBLIC_KEY" \
  --trust-anchor-sha256 "$KEY_SHA256" \
  --authorization-ref "$FRESH_AUTHORIZATION_REF" \
  --transaction-id "$TRANSACTION_ID"
```

The [deployment contract](deployment/CONTRACT.md) defines eight operations. Use `verify` and `status` for inspection, `fresh` for installation, `update` to preserve data during an upgrade and `legacy-cms` for migration. The [site policy][policy] governs `resume` and `recover` after interruptions. `reset` requires separate authorization and explicit confirmation of its scope.

**Preparing the package.** Use the [production bundle guide][network] and [single-VM runbook][single] to prepare certificates, offline images and a private site file. Export all components from the same revision. The following command builds the role bundles on the build machine. The unified package also needs its signed site descriptor, manifest and bootstrap.

```bash
bash scripts/bundle/build-production-bundle.sh "$SITE_ENV_FILE"
```

## Engineering results

The December 2026 engineering review reported **114 passing local checks** across transport and bundle configuration (45) and deployment (69). Examples include [gateway TLS][gatewaytest] and [installer command handling][installertest]. These checks exercised code and configuration. The Windows tests below measured actual player behavior on one device.

| Evidence | Observation | Scope |
|---|---|---|
| [Windows looping][loops] | **28 native loops**, 1,030 frame callbacks over about 85 s. The longest callback gap across a loop was 83.6 ms. | Playback timing only. Physical pixel continuity remains unverified. |
| [First scheduled scene][fade] | All **127** samples were at full opacity after removing an implicit 500 ms fade. | Confirms brightness for this transition. Gapless playback needs separate testing. |
| [Windows Live retest][liveqa] | **1 receiver**, **15 min 29.5 s**, **1,834 healthy samples**, **0 unexpected fallbacks** in the observed interval. Across the run, 348 renewals succeeded with zero timeouts. | Correlated control requests took 208 ms median and 642 ms maximum. Actual picture latency, audible output and multi-screen behavior remain open. The earlier intermittent fallback was not reproduced. |

### Encoding trade-offs

A local benchmark of the [encoder][encoder] at `8b9487d3` used an Apple M4, FFmpeg 7.1, three clips, five processing options and three trials per combination (**45 trials**). The two generated samples below were 10 s at 1080p and 30 fps. Times are medians for FFmpeg alone. File sizes use decimal MB.

| [Profile][encoder] | CRF / preset / audio | Scrolling notice | High motion | Motion SSIM |
|---|---|---:|---:|---:|
| Original | Input | 0.934 MB | 12.48 MB | 1.0000 |
| **High · upload default** | 20 / slower / 192 kbps | 0.675 MB · 3.37 s | 9.93 MB · 6.79 s | 0.9979 |
| Medium | 24 / fast / 128 kbps | 0.532 MB · 1.40 s | 7.06 MB · 2.10 s | 0.9945 |
| Low | 30 / veryfast / 96 kbps | 0.278 MB · 0.73 s | 2.72 MB · 1.08 s | 0.9839 |
| Faster High experiment | 20 / fast / 192 kbps | 0.812 MB · 1.36 s | 10.53 MB · 2.24 s | 0.9978 |
| Repackage experiment | Copy existing streams | 0.934 MB · 0.024 s | 12.48 MB · 0.029 s | 1.0000 |

Medium made the motion clip **28.9% smaller** than High and cut encoding time by **69%**. High increased the size of the third clip, a 2 s, 640 × 360 fixture, by **18.1%**. CRF controls compression quality. SSIM estimates picture similarity, with 1.0 indicating a match under that metric. Text readability, sound and device compatibility require separate checks.

### Why the download deadline matters

A local HTTPS server sent the same **9.93 MB** MP4 to an isolated copy of the [player cache][cache]. A fast control verified in **73 ms**. With continuous delivery paced over about 32 s, the ordinary transfer stopped at **30.02 s** after the server had sent **93%**. The player kept no incomplete copy for playback. The Live backup path verified the file in **32.16 s** because it allows **10 min total** and **30 s idle**.

A **500 MiB playback file** needs about **140 Mbps per screen** to meet a fixed 30 s deadline. At 50 Mbps it takes about **84 s**, even before overhead. This is why resumable delivery and a separate inactivity timeout come first on the roadmap.

## Future updates

These are proposals. The targets below still need testing on representative content, screens and networks.

| Priority | Work | How to judge it |
|---|---|---|
| **P0 · Delivery** | Use size and throughput to set deadlines. Resume partial files safely, recheck authorization and hashes, prioritize upcoming slots and stagger downloads. Enforce HTTPS and WSS on custom endpoints. | Complete healthy **500 MiB** transfers at **5–100 Mbps**. Show which screens lack verified media before airtime. |
| **P0 · Playback and Live reliability** | Prepare the next video in advance, detect freezes and dropped frames, verify hardware decoding, diagnose renewal failures and test emergency takeover. | Run for **72 hours**. Target cached startup under **500 ms**, transition gaps under **100 ms**, dropped frames below **1%** and audio drift under **100 ms**. |
| **P1 · Intelligent video processing** | Inspect codecs, resolution, motion, text, orientation, silence and black or frozen frames. Reuse compatible streams or generate only the versions needed for a device or layout. | Compare 480p, 720p, 1080p and 4K against the source. Test a **20–40%** size reduction while preserving text and motion. Keep separate hashes and approvals per version. |
| **P1 · Processing efficiency** | Share a single source download between conversion and thumbnails, stream output to storage, bound CPU and memory use, benchmark GPU encoding and reserve resources for Live. | For a 500 MiB input, reduce source reads from approximately **1,000 MiB to 500 MiB** across the two jobs. Measure memory and Live quality during encoding. |
| **P1 · Operator tools** | Show generated thumbnails before loading previews. Add bulk uploads, duplicate checks, processing progress and ETA, trimming, playlists, timeline previews, captions, volume controls and crop warnings. | Compare library traffic and time to publish. Show source size, output size, compatibility and download readiness per screen. |
| **P2 · Adaptive Live** | Test multiple quality layers, automatic bandwidth changes, rehearsal, audio checks, backup sources and captions. | Test **1, 10, 15 and 25** receivers under load. Target LAN picture delay under **1 s**, fallback and emergency response under **2 s**. |
| **P2 · Monitoring and deployment** | Separate HTTPS, WSS and WebRTC health. Track frame rate, freezes, packet loss, audio, cache, CPU/GPU and first-frame time. Automate an upload, playback, Live and fallback check after installation. | Report server, recorded playback, Live and audience capacity separately. Mark untested outcomes explicitly. |
| **P3 · New sources and layouts** | Evaluate webcams, HDMI, CCTV/RTSP, OBS/RTMP, SRT, HLS and IPTV. Explore recording, replay, camera switching, Live inside a layout, video walls and AI-assisted scene analysis. | Verify each source on real devices. Target under **100 ms** difference between synchronized screens on a controlled LAN. |

<details>
<summary>Proposed processing rules, Live quality trials and operator controls</summary>

**Intelligent encoding.** Start with FFprobe metadata and short motion, silence and freeze checks. If an existing MP4 meets the assigned screen’s codec, resolution, bitrate and quality requirements, test copying its streams into a Fast Start container. Otherwise, encode for the actual layout region. Compare the output against the original and verify fine text on the target display before approval.

| Trial content | Candidate output | Video bitrate to test |
|---|---|---:|
| Static notices and menus | 1080p at 10–24 fps | 0.5–2 Mbps |
| Presentations and scrolling text | 1080p at 25–30 fps | 2–4 Mbps |
| Landscape or portrait ads | 1920 × 1080 or 1080 × 1920 at 30 fps | 3–6 Mbps |
| High motion | 1080p at 30–60 fps | 5–10 Mbps |
| Large displays | 2160p at 30 fps | 12–25 Mbps |
| Small layout regions | 480p–720p at 15–30 fps | 0.5–2 Mbps |

**Live trials.** Compare combined audio and video rates of 0.8 Mbps at 480p, 2 Mbps at 720p, 4 Mbps at 1080p and 6–8 Mbps for high motion. Measure first-frame time, packet loss, audible output and backup recovery while FFmpeg is busy.

**Operator experience.** Explore larger uploads, custom thumbnails, hover previews, folders, tags, controlled media replacement and drag-and-drop timelines. For Live, evaluate authorized instant broadcasts, countdowns, mobile cameras, picture-in-picture, interruption alerts and event reports.

</details>

## Working with the source

Start at the repository root with **Node.js 20.16 or later in the 20.x series**. This first command runs the [video loop checker tests](scripts/qa/native-video-loop-evidence.README.md) using synthetic timing traces and Node’s built-in test runner. It needs no database, player or package installation.

```bash
node --test scripts/qa/native-video-loop-evidence.test.cjs
```

To see how the CMS resumes interrupted uploads, run the tests below. They simulate the media API and browser transfers.

```bash
cd darshan-cms
npm ci
npm run test:unit -- src/lib/mediaUploadFlow.test.ts
```

Follow each component's setup guide for environment settings and dependencies. The backend uses PostgreSQL, MinIO, pg-boss and FFmpeg. Use a dedicated database ending in `_test` for database tests. Run commands from the indicated directory.

| Directory | Install and build | Checks | A good first test to read |
|---|---|---|---|
| [`darshan-cms/`](darshan-cms/README.md) · React and Vite | `npm ci && npm run build` | `npm run lint` · `npm run test:unit` | [Multipart uploads](darshan-cms/src/lib/mediaUploadFlow.test.ts) |
| [`darshan-server/`](darshan-server/README.md) · TypeScript and Fastify | `npm ci && npm run build` | `npm run test:unit` · `npx vitest run` | [Media API](darshan-server/src/routes/media.test.ts) |
| [`darshan-player/`](darshan-player/README.md) · Electron | `npm ci && npm run build` | `npm run test:unit` | [Cache management](darshan-player/test/unit/services/cache-manager.test.ts) · [Live recovery](darshan-player/test/unit/services/live-playback-coordinator.test.ts) |
| [`darshan-media/`](darshan-media/README.md) · LiveKit and WebRTC | `npm ci --ignore-scripts` | `npm run check` · `npm test` | [Gateway TLS][gatewaytest] |

<details>
<summary>Platform checks, deployment guides and release status</summary>

Run the platform checks from the repository root.

```bash
bash scripts/verify/validate-realtime-sync-phase7-assets.sh
bash scripts/verify/validate-realtime-sync-phase8-assets.sh
bash scripts/verify/validate-observability-assets.sh
```

- **Infrastructure** — [Deployment templates](deploy/) · [Build and export scripts](scripts/) · [Release manifests](manifests/) · [Standards](standards/) · [Unified installer](deployment/LINUX_EXECUTION.md)
- **Operations** — [Product packaging](docs/runbooks/product-export-packaging.md) · [Bundle builder](docs/runbooks/onprem-bundle-builder.md) · [On-premises QA](docs/runbooks/onprem-qa-setup.md) · [Production guide](docs/runbooks/onprem-production-setup.md) · [Hardening](docs/runbooks/realtime-sync-qa-prod-hardening.md)
- **Realtime rollout** — [Runbook](docs/implementation/realtime-sync-implementation-runbook.md) · [Project status](docs/implementation/realtime-sync-project-status.md) · [Approval log](docs/implementation/realtime-sync-phase-approval-log.md). Phase 8 includes local Valkey fanout checks. Production approval awaits air-gapped runtime evidence. Mobile and TV adapters remain gated on that review or explicit deferral.
- **Compatibility** — Earlier names include Signhex, Hexmon, HexmonSignage, `signhex-server`, `signhex-nexus-core`, `signage-screen` and `signhex-platform`. Preserve aliases needed for deployed devices, stored browser state, dashboards and environment variables.

</details>

### Contributing and licensing

For a video change, include the source properties, player hardware, steps to reproduce and before/after results. Keep rollout changes behind feature flags, document rollback and use additive migrations. Preserve architecture and QA records. Exclude generated bundles, build outputs, secrets, certificates, production settings and customer data from commits.

The [server manifest](darshan-server/package.json) declares MIT and the [player manifest](darshan-player/package.json) declares Apache-2.0. This checkout has no repository-wide license file. The [CMS](darshan-cms/package.json) and [media service](darshan-media/package.json) manifests have no license declaration.

[encoder]: darshan-server/src/jobs/video-transcode.ts
[cache]: darshan-player/src/main/services/cache/cache-manager.ts
[lifecycle]: darshan-player/src/renderer/scheduled-video-lifecycle.ts
[restore]: darshan-server/src/routes/media.ts
[pages]: darshan-server/docs/document-page-selection.md
[ownership]: darshan-server/docs/deleted-user-content-ownership.md
[schedule]: darshan-server/src/services/live-scheduling.ts
[presenter]: darshan-cms/docs/live-presenter-runtime.md
[receiver]: darshan-player/src/renderer/live-receiver.ts
[hls]: darshan-server/src/services/live-fallback-hls.ts
[coordinator]: darshan-player/src/main/services/live-playback-coordinator.ts
[reports]: docs/contracts/live-target-reports.md
[authority]: darshan-player/src/main/services/live-authority-client.ts
[publisher]: darshan-cms/src/lib/livePresenterMedia.ts
[network]: docs/runbooks/source-free-production-bundle-deployment.md
[bundle]: scripts/bundle/production-bundle-config.mjs
[gateway]: scripts/bundle/assemble-runtime-bundle.sh#L5062
[tls]: darshan-player/src/main/services/network/transport-tls.ts
[ports]: docs/runbooks/live-media-vm-deployment.md
[installer]: deployment/deploy.sh
[steps]: scripts/single-vm/replacement_transaction.py
[single]: docs/runbooks/single-vm-deployment.md
[windows]: deployment/windows/README.md
[policy]: deployment/contract/site.py
[assessment]: docs/runbooks/single-vm-fresh-rebuild-assessment-20261213.md
[gatewaytest]: darshan-media/test/gateway-tls.test.js
[installertest]: deployment/tests/test_public_command.py
[loops]: qa-artifacts/evidence/native-video-loop-20261205/verification.json
[fade]: qa-artifacts/evidence/initial-handover-20261205/verification.json
[liveqa]: outputs/cms-issues-20261205-r2/live-reply-cause-20261210-r3/ANALYSIS.json

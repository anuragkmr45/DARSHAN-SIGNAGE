# DARSHAN · Digital signage and live streaming

**Schedule videos and broadcast live on a private network.** Approve content, choose displays and review playback in one content management system (CMS). Each player downloads videos in advance and can switch to a verified backup if a Live stream drops.

[Product tour](#product-tour) · [Architecture](#architecture-and-network) · [Test results](#engineering-results) · [Developer guide](#working-with-the-source) · [Roadmap](#future-updates) · [AI plans](#ai-and-language-models)

[![Example campus display. A cached welcome video gives way to a live lecture. If the stream drops, the player can restore an approved standby presentation.](docs/architecture/assets/darshan-playback.svg)](docs/architecture/assets/darshan-playback.svg)

| [Recorded video](#recorded-video) | [Live streaming](#live-streaming) | [Offline deployment](#one-command-offline-deployment) |
|:---:|:---:|:---:|
| **10 GiB** of cache per player by default | **1–25 screens** per scheduled event | **1 command** for 6 server roles on Ubuntu |

> **Release status** · `release-02` includes a React CMS, Fastify API, FFmpeg workers, Electron player and optional LiveKit service. [Production deployment](#one-command-offline-deployment) and [multi-screen capacity](#engineering-results) still need validation. [AI features](#ai-and-language-models) are proposed.

## Product tour

Choose displays, preview the layout and submit for approval. Open a screenshot for the full CMS view.

| Choose the audience | Review the presentation |
|---|---|
| [![Schedule creator with an individual screen selected and a separate group option](qa-artifacts/evidence/cms-reschedule-20261210/actual-screens-selected.png)](qa-artifacts/evidence/cms-reschedule-20261210/actual-screens-selected.png) | [![Schedule review showing a landscape preview, assigned media, duration and approval action](qa-artifacts/evidence/cms-reschedule-20261210/actual-review-preview.png)](qa-artifacts/evidence/cms-reschedule-20261210/actual-review-preview.png) |

<details>
<summary>See Live event scheduling and proof of play</summary>

| Schedule a Live event | Review playback records |
|---|---|
| [![Live broadcasts page with a presenter source and audio permissions](qa-artifacts/evidence/product-ui-live-page/live-1440.png)](qa-artifacts/evidence/product-ui-live-page/live-1440.png) | [![Player-reported outcomes, start and end times and CSV export](qa-artifacts/evidence/product-ui-proof-of-play/proof-of-play-1440.png)](qa-artifacts/evidence/product-ui-proof-of-play/proof-of-play-1440.png) |

These QA captures use example data. Proof of play records player activity. A physical display check is still needed to confirm what viewers saw.

</details>

## Recorded video

1. **Upload an MP4 or MOV.** The [browser](darshan-cms/src/lib/mediaUploadFlow.ts) hashes the original in chunks and uploads it using signed HTTPS links. Reselecting the same file can resume a saved multipart session.
2. **Prepare the playback copy.** [FFmpeg workers](darshan-server/src/jobs/index.ts) keep the original, produce an H.264/AAC MP4 and generate a JPEG thumbnail. The [Media Library](darshan-cms/src/pages/MediaLibrary.tsx) shows processing status and failures.
3. **Build a layout.** Combine video, images and PDF pages in portrait or landscape. Set duration, looping and fit in the [layout controls](darshan-cms/src/components/schedule-creator/StepMediaAssign.tsx). Cover fills the region and may crop the picture. Contain keeps the full frame. One region can have sound.
4. **Approve and publish.** [Schedule](darshan-cms/src/pages/ScheduleCreator.tsx) a screen or group, check [conflicts](docs/contracts/scheduling-and-emergency-spec.md) and publish. Reuse a previous schedule or withdraw it with Take Down.
5. **Play and verify.** The [player](darshan-player/src/main/services/playback/playback-engine.ts) prefetches and verifies files. Operators can check [screenshots and device health](docs/support/screen-operations-runbook.md) or export [proof of play](darshan-server/src/routes/proof-of-play.ts) as CSV. The player queues reports when disconnected.

**What takes priority?** [Emergency takeover](docs/contracts/emergency-takeover-contract.md) interrupts recorded and Live content. Otherwise the active published schedule plays first. The [default selector](darshan-server/src/utils/default-media.ts) checks the display, group, aspect ratio and global default in that order. Default videos loop muted.

**Does it need the internet?** A site can run without public internet. In [secure production mode](docs/implementation/player-secure-offline-playback-lock.md), the player locks playback and purges cached media **120 seconds** after the last authenticated response from the site backend. Recovery revalidates identity and fetches the current schedule.

### Video settings

| Setting | Current default |
|---|---|
| [Source file](darshan-server/src/config/index.ts) | **500 MiB** per upload, configurable with `MAX_UPLOAD_MB`. The encoded size can differ. |
| [Multipart upload](darshan-server/src/routes/media.ts) | Starts at **100 MiB**. Up to **3** concurrent **16 MiB** parts with a **24-hour** session. |
| [Encoding][encoder] | One Fast Start MP4 at High quality. No automatic resolution or frame rate cap. |
| [Player cache](darshan-player/src/common/config.ts) | **10 GiB** and **3** concurrent prefetches. The configured **50 Mbps** budget does not currently limit the download rate. |

A 100 MB clip played 100 times on one display needs **100 MB** of video transfer if the same authorized copy stays cached. That saves **99%** compared with downloading **10 GB** across 100 plays.

<details>
<summary>Encoding, cache protection and playback recovery</summary>

- The [encoder][encoder] applies rotation metadata, pads odd dimensions by at most one pixel per axis, uses `yuv420p` and checks the output with FFprobe. Separate WebM and HLS paths exist. HLS targets 6-second segments.
- The [cache][cache] combines duplicate requests, streams immutable files to disk and checks size and SHA-256 before use. It evicts the least recently used eligible files first and protects active and pinned media. Windows adds [native read locks](darshan-player/docs/windows-cache-read-guard.md).
- The [video player][lifecycle] seeks to the scheduled position and loops within the assigned window. Startup retries occur after **250 ms** and **1 s**. Load and stall timers are **15 s** and **10 s**. Renewing a signed URL for the same media preserves playback.
- Operators can [restore eligible deleted media][restore] and [select PDF pages][pages]. [Content ownership][ownership] survives account removal.

</details>

## Live streaming

With Live enabled on the server and players, one presenter shares a screen, window or supported browser tab. [LiveKit](darshan-media/README.md) forwards VP8 video to approved displays. Players join automatically in full screen.

| During an event | What happens |
|---|---|
| **Schedule** | Select one presenter, target screens, time window, audio permissions and a required backup. The [scheduler][schedule] permits **1–25 screens per event** and **10 overlapping broadcasts**. |
| **Start** | The [presenter][presenter] checks a muted preview and starts explicitly. Microphone and shared audio depend on permissions, browser and OS support. |
| **First picture** | The [receiver][receiver] keeps the verified backup visible until it decodes a Live frame. The backup can include videos, images and documents. |
| **Interruption** | The [player][coordinator] can restore the backup and retry while authorized. If the backup is missing or damaged, it shows **Content unavailable**. |
| **Finish** | At the end of the window, the player returns to the applicable schedule or default. An intentional stop requires an explicit restart. Take Down withdraws the publication. |

[Per-screen reports][reports] distinguish connection, subscription, decoded frames, audio and backup readiness. Missing reports and reports older than **10 seconds** show **Unknown**.

<details>
<summary>Live permissions, recovery timers and quality limits</summary>

- The CMS checks permissions and service capacity. An administrator can stop and re-enable an event. Eligible [HLS backups][hls] can be repackaged as MP4 without re-encoding video.
- [Authorization requests][authority] have a **1.5 s** deadline. Renewal is requested after **3 s** and each lease lasts at most **10 s**.
- The player watches for **15 s** without a first frame, **4 s** without a renderer response and **5 s** without healthy media. These timers measure failure detection. Picture latency needs separate testing.
- The [publisher][publisher] and [receiver][receiver] use a single video layer. Simulcast, adaptive streaming and dynacast are disabled. The production template has no external TURN relay. Verify the actual network path across subnets.

</details>

## Architecture and network

**HTTPS** carries files, schedules and reports. **Secure WebSockets (WSS)** carry notifications and Live signaling. **WebRTC** carries Live audio and video. To verify Live reception, check for a decoded frame on the player.

```mermaid
flowchart TB
    accTitle: Recorded media, control and Live transport on a private network
    accDescr: FFmpeg and MinIO prepare recorded files. The CMS gateway serves them over HTTPS. The backend sends schedule notifications over WSS. The player checks the schedule over HTTPS and receives Live media through LiveKit.
    Worker["FFmpeg workers"] <-->|Source and MP4| Store["MinIO"]
    Store <-->|HTTPS| Gateway["CMS media gateway"]
    CMS["React CMS"] -->|Signed upload| Gateway
    CMS -->|Schedule and approve| API["Fastify API"]
    DB["PostgreSQL"] <--> API
    Presenter["Presenter"] -->|WebRTC| SFU["LiveKit"]
    Gateway -->|Signed HTTPS file| Player["Electron player"]
    API <-->|HTTPS and WSS| Player
    SFU -->|Live audio and video| Player
    Player --> TV["Display"]
    classDef files fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e
    classDef control fill:#f1f5f9,stroke:#475569,color:#1e293b
    classDef live fill:#ffedd5,stroke:#c2410c,color:#7c2d12
    classDef screen fill:#ccfbf1,stroke:#0f766e,color:#134e4a
    class Worker,Store,Gateway files
    class CMS,API,DB control
    class Presenter,SFU live
    class Player,TV screen
```

**If a notification is missed,** the player recovers the current schedule over HTTPS. PostgreSQL stores schedule snapshots, commands and desired state. Valkey distributes notifications between API instances. Heartbeats and polling reconcile changes after reconnect. [Realtime architecture](docs/architecture/enterprise-realtime-sync.md) · [Delivery verification](docs/runbooks/realtime-delivery-verification.md)

<details>
<summary>Production ports, TLS and network capacity</summary>

| Default port | Traffic in the production bundle |
|---|---|
| TCP **443** | HTTPS and WSS for the CMS, signed transfers and dashboard notifications |
| TCP **3000** | HTTPS and WSS for player authentication, schedules, acknowledgements and telemetry |
| TCP **9000** | Internal HTTPS for gateway and worker access to MinIO |
| TCP **18780** | WSS for Live presenter and receiver signaling |
| UDP **18783** or TCP **18782** | Encrypted WebRTC media with UDP preferred |
| TCP **18784** | Internal HTTPS for backend control of the media server |

The [production bundle][bundle] provisions certificates. The [CMS gateway][gateway] accepts TLS 1.2 and 1.3. The [player transport][tls] checks server trust. The backend authenticates signed device requests. Keep storage and control services private. See the [production network guide][network] and [Live ports][ports].

At an assumed **4 Mbps per receiver**, 25 screens need **100 Mbps** outgoing, or **45 GB per hour** before overhead. Ten full broadcasts would use **1 Gbps** for **250 receiver connections**. These are planning estimates. Measure server and network capacity under load.

</details>

## Engineering results

The December 2026 review reported **114 passing local checks** covering transport and bundle configuration (45) and deployment (69). Examples include [gateway TLS][gatewaytest] and [installer command handling][installertest]. The playback evidence below comes from **one Windows player**.

| Test | Observed result |
|---|---|
| [Video loop][loops] | **28 loops** and 1,030 frame callbacks in about 85 s. The longest callback gap across a loop was 83.6 ms. |
| [First scene][fade] | **127 of 127** samples at full opacity after removing an implicit 500 ms fade. |
| [Live retest][liveqa] | **15 min 29.5 s** with 1,834 healthy samples and **0 unexpected fallbacks**. |
| [Live authorization][liveqa] | **348 renewals** succeeded with zero timeouts. Correlated control requests took 208 ms median and 642 ms maximum. |

**Still open.** The [earlier Live renewal failures](docs/qa/2026-12-live-fallback-network.md) remain unresolved. Physical frame continuity, transitions between clips, picture latency, audible output and multi-screen capacity need separate tests.

### Why the download deadline matters

A healthy **9.93 MB** HTTPS transfer stopped at **30.02 s** after the server had sent **93%**. The isolated [player cache][cache] rejected the incomplete file. A fast control verified in 73 ms. The same paced file verified through the Live backup path in 32.16 s because that path allows 10 minutes total and 30 seconds idle.

A 500 MiB playback file needs about **140 Mbps** to finish within 30 seconds. At 50 Mbps it takes about **84 seconds** before overhead. [The first proposed fix](docs/architecture/video-and-live-roadmap.md#large-downloads) separates slow downloads from stalled ones.

### Encoding trade-offs

In a local test on a 10-second motion clip, Medium produced a **28.9% smaller file** and took **69% less time** than High. On a separate two-second fixture, High increased file size by **18.1%**. Normal uploads still use High.

<details>
<summary>Compare encoding profiles and results from 45 FFmpeg trials</summary>

A local benchmark of the [encoder][encoder] at `8b9487d3` used an Apple M4, FFmpeg 7.1, three clips, five processing options and three trials per combination (**45 trials**). The two generated samples below were 10 s at 1080p and 30 fps. Times are medians for FFmpeg alone. File sizes use decimal MB.

| [Profile][encoder] | Scrolling notice | High motion |
|---|---:|---:|
| Original | 0.934 MB | 12.48 MB · SSIM 1.0000 |
| **High** | 0.675 MB · 3.37 s | 9.93 MB · 6.79 s · SSIM 0.9979 |
| Medium | 0.532 MB · 1.40 s | 7.06 MB · 2.10 s · SSIM 0.9945 |
| Low | 0.278 MB · 0.73 s | 2.72 MB · 1.08 s · SSIM 0.9839 |
| Faster High | 0.812 MB · 1.36 s | 10.53 MB · 2.24 s · SSIM 0.9978 |
| Repackage | 0.934 MB · 0.024 s | 12.48 MB · 0.029 s · SSIM 1.0000 |

High uses CRF 20, the slower preset and 192 kbps audio. Medium uses 24, fast and 128 kbps. Low uses 30, veryfast and 96 kbps. The faster High experiment changed only the preset to fast. Repackaging copied the existing streams.

CRF controls compression quality. SSIM estimates picture similarity, with 1.0 indicating a match under that metric. Check text readability, sound and device compatibility on real screens.

</details>

## One-command offline deployment

The [Ubuntu installer][installer] verifies a signed offline package, site authorization and host prerequisites. For a Live-enabled single VM, one command coordinates **6 roles** across [**13 fresh-install steps**][steps], including storage preparation, startup order, health checks and restart policies.

> **Production handoff is blocked.** [Linux and Windows qualification](deployment/package/README.md) remains open. The [December staging assessment][assessment] recorded Data and Media startup timeouts. Fresh installation, recovery and multi-screen playback still need end-to-end testing.

| Deployment choice | Configuration |
|---|---|
| Default package builder | Split VMs with Live disabled |
| [Single VM with Live][single] | `DEPLOYMENT_TOPOLOGY=single-vm` and `INCLUDE_LIVE_MEDIA=true` |
| Starting test allocation | **24 vCPU · 24 GiB RAM · 200 GiB disk** for 10–15 players. The signed package defines actual requirements. |
| Windows displays | Separate [`Deploy-Player.exe` installation][windows] and device pairing |

### Fresh installation example

Run from the **signed package directory** on an approved empty Ubuntu target. Independently verify the bootstrap hash first. Supply the approved manifest hash, external public key path, SHA-256 of its DER encoding, site authorization and transaction ID. The variables below stand for those inputs. Local administrator input may still be required.

```bash
sudo bash ./deploy.sh --operation fresh \
  --package "$PWD" \
  --expected-manifest-sha256 "$MANIFEST_SHA256" \
  --trust-anchor "$EXTERNAL_PUBLIC_KEY" \
  --trust-anchor-sha256 "$KEY_SHA256" \
  --authorization-ref "$FRESH_AUTHORIZATION_REF" \
  --transaction-id "$TRANSACTION_ID"
```

<details>
<summary>Server roles, package preparation and all eight installer operations</summary>

| Role | Responsibility |
|---|---|
| Data | PostgreSQL and MinIO hold schedules, originals, playback copies and thumbnails. |
| Valkey | Distributes real-time notifications across backend processes. |
| Backend | Serves APIs, runs database initialization and processes media with FFmpeg. |
| CMS | Serves the operator interface and HTTPS gateway. |
| Media | Runs LiveKit. The installer checks Media readiness before enabling Live. |
| Observability | Provides Prometheus metrics, Grafana dashboards and alerts. |

The [deployment contract](deployment/CONTRACT.md) defines eight operations. Use `verify` and `status` for inspection, `fresh` for installation, `update` to preserve data during an upgrade and `legacy-cms` for migration. The [site policy][policy] governs `resume` and `recover` after interruptions. `reset` requires separate authorization and explicit confirmation of its scope.

**Preparing the package.** Use the [production bundle guide][network] and [single-VM runbook][single] to prepare certificates, offline images and a private site file. Export all components from the same revision. The following command builds the role bundles on the build machine. The unified package also needs its signed site descriptor, manifest and bootstrap.

```bash
bash scripts/bundle/build-production-bundle.sh "$SITE_ENV_FILE"
```

</details>

## Working with the source

Start with **Node.js 20.16 or later in the 20.x series**. From the repository root, run the [video loop checker tests](scripts/qa/native-video-loop-evidence.README.md) without installing dependencies. They use synthetic timing traces and need no database or player.

```bash
node --test scripts/qa/native-video-loop-evidence.test.cjs
```

### Component guides

| Setup guide | Responsibility and example tests |
|---|---|
| [`darshan-cms/`](darshan-cms/README.md) | React and Vite operator interface · [Multipart uploads](darshan-cms/src/lib/mediaUploadFlow.test.ts) |
| [`darshan-server/`](darshan-server/README.md) | TypeScript, Fastify, PostgreSQL, pg-boss jobs and FFmpeg · [Media API](darshan-server/src/routes/media.test.ts) |
| [`darshan-player/`](darshan-player/README.md) | Electron playback and local storage · [Cache](darshan-player/test/unit/services/cache-manager.test.ts) · [Live recovery](darshan-player/test/unit/services/live-playback-coordinator.test.ts) |
| [`darshan-media/`](darshan-media/README.md) | Optional LiveKit and WebRTC service · [Gateway TLS][gatewaytest] |

<details>
<summary>Install, build and test each component</summary>

Run commands in the indicated directory. Follow each component guide for environment settings. The backend also uses MinIO. Database tests require a dedicated database ending in `_test`.

| Directory | Install and build | Checks |
|---|---|---|
| `darshan-cms/` | `npm ci && npm run build` | `npm run lint` · `npm run test:unit` |
| `darshan-server/` | `npm ci && npm run build` | `npm run test:unit` · `npx vitest run` |
| `darshan-player/` | `npm ci && npm run build` | `npm run test:unit` |
| `darshan-media/` | `npm ci --ignore-scripts` | `npm run check` · `npm test` |

To test CMS upload recovery with a simulated API and browser transfers, start from the repository root.

```bash
cd darshan-cms
npm ci
npm run test:unit -- src/lib/mediaUploadFlow.test.ts
```

</details>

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

## Future updates

**[Video and Live roadmap](docs/architecture/video-and-live-roadmap.md)** · **[AI and LLM roadmap](docs/architecture/ai-and-llm-roadmap.md)**

Delivery reliability comes first. AI review and search have a separate pilot plan. Each target needs validation on representative content, hardware and networks.

### Video delivery and Live streaming

| Priority | Proposed work and targets |
|---|---|
| [**P0 · Reliability**](docs/architecture/video-and-live-roadmap.md#p0-reliable-playback) | Resume interrupted downloads, prepare the next clip, detect freezes and improve Live recovery. Test **500 MiB at 5–100 Mbps** and **72 hours** of playback. |
| [**P1 · Processing**](docs/architecture/video-and-live-roadmap.md#p1-intelligent-processing) | Choose a version per screen, share encoding and thumbnail work, and improve editing. Test **20–40% smaller files** than High while preserving readability. |
| [**P2 · Live**](docs/architecture/video-and-live-roadmap.md#p2-adaptive-live-and-monitoring) | Adapt quality and check HTTPS, WSS and WebRTC separately after installation. Test up to **25 receivers** with a target delay below **1 s** on a controlled LAN. |
| [**P3 · Expansion**](docs/architecture/video-and-live-roadmap.md#p3-new-sources-and-displays) | Explore cameras, external streams, recording, Live in layouts and AI-assisted scene analysis. Target **under 100 ms** between synchronized displays. Qualify video walls separately. |

<details>
<summary>Proposed delivery workflow and engineering acceptance tests</summary>

```mermaid
flowchart TB
    accTitle: Proposed recorded video and Live paths
    accDescr: Each screen verifies recorded files locally. A Live broadcast stays on its verified backup until the receiver decodes a frame. Both paths report picture quality.
    Upload["Recorded video"] --> Choose["Choose the best fit for the screen"]
    Choose --> Cache["Download and verify"]
    Broadcast["Live broadcast"] --> Adapt["Adapt quality to the connection"]
    Adapt --> Frame["Decode the first frame"]
    Cache -->|Schedule or backup| Display["Show approved content"]
    Frame -->|Live ready| Display
    Display --> Report["Report quality and interruptions"]
    classDef recorded fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e
    classDef live fill:#ffedd5,stroke:#c2410c,color:#7c2d12
    classDef screen fill:#ccfbf1,stroke:#0f766e,color:#134e4a
    class Upload,Choose,Cache recorded
    class Broadcast,Adapt,Frame live
    class Display,Report screen
```

[Download recovery](docs/architecture/video-and-live-roadmap.md#safe-resume) · [Encoding trials](docs/architecture/video-and-live-roadmap.md#encoding-trials) · [Live capacity](docs/architecture/video-and-live-roadmap.md#live-capacity) · [Deployment checks](docs/architecture/video-and-live-roadmap.md#deployment-checks) · [Rollout and acceptance](docs/architecture/video-and-live-roadmap.md#rollout-and-acceptance)

</details>

### AI and language models

**Can visitors read the directions on a portrait display?** In a local experiment, Cover kept all three floor numbers but cropped every destination name in **10 of 10 sampled frames**. A proposed review tool would show the author the affected words at the exact video timestamp.

[![Comparison of a visitor notice on three portrait screens. Cover cuts off the names, Contain preserves them at a smaller size, and a proposed portrait draft pairs each floor with its destination.](docs/architecture/assets/ai-portrait-review.svg)](docs/architecture/ai-and-llm-roadmap.md#portrait-display-experiment)

*Illustration based on one synthetic video. Cover and Contain are available today. Automatic warnings and the portrait draft are proposed.*

- **Before publishing**, [review video quality](docs/architecture/ai-and-llm-roadmap.md#review-before-publishing), catch muted instructions and draft [multilingual captions or portrait layouts](docs/architecture/ai-and-llm-roadmap.md#captions-and-new-layouts).
- **When information changes**, [search speech and on-screen text](docs/architecture/ai-and-llm-roadmap.md#search-inside-videos) for “Hall A” and find the schedules, screens and Live backups that use each version.
- **During a broadcast**, [distinguish missing pictures from stale reports](docs/architecture/ai-and-llm-roadmap.md#live-and-technical-support) and explain what the receiver evidence supports.

The [one-command installer](docs/architecture/ai-and-llm-roadmap.md#offline-deployment) could optionally install local models to keep media and transcripts on site. A large language model (LLM) would explain findings and draft corrections. The backend would enforce permissions and calculate affected screens. Operators would retain approval and publishing control.

[All 14 AI proposals](docs/architecture/ai-and-llm-roadmap.md#feature-priorities) · [Private network design](docs/architecture/ai-and-llm-roadmap.md#private-network-architecture) · [50-video pilot](docs/architecture/ai-and-llm-roadmap.md#pilot-and-success-measures)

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

# Code-Derived Expectations For QA

## Implementation branch addition —2026-11-28

The Take Down branch adds a canonical retained withdrawal/target ledger, transaction-owned command/desired/outbox intent, scoped operation read/repair, ordered optional ordinary control and device receipt phases. PostgreSQL remains authority; Valkey/Socket.IO are wakes and REST performs reconciliation. A configured missing/mismatched external witness fails closed; disabled witness is explicit legacy mode. Current-state jobs/repair must never reinstall withdrawn A over B. Test fieldwise CMS canonical/dirty/submitted drafts and signal-owned query cancellation through all callers.

These expectations refer to `codex/take-down-reliability`, baseline `a7ad077`, and its in-progress changes, not deployed release-01. Exact checks and remaining gaps are in `docs/implementation/take-down-loop-ledger.md`. Catalog75 new cases remain Not Tested. Prior baseline and human evidence below are unchanged.

Baseline reconciled 2026-11-13 against local `release-01` at `c89bd28`. These are code expectations,
**not independent QA proof**. The webpage/default delta is reviewed in
`evidence/webpage-default-priority-review.md`; developer commands are in
`evidence/webpage-default-priority-developer-verification-2026-10-17.md`.
The current playback/recovery delta is recorded in
`evidence/playback-recovery-developer-verification-2026-10-21.md`; two current
Linux Electron runtime passes are recorded and independent QA remains pending.
The current beta6 delta is recorded in
`evidence/dashboard-observability-report-developer-verification-2026-11-02.md`;
its five-VM, real-player and physical-display gates remain pending.
Catalogue cases remain `Not Tested` or `Partially Tested` until QA records its
own result.

The current operator-membership delta adds `user_additional_departments` and
an additive API/CMS contract while preserving the primary scalar field and
ownership. Current assigned departments affect permitted reads, directory
discovery, and new chat file sharing; existing message attachments and new
bookmarks with recorded share authorization remain conversation-scoped after a
source membership is removed. Legacy file bookmarks without share proof can
lose access after removal and require a release decision under `AUTHZ-16`.
Old PATCH requests that omit additional IDs preserve them; a
primary/additional collision returns
`409 PRIMARY_DEPARTMENT_CONFLICT`. Source and developer results are in
`docs/governance/operator-multi-department-membership.md` and the dated
verification artifact; independent `AUTHZ-14..18` execution remains open.

When a user-confirmed rule disagrees with code, report the observed difference against that rule even if the software behaves exactly as this sheet predicts. For code-only topics, report the observed behavior and its risk; do not call an insecure behavior a security pass merely because it matches source. Site-specific commitments without a value in code remain unscored until the release owner supplies an acceptance target.

| Topic | Expected from current code, to verify | Requirement or scope boundary | QA cases |
| --- | --- | --- | --- |
| Deleted user and content ownership (BR-084..090) | DELETE tombstones the account, scrubs email/credentials/invite metadata, revokes sessions, disconnects user sockets, aborts unfinished uploads and preserves stable identity/history. Media/Layout/Presentation/Schedule store organization, original-department or restricted ownership independently of `created_by`. Central ability+owner checks cover CRUD, nested Presentation/Schedule references and Schedule Requests. CMS returns stable owner, creator status and server action flags. | User-confirmed 2026-10-16: never auto-transfer assets to another person; department/organization custody and historical creator remain; old email is hidden; unfinished uploads cannot become playable; existing published playback is unchanged. No restore/reassignment UI. Runtime/migration/race verification is still required. | `AUTHZ-07`, `DATA-06`, `CONC-07`, `UI-07` |
| Video failure, loop and boundary (BR-083/104..106) | CMS/API keep loop occurrence-specific. Player uses one native-loop element and decoded-duration modulo. A corrupt multi-item video is disposed, shows `Unavailable`, and advances only at its original boundary. A failed only-item layout/fullscreen frame retries at clamp(duration,1–30 seconds) with one timer/attempt bound to the current authority generation. Every schedule end clips the timeline and disposes display/audio/callbacks immediately. | Loop On repeats complete cycles while active. Schedule end is universal and must clear within 250 ms. Every snapshot/emergency/default/security/disposal authority change cancels retries; Windows/physical runtime and soak remain. | `FUN-02`, `UI-06`, `API-07`, `PLAYER-11..15`, `OBS-04`, `PERF-06` |
| BQ-001 Documents | Native and converted documents remain PROCESSING until PDF.js obtains the final physical page count. Each occurrence stores one selected page (legacy default 1); CMS preview, immutable snapshot, player fingerprint/rendering and PoP carry it end to end. Page >1 is blocked until every concrete updated target reports `pdf_page_selection_v1`. A restored value made invalid remains visible/blocked; runtime mismatch shows exact `Unavailable` and never substitutes a page. | Accepted document extensions are `.pdf`, `.ppt`, `.pptx`, `.doc`, `.docx`, `.xls`, `.xlsx`, `.csv`. All release players are upgraded and connect once; mixed-version playback is not an accepted mode. | `FILE-03`, `FILE-04`, `FILE-06`, `UI-05`, `API-05`, `API-06`, `DATA-05`, `CONC-06`, `PLAYER-10`, `OBS-03`, `COMP-04`, `PERF-05` |
| BQ-002 User hierarchy | The repository transaction locks the SUPER_ADMIN role and prevents delete/disable/demotion of the last active direct SUPER_ADMIN with `LAST_ACTIVE_SUPER_ADMIN`; one of multiple active accounts may be removed. Global User managers can administer user types subject to this invariant. | Matches the latest confirmed last-active-SUPER_ADMIN rule; concurrency and recovery CLI need runtime proof. | `AUTHZ-01` |
| BQ-003 Emergency delegation | `manage Emergency` grants global/group/direct control. Conditional `update Screen` delegates can trigger/view/clear only emergencies composed entirely of explicitly authorized direct screens. Group/global/mixed delegation is denied; mutation authorization is rechecked transactionally. | Matches the selected-screen delegate and scoped-clear rules; CMS/API/player runtime remains. | `AUTHZ-03`, `FUN-07` |
| BQ-004 Offline lock/recovery | Generated production player bundles and checked examples configure secure/backend-required playback. The secure deadline is exactly last authenticated backend success + 120 seconds; legacy grace keys cannot extend it. Lock stops schedule/default/emergency and purges only media cache. While locked, heartbeat only marks reachability and starts one recovery; identity validation, forced fresh snapshot, current-content sync/check and authority apply occur before unlock. Snapshot failure stays locked with 2–30 second retry; invalid identity re-pairs; fresh-authority media failure shows `Unavailable`. | Matches confirmed requirements 22/24. Identity/certificates/logs/PoP/request queues are preserved and stale cached authority cannot resume. Two real 120-second Linux Electron recovery journeys passed; independent QA remains. | `PLAYER-03`, `PLAYER-04`, `PLAYER-16` |
| BQ-005 Integrations | SSO routes are disabled. API-key list/revoke remain for retained records, while create/rotate return `409 API_KEY_AUTH_UNAVAILABLE`. API Keys and Webhooks are hidden from sidebar navigation; permission-protected direct routes/APIs remain. Explicit webhook Test remains user-initiated; automatic event delivery is absent. | User-confirmed API-key hold and hidden-navigation decision. UI hiding is not authorization. | `FUN-12`, `API-04`, `UI-02` |
| BQ-006 General Requests | The general Requests route is not registered and its CMS page/client/navigation, report counts and webhook choices are removed. Legacy database tables remain. Schedule Requests remain registered. | Matches the release-scope decision; built-route and Schedule Request runtime smoke remain. | `AUTHZ-06`, `SEC-01` |
| BQ-007 Sharing and directory | Media/Layout allow permitted same-department reads with creator/global-manager mutation. Presentation has the same mutation rule plus nested scope closure. Schedule permits action-specific same-department management. ADMIN-created content is organization-shared; SUPER_ADMIN-created content is restricted. Non-global user/operator/invite/chat directories show active same-department people only; global `manage User` is the exception. | Matches the confirmed resource and directory matrix; runtime actor/action coverage remains. | `AUTHZ-08..13`, `SEC-01`, `UI-07` |
| BQ-008 Custom roles | Feature access uses effective CASL action/subject/record permissions, inheritance and conditions rather than custom role names. Role-name identity remains for protected system-role hierarchy and content classification. | Matches the custom-role rule; static regression passed and runtime conditional/inheritance coverage remains. | `AUTHZ-02` |
| BQ-009 Access withdrawal | Account/password and direct/transitive permission changes revoke affected sessions transactionally. Invalidation is broadcast across API nodes, local user rooms disconnect, and each protected socket action re-verifies its stored token/session. | Core withdrawal is source-implemented; live multi-node propagation, Valkey failure and in-flight boundaries remain runtime work. | `AUTHN-04`, `AUTHZ-02`, `CONC-07` |
| BQ-010 Schedule approval | Admin-like approval/publish path does not reject a request because its author is the approver; direct admin publish is implemented. Other hold/revision/conflict checks still apply. | Self-approval and direct admin publishing are user-confirmed. | `FUN-04`, `CONC-01` |
| BQ-011 Webpages | Webpage Media is retired: no CMS Add/Refresh, create/restore returns `WEBPAGE_RETIRED`, new references reject historical rows, no capture job/Playwright Chromium runtime remains, and a legacy snapshot makes no URL request and displays Content unavailable. Historical rows remain inert. Reports/Audit PDF uses LibreOffice. | BR-119 supersedes historical BR-097..100 and WEB cases. | `RET-01..03` |
| BQ-012 Default media | Eligible SCREEN wins, then eligible GROUP by priority descending and target ID ascending, then ASPECT_RATIO, GLOBAL, NONE. Priority is integer `0..100`; legacy/missing is `0`; media/order edits that omit priority preserve it. Settings expected revision plus a transaction advisory lock yields one commit and one `409` for competing same-revision saves. When the resolver reaches NONE, current player code renders the bundled DARSHAN standby artwork; an assigned but unusable source remains `Content unavailable`. | Priority behavior matches BR-101 and the corrected no-assignment behavior matches BR-102 in source/developer evidence. Exact Ubuntu/Windows packages, offline restart/cache damage and physical displays remain QA gates. | `FUN-06`, `DEF-01..04`, `PLAYER-05` |
| BQ-013 Proof of play | Memory buffer is bounded to 100 events/512 KiB; pending spool to 32 files, 50 events/file and 2% of cache capacity clamped to 1-16 MiB. Old pending files can be discarded with counters. Abrupt crash/write errors can lose events; media-lock purge leaves already-spooled files intact. No offline-time guarantee exists. | The user accepted this bounded best-effort contract with no new alert rule. Matching bounds still requires QA and never proves physical playback or lossless evidence. | `PLAYER-07`, `DATA-04`, `PERF-04` |
| BQ-014 Reporting | Historical availability uses server-received heartbeats, a 90-second stale threshold, backend readiness gaps as unknown, and uptime over known time only. Never-seen Screens remain unknown and display `Never seen`; daily buckets use `Asia/Kolkata`. Assigned, player-applied, reporting-playback and publish-linked PoP are distinct evidence levels. The legacy `screen_uptime_percent` remains compatibility-only and `current_screen_active_percent` names its current-state meaning. | PoP is player-reported evidence, not proof of physical pixels. Bounded replay can still lose evidence under the BQ-013 contract. | `FUN-11`, `UI-04`, `OBS-03`, `PLAYER-07` |
| BQ-015 Retention | In `EXTERNAL_SIDECAR` mode the Data VM sidecar creates one checksummed atomic PostgreSQL/MinIO set per IST day at midnight/startup catch-up, retries hourly, uses `flock`, never prunes after failure and retains the current set plus sets no older than 30 full calendar days. Application backup workers/manual API are disabled. | Same-VM loss can destroy live and backup data; other data-class legal/erasure periods remain open. | `BKP-01`, `BKP-02`, `PERF-04` |
| BQ-016 Platforms | Target players are Windows 10/11 x64 NSIS and Ubuntu 22.04/24.04 x64 deb/AppImage; macOS is development-only. 1080p baseline is 4 cores/8 GB/128 GB SSD/1 Gbps/H.264; 4K baseline 6 cores/16 GB/256 GB NVMe/H.264-H.265, with NTP, no sleep/blanking, autostart and power recovery. | Targets are not native acceptance. Browser/accessibility, X11/Wayland, physical display/audio, drivers and end-to-end LAN measurements remain. | `COMP-01`, `COMP-02`, `COMP-03`, `UI-03`, `UI-08` |
| BQ-017 Capacity | Bundle configuration requires approved measured capacity evidence with site/release/profile/`max_players` and enforces configured container limits. The template's 500-player entry is only sample data. | No actual fleet size, load profile, p95/p99 or propagation deadline can be derived from VM sizes or template values. | `PERF-01`, `PERF-02`, `PERF-03` |
| BQ-018 Updates/recovery | Managed backend upgrade checks signed restore/compatibility evidence, stops API/worker, applies forward migrations, restarts/checks readiness and marks release active. No automatic schema downgrade exists. | RPO ≤24h, RTO ≤4h, maintenance ≤2h and monthly/pre-release restore are decided. Same-Data-VM loss is an accepted v1 limitation; deployed baseline and measurements remain QA evidence. | `DEP-03`, `BKP-02`, `BKP-03` |
| BQ-019 Network/TLS | Generated cross-VM application/user/player paths use verified TLS; private same-VM Docker hops may use HTTP. With Webpage retired, only explicitly invoked webhook Test may egress to approved internal HTTP/HTTPS. | Checked-in firewall instructions cannot prove actual VM exposure/trust; public Internet egress is denied. | `DEP-06`, `SEC-02`, `API-04` |
| BQ-020 Delete | User deletion retains a permanent tombstone and stable history with no account restore. User-facing Media/chat delete remains recoverable for an authorized administrator in CMS/API and accepted objects are not automatically permanently cleaned; conversation membership can continue to authorize previously shared files while library/discovery follows current department access. | Historical objects already physically removed are not promised recoverable. Object-level failure/retry and custom-role Manage Media must be executed. | `FILE-05`, `BKP-01`, `DATA-06`, `CONC-07`, `UI-07` |
| BQ-025/026 Screen deletion | Transactional guards block Screen/Group deletion for draft/current/future schedules, active publishes/reservations/live occurrences, active emergencies and defaults; historical-only references do not block. A permitted deleted Screen wakes the player, but REST identity is authoritative; healthy connected player must visibly re-pair within five seconds. | Current source contains the guard and post-commit wake-up; concurrency and measured packaged-player timing remain independent QA. | `SCREEN-01..02` |

## Source Detail

- Access/content rules: `darshan-server/src/rbac/content-ownership.ts`; `darshan-server/src/routes/users.ts`, `media.ts`, `layouts.ts`, `presentations.ts`, `schedules.ts`, `schedule-requests.ts`; migration `0045`; `evidence/deleted-user-ownership-review.md`. `evidence/content-runtime-review.md` remains historical for behavior not superseded by the 2026-10-16 decision.
- Retired webpages/defaults/PoP: `darshan-server/src/routes/media.ts`, `routes/presentations.ts`, `routes/settings.ts`, `routes/emergency.ts`, `jobs/index.ts`, `utils/default-media.ts`; historical migration `0047`; `darshan-cms/src/pages/MediaLibrary.tsx`, `components/settings/DefaultMediaSection.tsx`; player `common/media-compat.ts` and snapshot/parser/renderer fail-closed paths; PoP replay-budget services. Historical webpage policy/view code is provenance, not a current runtime dependency.
- All other topic-specific anchors: `02_BUSINESS_QUESTIONS.md`, `evidence/policy-behavior-review.md`, and `evidence/operational-behavior-review.md`.

## Inputs That Code Cannot Supply

Release owners have decided workload/latency gates, RPO/RTO/maintenance limits, Media/chat recoverability, backup retention, player OS baselines and the internal-network boundary; QA must still measure them on the actual site/candidate. The remaining policy values are the BQ-015 retention/legal-hold periods for screenshots, PoP, audit/auth/system logs and metrics, plus the BQ-016 CMS browser/accessibility support matrix. Hardware/display/audio inventories, firewall rules and observed capacity/recovery are environment evidence, not new product logic. If product owners choose a different rule, record it against its BQ/BR ID before scoring acceptance. QA should leave actual behavior blank until execution; no human is being asked to rediscover source behavior.

## Live broadcast implementation delta — 2026-11-03

Starting-source checkpoint `499bcdf`: schedule items require presentation_id;
there is no LIVE source/receiver. Reservations expand groups, but hold reuse
checks schedule revision/count; snapshots and summaries filter current group
membership; cache protection concerns currently playing items; delivery Success
acknowledges a cached/applied snapshot. These are discoverable baseline facts,
not the accepted live contract and not live runtime evidence.

The final source target is a scheduled live event/media source in the same
ordinary installed DARSHAN player and normal pairing/lifecycle/cache/emergency.
A temporary developer prototype establishes only the media gate; its first-frame
event does not establish completed production lifecycle integration.

The implementation target is `BR-109..116` and [live contract](../docs/contracts/live-broadcast.md).
Loop 0 baseline application evidence and loop 1 prototype evidence are recorded;
their remaining gates stay open. Commit `e634150` adds a private tmpfs watchdog
requirement and verified occurrence cache pins. Player regression passed 428
unit / 5 integration / 21 fault checks; at that historical checkpoint the pins
were not yet connected to normal-player live playback. Direct host pidfd signalling remains unverified in
the production service context. The current scheduling foundation adds
migrations 0057/0058, live-source CRUD, LIVE draft fields, immutable asynchronous
fallback preparation and shared screen/live reservation services. Its 39-case
database/API packet and 68-case focused unit packet pass, as do the server build
and real local queued image/PDF/video preparation checks. Publication packet
`8041a50` connects frozen request/direct snapshots, current read ACL before URL
signing, group provenance and normalized reference guards. The actual service
verifier passed 55 supporting checks/15 SHA downloads; publishing/read+authoring
passed the final62-check/4-file packet (25 publication/authoring,20 ACL and17
pure frozen-reader checks). Source
UI observations and final build details are in [publication evidence](evidence/live-publication-authorization-developer-verification-2026-11-03.md).
Recovery prerequisite checkpoint `e546630` adds current record-bound presenter
publish eligibility, nullable `live_version` with omitted-field preservation in
sequential/bulk writers and public command callers, input-correlated ordered
bulk writes, exact frozen-asset repair and injectable media authority fencing.
Current-source desired-state/neighbor checks passed 32/32; the rebuilt service
repeat passed 55/55 with 15 SHA downloads. Cache checks passed 65 focused and 464
full units / 5 integration / 21 fault cases; media recorded 96 pass/1 opt-in skipped,
then a separate enabled actual-SFU protocol pass with a 1933ms Docker-watchdog
upper bound. These are bounded prerequisites, not production Backend authority
or a new normal-player live run. [Prerequisite evidence](evidence/live-recovery-prerequisites-developer-verification-2026-11-03.md)
binds the source/developer outputs and preserves failed-attempt provenance.

The current source now integrates Backend run/admission control, the same-player
coordinator and CMS authoring/presenter/reporting; runtime stays default OFF.
Earlier prerequisite results do not establish the new CMS-to-player journey.
Direct host pidfd/AppArmor enforcement and the integrated current-source native
frame/audio/host-readiness path remain open verification/deployment gates.
Update this checkpoint with each verified packet. Do not mark human cases Pass.

Current delta ledger: [evidence/live-broadcast-developer-verification-2026-11-03.md](evidence/live-broadcast-developer-verification-2026-11-03.md); cases `LIVE-01..20`.

## Runtime and authoring developer checkpoint — 2026-11-03

The current packet is **implemented in source, default OFF, partially developer-verified**. It is not a closed implementation loop, beta acceptance or release approval. [runtime/authoring developer evidence](evidence/live-runtime-authoring-developer-verification-2026-11-03.md) owns the exact source/build bindings and final evolving check totals. Historical reports retain their original source scope; an older SFU/prototype result cannot validate the new authority/host-readiness/player source. All `LIVE-01..20` remain **Not Tested** and QA-owned execution/result/defect/sign-off fields remain unchanged.

| Source surface | Current characterization | Evidence/gap |
| --- | --- | --- |
| Backend authority | Durable run/control/admission/receipt/outbox/observations with external epoch, current auth and exact run/media fences; runtime default OFF. | Runtime 43/4 plus neighbors 79/7 passed; actual current media callback, native revocation and restore remain. |
| CMS authoring | Atomic review/submit journal, immutable preview, current/read-only consent and bound old/proposed edit authorization; source CRUD/presenter controls/target reports exist. | Authoring 22/22 after reproduced/fixed conditional Schedule defect, request preview 7/7, targets 6/6; bounded real future-window approval success. Final full/build and native chooser/player journey remain separately evidenced. |
| Ordinary player | PlayerFlow coordinator/client/view/content-owner/pins and renderer lease pulse integrate LIVE with existing identity/cache/emergency/security; default OFF. | Full current gates belong to player owner/dated ledger; no newly built ordinary LIVE frame/audio claim yet. |
| Media/host | Backend verified HTTPS/WSS, fresh supervisor boot UUID, permanent fences/tombstones, owned SFU process proof and required root-owned RO readiness pulse. | Node 108 pass/8 opt-in skipped; older core376028 runtime1830ms only. Current root-owned native gate and pidfd/AppArmor remain open. |
| Sixth role | Config/render/Compose, optional signed TGZ and host witness/watchdog packaging exist. | 18 combined configuration/Compose checks (17 configuration + 1 Compose), 11 witness and 16 watchdog checks and signed fixtures with Docker deliberately skipped; not a real production artifact deployment. |

CMS target reports use frozen IDs/current run, ordered server receipt age and explicit Unknown; they do not infer frame, success or PoP from connection. See [contract](../docs/contracts/live-target-reports.md).


## Added LIVE / reopened-window code expectations —2026-11-29

Catalog256 cases/254 mappings/58 risks. Human `LIVE-ADD01..12` and `WIN-REOPEN-01..02` remain Not Tested; this describes current source expectations and scoped developer evidence, not release sign-off.

| Case | Current expected behavior / permanent source-test mapping |
| --- | --- |
| `LIVE-ADD01` | Backend expired receiver reconciliation waits exact old teardown then issues admission-specific participant identity; retained old request/tombstone stays terminal. `live-runtime.ts`, actual runtime route regression and player coordinator cases. |
| `LIVE-ADD02` | Presenter queues one attempt-owned reconnect behind renewal; Stop/session/disposal/replacement/deadlines cancel its drain. `livePresenterController.ts` and32 controller cases. |
| `LIVE-ADD03` | Decoded static/low-rate media need not advance frame counters; renderer heartbeat is separate from first-frame and ongoing media-health evidence. `live-video-health.ts` and renderer tests. |
| `LIVE-ADD04/05` | Purge/file changes invalidate READY; current/next promotion re-pins and verifies, with download-intent/late-join publication fences. Cache/snapshot and actual HTTP fallback tests; prepared metadata alone is insufficient. |
| `LIVE-ADD06` | Presentation API normalizes actual pagination.total;101/201 selection and later-page failure are covered by unit/browser regressions. Occurrence reporting remains page-bounded. |
| `LIVE-ADD07/08` | Superseded operation revision is denied without revoking a newer winner; historical death proof must match a recorded exact node/epoch/managed boot. Runtime API/PG regressions preserve genuine revocation and replacement capacity. |
| `LIVE-ADD09` | Production opt-in requires HTTPS/WSS/strict certificates and existing authenticated signed capability reporting; disable withdraws support without a CMS eligibility bypass. Capability and signed route tests; no RTP inference. |
| `LIVE-ADD10` | Idle discovery backs off with jitter; known starts/wakes/active leases stay bounded. Worker joins peer RPCs after a failed claim before Stop/reschedule. CMS/player/worker regressions are separate from measured fleet load. |
| `LIVE-ADD11` | Both-role enabled/disabled model preflights precede restart; compatible Take Down→ordinary/default→disable retains schema/audit/tombstones. Ordering/Compose and composed API cases do not prove exact deployed media teardown. |
| `LIVE-ADD12` | Read-only authoring refresh retains draft/journal/frozen review/preview/acknowledgment and selected screens. Same-SPA browser assertions verify fresh labels/status without a new review/write. |
| `WIN-REOPEN-01/02` | Second launch restores/focuses a current window or creates a missing one after startup. Readiness restoration uses idempotent PlayerFlow.initialize, so a late first window gets listeners once. Application/helper and late-first-window regressions. |

Current scoped developer evidence for corrected source **19b52ac**: build and canonical Windows gates passed **666 unit passing /9 pending**, **29 integration**, **22 fault +38 authority**, and **NSIS packaging**. Pending tests are not passes. Lead-reported exact-installed Windows11 checks passed fresh startup/default BLUE without administrator refresh, close/reopen BLUE, Take Down with RENDERER_APPLIED plus BLUE, and emergency clear to BLUE. Strict production LIVE capability signed REST enable→withdrawal passed. These checks do not prove joined LIVE RTP or physical microphone/shared audio. **Targeted reboot/autostart PASS:** user confirmed automatic BLUE; a new boot, Explorer-parented exact binary, no manual launch tasks and unchanged identity/configuration corroborated it. Confirmed task-owned cleanup completed on both hosts; installer/evidence/private identity and diagnostics retained. This does not close the full human/native/external matrix.

The goal counter remains **8/15 complete,7 partial/open planned work packages**: original loops0–6 plus added LIVE Loop1 are scoped complete; original loops7–9, added LIVE Loops2–4 and final acceptance/cleanup remain open. It is not a test or feature-completion percentage.

Remaining acceptance is environment/profile/authority bound: Windows10 and reboot completion; six actual roles and25 joined physical receivers; RTP/OBS/physical microphone/shared audio; approved compatibility, capacity and soak profile; original Linux identity-material recovery authority. Follow [rollback readiness](../docs/implementation/live-added-rollback-readiness-2026-11-29.md) and the current developer JSON without promoting old-candidate or software-only evidence to those passes. No extra source test or deployment was performed by this checklist edit.

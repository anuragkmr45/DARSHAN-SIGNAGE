# Release Readiness Checklist

## Take Down release gates —2026-11-28

- [ ] Rehearse current additive migrations on populated disposable data, repeat/checksum/failure rollback, legacy linkage inventory and reviewed repair mappings (`TD-56`).
- [ ] Drain/upgrade every API/worker writer; mixed old writers cannot claim atomic intent. Keep schema-compatible rollback or maintenance/roll-forward recovery.
- [ ] Provision identical protected external ordinary-authority witness outside restored DB lineage; execute interrupted rotation, stale API, newer player high-water and legacy quarantine cases (`TD-41`).
- [ ] Freeze commit, lockfiles, executable/config and signed package hashes; install/upgrade/reboot/suspend actual Windows10/11, preserve pairing, verify login autostart/kiosk/output (`TD-57`).
- [ ] Execute every target in the representative fleet/physical/notification/fault/soak matrix; retain legacy/unconfirmed targets explicitly. No generic ACK closes renderer or physical acceptance.

All gates remain open until independent evidence exists. This branch performs no production deployment, push or merge. Catalog `TD-01..60` and `CMS-FRESH-01..15` remain Not Tested.

This is a release gate, not a current sign-off. Record owner, date,
build/release ID, evidence and decision for each item. The authorization/session
review is `evidence/authorization-session-requests-review.md`; the final
developer cycle added real-PostgreSQL, built-API, browser and full-player
automated evidence in
`evidence/runtime-2026-10-16/authorization-end-to-end-devqa.md`. These results
do not replace independent QA, platform, security, recovery, soak or deployment
gates.

**QA catalogue baseline (2026-11-13):** reconciled against local `release-01`
at `c89bd28`. This updates planning/traceability only; it does not rerun or
promote any test result. All unchecked human/environment gates remain open.

**Current candidate override (2026-11-03):** Webpage Media and backend Playwright Chromium are retired before first production deployment. Historical checked webpage evidence below records prior builds only. `WEB-01..06` and `PLAYER-09` webpage preview acceptance are superseded by `RET-01..03`; preserve other requirements named on the same lines. See `evidence/webpage-media-retirement-developer-verification-2026-11-03.md`.

The beta6 delivery, availability, observability and packaged-player record is
`evidence/dashboard-observability-report-developer-verification-2026-11-02.md`.
It proves the bounded developer scenarios listed there, not the real five-VM
network, real player scrape inventory, physical displays, capacity or restore
gates.

The webpage/default-priority developer review and exact bounded commands are in
`evidence/webpage-default-priority-review.md` and
`evidence/webpage-default-priority-developer-verification-2026-10-17.md`.
The later live requirements 1-18 run is in
`evidence/runtime-2026-10-17/runtime-validation.md`; 1-17 passed the bounded
developer scenarios and requirement 18 failed.

Requirements 19-24 source/automated verification and two current Linux
Electron runtime passes are recorded in
`evidence/playback-recovery-developer-verification-2026-10-21.md`. This is
developer evidence, not an independent QA or release pass.

**Product UI frozen developer candidate (2026-11-04):** code commit
`add5b0ed1ddd2a15f10e269bd5745f2f0e2b01fe` passed the production CMS build
and bundle budget, 287/287 CMS units and the one-worker broad browser boundary
(186 passed, five environment-dependent Chat cases skipped, zero failed).
Schedule Queue Preview and Chat response-uncertain automatic retry were the
only confirmed P1 audit defects and are fixed in `e4c3c0e` and `add5b0e`.
Artifact hashes and the exact isolated smoke boundary are recorded in
`docs/design-discovery/PRODUCT_UI_RELEASE_CANDIDATE_REPORT_2026-11-04.md`.
This paragraph fills the developer field only; every unchecked human/environment
row below remains open and blocks a production Go decision.

## Current Targeted Feature Evidence

- [ ] **Groups 1–4 candidate gate:** `SCREEN-01..02` blocker/concurrency and connected-player five-second evidence, hidden API/Webhook navigation with protected direct routes, SSO absence/local login and private webhook-Test egress, recoverable Media/chat delete/restore including object hashes, daily Data VM sidecar capacity/retention, and ordinary five-role plus optional sixth-Media-role load/recovery measurements must pass against frozen artifacts. Developer focused tests alone are not sign-off.
- [ ] **Data VM loss limitation:** The user accepted same-VM backup for this release while acknowledging it cannot meet the ≤24-hour RPO for VM/disk loss. Preserve that limitation in the named Go/No-go record or add independent storage; never mark universal disaster recovery passed.
- [ ] **Backup documentation conflict:** `deploy/production/README.md` still shows three-day values although current source requires 30 days. Correct/review that deployment snippet before it is used; validate the frozen artifact against `docs/runbooks/simple-daily-backup.md` and BR-073.
- [ ] **Chat/notifications gate:** Execute `FUN-09..10`, `CONC-04` and `CHAT-01..08` on the frozen candidate in three independently signed-in browser profiles across two departments. Record allowed and denied member/media access, CMS membership removal and immediate withdrawal, moderation/archive, staged attachment switching and verification, long-history pagination and exact old-message/reply links, response loss after a committed send, notification/cursor race, API/WSS recovery and source-of-truth DB/API/UI comparison. The CMS member-removal, attachment-draft, chat-history and one-POST uncertain-send controls have local developer coverage; independent real-service proof is still required. See `evidence/chat-notifications-developer-verification-2026-11-03.md`, `evidence/product-ui-chat-attachment-drafts-developer-verification-2026-11-04.md`, `evidence/product-ui-chat-history-developer-verification-2026-11-04.md` and `evidence/product-ui-chat-send-retry-developer-verification-2026-11-04.md`.
- [ ] **Hidden integration administration:** On the frozen CMS/API candidate, confirm API Keys and Webhooks are absent from the sidebar for every role. Direct routes/actions still enforce permission; API-key Create/Rotate return `409 API_KEY_AUTH_UNAVAILABLE` unchanged; retained keys list without hashes/secrets and authorized Revoke succeeds; webhook Test is explicitly invoked and restricted to approved internal destinations. Developer evidence: `evidence/product-ui-api-keys-policy-developer-verification-2026-11-04.md`.

- [x] Disposable Linux CMS/API/Electron flow demonstrated independent PDF pages, video Loop On/Off, multiple items, simultaneous slots, corrupt-media advance, schedule hard stop, cached offline restart/recovery, take-down and page-aware PoP persistence.
- [x] CMS/server/player focused tests and builds passed; Linux AppImage and amd64 `.deb` were created with recorded hashes.
- [x] Deleted-user ownership source/build checks, affected DB-backed routes and migration `0045` upgrade/repeat/failure/recovery rehearsal passed on disposable PostgreSQL. This is developer evidence only; the complete QA matrix and release recovery gate remain open.
- [x] Authorization/session/Requests developer verification passed server/CMS/player builds, focused unit/integration suites, six CMS browser cases and built-API HTTP checks. A multipart authorization-revocation cleanup defect was fixed and the final affected server rerun passed 65/65. Multi-process live sockets remain open.
- [ ] `AUTHN-04`, `AUTHZ-01..03`, `AUTHZ-06`, `AUTHZ-08..13` require independent QA runtime evidence; bounded developer checks do not mark these cases Pass.
- [ ] `AUTHZ-07`, `DATA-06`, `CONC-07` and `UI-07` require independent QA runtime evidence; no Pass/Actual Result may be inferred from the checked developer items above.
- [ ] Fresh-machine installation/reboot tests for the generated Linux packages remain pending.
- [ ] Native Windows 10/11 x64 package/install/autostart/kiosk/offline/live playback and supported physical display/audio matrix remain pending. The Windows developer preflight is not a native pass.
- [ ] Long soak, approved performance limits, physical-player secure lock/cache purge/recovery, all-player update-and-connect capability deployment, accessibility and full product/security regression remain pending.
- [x] Server, CMS and player blocking-error lint exits successfully. The two no-behavior errors found during the review were corrected; the existing warning backlog remains technical debt and is not represented as remediated.
- [x] Historical webpage/default-priority focused developer gates passed on an older build. Webpage behavior is now superseded by BR-119 and cannot be used as current acceptance; only default-priority evidence remains relevant.
- [x] Historical built-API/worker/Chromium webpage flow passed on an older build. It is retained for audit history only and does not satisfy `RET-01..03`.
- [x] Requirements 19-24 focused player/CMS/server automation, complete player unit/integration/fault/performance suites, component builds and static QA traceability passed at the recorded working-tree baseline. This does not replace independent QA.
- [x] Requirements 19-24 developer runtime gate passed twice with the real Linux Electron player: selected/invalid PDF pages, corrupt-video progression/retry cancellation, 41/18 ms hard stops and 120,144/120,146 ms secure lock/fresh-authority recovery. Independent QA remains open.
- [x] **Developer correction — BR-102 / DEF-04 / R-38:** the no-Schedule/no-default path now renders bundled DARSHAN standby artwork, while a configured but unusable source remains **Content unavailable**. Built-Chromium verification covered light/dark and 1440/820/390 widths without fabricated Media playback. Exact packaged and physical-display acceptance remains open below.
- [ ] `RET-01..03`, `DEF-01..03` and `FUN-06` require independent QA on the frozen candidate: webpage creation/reference denial and inert historical rows, packaged player unavailable state, and Reports/Audit Logs PDF content and layout after the LibreOffice change.

## Build And Environment

- [ ] Signed site/release manifest, installer and role archives verify against the independently pinned key; provenance and compatibility generation match. `DEP-01`, `DEP-05`.
- [ ] Approved real capacity evidence matches site/release, workload and resource policy; sample template values are never accepted as measured evidence. `PERF-01`, `DEP-02`; BQ-017.
- [ ] Transfer, staging, Docker, release, worker scratch, database, MinIO and Data-VM backup storage have measured free capacity for the entire update and retention window; low space rejects before partial activation. `DEP-02`, `BKP-01`.
- [ ] Actual VM firewall rules and certificate trust match the approved network boundary. `DEP-06`, `SEC-02`; BQ-019.
- [ ] The documented client/platform matrix and physical displays have native package, kiosk, autostart, portrait/landscape and content evidence. Record 1080p baseline 4 cores/8 GB/128 GB/1 Gbps/H.264; 4K baseline 6 cores/16 GB/256 GB NVMe/H.264-H.265; NTP, sleep/blanking, power recovery, link/duplex, switch errors and representative `iperf3`. `COMP-01..03`, `PLAYER-05`; BQ-016.

## Data And Recovery

- [ ] The Data VM sidecar creates a checksum-validated atomic PostgreSQL/MinIO set at IST midnight or startup catch-up, retries hourly, permits one success/day, uses `flock`, never prunes on failure and enforces the 30-full-day calendar policy. A nonempty set restores to an isolated clean target with verified counts/hashes. `DATA-03`, `BKP-01..02`.
- [ ] Recovery evidence is fresh, signed by the separate authority and tied to this site/release policy. The recorded measured RPO/RTO meet the approved BQ-018 thresholds.
- [ ] Retention/deletion obligations for DB records, media, chat, screenshots, logs, metrics and backups have owners and evidence. Do not infer compliance from a config field or unused cleanup function. `BKP-01`, `PERF-04`; BQ-015/020.
- [ ] If upgrading, forward migration baseline, backup/restore plan, downtime window and compatible client/player versions are approved. Failed migration leaves a controlled state; no old image is started against unreviewed schema. `DEP-03`, `BKP-03`; BQ-018.
- [ ] Migration `0045` is rehearsed on a disposable legacy-data copy for organization/valid-department/restricted/missing/nullable and pre-migration-transferred creator classes, constraints/indexes, tombstone references, repeat invocation and recovery. The developer PostgreSQL rehearsal passed these technical paths; QA/release still needs frozen-candidate evidence, human acceptance of unknowable historical departments and a rollback decision that disables physical deletion on an older server. `DATA-06`, `BKP-03`; R-25/R-29.
- [ ] Migration `0047` remains in the historical schema chain. Verify fresh install and upgrade/reapply preserve old rows without starting retired webpage capture jobs. `DEP-03`, `BKP-03`; R-36.
- [ ] An interrupted first install resumes correctly, old release stop script cannot stop the new active role, and stable volumes/site identity are preserved. `DEP-05`, `DEP-07`.

## Product And Security

- [ ] `UAT-01..09` have independent human results on the frozen artifacts. Each journey records the actual visible CMS/player outcome plus supporting API/data/metrics evidence, and includes its specified cancellation, stale-tab, response-loss, dependency-failure or recovery variant. A component/unit pass cannot close these cross-feature journeys.

- [ ] All release `P0` cases pass with execution evidence and reviewed defects. Open Critical/High risks in `03_RISK_REGISTER.csv` have explicit disposition; no source-only finding is counted as a passed runtime test.
- [ ] Last-active SUPER_ADMIN protection passes delete/disable/demotion, one-versus-two account, concurrent removal and recovery CLI paths. Custom roles follow effective direct/inherited/conditional permissions regardless of name. `AUTHZ-01..02`; R-03/R-30/R-33.
- [ ] Immediate withdrawal passes after disable/delete, password, role, department and direct/transitive permission changes across REST, protected socket actions and at least two API nodes. Distinguish already-running work and Valkey failure. `AUTHN-04`, `CONC-07`; R-01.
- [ ] People directories pass active-only shared-current-department filtering across users/operators/invites/chat pickers, guessed IDs, totals and pagination, with global `manage User` as the only global-directory exception. Primary-only users retain same-department behavior. `AUTHZ-08`; R-31.
- [ ] Operator additional membership passes `AUTHZ-14..18`: one primary remains scalar/JWT/owner; assigned A/B/C access and D denial; global-only assignment; old CMS PATCH preservation; role/tombstone cleanup; transactional session withdrawal and mutation races; continuing access to already shared chat message files and validated file bookmarks but no removed-department library/discovery; legacy bookmarks without share proof have an explicit release disposition; migration/reapply and department deletion concurrency. Review the dated developer artifact, then capture independent human QA results; R-43.
- [ ] Media/Layout/Presentation creator mutation, permitted same-department read, Schedule same-department action-specific management, cross-department denial, nested closure and ADMIN organization versus SUPER_ADMIN restricted classification pass for every actor/scope. `AUTHZ-09..13`; R-02/R-25/R-26/R-27/R-32.
- [ ] User tombstone/email reuse/list exclusion/history display, owning-department deletion counts, UI confirmation/labels/action flags, no deleted-email disclosure, upload/finalization and PROCESSING-worker commit orders, duplicate-worker safety, non-reactivation and retryable source/ready/thumbnail object cleanup pass with evidence. `DATA-06`, `CONC-07`, `REL-02`, `UI-07`; R-25/R-28.
- [ ] Delegated emergencies are accessible in CMS and constrained to authorized direct Screens for trigger/status/history/clear; global Emergency managers control group/global targets; READY/readable media and transaction-time recheck pass. An exact 120-second authenticated-backend outage still stops every authority and erases only media cache. `AUTHZ-03`, `PLAYER-03..04`, `PLAYER-16`.
- [ ] Migration `0044` is rehearsed; the document page-count backfill dry-run is reviewed before apply; malformed/encrypted failures are resolved; rollback retains nullable compatibility columns until affected snapshots/PoP age out. `DATA-05`, `FILE-06`.
- [ ] Media upload, conversion, selected-page CMS preview, immutable snapshot, capable-player playback, page-aware PoP, retired webpage rejection, chat and reports pass smoke/UAT on actual target hardware. `10_SMOKE_REGRESSION_UAT.md`.
- [ ] Historical availability and delivery evidence pass on the frozen candidate: 90-second server-received outage threshold, immediate explicit OFFLINE/ERROR, next-heartbeat recovery, backend/pre-first-heartbeat UNKNOWN, Never seen, known-time denominator and Asia/Kolkata buckets. Assigned, exact publish/snapshot application, fresh reported playback and publish-linked renderer PoP remain separate; no surface claims human-visible proof. `FUN-11`, `UI-04`, `PLAYER-07`; R-10.
- [ ] Observability uses the approved site-local player inventory and PKI. Both real players scrape over mTLS from the observability VM only, machine/player target and fleet totals match Prometheus, CMS `/grafana/` health/login/drill-down works, and empty/down/unreachable states remain truthful. `OBS-01..02`, `DEP-06`; R-10/R-20.
- [ ] Video-only loop selection survives CMS draft/review/request and API/snapshot round trips; a short video completes at least three native cycles on one mounted occurrence, coexists with the selected PDF page, and stops at every hard boundary. Corrupt multi-item video shows `Unavailable` until its original boundary; a failed only-item frame retries once per clamped 1–30 second interval; no hidden audio, timer storm, stale callback or resource growth occurs. `UI-06`, `API-07`, `PLAYER-11..15`, `OBS-04`, `PERF-06`; R-24/R-40/R-41.
- [ ] Every target player is updated, has connected once and has advertised `pdf_page_selection_v1`; schedules using page >1 are blocked until that prerequisite is complete. Page 1 remains compatible while capability data is absent, but mixed-version playback is not an accepted release mode. `API-06`, `COMP-04`; R-22.
- [ ] Post-publish PDF page mismatch and CMS stale-page restoration meet BR-103: CMS preserves/blocks the invalid value; player shows exact `Unavailable`, emits safe requested/actual context, and never renders a substitute page. `UI-05`, `PLAYER-10`; R-39.
- [ ] Secure recovery meets BR-107: locked heartbeat only reports reachability/starts one recovery; identity validation, forced fresh snapshot, current-content sync/check and authority apply precede unlock; invalid identity re-pairs, snapshot failure remains locked with bounded retry, and stale authority never resumes. `PLAYER-03..04`, `PLAYER-16`; R-05/R-42.
- [ ] New site configuration contains no `WEBPAGE_*` or Playwright Chromium settings; the backend image contains no Playwright browser runtime, and old preview jobs/routes cannot run. `RET-01..03`; R-35/R-36.
- [ ] Default priority `0..100`, deterministic tie-break, direct-Screen precedence, legacy zero, edit preservation and two-writer stale conflict pass on the frozen database/CMS/player build. `FUN-06`, `DEF-01..03`; R-37.
- [ ] The bundled DARSHAN standby asset is present in the exact Ubuntu and Windows release packages, resolves only when no Schedule/default is eligible, renders online/offline on physical players, creates no proof-of-play, and survives restart/cache damage. A missing/corrupt assigned source must remain **Content unavailable**, never silently become standby. `DEF-04`, `PLAYER-05`; R-38.
- [ ] General Requests old URLs/OpenAPI/CMS/client/report/webhook surfaces are absent and legacy rows are not exposed; Schedule Requests still pass smoke. `AUTHZ-06`; R-18/R-34.
- [ ] Referenced Screen/Group deletion and permitted Screen recovery pass `SCREEN-01..02`, including transaction races, inherited/global blockers, unchanged 409 records and measured visible pairing within five seconds; R-52.
- [ ] The approved whole-product appearance passes `UI-03/UI-08` across every route/control, all accents/light-dark/reduced-motion/keyboard states and packaged player-owned states without overlaying scheduled/live content; R-53.
- [ ] Remaining business-policy inputs are limited to BQ-015 data classes not covered by Media/chat/backup decisions and BQ-016 CMS browser/accessibility support. BQ-013/014/017/018/019 are decided but still require execution evidence; BQ-011 is superseded by BR-119; BQ-012 is BR-101; BQ-020 recovery is decided but needs object-level execution. No environment measurement may be silently converted to Pass.

## Decision Record

| Field | Human completion |
| --- | --- |
| Release and source commit | Pending |
| Site / environment and role generations | Pending |
| QA case evidence location | Pending |
| Approved capacity profile and workload | Pending |
| Restore rehearsal, RPO and RTO evidence | Pending |
| Open defects and risk exceptions | Pending |
| Product/security/operations approvers | Pending |
| Decision: Go / No-go / Conditional with owner and date | Pending |

## Live broadcast implementation delta — 2026-11-03

- [ ] Complete release verification of the [PostgreSQL timezone dispatcher fix](evidence/live-dispatch-timezone-fix-2026-11-17.md)
  before enabling live on an affected deployment. Acceptance covers new
  admissions, revocations, initial authority ages, retries/lease races and
  existing-row recovery with UTC/non-UTC writer and worker sessions. The
  UTC/IST Docker-backed API regression is developer evidence; real media/player
  and independent mixed-node QA are needed to close this gate (`LIVE-12..13`).

- [ ] LiveKit/adapted media-engine gate proves every signaling reconnect and
  original/refreshed replay denied after withdrawal, existing media terminated,
  legitimate connection preserved on duplicate/replay and supervisor/watchdog
  isolation when removal cannot be confirmed (`LIVE-06`, `LIVE-11..13`).
- [ ] Real CMS request/direct publish, frozen per-item audiences, current
  permissions and constrained scheduled/runtime capacity pass concurrent tests
  (`LIVE-01..06`). No old CMS/player silently mutates/displays unsupported live.
- [ ] The scheduled live event/media source runs in the same ordinary installed
  DARSHAN player with normal pairing/lifecycle/cache/emergency; no separate
  receiver app or developer-only prototype is accepted as the final feature.
- [ ] Real packaged player meets 3s renewal/10s video-and-audio cutoff, 1s local
  live end, verified pinned fallback/Content unavailable and emergency/security/
  resume behavior (`LIVE-07..10`, `LIVE-14`).
- [ ] Sixth role signed/offline artifacts, trusted CMS HTTPS and player Chromium
  trust, firewall/UDP/TURN, feature disable, update/rollback and rotated external
  restore epoch are rehearsed (`LIVE-15..16`).
- [ ] Windows/actual Chrome/Edge matrix, physical display/audio,
  whole-machine sleep with separate Backend and cross-VM fault evidence are
  complete (`LIVE-15..17`).
- [ ] Representative 1x25,5x25,10x25, simultaneous transitions/reconnect and soak
  evidence supports the agreed six-VM deployment hardware; report unmet
  resources rather than reducing limits or assuming seamless failover
  (`LIVE-18`). Existing BQ-017/RPO/RTO gates still apply.
- [ ] Fresh truthful diagnostics, sanitized audit, stable-packet regression and
  independent human `LIVE-01..20` results bind to frozen commits/artifact hashes
  (`LIVE-19..20`). Existing unrelated blockers remain open.
- [ ] QA has independently executed and signed **all 20** `LIVE-01..20` case
  rows on the frozen candidate, with per-case actual results and linked
  evidence. Developer screenshots and automation remain supporting evidence.
- [ ] Cross-VM CMS/Backend/Media/player TLS trust and signaling/media ICE paths,
  Windows and Ubuntu installed players, physical display and optional audio,
  measured 10 broadcasts × 25 receivers, and isolated production-sized restore
  each have passing, artifact-bound QA records. An unrun item is a release
  blocker, not an implicit pass from the local live-frame result.

Current status is in progress; no new item above is a pass. See [evidence/live-broadcast-developer-verification-2026-11-03.md](evidence/live-broadcast-developer-verification-2026-11-03.md).


Capability-gated publication and its supporting API/DB/MinIO checks now exist.
Live runtime is default OFF. Source now includes the normal-player coordinator,
Backend authority, CMS controls/reports and optional signed sixth-role bundle
path. This paragraph is the earlier publication-only checkpoint; the later
dated developer ledger records local integrated capture and a packaged-player
frame. Native host/platform/site acceptance, production artifact installation
and independent acceptance remain unfinished verification gates.
This packet cannot be released as the completed live feature, and no checkbox
above is closed by developer source/fixture evidence.
See [publication evidence](evidence/live-publication-authorization-developer-verification-2026-11-03.md).

## Runtime and authoring developer checkpoint — 2026-11-03

The packet is **implemented in source, default OFF, and locally developer-verified**. It is not beta acceptance or release approval. The [dated developer ledger](evidence/live-broadcast-developer-verification-2026-11-03.md) binds the final real CMS/packaged-player run, screenshots, timings and local regression results. Earlier [runtime/authoring evidence](evidence/live-runtime-authoring-developer-verification-2026-11-03.md) retains its original source/build scope; an older SFU/prototype result cannot validate a later build. All `LIVE-01..20` remain **Not Tested** and QA-owned execution/result/defect/sign-off fields remain unchanged.

The final local current-source integration and regression are recorded in the dated ledger. The earlier synthetic-screen CMS success, route/component automation and signed fixtures alone do not close any item above. Do not ship this packet as completed LIVE until physical frame/audio, current Backend/media/host-readiness/death witness, production artifacts, supported platforms, cross-VM/10×25/restore and independent acceptance are evidenced or explicitly dispositioned by responsible humans.

Later developer verification has now shown native tab capture through the real
CMS and a decoded live image on the ordinary packaged Linux player, followed by
Stop, visible fallback and an explicit restart. The [developer ledger](evidence/live-broadcast-developer-verification-2026-11-03.md)
binds the private build and sanitized screenshots. This closes the earlier
*absence of any local live frame* but does not close the release gate: the
final observation-refresh packaged build and low-load end timing were then
verified in a separate one-screen window. Its receiver stayed `READY` six
seconds before the boundary; it stopped 296 ms early, within the one-second
tolerance, and the player showed standby after the window. Physical
audio/display, cross-VM ICE/TLS/firewall, capacity/soak, restore and
independent QA remain.


## Added LIVE / Windows lifecycle gates —2026-11-29

Catalog totals:256 cases /254 mappings /58 risks. New14 human rows remain Not Tested; existing human fields unchanged.

- [ ] Execute `LIVE-ADD01..12` for the exact matched candidate using the issue ledger and each row's source/test references; keep API/controller evidence distinct from joined-media/native/physical/fleet acceptance.
- [ ] Execute `WIN-REOPEN-01` actual close/relaunch/minimized/duplicate-window behavior and `WIN-REOPEN-02` close-before-initialize/late-first-window/idempotent bindings on the exact installed package.
- [ ] Complete external native/media/fleet acceptance; targeted19b52ac Windows11 reboot/autostart passed. Corrected19b52ac canonical integration/fault/package and scoped installed checks now passed as detailed below;9 pending units remain pending.
- [ ] Keep Windows10/six-role/OBS/joined RTP/physical microphone/shared audio/25receiver/soak and authorized pilot gates open where resources or authority are missing.

[Rollback readiness](../docs/implementation/live-added-rollback-readiness-2026-11-29.md) is prepared guidance, not an executed deployment or pilot authorization.


### Current developer checkpoint override —2026-11-29

Current scoped developer evidence for corrected source **19b52ac**: build and canonical Windows gates passed **666 unit passing /9 pending**, **29 integration**, **22 fault +38 authority**, and **NSIS packaging**. Pending tests are not passes. Lead-reported exact-installed Windows11 checks passed fresh startup/default BLUE without administrator refresh, close/reopen BLUE, Take Down with RENDERER_APPLIED plus BLUE, and emergency clear to BLUE. Strict production LIVE capability signed REST enable→withdrawal passed. These checks do not prove joined LIVE RTP or physical microphone/shared audio. **Targeted reboot/autostart PASS:** user confirmed automatic BLUE; a new boot, Explorer-parented exact binary, no manual launch tasks and unchanged identity/configuration corroborated it. Confirmed task-owned cleanup completed on both hosts; installer/evidence/private identity and diagnostics retained. This does not close the full human/native/external matrix.

The goal counter remains **8/15 complete,7 partial/open planned work packages**: original loops0–6 plus added LIVE Loop1 are scoped complete; original loops7–9, added LIVE Loops2–4 and final acceptance/cleanup remain open. It is not a test or feature-completion percentage.

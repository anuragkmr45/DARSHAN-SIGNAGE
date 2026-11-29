# Take Down completion audit — 2026-11-28

Whole-goal completion is **not proven**. This audit supplements the75-case regression plan and dated developer evidence; it does not change human-QA execution fields. Planning baseline is a7ad077 on the sole implementation branch `codex/take-down-reliability`. Historical native evidence includes fc7e144 and f8f3680; superseding source-bound packets below qualify targeted checks on19b52ac. Unavailable matrix gates remain open.

## Requirement and evidence scope

| Requirement | Current authoritative evidence | Disposition |
| --- | --- | --- |
| Correct worktree/branch; boundaries | Current git branch/status; local commit dbf4256 and follow-on diff. No deployment/push/merge/release-01 changes in this work. | Satisfied for current work; release approval remains separate. |
| All component instructions/contracts/runbooks/QA catalogs updated | Three component AGENTS; named contracts and QA artifacts changed from a7ad077; current plan/README/runbook summaries corrected. | Present; source changes continue to require matching contract updates. |
| Preserve historical QA results | Parsed current242 cases/240 mappings/57 risks; no column errors or duplicate case IDs; all75 new IDs present. Compared original IDs plus Status/Execution Evidence/Defect ID/Actual Result to a7ad077: zero changes/losses. | Proven for inspected fields. Human rows remain Not Tested where appropriate. |
| TD01–04,06–11,13–14,17,19: atomicity/linkage/audience/repair/lifecycle | Actual PostgreSQL suites in transport ledger; TD03 eleven real process-kill stages; fresh75-migration fixture; required dry runs previously passed. | Scoped local developer evidence; no production/fleet inference. |
| TD05: capped/pruned/restarted target still converges | New real protected-witness/PostgreSQL/two-API-process test: five repair attempts, six terminal commands pruned, fresh signed control/receipt closes original operation and preserves audit. | Backend chain passed1/1; physical player process/renderer is outside this fixture. |
| TD12/15/16: concurrency combinations | New actual publishing transaction versus stale approve/reject tests use pg_blocking_pids and pass2/2. Existing ACK/withdrawal barrier and other lifecycle tests remain recorded. | Actual current76 packet30/30 now covers all12 approve/publish/cancel/withdraw × expiry/membership/delete pairs in both orders plus the six expiry/reference/emergency cases; service/trigger scope, not new HTTP/RBAC coverage. |
| TD18: all SQL cardinalities plus overlapping operations and measurements | Recorded0/1/8/9/10/12/20/100/101/4682/5000 target SQL evidence. | Actual authenticated loopback API/5000-target overlap passed1/1 with three observed PostgreSQL wait edges, successful metrics collectors during overlap and postcommit PENDING sample5000. Transaction8.435s, including deliberate512ms barrier, under capped fixture; approved deployment limits and representative fleet remain missing. |
| TD20–39: authority, command, cache, renderer preparation | Frozen Windows build612unit+9pending,29integration,22fault,38authority; actual default/standby/offline/PDF/video/audio/screenshot results; new Queue/player follow-ons in dated evidence. | Broad local evidence; native cold/corrupt media, persistence/disk sharing faults, long real command leases and physical restart/ACK combinations not all executed. |
| TD40: future anchor, wall-clock, suspend/restart | Actual S0 Modern Standby enter/exit and physical blue recovery on fc7e144; future-anchor/legacy-monotonic follow-on0b9da82 passed the40-case focused packet and integration/fault gates. | Native clock-change and current rebuilt-player acceptance remain open. S3 not supported by provided host. |
| TD41: restore witness/high-water compatibility | Actual isolated dump/restore with external generation and player high-water tests. | Mixed API/legacy-player/all-role/object-store restore qualification remains incomplete. |
| TD42–46: renderer errors, PDF, fallback, hangs, precedence | Production-connected callback/PDF/window tests; actual native renderer kill/recovery. New ordinary hung-renderer timeout/security supersession regressions passed after meaningful old-source failures. | Current source passed build/40focused/29integration/22fault+38authority; fullunit aborted at768MiB heap and packaged hang/physical-output retest is still required. |
| TD47–53: emergency isolation, Valkey/fanout/metrics | Existing real PostgreSQL/Valkey/two-API/RESP-timeout and promtool/collector-fault evidence. | Scoped developer proof; representative role failures remain part of fleet gate. |
| TD54: monitoring actually reaches operator | Local Alertmanager synthetic loopback receiver passed. | Deployed scrape inventory and chosen operator receiver remain unverified; no permission to touch production. |
| TD55–56: compatibility/migrations/rollback | Populated upgrade/repeat/checksum/DDL-failure,75-migration native fixture and retained audit; current server build/unit gates. | Supported prior-runtime combinations still need qualification. Unsafe old-writer downgrade remains prohibited; no invented rollback pass. |
| TD57: Windows package/install/upgrade/startup | Actual Windows11 NSIS install/upgrade/pair retention/reboot-login autostart. Username/runtime/userData spaces passed. | Windows10 and successful installed executable path with spaces remain unproved; initial truncated silent /D attempt was removed, successful path had no spaces. New player source needs fresh package/native execution. |
| TD58–59: representative players, retained-data, contention, soak/archive | One native host; bounded worker/index design and SQL-target tests. New cap/prune test is scoped fixture cleanup only. | Retained actual-query regression now demonstrates1001→2 target visits; deterministic shared-endpoint failure/backoff/cap fairness passed1/1. Mixed players, representative six roles, approved retention/cleanup policy and soak remain incomplete. |
| TD60: accepted contracts/full regression | Component/local/native evidence is enumerated with commit boundaries in dated JSON. | Native250ms boundary measurement, supported-combination/full representative matrix remain open. |
| CMS-FRESH01–14 | Existing transport/session/null/key/draft/scoped-permission/stateful browser/API evidence; new Queue saved/refresh-failed/null-audit regressions. | New Queue old-source3fail→current39 affected browser pass;318unit/build-budget pass. No fabricated target delivery evidence. |
| CMS-FRESH15 and caller inventory |124 caller rows; controlled successful Chat send/reaction/share-link added; full changed Queue/Chat files39pass. | Current caller follow-on3/3 passed: warmed MediaLibrary upload/list/picker, direct Composer drop upload/staging/picker and LIVE admin stop/enable revisions. Three stale Chat inventory rows corrected to actual8890e7d proof. Remaining checkpoints remain scoped; no claim of one frozen full-matrix or external-service/fleet proof. |
| QA cleanup | Earlier native/SSH/containers/profiles/env cleanup passed; temporary capped follow-on resources are separately owned and cleaned after current checks. | No personal data/global tools/known-host trust or existing Linux identity profile removed. Source/locks/evidence retained. |
| Linux identity incident | Original private key unchanged; prior public certificate/CSR/CA/metadata not recovered; user does not know backup. | Unresolved. Preserve profile; renewal requires identified approved backend/device authority. |

## Fourteen required invariants

| Plan invariant | Authoritative proof and current limit |
| --- | --- |
|1 Atomic authority and complete recoverable audience intent | `playback-withdrawal.test.ts`, eleven process-kill stages and historical cardinality/rollback suites. Current small cap/prune test preserves the original operation after command deletion. |
|2 Stable original actor/time/reason and distinct unrelated operation | Withdrawal retry/canonical identity regressions; new retained reconnect test compares both original transition and publication audit objects unchanged. |
|3 Repair without republish/history rewrite and safe lost-response retry | Reconcile API/worker regressions and actual native generation1 repair/replay. Repair cap is separately tested from reconnect receipt convergence. |
|4 Removal fences before disk/hash/download | Snapshot/PlayerFlow composed fault tests and corrected actual native lease-expiry stop. New0b9da82 source changes need their own packaged rerun. |
|5 Old wake/command cannot clear unrelated B | Authority generation/revision/selection tests. New same-window B pending-ACK regression passes on0b9da82; it is distinct from older replaced-window tests. |
|6 Emergency/security precedence | Existing ordinary/emergency/lock regressions; new pending-disposal→security-expiry composite exercises actual Guard/Flow/ContentOwner. Full active-emergency/native matrix remains unverified. |
|7 Persisted/dispatch/control/readiness/renderer are separate | Snapshot typed outcomes, operation receipts/phase tests and native operation timestamps. A signed fixture receipt tests API validation; it is not physical output proof. |
|8 Unavailable replacement never restores revoked A | Current/future hydration/cache/error regressions; standby native journey. Native cold/corrupt/unavailable replacement matrix remains incomplete. |
|9 ETag binds exact accepted representation and actual checkpoint | Ordinary-authority real HTTP/304/reordering regressions, recorded integration gate. No generic HTTP success is relabeled accepted authority. |
|10 Bounded recovery after sockets/commands/retries/restart | Worker bounds and player reconciliation tests, realtime-disabled native fallback, new actual cap/prune/fresh-API receipt chain. Representative player-process/fleet matrix still required. |
|11 Lease conflict differs from identity revocation | Command-lifecycle/endpoint/HTTP integration cases; actual revoked/cross-device/native mounted journeys still require their full scope. |
|12 No-reload committed CMS freshness; old reads/drafts fenced | Shared signal/session mutation tests, caller inventory, controlled browser journeys; latest Queue318unit/39affected browser/build pass proves saved/refresh-failed and read-only retry. Full caller/external matrix is separately scoped. |
|13 Partial/offline/legacy/unknown cannot count all confirmed | Backend target/receipt scopes and Queue mixed-outcome/legacy/permission cases;39-file gate includes durable navigation and truthful copy. Whole fleet remains untested. |
|14 Work/time/resource/SQL bounds observable | Transfer/queue/chunk/backoff tests,256MiB/.5CPU focused fixture and actual large SQL cardinalities. Actual retained selector cost and one deterministic shared-endpoint fairness fault case are now measured. Actual5000-target overlap and resource samples are recorded separately; soak and approved deployment capacity remain missing. |

## Current execution boundary

Heavy local/fleet testing remains held by the user's resource constraint. Follow-on runs use one worker and a disposable PostgreSQL fixture capped256MiB/0.5CPU, with owned dependencies/caches removed afterward. The Windows11 test installation and SSH master were cleaned up as requested. Availability of Windows10/representative hardware has been asked; elapsed time is not permission or evidence. No unavailable gate is marked passed.

Exact commands, results and subsequent closures are in [developer evidence](take-down-developer-evidence-2026-11-28.json), [the loop ledger](../implementation/take-down-loop-ledger.md) and the three component progress records.


## Frozen follow-on outcome

Current software commits: CMS8890e7d, backend tests52c3377, player0b9da82. CMS318unit/39affected browser/build-budget and server204unit/3new database-process cases/build passed. Player build/40focused/29integration/22fault+38authority passed; fullunit exited134 at the configured768MiB heap cap, with no terminal Mocha result. That gate remains unpassed; no larger local retry or new Windows pass is inferred. The original profile's saved bytes were unchanged after each player gate.

The capped follow-on PostgreSQL/database/protected witness, reinstalled server/player dependencies, generated outputs, test temp, owned cache/logs and private preservation snapshot were removed. One0700 SSH control directory remains for the requested user-authenticated reconnect; no player is installed there. A direct BatchMode SSH probe returned255 Permission denied. The goal remains active and current native qualification waits for that access.

## Current76 retained eligibility and concurrency follow-on

Additive0074 passed fresh/repeat and populated upgrade/failure rollback; affected migration/worker/query11/11, final migration-ledger10/10, ordered lifecycle30/30, fairness1/1 and actual authenticated HTTP contention1/1. Server204unit/build/production-CLI/scripts checks and required screens12/schedule8/emergency10 API dryruns passed. All task-owned follow-on infrastructure, dependencies, generated outputs and private temp data were removed after evidence hashes were saved. The pending0700 SSH reservation remains without a socket. Whole-goal external/native/resource/identity gates above remain open.

## Mounted caller follow-on after b8d6dec

The three concrete remaining generic mounted success gaps identified by caller review now have actual controlled-browser evidence3/3,13.1s, one worker: MediaLibrary successful upload and warmed library/Chat picker refresh, direct Composer drop upload/staging/warmed picker, and LIVE admin STOP/ENABLE with current revision and unchanged STOPPING state after enable. Upload tests verify exact methods, create metadata/checksum, PUT bytes, completion payload and retained document marker. First upload invocation failed only ambiguous duplicate picker selectors; the actual library upload had already completed. No product change was needed. Exact source/log hashes and cleanup are in dated JSON. This does not execute external object storage/Chat, LIVE backend teardown, physical output or the complete frozen representative workflow matrix.

## Superseding current-player recheck —2026-11-29

Currentf8f3680 (same runtime0b9da82 plus cross-platform npm quoting) has actual Windows canonical626unit/29integration/22+38fault/NSIS PASS,221-file immutable source hash check, and successful installed executable path with spaces. Current isolated native pairing/warm withdrawal/hung renderer retirement/cold unavailable replacement/corrupt startup repair/actual EPERM snapshot rename and offline stale-cache rejection are scoped in dated JSON. Recovery cases distinguish explicit fresh admin updates from spontaneous retry. One software center-pixel schedule-end observation is independently reviewed; allpixels/physical/audio/BR106 timing remains unqualified.

Current reboot/autostart and suspend follow-on still pending; priorfc results remain historical. Manual QA tasks removed before upcoming reboot. Current resources/cleanup PENDING until round completes. Windows10, representative six-role/fleet/soak/approved capacity-site profiles, compatibility/restore/deployed monitoring and original Linux identity recovery remain open. Do not treat earlier blanket current-package/space-path blockers as still unresolved, or promote these one-host scoped passes to whole-goal acceptance.

## Whole-goal added Live inspection —2026-11-29

Same active Goal;12 added Live issues are mapped individually in the canonical live-added-issue-ledger. All12 have corrections and focused regressions; this does not close original or added release acceptance. Whole-plan counter8/15 scoped work packages complete,7 partial/open (original loops0–6 and addedLoop1 complete; original7–9, added2–4 and final acceptance/cleanup open). No case-level percentage asserted. Historical242cases/240mappings/57risks and human execution fields remain unchanged.

Current combined source73d7b2b includes startup/default recovery, PoP shutdown and all Live fixes. Server218unit and Windows CI/normalbuild/productionCLI/script typechecks PASS; CMS337unit/15affected browser/build PASS; media33 PASS with real RPC but zero joined RTP receivers. Added realAPI audience preflight1/9/10/25 accepted and26 rejected:5 PASS, no intent writes, not fleet capacity. Integrated player Gate8 failed compile TS18048 before its tests; minimal definite-map capture fixed and Gate9 dispatched against223 verified source files. Current installed f8 executable does not qualify the new source. Windows10/6-role/25physical/RTP/compatibility/soak/deployed monitoring/approved capacity and original Linux identity recovery remain open. Task-owned cleanup pending current integrated/native checks.

## Final targeted available-host outcome —2026-11-29

Candidate runtime19b52ac: all mandatory player gates PASS (666unit,9pending,29integration,22+38fault,NSIS). Exact installed EXE/ASAR/installer hashes matched; device/private-key/configuration survived upgrade and reboot. Fresh startup/no admin refresh, retained-process window close/reopen, A→Take Down→blue with actual RENDERER_APPLIED, message emergency/clear, strict production signed Live capability enable/withdrawal and byte-exact configuration restoration passed. User confirmed automatic blue after sign-in; new boot/Explorer-parented main/no manual player launcher corroborated it. QA console occludes capture center; no full-pixel or timing qualification inferred. See live-final-native-evidence-2026-11-29/native-summary.json.

Confirmed owned cleanup completed on both hosts, including QA installation/profile/cache/tasks/startup selectors, portable dependencies, containers, fixtures, staging and SSH master/control. Installer/source/evidence retained; private Windows identity/configuration/certificates, native fixture crypto/config and diagnostic archive retained0700 outside disposable roots. Original Linux identity profile preserved, public certificate/CSR/CA/metadata recovery remains UNRESOLVED. Uninstaller exit0 left owned registration/two shortcuts; exact owned remnants removed manually, not claimed complete automatic-uninstall PASS.

Catalog now256cases/254mappings/58risks; all original rows/byte prefixes and human execution fields preserved,14 new cases Not Tested. Whole-plan counter remains8/15 scoped implementation work packages complete,7 partial/open. Original7–9, added2–4 and final acceptance remain unclosed: supported-combination/deployment recovery/monitoring; Windows10/representative six-role/fleet/actual joined RTP/physical/audio/soak and approved capacity/site profiles; compatible rollout/rollback qualification; original Linux identity recovery authority. No unavailable or simulated gate waived.

## Uninstall observation resolved —2026-11-29 follow-up

Native Windows11 replay with the unchanged19b52ac installer reproduced the QA
file-only completion race: after EXE removal, registry/shortcuts remained for
0.824seconds, then disappeared naturally while the command stayed alive. The
locked app-builder-lib25.1.8 source confirms the order and uses an external
uninstaller copy plus final `_?=INSTDIR` for synchronous upgrade waits. New
ownership-guarded QA helper and native regression passed complete uninstall,
shortcut removal and unchanged application-data sentinel, with no manual
registry/shortcut deletion; wrong-owner/outside-root guards also passed.
Evidence: windows-uninstall-wait-2026-11-29/summary.json. This resolves the prior
QA wait observation without a product runtime/installer/lockfile change; broad
passing evidence reused. Task resources and SSH cleaned on both hosts. Known
external qualification/identity blockers were not retried or waived.

## Superseding replacement-host installed native lap —2026-11-29

Current installed source **77441dde2a357ba767f0507fe01c5ac9da64ed51** supersedes the older candidate/runtime-recovery and current-cleanup statuses above. Installer SHA256 `3f69f91ad6a51546e8e3ce89b94ba331a33de4baac7432efd1d3262dd5f911da`; ASAR SHA256 `48d2d739e8f694dc1dc378ef156e92754312d1b849479b7aed4301b22032d9ee`. Evidence: [final-77441dd](windows-replacement-2026-11-29/final-77441dd/), [source manifest](windows-replacement-2026-11-29/final-source-manifest.json) and [fixture sentinel](windows-replacement-2026-11-29/flow-fixture-sentinel-result.json). The corrected isolated Windows flow packet passed41 cases, with main build and NSIS pass; the earlier34-pass/7-fixture-failure incident remains historical and is not relabeled. Sentinel byte hashes remained unchanged. Earlier broad gates retain their exact older-source scope.

- Reboot/login autostart: user confirmed BLUE. Boot changed to06:12:00.500Z; Explorer-parented mainPID7868 started06:13:28.551Z, with matching installed hashes and unchanged pairing/key. No manual player launcher supplied that startup.
- Actual renderer crash: same main/new renderer recovered BLUE across full1920×1080. Actual window close/reopen retained the same main and recovered full-surface BLUE in1.562s.
- Current A observed06:18:26Z; withdrawal committed06:18:54.920Z, operation `48969fc1-0553-49f6-bbfa-8b92cd3ab462`; actual target RENDERER_APPLIED06:18:55.843Z and replacement_ready06:18:56.248Z, followed by observed BLUE pixels. These are exact one-target facts, not a fleet/BR-106 timing qualification.
- User-triggered S3 sleep produced transient backend-unreachable state then recovered BLUE. The actual Windows11/Chromium130 power request is DISPLAY, consistent with the supported source; manual sleep can override it. No unattended idle-duration or physical-audio acceptance is inferred.

Earlier [be989af component evidence](windows-replacement-2026-11-29/be989af-features/) retains PDF page alternation/user observation, video/audio, emergency and actual new-instance PoP/report facts. Those unchanged component observations are reused explicitly; they are not represented as all rerun on77441dd. The final lap above separately qualifies the later installed startup/recovery/window/withdrawal behavior.

All12 added LIVE corrections are implemented. The whole-goal count remains **8/15 scoped work packages complete,7 partial/open**, not a feature/test percentage. Windows10, representative six-role/25-physical-receiver joined RTP/OBS/audio/fleet/soak, compatible deployment/restore/monitoring and approved site profiles, and original Linux identity recovery authority remain open. **Current replacement Windows host and new Linux fixture cleanup are PENDING**; the old host was released. Earlier cleanup records concern their earlier owned resources and do not assert current cleanup completion. No production/pilot authority or whole-goal completion is claimed.


Final774 cleanup lap2026-11-29 COMPLETE within available access: verified current-host private archive SHA C393FEBB1AB2D5F9786615D6FBEB515753A8102A69FA3979C766F99AF8E319F7 retained0700 on developmenthost; currentkey/cert/config/state+logs/control preserved. Windows synchronousNSISuninstall exit0/registration+EXEabsent; nativehelper restores recordeduserenv/Run; actualruntimeproof verifiesprogram/profile/updater/tasks/process/Run absent. Outerbuildcache/root deletionhelper completed; subsequentindependentSSHinventory NOTRUN because taskmasterhadclosed duringLinuxcleanup (no repeatcredentialsrequested). Linuxfixturecleanup/ownedDB+objects/2exactlabelledcontainers/createdserver+playerdeps/caches/staging/master removed; localabsence+containerID checksPASS. OriginalLinuxprofile andunrelatedWindowsdata/SSH preserved; originalpubliccertificateauthorityrecovery remainsunavailable. Intermediate19b/be/392installercopies removed withhashmanifest; final774installer+hardlinkedrootalias+checksums/evidence retained. Evidence final-77441dd/cleanup-manifest.json. Whole8/15complete7partial/open; all12Live fixesimplemented, no confirmedproductcodeworkpending; remainingexternalqualification notwaived.

# Take Down completion audit — 2026-11-28

Whole-goal completion is **not proven**. This audit supplements the75-case regression plan and dated developer evidence; it does not change human-QA execution fields. Planning baseline is a7ad077 on the sole implementation branch `codex/take-down-reliability`. Native Windows evidence belongs to frozen player fc7e144; later source changes require new native qualification.

## Requirement and evidence scope

| Requirement | Current authoritative evidence | Disposition |
| --- | --- | --- |
| Correct worktree/branch; boundaries | Current git branch/status; local commit dbf4256 and follow-on diff. No deployment/push/merge/release-01 changes in this work. | Satisfied for current work; release approval remains separate. |
| All component instructions/contracts/runbooks/QA catalogs updated | Three component AGENTS; named contracts and QA artifacts changed from a7ad077; current plan/README/runbook summaries corrected. | Present; source changes continue to require matching contract updates. |
| Preserve historical QA results | Parsed current242 cases/240 mappings/57 risks; no column errors or duplicate case IDs; all75 new IDs present. Compared original IDs plus Status/Execution Evidence/Defect ID/Actual Result to a7ad077: zero changes/losses. | Proven for inspected fields. Human rows remain Not Tested where appropriate. |
| TD01–04,06–11,13–14,17,19: atomicity/linkage/audience/repair/lifecycle | Actual PostgreSQL suites in transport ledger; TD03 eleven real process-kill stages; fresh75-migration fixture; required dry runs previously passed. | Scoped local developer evidence; no production/fleet inference. |
| TD05: capped/pruned/restarted target still converges | New real protected-witness/PostgreSQL/two-API-process test: five repair attempts, six terminal commands pruned, fresh signed control/receipt closes original operation and preserves audit. | Backend chain passed1/1; physical player process/renderer is outside this fixture. |
| TD12/15/16: concurrency combinations | New actual publishing transaction versus stale approve/reject tests use pg_blocking_pids and pass2/2. Existing ACK/withdrawal barrier and other lifecycle tests remain recorded. | TD12 narrow race proved; expiry/group/delete and emergency clear/expiry combinations remain incomplete. |
| TD18: all SQL cardinalities plus overlapping operations and measurements | Recorded0/1/8/9/10/12/20/100/101/4682/5000 target SQL evidence. | Concurrent withdrawal/heartbeat/snapshot/operator/scrape instrumentation and approved limits are still missing; SQL cardinality is not fleet capacity. |
| TD20–39: authority, command, cache, renderer preparation | Frozen Windows build612unit+9pending,29integration,22fault,38authority; actual default/standby/offline/PDF/video/audio/screenshot results; new Queue/player follow-ons in dated evidence. | Broad local evidence; native cold/corrupt media, persistence/disk sharing faults, long real command leases and physical restart/ACK combinations not all executed. |
| TD40: future anchor, wall-clock, suspend/restart | Actual S0 Modern Standby enter/exit and physical blue recovery on fc7e144; future-anchor/legacy-monotonic follow-on0b9da82 passed the40-case focused packet and integration/fault gates. | Native clock-change and current rebuilt-player acceptance remain open. S3 not supported by provided host. |
| TD41: restore witness/high-water compatibility | Actual isolated dump/restore with external generation and player high-water tests. | Mixed API/legacy-player/all-role/object-store restore qualification remains incomplete. |
| TD42–46: renderer errors, PDF, fallback, hangs, precedence | Production-connected callback/PDF/window tests; actual native renderer kill/recovery. New ordinary hung-renderer timeout/security supersession regressions passed after meaningful old-source failures. | Current source passed build/40focused/29integration/22fault+38authority; fullunit aborted at768MiB heap and packaged hang/physical-output retest is still required. |
| TD47–53: emergency isolation, Valkey/fanout/metrics | Existing real PostgreSQL/Valkey/two-API/RESP-timeout and promtool/collector-fault evidence. | Scoped developer proof; representative role failures remain part of fleet gate. |
| TD54: monitoring actually reaches operator | Local Alertmanager synthetic loopback receiver passed. | Deployed scrape inventory and chosen operator receiver remain unverified; no permission to touch production. |
| TD55–56: compatibility/migrations/rollback | Populated upgrade/repeat/checksum/DDL-failure,75-migration native fixture and retained audit; current server build/unit gates. | Supported prior-runtime combinations still need qualification. Unsafe old-writer downgrade remains prohibited; no invented rollback pass. |
| TD57: Windows package/install/upgrade/startup | Actual Windows11 NSIS install/upgrade/pair retention/reboot-login autostart. Username/runtime/userData spaces passed. | Windows10 and successful installed executable path with spaces remain unproved; initial truncated silent /D attempt was removed, successful path had no spaces. New player source needs fresh package/native execution. |
| TD58–59: representative players, retained-data, contention, soak/archive | One native host; bounded worker/index design and SQL-target tests. New cap/prune test is scoped fixture cleanup only. | 8/9/10/12/20 mixed players, representative six roles, retained-history benchmark/no-starvation/cleanup rehearsal and soak remain incomplete. Retention policy must not be invented. |
| TD60: accepted contracts/full regression | Component/local/native evidence is enumerated with commit boundaries in dated JSON. | Native250ms boundary measurement, supported-combination/full representative matrix remain open. |
| CMS-FRESH01–14 | Existing transport/session/null/key/draft/scoped-permission/stateful browser/API evidence; new Queue saved/refresh-failed/null-audit regressions. | New Queue old-source3fail→current39 affected browser pass;318unit/build-budget pass. No fabricated target delivery evidence. |
| CMS-FRESH15 and caller inventory |124 caller rows; controlled successful Chat send/reaction/share-link added; full changed Queue/Chat files39pass. | Other recorded browser checkpoints remain scoped historical evidence; no claim that one aggregate test proves every caller or external journey. |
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
|14 Work/time/resource/SQL bounds observable | Transfer/queue/chunk/backoff tests,256MiB/.5CPU focused fixture and actual large SQL cardinalities. Retained-data contention/cost/no-starvation/soak and approved capacity measurements remain missing. |

## Current execution boundary

Heavy local/fleet testing remains held by the user's resource constraint. Follow-on runs use one worker and a disposable PostgreSQL fixture capped256MiB/0.5CPU, with owned dependencies/caches removed afterward. The Windows11 test installation and SSH master were cleaned up as requested. Availability of Windows10/representative hardware has been asked; elapsed time is not permission or evidence. No unavailable gate is marked passed.

Exact commands, results and subsequent closures are in [developer evidence](take-down-developer-evidence-2026-11-28.json), [the loop ledger](../implementation/take-down-loop-ledger.md) and the three component progress records.


## Frozen follow-on outcome

Current software commits: CMS8890e7d, backend tests52c3377, player0b9da82. CMS318unit/39affected browser/build-budget and server204unit/3new database-process cases/build passed. Player build/40focused/29integration/22fault+38authority passed; fullunit exited134 at the configured768MiB heap cap, with no terminal Mocha result. That gate remains unpassed; no larger local retry or new Windows pass is inferred. The original profile's saved bytes were unchanged after each player gate.

The capped follow-on PostgreSQL/database/protected witness, reinstalled server/player dependencies, generated outputs, test temp, owned cache/logs and private preservation snapshot were removed. One0700 SSH control directory remains for the requested user-authenticated reconnect; no player is installed there. A direct BatchMode SSH probe returned255 Permission denied. The goal remains active and current native qualification waits for that access.

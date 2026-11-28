# Take Down reliability and CMS freshness regression plan

Date: 2026-11-28. Base: `a706834e`. Branch: `codex/take-down-reliability`.

**Every row below is planned and Not Tested.** These are proposed regression IDs for the implementation branch, not current passing repository tests or human-QA results. Append the finalized cases to the master CSV and traceability/risk catalogs during implementation. Do not overwrite historical execution fields.

The finalized cases have since been appended to the master catalogs without changing historical human results. Automated developer execution is tracked separately in [the loop ledger](../implementation/take-down-loop-ledger.md) and [machine-readable evidence](take-down-developer-evidence-2026-11-28.json); a developer pass does not change a planned human-QA row to Passed.

Design, decisions, code anchors, compatibility and loop gates: [implementation plan](../implementation/take-down-reliability-plan-2026-11-28.md).

## Test procedure and evidence

For a failure, first capture the failing baseline using an owned fixture and deterministic barrier/fault. Add the regression, fix the smallest complete slice, rerun the case plus dependent cases, review counterexamples and update the next loop from the result. Use real PostgreSQL/Valkey where their transaction/protocol behavior is the assertion.

Each execution records test ID, branch/commit, artifact hashes, runtime/config, actor/permission scope, operation/publication/snapshot/command/epoch/revision, target screen IDs, timing boundaries and actual result. Capture authority commit, wake, authority fetch, renderer disposal, replacement readiness and renderer receipt separately. A screenshot/physical observation has its own capture time; a command ACK is not physical-display evidence.

Do not use production data for reset, crash, deletion, restore or load rehearsals. Environment gates follow the existing dedicated `_test` database and release QA rules. Timing tests use deterministic timers for logic and native clocks for packaged acceptance.

## Backend, identity and delivery

| ID | Scenario / injection | Expected result | Environment / loop |
| --- | --- | --- | --- |
| TD-01 | Request A and then unrelated B withdrawn on the same screens; retain old commands in all terminal/nonterminal states | Each distinct operation has complete fresh intent; retained A never suppresses B | PostgreSQL; 1 |
| TD-02 | Same withdrawal repeated through request and linked publication endpoints; lose response after commit | One canonical operation and original audit values; no duplicate business transition | PostgreSQL/API; 1 |
| TD-03 | Crash/fail before/after authority, command, desired-state, history and outbox writes | Entire unit rolls back or commits complete durable intent; restart resumes delivery | PostgreSQL barriers/process fault; 1 |
| TD-04 | Existing same-generation command conflict plus missing outbox/target relationship | Repair is explicit and current; old desired snapshot is never silently restored | PostgreSQL; 1–2 |
| TD-05 | Failed/expired/dead-letter/false-success target; retry reconcile and lose its response; exhaust repair cap, prune expired commands, restart and reconnect | One idempotent generation per requested repair; cap prevents command growth but reconnect/full authority still converges and records the original operation | API/worker/player; 2–4 |
| TD-06 | Legacy request without reservations; unique target/snapshot/link evidence | Proven publication withdrawn and full historical audience invalidated | Legacy DB fixture; 1–2 |
| TD-07 | Ambiguous legacy publications sharing a schedule | Actionable conflict/inventory; no guessed owner or false TAKEN_DOWN success | Legacy DB/API; 1–2 |
| TD-08 | Deleted historical target in a withdrawal audience; delete another target after operation creation, then prune command history | Permitted deletion is not blocked; ledger/history retained; surviving screens receive work; deleted identity not resurrected | PostgreSQL/API; 1–2 |
| TD-09 | Group has 9 members at hold; 12 at approval/publish | Explicit stale-audience rejection under chosen policy; no mismatched reservation/publication commit | PostgreSQL/API; 2 |
| TD-10 | Existing mismatched audience: reservations A, publication targets B | Withdrawal refreshes the historical union; B's old publication cannot persist due to missing intent | Legacy DB/player; 1–3 |
| TD-11 | Ordinary direct publish selects explicit A while an item targets B | Enforced documented target closure and matching reservation/notification sets; no unauthorized expansion | API/auth; 2 |
| TD-12 | Stale Approve/Reject arrives after another actor publishes | 409 with no state/audit/ownership change | Two actors/DB barriers; 2 |
| TD-13 | Previously regressed APPROVED/REJECTED request with unambiguous ACTIVE publication | Authorized withdrawal remains possible through either endpoint and releases publication ownership | Legacy DB/API; 2 |
| TD-14 | One approved item elapsed, another future; expiry invoked by read/worker/retry | Chosen whole-request expiry releases all prepublication ownership atomically; no stranded future reservation | PostgreSQL; 2 |
| TD-15 | Approve/publish/cancel/withdraw concurrent with expiry, group change and screen deletion | One legal serialized result; half-open boundaries and RBAC preserved | PostgreSQL two connections; 2 |
| TD-16 | Publication ACK versus Take Down; emergency clear versus expiry | No lock inversion or lost commit; safe bounded retry and no repeated external effect | Deterministic lock barriers; 2/5 |
| TD-17 | Old queued PUBLISH executes after its publication was withdrawn | No obsolete desired snapshot/version reintroduced; audit explains no-op/reconciliation | Worker/restart; 2 |
| TD-18 | 0/1/8/9/10/12/20/100/101/4682/5000 targets; overlap large transaction with heartbeat/snapshot/operator writes and metric scrapes | Correct target cardinality/SQL bounds/rollback; record transaction and lock duration, pool wait, API latency, memory and scrape duration against approved profile limits; no unmeasured capacity claim | SQL + representative PostgreSQL/load; 1/8 |
| TD-19 | Intent flags disabled or invalid | New atomic path fails before authority mutation, with clear operational reason | API/config; 1 |

## Windows authority, commands and preparation

| ID | Scenario / injection | Expected result | Environment / loop |
| --- | --- | --- | --- |
| TD-20 | Warm cache, ordinary Take Down to valid default/standby | Old publication disposed promptly; replacement follows current authority | Composed player/native; 3/8 |
| TD-21 | Slow/missing future asset while current default is ready | Future work does not delay revocation or current ready media | Player transfer barriers; 3–4 |
| TD-22 | Cold/unavailable/corrupt replacement media | Old publication stays revoked; controlled unavailable state; truthful readiness and receipt | Player/native; 3–4/8 |
| TD-23 | ENOSPC/EACCES/EPERM/Windows rename-sharing failure after fresh removal response | Old authority not restored; persistence degraded; restart requires trusted fresh bootstrap | Fault/native Windows; 3–4/8 |
| TD-24 | Snapshot/media hydration timeout/500 with usable heartbeat control; then HTTP-success heartbeat carrying missing/invalid/incomplete/expired control while all authority reads fail | Usable matching control clears A without false media readiness. Bare heartbeat success keeps connectivity separate but never extends authority freshness; lock at last valid authority plus 120 seconds, even while HTTP POSTs succeed | Composed services/Data-MinIO/network fault; 3–4/8 |
| TD-25 | Valid backend authority but local received-marker persistence fails | Current authority processing not lost merely because ledger write failed; truthful durable-state warning | Player fault; 4 |
| TD-26 | New ETag received while media paused; overlap nonforced GET/304 | 304 reuses the representation paired with that ETag; no revoked A pinned as current | Real snapshot methods/polling profile; 3 |
| TD-27 | Empty commands and identical/null desired IDs; missed initial event | Independent authority check still converges; resource checkpoints reflect actual acceptance | Player/server; 2–3 |
| TD-28 | Active publication A followed by separately published B and a gap | A ends locally; fresh B discovered at boundary; gap/default correct; cold B never extends A | API/player clocks; 2–3 |
| TD-29 | Future B withdrawn after prefetch; late control/command for A while C is current; incomplete/oversized control; renderer receipt for superseding C | No old authority overrides C; incomplete control never checkpointed complete; withdrawal A closes only from valid revision/selection-matched evidence that A is absent | API/player/renderer reordering; 3–4 |
| TD-30 | Old default A hydration, heartbeat claim and realtime desired B overlap | B is fetched/accepted before B checkpoint; A cannot become permanent current default | Composed service barriers; 3–4 |
| TD-31 | Queued heartbeat wins claim of new command; replay persistence/response handling retries | Command response consumed idempotently; no discarded lease or duplicate side effect | Player/server/replay; 4 |
| TD-32 | Work exceeds 60 seconds; token renewal/reclaim and duplicate ingestion overlap | Valid identity retained; running idempotent REFRESH joins within one process; latest valid-token result/repair without silent drop | Command/heartbeat/server; 4 |
| TD-33 | Lose ACK response after commit; restart with ACK pending; replay old ACK; crash after non-idempotent side effect but before result persistence | Idempotent REFRESH/receipt or typed conflict; no contradictory result or identity recovery; REBOOT/other uncertain side effects are explicit, not falsely exactly-once or blindly replayed | API/player restart/crash; 4 |
| TD-34 | Actual expired/revoked identity, unknown/cross-device command, versus lease conflict | True identity failure recovers/blocks; delivery conflict does not bypass authorization or force re-pairing | Auth/player integration; 4 |
| TD-35 | Backend rejects currently applied publication; delayed rejection for older publication | Matching stale identity triggers fresh reconciliation; late rejection cannot clear newer content | Heartbeat/API; 2/4 |
| TD-36 | Corrupt same-size cached file, hashless startup file and changed hash under a pin | Unverified bytes never count ready; correct version fetched or unavailable shown | Cache/server; 4 |
| TD-37 | 401/403 expired URL, repeated stale URL and download timeout | One bounded authority/URL retry; no tight loop or swallowed permanent preparation state | Cache/network fault; 4 |
| TD-38 | Many overlapping refreshes and near-full cache | Global transfer/capacity bounds hold; obsolete owners canceled; current/shared owners preserved | Cache/load/fault; 4/8 |
| TD-39 | Lock/purge during downloads; late transfers finish | Media cannot repopulate after lock/purge; identity/logs/PoP/queues remain intact | Player fault/native; 4/8 |
| TD-40 | Wall-clock rollback/forward, suspend/resume, future persisted timestamp and restart | Secure deadline cannot be extended by rollback; preserve existing 120-second lock with at most one-second observation tolerance and ordered fresh recovery | Timer unit + native Windows; 4/8 |
| TD-41 | Restore below player high-water mark; interrupted witness rotation, missing witness, mixed-epoch APIs, delayed old response; normal API restart; legacy player present | Shared newer external generation required before reopen; mismatch fails readiness; delayed old generation rejected; ordinary restart stable; legacy player quarantined until verified bootstrap/re-pair | Isolated restore + mixed clients; 7–8 |

## Renderer, emergency and transport

| ID | Scenario / injection | Expected result | Environment / loop |
| --- | --- | --- | --- |
| TD-42 | Video/image A rejects after replacement scene B renders | Obsolete failure/abort cannot replace or tear down B | Renderer callback/DOM; 4 |
| TD-43 | Take Down inside two-second activation guard | Latest authoritative default/standby selected after clear; no waiting for another unrelated status | Renderer/IPC; 4 |
| TD-44 | PDF disposal during file read, task/document/page/render acquisition | No new undisposed task/document, stale draw or leaked raster reservation | PDF/IPC fault; 4 |
| TD-45 | Renderer hangs/reloads; late ACK from old epoch/window | No false application receipt; bounded recovery; stale sender/epoch ignored | Electron/native Windows; 4/8 |
| TD-46 | Ordinary withdrawal under active emergency and security lock | Correct precedence; ordinary operation cannot clear emergency or bypass lock | Composed player/API; 3–5 |
| TD-47 | Expired emergency references legitimately deleted target; another START/CLEAR pending | Historical row isolated/deactivated; unrelated transitions continue; history retained | PostgreSQL/emergency worker; 5 |
| TD-48 | Node and broadcast subscriptions in both orders; reconnect and close | Both channels remain subscribed; generation/listener cleanup correct | Real Valkey/two APIs; 5 |
| TD-49 | Black-holed connect/TLS/AUTH; one offline recipient before healthy recipients | Bounded operation; healthy delivery proceeds; accurate deferred/failed evidence | Network fault/Valkey; 5 |
| TD-50 | Command A times out then its late RESP reply arrives while B waits | A response never resolves B; connection reset and pending callers retry correctly | Fake socket + real Valkey proxy fault; 5 |
| TD-51 | Missed/duplicate/reordered wake; Valkey down; local and remote API connections | Durable REST convergence, bounded repair and no false device-received claim | Two APIs + player; 5/8 |

## CMS freshness and authorization

All these journeys run within one SPA session, without a page reload. Assert changed text/controls/data rather than only counting invalidation calls.

| ID | Scenario / injection | Expected result | Environment / loop |
| --- | --- | --- | --- |
| CMS-FRESH-01 | Slow old GET; save commits; refetch; release old response last | Refetch makes fresh read; old result cannot overwrite saved server values | API-client unit + Playwright; 6 |
| CMS-FRESH-02 | Canceled GET, second subscriber and late finally; login/logout during response | Correct cancellation ownership and replacement map entry; no previous-session data publication | Unit/browser; 6 |
| CMS-FRESH-03 | Rename Screen with open detail/preview and cached target pickers | List/detail/all active variants/target labels update, with selection preserved | Screens/Settings browser; 6 |
| CMS-FRESH-04 | Group membership/name/delete with cached other pickers and queue member view | Correct aliases and cross-page dependencies refresh; authoritative page clamping | Browser/API; 6 |
| CMS-FRESH-05 | Media PROCESSING-to-READY, delete/restore and Branding upload | Library/preview/picker/storage/report dependencies update; unrelated views/drafts unaffected | Media/Settings/Dashboard browser; 6 |
| CMS-FRESH-06 | Settings canonical response plus incoming refetch while typing | Clean fields adopt new baseline; dirty/post-submit typing preserved; no false saved state | Settings/browser; 6 |
| CMS-FRESH-07 | Default priority/assignment changed elsewhere; stale revision conflict | Clean saved value updates; dirty change retained for explicit review; no silent overwrite/resubmit | Two browsers/API; 6 |
| CMS-FRESH-08 | Create request then navigate to already cached Queue; all lifecycle transitions | Request/history/counts/reservation/playback dependencies update without reload or fabricated totals | Queue/browser/API; 6 |
| CMS-FRESH-09 | Null publication/emergency pointers and health/search-filtered events | Explicit null clears; omissions preserve; real search/health predicates and order maintained | Unit + Screens browser; 6 |
| CMS-FRESH-10 | Socket denied/offline, but REST request read/write permitted | Permitted inspector and own-write freshness remain available; no global room/asset grant added | Restricted roles/two APIs/browser; 6 |
| CMS-FRESH-11 | One forbidden nested asset in an otherwise authorized request page | Operational rows/actions available, protected preview redacted; no cross-scope disclosure | Role/API/browser; 6 |
| CMS-FRESH-12 | Manage Schedule without request publish; permission revoked while dialog open | UI action matches actual endpoint scope; stale action denied without fake success/retry | Role/API/browser; 6 |
| CMS-FRESH-13 | Two target outcomes: one renderer-cleared, one pending/failed/offline/legacy | Durable correlated per-screen state survives navigation; aggregate never claims all applied | Queue/Screen/API/player; 6–8 |
| CMS-FRESH-14 | Write commits, then response/refetch lost; explicit repair clicked twice | Saved/unknown versus refresh failure distinguished; safe read/reconcile retry, no blind write replay | Browser/API fault; 6 |
| CMS-FRESH-15 | Users/Roles/Departments/Layouts/Presentations/profile mutation inventory | Each business-write path has explicit list/detail/picker/auth/form dependencies and no-reload journey | Full changed-workflow browser matrix; 6–7 |

## Monitoring, release and regression

| ID | Scenario / injection | Expected result | Environment / loop |
| --- | --- | --- | --- |
| TD-52 | Real job/instance/role/machine/site labels; low-volume 100% HTTP 5xx, realtime fallback and command ACK failure; duplicated API collectors | Correct matching and each ratio; no duplicate fleet population; minimum-volume policy separate | promtool; 5 |
| TD-53 | Short failure burst becomes persistent FAILED; metrics SQL fails; never-seen player | Persistent problem/unknown collection visible; no healthy zero; never-seen distinct | Collector/Prometheus/API; 5 |
| TD-54 | Empty scrape inventory or missing notification receiver | Operator sees unconfigured/unavailable evidence; configured test alert reaches chosen route | Isolated OBS role; 5/8 |
| TD-55 | Old/new server/CMS/player combinations, strict HELLO and old jobs | Additive fields tolerated; legacy receipt unknown; no unsafe command/recovery behavior | Compatibility fixtures/packages; 7 |
| TD-56 | Fresh migration, populated upgrade, repeat, injected failure and compatible rollback | Schema/data/history consistent; checksums preserved; no unreviewed old-writer downgrade | Disposable PostgreSQL/object store; 7 |
| TD-57 | Windows NSIS fresh install/upgrade, paths with spaces, reboot/autostart | Exact fixed executable/config provenance; pairing preserved; correct kiosk/output | Native Windows 10/11; 8 |
| TD-58 | 1/8/9/10/12/20 native/composed players, mixed caches/history/network/disks | Every target gets a correlated outcome; no ninth-screen cliff; measure stop and readiness separately | Six-role representative site; 8 |
| TD-59 | Publish/Take Down/repair storms, prolonged offline member, large retained ledger/history and compaction rehearsal | Bounded active command/download/memory work; indexed current-generation repair cost measured; archive preserves operation lookup/revocation/audit and pending work; no starvation | Retained-data benchmark + load/soak; 8 |
| TD-60 | Existing schedule/default/emergency/LIVE-disabled/pairing/recovery/PoP/security and manual-command journeys | Preserve BR-106 schedule-boundary clearance within 250 ms, other accepted contracts and truthful reporting; no shared lifecycle regression | Full component + native regression; 7–9 |

## Promotion rules

- Unit tests cannot replace real transaction/protocol tests where the issue is a database or transport interleaving.
- In-memory renderer tests cannot close packaged Windows, physical display/audio or native file-lock assertions.
- Every failed case creates a defect with invariant, trigger, code/config/build, evidence, repair and dependency reruns. A later loop must prove the original failure remains fixed.
- Keep developer results separate from independent QA results. Planned/Not Tested rows stay that way until their actual owner executes them.
- Online latency targets in the implementation plan are proposed gates. Record approved site capacity, offline behavior and any exceptions in the final release decision; never mark them passed from a constant or configuration file.

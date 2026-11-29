# Take Down reliability and CMS freshness implementation plan

Date: 2026-11-28, Asia/Kolkata. Planning baseline retained; **implementation and developer validation are active; release acceptance is incomplete**. Current fixes, failed and passing checks, checkpoints and remaining work are recorded in [the loop ledger](take-down-loop-ledger.md) and [developer evidence](../qa/take-down-developer-evidence-2026-11-28.json). One Windows11 installed-player run has passed the scoped native checks recorded in developer evidence. Windows10, remaining native fault/compatibility cases and representative fleet gates remain unverified.

Implementation branch: `codex/take-down-reliability`.
Isolated worktree: `/home/hexmon/Desktop/DARSHAN-SIGNAGE-take-down-reliability`.
Base: local `release-01`, `a706834e45b47ddf26a773714a073c29c0863d85`.
Production comparison: `pxe-drdo/2026-11-07-r1`, source `c89bd28a7a323a224f0ce377cec744d4aff8d5a3`.

All implementation, regression tests, migrations, documentation and QA-catalog changes belong to this one branch. The original `release-01` worktree stays unchanged. Do not implement in the separate Media hotfix worktree, edit an old release bundle, or create per-specialist implementation branches.

## 1. Evidence and scope

This plan consolidates the three supplied audit reports, rechecks their central paths in the base source, and adds a CMS freshness review. Backend/database, Windows/Electron and frontend reviews were performed separately. Those reviews establish code paths and controlled simulated results; they do not establish production incident frequency, native Windows performance or a release pass.

An additional controlled probe executed the actual CMS API client with simulated fetch responses: one old GET remained pending across a successful PATCH; the post-save read reused it and returned `Old name` despite the save response containing `New name`. There was one GET network attempt and one PATCH attempt. This confirms a shared transport freshness defect; it does not establish that every individual mutation has the same cause.

The scope includes ordinary request/direct-publication Take Down, delivery repair, scheduling boundaries, CMS updates, related command/Valkey/cache/renderer reliability, monitoring, compatibility and the emergency defects that share these components. It does not enable production LIVE, reintroduce retired webpage playback, replace the command subsystem, or change media retention into deletion-on-withdrawal.

Code anchors used for the design:

| Area | Current source and implication |
| --- | --- |
| Withdrawal transaction boundary | [request route](../../darshan-server/src/routes/schedule-requests.ts:1402) commits the authority mutation before refresh dispatch; [direct route](../../darshan-server/src/routes/schedules.ts:1107) has the corresponding split. |
| Existing transactional primitive | [command lifecycle](../../darshan-server/src/services/command-lifecycle-service.ts:489) already supports commands, history, desired state and outbox within the caller's transaction. Reuse it. |
| Transition identity | [refresh command builder](../../darshan-server/src/services/playback-refresh-commands.ts:138) hashes a nullable publication identity; [unique index](../../darshan-server/src/db/schema.ts:992) suppresses later per-screen duplicates. |
| Historical audience | [publication helper](../../darshan-server/src/routes/schedule-publish-helper.ts:803) saves resolved targets; [withdrawal service](../../darshan-server/src/services/scheduling/reservation-service.ts:808) currently reads only reservation recipients. |
| Player authority installation | [snapshot manager](../../darshan-player/src/main/services/snapshot-manager.ts:306) changes ETag before ordinary control installation, then awaits persistence and media work. |
| Command result | [refresh handler](../../darshan-player/src/main/services/command-processor.ts:336) returns success despite snapshot fallback. |
| Replay | [request queue](../../darshan-player/src/main/services/network/request-queue.ts:569) discards responses that can contain newly claimed commands. |
| CMS transport | [API client](../../darshan-cms/src/api/apiClient.ts:148) shares GETs by session and URL before registering a new caller's cancellation signal. |
| CMS view updates | [Screen realtime utilities](../../darshan-cms/src/hooks/screens/screensRealtimeUtils.ts:62) preserve explicit nulls incorrectly and parse list-key positions that no longer match [query factories](../../darshan-cms/src/api/queryKeys.ts:15). |
| Observability | [recording rules](../../deploy/shared/observability/prometheus/rules/recording-rules.yml:103), [alert labels](../../deploy/shared/observability/prometheus/rules/alerts.yml:238) and [metrics collectors](../../darshan-server/src/observability/metrics.ts) need outcome, label and failure-state corrections. |

Important qualifications carried into implementation:

- There is no established nine-screen cutoff. Fresh 8/9/10/12-screen command probes generated the full audience. Mixed histories and machine conditions explain partial results.
- Six VMs do not imply six API nodes. Local sockets bypass Valkey routing; test both the actual single-API layout and a separate two-API fanout topology.
- Five-minute desired-state reconciliation is not a five-minute unconditional snapshot poll. Successful heartbeats also deliver existing commands.
- The ETag overlap defect needs a conditional request. The packaged realtime profile normally forces its automatic snapshot checks; polling mode must still be supported and tested.
- Late renderer errors affect the top-level path. Successful loads and scene-slot paths already contain useful generation guards; preserve them.
- Existing cached files are not themselves playback authorization. Do not delete historical media merely because a publication is withdrawn.
- The bundle's expected-player policy is not measured capacity, and a database pool size is not a player-count ceiling.
- Trace actual runtime imports/callers before changing scattered helpers. The active Windows path is PlayerFlow, RealtimeService, CommandProcessor and SnapshotManager; editing the unconsumed legacy schedule manager cannot fix that runtime.

## 2. Required behavior and product decisions

The implementation must establish the following invariants, with executable tests:

1. A successful withdrawal authority commit includes durable, correlated delivery intent for the complete recoverable audience.
2. Repeating the same withdrawal preserves its original actor/time/reason and operation identity. A later unrelated withdrawal has a different identity.
3. Repair of a committed withdrawal is available without republishing or changing its history, and is safe to retry after a lost response.
4. A validated authority response that removes publication A invalidates A before disk writes, hashing, downloads or replacement preparation. Failure later in the operation cannot restore A.
5. A wake-up or old command alone cannot clear unrelated current publication B. REST authority, publication identity, epoch and revision decide what is revoked.
6. Emergency/security precedence remains intact. Ordinary Take Down does not clear an unrelated emergency or bypass the security lock.
7. Persisted withdrawal, notification dispatch, control acceptance, media readiness and renderer observation are separate facts.
8. An unavailable replacement may produce the existing unavailable/standby presentation. It must not cause withdrawn content to continue as a fallback.
9. Every snapshot ETag validates the exact accepted representation paired with it. Every checkpoint comes from the resource actually accepted.
10. Missed sockets, missing commands, restart, exhausted retries and unchanged desired IDs have bounded reconciliation paths.
11. Command lease conflict is distinguishable from invalid identity. Actual credential revocation still enters recovery.
12. A committed CMS write updates the relevant active views without document reload. An old GET/event cannot overwrite a fresher result, and a refresh cannot silently erase an unsaved draft.
13. Partial/offline/legacy/unknown delivery remains visible. No aggregate success can hide an unconfirmed screen.
14. Timing, transfer queues, retry counts, memory, SQL parameters and repair work are bounded and observable.

The following are proposed implementation decisions, distinguished from existing behavior:

| Decision | Recommended implementation and boundary |
| --- | --- |
| Meaning of Take Down | Revoke the named request/publication's authority on its historical audience, release its ownership, and select the next authorized content. Preserve media/history. This follows the existing business operation rather than turning Take Down into a screen-power-off action. |
| Audience drift before publication | Compare exact current concrete item/screen/time windows with the approved reservation set. Reject drift with an actionable 409 and require resubmission/reapproval. Do not silently approve newly added screens. |
| Explicit direct-publication scope | If explicit publication recipients disagree with item reservation recipients, reject with an actionable target-mismatch 409 before writing anything. Do not silently expand recipients or intersect away approved content. Any alternative interpretation of explicit scope must be an explicit product change. |
| Membership after publication | First preserve the current ordinary group-filtering behavior and guarantee wake/repair over old and new affected audiences. Do not silently introduce automatic inheritance by new group members or change LIVE's frozen audience. If ordinary audiences are to become immutable per item, record that behavior change explicitly before implementation; target-union withdrawal repair does not depend on that choice. |
| Partially expired approved request | Preserve whole-request expiry semantics for this repair: when the request becomes EXPIRED, release all its remaining prepublication HELD/RESERVED ownership in the same transaction. Do not silently publish only part of an approved request. A future product choice to retain valid future items needs a separate explicit contract and tests. |
| Latency targets | Proposed normal-delivery gate: healthy connected LAN with a delivered wake, authority commit to old renderer surface cleared at most 5 seconds. Missed-wake recovery has a separate bound based on the configured heartbeat/control-check interval plus bounded HTTP/retry/queue and scheduler budgets; the five-minute safety interval cannot imply five-second discovery. After authenticated removal is accepted, disposal is scheduled without I/O. Preserve BR-106's existing 250 ms schedule-boundary clearance gate. Report p50/p95/p99/max and actual intervals/deadlines. These are validation targets, not measured guarantees. |
| Offline policy | Preserve the configured 120-second maximum after the last authenticated success and ordered recovery. Close clock-rollback extension. A disconnected player cannot receive immediate new authority; report this limit explicitly. |
| Successful response without usable control | For the new authority capability, HTTP/authenticated connectivity success alone cannot renew playback authority. Only a validated complete control response, or a valid paired snapshot/304 in legacy-server compatibility mode, renews authority freshness. Preserve the 120-second duration and lock/purge/recovery sequence; explicitly document this refinement of BR-053/BQ-004's successful-validation semantics. |
| Legacy clients | Add fields/capabilities and keep existing endpoints/REFRESH commands. Older clients are marked legacy/observation-unknown, not upgraded by inference. Whole-fleet guarantees require the fixed player version on every target. |
| Completion | Developer completion requires repeatable passing regressions and reviewed migrations. Windows release acceptance additionally requires native packaged-player and six-VM evidence. No zero-bug or physical-display guarantee is inferred from mocks. |

## 3. Cohesive implementation design

### 3.1 Durable withdrawal and repair

Create one backend withdrawal service used by request and publication endpoints. Keep current transaction-scoped authorization and content ownership checks.

Within the same authorized transaction:

1. Acquire target/reference locks before relevant publication/emergency/reservation row locks; retain the existing schedule-before-request order and audit the full actor/target lock graph.
2. Resolve publication ownership unambiguously. Add an explicit nullable request link for new publications; preserve proven reservation/LIVE links for older records.
3. Find/create a durable withdrawal operation using a canonical request identity when linked, otherwise publication identity. Both endpoints must resolve the same linked operation.
4. Persist the historical audience and provenance from the union of concrete publication targets, saved resolved group targets, snapshot resolved targets, valid frozen LIVE targets, reservations and trustworthy reported publication identities. Current group members can supplement legacy wake recipients, never reconstruct missing LIVE authority.
5. Withdraw publications, release associated ownership, update the request and preserve the original audit values.
6. Write globally sorted, bounded chunks of REFRESH commands, desired-state invalidations, histories, outbox rows and delivery-target records through `createDeviceCommandsInTransaction`. The chunks remain inside one transaction.
7. Commit. Only then emit optional hints. A Valkey/socket failure cannot make the API describe a committed withdrawal as rolled back.

Use additive `playback_transitions` and `playback_transition_targets` tables, with unique operation identity and transition/screen/generation constraints. Reuse commands/outbox as transport intent; the ledger supplies operation history and per-screen convergence independent of command retention. Final migration names/numbers are allocated from the branch's migration journal during implementation.

Initial command keys include transition UUID plus delivery generation; the existing screen/key uniqueness handles each recipient. A request retry finds the original operation and repairs missing initial intent. Explicit repair uses its own idempotency key and advances delivery generation once, recomputing current authority rather than replaying an old snapshot.

New responses retain existing fields and add operation ID, authority status, expected revision, target counts and a status-resource link. Add read and reconcile endpoints protected by the same current action/scope rules. Deleted targets remain historical targets with a terminal missing/deleted outcome; do not recreate them.

The transition path must require durable intent configuration or fail before authority changes. It must not silently offer the new guarantee while command-outbox/desired-state writes are disabled.

Expose a small authenticated `playback_control` envelope through the existing desired-state response and, where the response budget permits, heartbeat. Derive it from PostgreSQL authority/transition targets, with epoch/revision, exact affected publication identities and current selection/boundary metadata. It contains no media bytes or signed URLs and must not require MinIO or Media VM availability. Version 1 is a complete bounded control snapshot, not a paged revocation log. The snapshot response carries the matching control revision and resolves control before optional media hydration. A newer snapshot/control response supersedes an older envelope rather than being cleared by a late result.

Freeze the first control protocol in loop 0, before its migration or player implementation:

- Add one per-screen monotonic **playback authority revision**, incremented by a transaction-owned authority writer for every relevant publish/withdrawal/default/emergency/target/boundary mutation, independent of whether a command INSERT succeeds. Do not treat today's representation hash or command-count `state_version` as this revision by assumption. Keep existing command/state versions for old clients; do not add another competing schedule revision.
- PostgreSQL issues and serializes that revision under canonical screen lock order. A transition target records its required revision. Snapshot/control reads capture revision and selection consistently; media hydration outside the read transaction retains the captured revision and cannot relabel an old selection as new.
- Carry authority revisions as validated decimal strings in additive JSON fields so ordering cannot lose bigint precision. Scope revision comparison to device, trusted authority generation and epoch.
- Version 1 uses a **complete bounded per-device control snapshot**, covering the current authorized selection, bounded next-selection coverage, and the validity of the publication currently reported by that device. Operation/history pagination is a separate read API. Avoid paged revocation deltas in the first version. An incomplete/unsupported control body is never checkpointed as complete; force an authoritative full refresh and keep the outcome pending/unknown.
- Include control issuance/validity metadata and validate its freshness. Receiving a delayed/expired response cannot grant a new full lease. Couple accepted server-time/validity to conservative monotonic elapsed time; define clock-skew and request-deadline handling in the protocol tests.
- Older revisions/generations cannot undo a newer accepted selection. If a newer C supersedes withdrawal A, correlate A as satisfied only when a matching current renderer receipt proves A is absent; label that evidence as superseding-authority application. Revision comparison alone is insufficient.
- Validate renderer receipts by current window/sender, device identity, content epoch, installed authority revision and exact selection identity. A receipt for a different operation, older renderer or incomplete surface disposal cannot close a target.

Authorization for the added operation resources must be explicit:

| Resource/action | Required current authority |
| --- | --- |
| Request withdrawal/reconcile | Existing `publish ScheduleRequest`, record-level request permission and content mutation scope. |
| Publication withdrawal/reconcile | Existing direct-publication management authority and the same current Schedule/content scope as that endpoint. Resolve the canonical operation without granting request-only privileges. |
| Request operation/history read | Authorized request read and content read scope. |
| Publication operation/history read | Authorized Schedule/publication read scope. A guessed operation UUID is never sufficient. |
| Per-screen names, previews and detailed evidence | Additional current Screen/asset read permission; redact denied identities/details and identify restricted/unknown counts without claiming all targets confirmed. |
| Player control/receipt/lease | Authenticated device identity bound to that device only; browser credentials cannot forge a player receipt. |

Return backend-computed allowed actions/endpoint choice so a Schedule manager is not sent to an unauthorized request endpoint. Recheck read/reconcile authorization after permission changes and inside mutation transactions; canonical operation identity does not bypass endpoint-specific permissions.

Ledger lifecycle is part of the schema design. Index latest-generation pending targets by eligibility/status/next-attempt and operation/screen, so reconciliation never scans all historical generations. Cap new commands/generations and use backoff for offline devices, but retain unresolved authority for reconnect/full safety checks. Completed details may be compacted or archived only under an approved retention policy; keep canonical operation lookup, original audit and minimal revocation proof for the underlying publication's retained lifetime. Use an immutable historical Screen UUID plus a nullable current Screen reference (or an equivalent non-cascading design) so permitted Screen deletion preserves audit without being blocked by the ledger. Cleanup must not reactivate content, lose pending work or change a repeated operation's identity. Do not invent a retention period while the project's data-class retention question remains open.

### 3.2 Reconciliation, lifecycle and scheduling

- Enforce allowed state transitions inside services, under locks: approve PENDING; idempotent APPROVED only with valid ownership; reject/cancel only allowed prepublication states; publish only valid approved ownership. Reject stale review calls with 409 and no writes.
- Repair existing regressed request statuses by withdrawing an unambiguously linked active publication. Do not make an already-active publication untouchable because an earlier bug changed the request status.
- Use exact audience/window comparison before approval/publication. Align direct publication targets with its reservation windows; explicitly test item targets outside an explicit publish scope before changing that historical behavior.
- Make expiry atomic and consistent at half-open time boundaries. Release all remaining prepublication ownership when the request is expired under the chosen whole-request policy.
- Move fleet-wide expiry mutation out of every snapshot read. Keep time predicates authoritative, run bounded durable maintenance/catch-up, and preserve deletion/overlap invariants.
- Reread current publication/default/emergency state when executing old queued jobs. A delayed PUBLISH job cannot write its withdrawn snapshot back into desired state. Preserve old queue payload compatibility; do not purge queues to conceal the problem.
- Reconcile from the transition ledger and authoritative reports, including missing commands, exhausted/expired work and rejected applied-publication ACKs. Use page limits, leases, backoff and per-target isolation. A cap stops command proliferation, not convergence: reconnect/full authority checks still recover a target after all old commands expire or are pruned, and create correlated application evidence without requiring another operator click.
- Add `next_transition_at` to snapshot authority and durable backend boundary catch-up for old clients. New players end A locally and fetch current authority at the boundary, independent of desired-ID changes. A bounded optional next-publication descriptor permits prefetch when seamless A-to-B playback is required; a network fetch at the boundary alone cannot guarantee cold/offline B is ready.
- Fix advisory-lock-before-row-lock ordering in publication ACK and emergency clear/expiry, including locks acquired by migration 0048 triggers. Retry only replay-safe database transactions on bounded `40P01`/`40001`; external effects remain post-commit.
- Isolate invalid historical emergency records so one expiry failure cannot block unrelated START/CLEAR delivery. Deactivation must not fail solely because a legitimately removed historical target is absent. Retain history and validate new active references.

### 3.3 Player authority, preparation and receipt

Use one accepted immutable representation containing payload, ETag, representation revision, authority epoch/revision and selection identity. Return per-operation typed results instead of relying on shared `didLastRefreshSucceed()` booleans.

Authority acceptance must be a synchronous selection/fencing decision. It must not call the current asynchronous `buildPlaylist()` before invalidating removed content. Advance the content epoch only for an actual authorized selection change. Publish presentation before playback events, clear the obsolete renderer surface, then persist and prepare current replacement assets. Future prefetch is separate.

Consume authenticated withdrawal control before fetching/preparing its replacement snapshot. If the snapshot endpoint or media hydration is failing while the heartbeat/desired-state control remains available, a matching revoked publication must still stop. A socket hint alone is insufficient; the separately authenticated control envelope is authoritative. If no authority channel is reachable, retain the explicitly documented secure-offline bound instead of claiming an immediate remote stop.

Keep network reachability and playback-authority freshness as separate clocks. A heartbeat can prove ONLINE while its control is missing, invalid, incomplete, stale or unavailable. Such a response schedules an immediate bounded authority check, does not advance the applied revision and does not extend the playback-authority deadline. If usable authority cannot be obtained, lock at 120 seconds after the last accepted authority validation even if bare heartbeat POSTs keep succeeding. Media preparation need not finish to validate an otherwise complete authority response; it remains a separate readiness phase. With an older server, use a fresh validated snapshot/paired 304 for this authority clock and report the limited compatibility mode. Do not silently downgrade a player that has accepted the new authority protocol.

If persistence fails after acceptance, report degraded persistence and keep the revoked selection invalid in memory. On restart, secure bootstrap still requires current authority before replay when the persisted state cannot be trusted. Test this boundary explicitly; unwritable storage cannot promise durable local tombstones by itself.

Separate these outcomes in result payloads and telemetry:

| Outcome | Required evidence |
| --- | --- |
| Authority withdrawn | Backend operation transaction committed. |
| Control accepted | Player accepted the corresponding authenticated authority and revision. |
| Renderer cleared/applied | Current renderer acknowledged the matching content epoch/revision after disposal/presentation. |
| Replacement ready | Required current-selection media was hash/size checked and prepared. Future assets do not count. |
| Persisted | Captured accepted representation was saved successfully. |

A withdrawal can be renderer-cleared while replacement media is unavailable. Display that distinction. Keep legacy command `success` conservative, with explicit phase detail; do not fabricate media readiness or report an offline fallback as successful refresh. Transition convergence must not depend solely on the generic command status.

Conditional requests use only the accepted representation's ETag. A 304 reuses that exact object; otherwise force a fresh response. Separate fetch sequencing from media-preparation sequencing so a 304 does not cancel valid current preparation. Version-bound default single flight must fetch B after A when a newer target arrives, and checkpoint only the actual version received. An authoritative default removal takes effect before hydration.

Every configured safety reconciliation checks current snapshot authority even when commands are absent or IDs match. Retain one scheduling owner per runtime profile to avoid duplicate polling loops. Match late publication rejections to the currently reported pair, clear stale delivery evidence and force reconciliation without clearing newer B.

### 3.4 Commands, heartbeat and compatibility

- Replace seen/running/ACK ambiguity with received, running, result-ready and ACK-pending records. Duplicate running delivery joins execution; duplicate completed delivery retries its stored result. Persisting a received marker cannot make unexecuted work permanently disappear.
- REFRESH is idempotent reconciliation, not a promise of exactly-once execution for every command. A crash after a REBOOT or other side effect but before durable result is inherently uncertain. Preserve/define explicit uncertain-result handling and bounded operator reconciliation rather than blindly replaying arbitrary side effects or claiming a received marker proves completion.
- Add bounded lease renewal using authenticated active command/token hints, or an equivalent existing-endpoint extension. Renew only the matching token, before new claim work, and never beyond command expiry.
- Return a stable lease-conflict result for a known authenticated command/token mismatch. Do not treat command ACK 404/409 as credential revocation. Test old-server 404 handling and old-player decoding before selecting the compatible server response.
- Never accept an obsolete token as successful completion merely to avoid recovery. Keep cross-device/unknown-command protection intact.
- Live and replayed heartbeat responses use the same typed handler for commands, duplicate identity, lease results, applied-publication rejection and reachability accounting. Replay records carry identity generation; do not replay old identity-bound ACKs after re-pairing.
- Keep response handling idempotent across network loss and queue-persistence failure. A replayed OFFLINE sample cannot overwrite a newer live observation without timestamp/sequence validation.
- Preserve the 120-second policy using conservative elapsed-time accounting. Wall-clock rollback cannot extend a running lease; invalid future persisted anchors require revalidation. Test suspend/resume and restart natively.
- Scope resource version high-water marks to a shared authority epoch. The restore workflow rotates an authority generation outside the restored database snapshot; ordinary API restarts do not rotate it. Do not depend on LIVE being enabled.

The ordinary restore protocol must be independent of the LIVE-gated `live-authority-epoch.ts`:

1. Keep the ordinary authority witness in protected deployment/recovery-owned storage outside the restored Data-VM database/backup lineage. The witness contains site/deployment identity, a monotonic recovery generation and a new epoch UUID. Define its exact file/config path, integrity/provisioning owner and generation update procedure in loop 0; do not claim an opaque UUID in the restored database solves rollback.
2. Enter maintenance and stop/drain authority writers and player-facing APIs before restore. Advance the witness durably, restore the data, reconcile its recorded generation, and distribute the same trusted witness to all API/worker nodes before reopening service.
3. API/worker readiness fails if the witness is missing, changed during use or mismatched with the active recovery generation. Interrupted rotation resumes in maintenance; mixed-epoch nodes cannot serve control or write new authority.
4. Players retain the highest trusted recovery generation, reject older-generation delayed responses, reject same-generation epoch disagreement, and reset revision high-water marks only after a valid complete response in the newer generation. Once v2 authority is accepted, silent downgrade to a legacy authority response is not allowed.
5. Legacy players cannot interpret the epoch. The restore runbook must stop/quarantine them until an explicit fresh-bootstrap/re-pair procedure has been performed and verified. Retained REFRESH compatibility alone is not proof that an old player recovered from a lower database version.

### 3.5 Cache, renderer and transport

Cache: supply ordinary immutable asset SHA-256/size descriptors from the server; discover startup files as unverified candidates; validate before ready/adoption. Use one bounded transfer pool with current-content priority, owner-aware cancellation, per-transfer idle/total deadlines, staging/hash validation and capacity reservations. A superseded generation releases ownership without aborting another current consumer. Propagate expired-URL errors to one bounded authority/URL refresh. Preserve identity, logs, PoP and queues during media purge.

Renderer: apply epoch/session/revision guards to failures as well as successes; obsolete abort/errors cannot replace new content. Replace the two-second fallback heuristic for authoritative presentations with revision ordering; `clear-active` reapplies the latest presentation. Check PDF disposal/generation after each awaited acquisition, destroy resources acquired after disposal and release raster reservations once. A missing renderer receipt remains pending/unknown and invokes bounded recovery, not a false applied result.

Valkey: keep node and broadcast subscriptions alive simultaneously; bound connect/TLS/AUTH/command work; on RESP timeout close/reset the connection and reject all pending operations so replies cannot shift to another caller. Preserve reconnect generation fencing. Separate publication accepted, routed and device-observed evidence. Dispatch with bounded concurrency/deadlines so an unavailable recipient cannot block healthy recipients.

### 3.6 CMS freshness for all update workflows

The report that every update needs a reload is broader than one confirmed defect. Existing settings response patches and many invalidations already work. Fix the shared transport race plus a complete inventory of mutation dependencies rather than disabling caching or reloading the page.

1. Forward React Query cancellation signals through query functions/domain GETs. For signal-owned requests, let React Query own deduplication or implement equivalent abort-aware ownership; a canceled prewrite GET cannot satisfy the postwrite refetch. Retain existing login/logout session fences and promise-identity cleanup.
2. Add typed query-key factories/decoders and a shared domain mutation-effects module. Remove positional-key guessing and reconcile duplicate detail/group/device-snapshot aliases.
3. On committed success, cancel affected reads, patch only authoritative response fields in known matching records, mark inactive dependents stale and refetch active permitted views. Await the appropriate refresh indicator. Do not invent filtered rows, totals or player delivery success.
4. Treat explicit null as clearing and omitted fields as preserving. Reject older realtime deltas using actual version/timestamp semantics; when ordering is unavailable, invalidate and read REST instead of applying an unsafe patch.
5. Preserve dirty drafts and typing after submission. Update clean fields from a new server baseline; saved canonical values apply only to the submitted draft revision.
6. Inventory every business write, including imperative API calls. Map Screens/Groups/Media/Settings/Schedules and Users/Roles/Departments/Layouts/Presentations/profile dependencies. Do not attach indiscriminate invalidation to every HTTP POST, which also includes preflight and upload operations.
7. Keep non-idempotent operator writes free from automatic retry. If the write committed but refreshing failed, say saved/refresh failed and offer read-only retry rather than submitting the write again.
8. Keep permitted REST inspection usable when a socket subscription is denied. Add a request-authorized payload-free schedule invalidation channel or equivalent scoped subscriptions; never grant global Screen access to fix freshness.

Concrete dependencies to migrate include Screen metadata/detail/now-playing `includePreview` variants/status/availability/snapshot/delivery; Group detail and queue-member aliases; Default Media target lists; Media Library/Branding picker/dashboard storage/reports; settings bootstrap and clean priority drafts; request creation/history/counts/reservations and related playback views.

Loop 0 produces `docs/implementation/cms-mutation-freshness-inventory.md` as a reviewable caller inventory. Each row names the write caller/API, mutation semantics/retry policy, immediate response patch, list/detail/picker/form/auth dependencies, cancellation owner, scoped permission and browser case. Enumerate both hook and imperative writes; an aggregate CMS-FRESH-15 pass cannot substitute for missing caller rows.

For Take Down, show durable operation progress per screen and a currently authorized reconcile action after TAKEN_DOWN. A legacy or disconnected player is never silently counted as confirmed. Redact inaccessible nested preview data without losing an authorized operational request row. Align visible actions with backend record-level permissions.

### 3.7 Monitoring and operations

Fix alert vector matching using actual deployed labels and intended aggregation. Correct low-volume ratios without denominator floors that turn 100% failure into a small percentage. Separate minimum-volume policy from the ratio itself. Avoid double-counting fleet-wide metrics exposed by multiple API nodes.

Expose failed/exhausted/missing transition work, age since authority commit, pending renderer observation, legacy evidence and collector failures. Collector failure yields unavailable/error, not healthy zero. Persistent FAILED state must remain alertable after its short error-rate window expires. Align alert `for` durations with tested failure detection.

Use operation correlation in logs/support bundles without credentials, signed URLs or high-cardinality per-screen Prometheus labels. Verify player scrape inventory and a configured notification route in the release environment; baseline configuration files are not proof that a notification reached an operator.

| Surface | Required isolation / acceptance |
| --- | --- |
| CMS VM and browser | Save/refresh/operation progress work without document reload; nginx/browser failure cannot change an already committed withdrawal. |
| Server VM, API and workers | Atomic authority/intent, bounded jobs/repair and real recipient outcomes; test API and worker restarts independently. |
| Data VM, PostgreSQL | A failed authority transaction has no partial effects; recoverable committed intent survives process loss. |
| Data VM, MinIO | Storage/media outage may prevent replacement readiness, but cannot block an available database-derived revocation envelope. |
| Valkey VM | Missed or failed wake remains recoverable through durable authority; distinguish local sockets from cross-node routing. |
| OBS VM | Observation failure is unavailable/unknown, never fabricated success; OBS is not playback authority. |
| Media VM | Ordinary Take Down has no LIVE admission dependency. Exercise LIVE regressions separately with its gate explicitly enabled only in the approved test profile. |
| Windows machines | Each machine has its own cache, disk, identity, command history and renderer. Measure every target rather than extrapolating one healthy machine. |

Pin an environment manifest for every runtime run: role to VM/host, API/worker process count and node IDs, PostgreSQL/MinIO placement, endpoint/certificate/config hashes, LIVE disabled/enabled flag, player OS/build and fault injector. The ordinary deployment is five online VM roles with optional sixth Media role; Recovery is a separate one-shot procedure, not another continuously serving VM. The user's six-VM site and the separate two-API test topology are recorded independently.

## 4. Iterative execution plan

Every loop follows: capture a failing regression on the current branch; implement the smallest complete slice; run focused tests; independent counterexample review; fix findings; rerun affected and cumulative regressions; update the decision/defect ledger and documentation. New findings become explicit regressions in the next loop. A failed prerequisite stops promotion of the dependent slice, not unrelated investigation.

Maintain `docs/implementation/take-down-loop-ledger.md` during execution, recording loop start/end commits, baseline failure, affected case IDs, fix/review result, exact checks and environment, new defect or lesson, changed assumption, regression reruns and next-loop action. Put dated machine-readable evidence alongside the developer QA report. A lesson is closed by its new regression and later passing execution, not by repeating an assurance in prose.

| Loop | Work and lesson carried forward | Exit evidence |
| --- | --- | --- |
| 0: Reproduction and contracts | Convert simulated probes to repository tests; inventory all writes/callers/config flags; freeze operation/receipt/audience/expiry decisions; baseline supported builds/tests without changing features. | Deterministic red tests for each confirmed failure; baseline failures distinguished; endpoint/capability and migration design reviewed. |
| 1: Atomic withdrawal | Add transition/linkage schema, shared resolver, transaction-aware refresh and stable identities; full sorted chunking; postcommit wakes; preserve audit. | Real PostgreSQL request/direct/retry/crash/rollback/legacy and 4,682+ target tests; no committed withdrawal missing durable intent. |
| 2: Lifecycle and recovery | Guards, historical inconsistency repair, audience drift, expiry cleanup, lock order, stale jobs, reconcile API/worker and boundary catch-up. | Deterministic two-connection/multiworker tests; both endpoints recover the same proven publication; repair survives restart/exhaustion. |
| 3: Player authority | Control before disk/media; typed results; paired ETags; actual resource checkpoints; current/next boundary behavior; independent reconciliation. | Composed service faults for slow/corrupt/unavailable media, ENOSPC/EPERM, 200/304 overlap and unchanged IDs; revoked A never restored. |
| 4: Command and resource lifecycle | Running/result/ACK state, renewal/conflict handling, heartbeat replay, default freshness, cache budgets/cancellation/hash verification, renderer/PDF disposal, monotonic security lease. | Unit/integration/fault suites prove token/replay/old-error races and resource bounds; real identity failure still recovers correctly. |
| 5: Fanout and emergency isolation | Simultaneous subscriptions, timeout/FIFO repair, bounded outbox concurrency, emergency deadlocks/poison rows; metric correctness. | Real Valkey two-node and outage tests; healthy recipients not blocked; promtool actual-label/low-volume/failure-state tests. |
| 6: CMS freshness and delivery UX | Shared dependency effects, signal-owned GETs, null/key/order fixes, clean/dirty form behavior, all business-write caller migration, scoped invalidation and durable per-screen status/repair. | Stateful browser tests in one SPA session without reload; socket-off/denied and restricted-role paths; committed writes never misreported as failed. |
| 7: Compatibility and full regression | Fresh/upgrade migrations, repair inventories, old jobs, old/new server/player/CMS combinations, existing schedule/default/emergency/pairing/PoP/permissions and backup/restore checks. | All component builds and required suites; migration repeat/failure/rollback rehearsal; no unrelated regression silently waived. |
| 8: Packaged Windows and fleet | Freeze artifacts; native Windows 10/11 install/upgrade/reboot/suspend/renderer recovery; 1/8/9/10/12/20-player mixed-condition journeys; six-role fault/soak and measured capacity profile. | Version/hash-bound native evidence, per-target timestamps and observed physical output; failed targets and unresolved environment gates remain explicit. |
| 9: Final adversarial review and handoff | Try to violate each invariant after all fixes; rerun every repaired failure and changed dependency; reconcile docs/QA catalogs and release notes. | No unresolved blocking Take Down regression; exact residual limitations/dispositions and one frozen candidate; release approval separate from developer completion. |

Do not pick a fixed number of loops as proof of correctness. Repeat a loop when its results expose a new ordering, compatibility or regression problem. Record what changed and the test added; do not repeatedly rerun unchanged passing suites without a reason.

## 5. Audit-to-work mapping

The IDs below are planning references, not new passed QA cases. Regression scenarios are in [the companion matrix](../../docs/qa/take-down-reliability-test-plan-2026-11-28.md).

| ID | Finding / risk | Solution owner and loops |
| --- | --- | --- |
| TD-F01 | Cross-request null idempotency collision | Stable persisted transition identity and delivery generation; backend, 1. |
| TD-F02 | Withdrawal/intent transaction gap | Caller-owned transactional command writer and operation targets; backend/DB, 1. |
| TD-F03 | Missing/failed commands and unchanged IDs evade repair | Independent authority checks plus durable transition reconciliation; backend/player, 2–3. |
| TD-F04 | Refresh fallback falsely ACKed successful | Per-operation typed outcome and phase evidence; player/server, 3–4. |
| TD-F05 | Ordinary removal waits for unrelated media | Pure immediate control acceptance and separate current/future preparation; player, 3. |
| TD-F06 | Metadata failure restores withdrawn content | Authority before persistence, degraded disk reporting, secure restart; player, 3–4. |
| TD-F07 | Separate-publication A-to-B handover | Boundary fetch, durable old-client wake and bounded next descriptor; backend/player, 2–3. |
| TD-F08 | Reclaimed tokens/ACK errors force identity recovery | Execution ledger, renewal and endpoint-aware conflict handling; server/player, 4. |
| TD-F09 | ACK/Take Down lock-order deadlock | Full lock graph, advisory-before-target-row discipline and safe retry; DB, 2. |
| TD-F10 | Node subscription replaced by broadcast | Concurrent subscriptions and reconnect tests; transport, 5. |
| TD-F11 | Valkey connect stalls sequential dispatch | Connect/handshake deadlines and bounded recipient concurrency; transport, 5. |
| TD-F12 | Late RESP response satisfies wrong operation | Reset timed-out connection and reject pending FIFO; transport, 5. |
| TD-F13 | CMS/backend action permission mismatch | Record-level capabilities and current mutation authorization; CMS/server, 6. |
| TD-F14 | Restricted preview poisons authorized queue | Per-row redaction/preview state with no asset disclosure; CMS/server, 6. |
| TD-F15 | Scoped operators miss queue events | Request-authorized invalidations plus independent successful-write effects; CMS/server, 6. |
| TD-F16 | No durable repair after TAKEN_DOWN; retry audit defects | Operation read/reconcile UX, stable original history and correct first/repeat response; backend/CMS, 1–2/6. |
| TD-F17 | Ordinary cache accepts unverified bytes | Immutable hash/size descriptors, candidate scan and verified readiness; cache/server, 4. |
| TD-F18 | Expired signed URLs swallowed | Typed propagation and bounded forced URL renewal; cache/player, 4. |
| TD-F19 | Overlapping prefetch/capacity overshoot | Global transfer/capacity budgets and owner-aware cancellation; cache, 4. |
| TD-F20 | Legacy missing publication/reservation linkage | Proven explicit linkage, historical target union and ambiguity inventory; backend/DB, 1–2. |
| TD-F21 | Restore high-water marks reject restored authority | Restore-rotated external epoch and mixed-version recovery plan; runtime/ops, 4/7. |
| TD-F22 | Emergency lock inversion and poison expiry | Lock ordering, deactivation-safe validation and isolated expiry/outbox work; DB/server, 2/5. |
| TD-F23 | Large SQL limit, global expiry contention, duplicate fetches | Chunk all writes/queries, remove read-side fleet mutation, coalesce authority work; backend/player/performance, 1–3/8. |
| TD-F24 | Misleading/missing metrics and alerts | Correct labels/ratios/collection failures, persistent failure/never-seen coverage, operator route validation; observability, 5/8. |
| TD-F25 | Queued heartbeat claims and discards commands | One typed live/replay response handler and identity-bound queue; player/server, 4. |
| TD-F26 | Stale Approve/Reject corrupts publication lifecycle | Locked lifecycle predicates and recovery of proven active publication; backend, 2. |
| TD-F27 | Group/explicit audience differs from reservations | Exact prepublish comparison, target closure review and historical delivery union; backend/DB, 1–2. |
| TD-F28 | Partial expiry strands future reservations | Chosen whole-request atomic expiry and release/recovery; backend/DB, 2. |
| TD-F29 | ETag validates a different current snapshot | Accepted representation/ETag object and independent preparation sequencing; player, 3. |
| TD-F30 | Old default fetch checkpointed as newer version | Version-bound single flight and queued newer fetch; player/server, 3–4. |
| TD-F31 | Obsolete renderer failure destroys replacement | Fence success/error/cancellation by epoch/session/revision; renderer, 4. |
| TD-F32 | PDF work begins after disposal | Post-await acquisition guards and exactly-once cleanup; renderer, 4. |
| TD-F33 | Two-second fallback guard leaves blank surface | Authoritative revision ordering and latest presentation after clear; renderer, 4. |
| TD-F34 | Wall-clock rollback extends secure lease | Conservative elapsed-time/restart validation and native suspend tests; player, 4/8. |
| TD-F35 | Explicit publication rejection ignored | Match current applied pair and reconcile; server repairs old-client gap; player/server, 2/4. |
| CMS-F01 | Old pending GET satisfies postwrite refetch | Cancellation-aware request ownership and late-response fencing; CMS, 6. |
| CMS-F02 | Detail variants/query decoder/null patches drift | Canonical keys, typed decoding, explicit clearing and event ordering; CMS, 6. |
| CMS-F03 | Cross-page dependencies/local forms stale | Complete write inventory, shared effects, server baseline and draft revision; CMS, 6. |

## 6. Regression and environment gates

The companion matrix defines planned tests and expected results, including negative/authorization cases. Tests must compose real services where ordering is the defect; isolated mocks alone cannot close transaction or delivery invariants.

The existing `darshan-player/test/fault-injection/network-failures.test.ts` includes placeholder assertions and simulations that do not invoke actual reconnect/queue/cache services. A green invocation of that file cannot close the new convergence cases. Replace or supplement those cases with composed production-service tests, retaining useful retry-helper coverage.

Minimum implementation commands, from each component directory:

| Component | Required checks |
| --- | --- |
| Server | `npm run build`; focused unit and owned-PostgreSQL route/repository/lifecycle suites; `npm run screens:dry-run`; scheduling/emergency dry runs when changed; migration upgrade/repeat/failure checks. |
| Player | `npm run build`; `npm run test:unit`; `npm run test:integration`; `npm run test:fault`; affected renderer/browser/performance suites; native Windows packaging and execution. |
| CMS | `npm run build` including bundle budget; `npm run test:unit`; Playwright Screen/Queue/Settings/Default Media/Media and every other changed workflow in a single SPA session. |
| Transport/observability | Real Valkey integration with node+broadcast subscriptions and two API processes; `promtool` rule/unit validation using actual scrape labels; collector failure and notification-routing evidence. |
| QA artifacts | Stable IDs, links, column count, duplicate/reference integrity, unchanged historical execution fields and reviewed coverage for every finding. |

Use the declared Node 20 toolchain and the repository lockfiles. The new worktree does not inherit ignored dependencies or the original ignored production bundle. Establish a reproducible local dependency/test environment before execution. Never silently install/update dependency versions as part of a Take Down fix.

Database integration uses only a validated dedicated disposable `_test` database under [the existing test-database rules](../qa/backend-test-database.md). Native/release fault tests use isolated representative services and targets. Test reset/restore tools must not point to shared or production data. The previously inherited historical low-resource smoke exception does not replace this user's requested multi-loop verification.

Capacity has separate tiers: 1/8/9/10/12/20 composed players for the symptom; 100/101 and 4,682/5,000 targets for SQL/materialization; the approved site profile and any broader master-QA capacity profile for performance acceptance. A synthetic server target count is not evidence for thousands of native Windows machines. Resolve the bundle's waived small-site profile versus broader historical capacity requirements before release claims.

## 7. Documentation and QA updates during implementation

Update the changed contract and focused tests in each loop, then reconcile the full packet in loop 9. Do not rewrite historical developer evidence as current verification.

- Add durable operation/repair, phase/receipt, audience, retry, boundary and mixed-version semantics to `docs/contracts/realtime-command-contracts.md`, `screens-realtime-playback-guide.md`, `scheduling-and-emergency-spec.md`, `player-flow.md`, `player-runtime-contracts.md`, and affected CMS contracts.
- Add migration/legacy-inventory/reconcile/restore/canary/rollback runbooks. Diagnostics include exact operation, publication, command, epoch/revision and release identity without secrets.
- Update **all three existing component guides**: `darshan-server/AGENTS.md` for transaction/lock/outbox/repair tests, `darshan-player/AGENTS.md` for authority/ETag/renderer/replay/Windows gates, and `darshan-cms/AGENTS.md` for mutation dependency and single-SPA freshness tests. Preserve unrelated guidance.
- Update `docs/qa/cms-scheduling-qa-checklist.md`, scheduling/emergency and player/screen matrices, `FULL_PRODUCT_QA_MATRIX.md`, `QA_TRACEABILITY.md`, `QA_REGRESSION_TRACKER.md`, runtime evidence and Windows validation checklists.
- Append stable new cases to `qa-artifacts/05_TEST_CASES.csv`, map them in `06_TRACEABILITY_MATRIX.csv`, update relevant risks in `03_RISK_REGISTER.csv`, and reconcile `04_MASTER_TEST_CHECKLIST.md`, `08_PERFORMANCE_RELIABILITY_CHECKLIST.md`, `10_SMOKE_REGRESSION_UAT.md`, `11_RELEASE_READINESS_CHECKLIST.md`, `12_CODE_BASELINE_EXPECTATIONS.md` and README counts.
- Preserve existing CSV schema, original case/rule IDs and human execution/actual-result/defect/sign-off cells. Add planned rows as Not Tested. Developer runs belong in separate dated evidence with exact commands, commit/config/lock/build hashes, environment, pass/fail/skip and native-runtime limits.
- The existing historical fixture `.xlsx` files are evidence, not the master QA workbook. Do not overwrite them. Update any current derived sheet only from the amended master catalog, without inventing human results.

## 8. Rollout and completion

1. Rehearse expand-only migration and read-only inconsistency inventory on a disposable copy. Ambiguous historical links need reviewed mappings; never infer ownership from `schedule_id` alone.
2. Drain/upgrade all API and worker writers before claiming the new atomic guarantee. Mixed old writers can recreate the old gap even with additive schema.
3. Activate the new server path with old endpoint compatibility; verify old queued jobs are fenced. Apply bounded, auditable repair only after the inventory is reviewed.
4. Deploy the compatible CMS and native Windows canary, then expand the player cohort. Report legacy clients and unconfirmed targets explicitly.
5. Regenerate signed release artifacts from the frozen implementation commit/lockfiles; verify executable provenance rather than trusting config labels alone. Leave old `2026-11-07-r1` artifacts intact.
6. Run the native/fleet acceptance matrix, including Valkey/API/Data/media/OBS fault boundaries, and measure stop/convergence/recovery separately.
7. Roll back only to a reviewed schema/contract-compatible build. If an older writer recreates known defects, use maintenance/roll-forward repair rather than unsafe downgrade or deleting the new ledger.

Completion requires every finding to have either a passing corresponding regression and reviewed implementation or an explicit scoped disposition. All target screens must have a correlated outcome. Builds, source inspection and command ACKs alone cannot close Windows or physical-display acceptance. No production deployment or merge into `release-01` is performed by this planning change.

## Working plan update —2026-11-29 added Live scope

The [additional user scope](live-added-scope-2026-11-29.md) is part of this SAME goal, isolated worktree and branch. Original acceptance criteria, baseline and human-QA history remain intact. Added findings use release-01 a706834 only as a read-only audit reference; verify current code before changing it. Existing checkpoint cdf9ced startup/default correction and its running WindowsGate7 remain a frozen separate candidate. Do not recreate goal or discard valid evidence.

| Workstream / explicit ownership | Added requirements | Current next action |
| --- | --- | --- |
| Backend/media specialist: darshan-server source/tests/AGENTS; live-added-backend-progress.md |1 expired receiver admissions/fresh identity/exact teardown;7 stale authorization revision isolation;8 authenticated exact historical death proof; backend9 signed production capabilities;11 preflight/compatible disable; related10 | Audit current code, permanent meaningful regressions, smallest independent fixes and actual PG/API validation under resource caps |
| Player specialist: darshan-player source/tests/AGENTS; take-down-player-progress.md | player1 receiver recovery;3 heartbeat/frame/media-health separation;4 purge fallback invalidation;5 current/next cache protection;9 production capability;10 bounded idle polling;11 ordinary/default recovery | Verify existing fixes first, add focused regressions/fixes locally; do not modify frozen remote Gate7 candidate |
| CMS specialist: darshan-cms source/tests/AGENTS; live-added-cms-progress.md |2 presenter renewal/reconnect contention;6 pagination.total101/201+failures;12 source/fallback/status freshness; CMS9/10 coordination | Audit then implement independent test/fix packets, preserving drafts, frozen approvals and cancellation/deadline fences |
| Lead: root plans/issue ledger/contracts/runbooks/QA/integration/Windows/cleanup | Integration, deployment/rollback preparation, all original+added gates | Finish Gate7→owned upgrade→actual startup/default/Take Down recheck; gather evidence. Integrate specialist packets without claiming frozen results qualify later code. |

Execution checklist (not passed by planning):

- [x] Loop1: specialist code-truth findings map, permanent failing regressions, minimal independent fixes, focused checks and cross-review.
- [ ] Loop2: integrate PostgreSQL/API/controller/media/player/CMS behavior; challenge revision races, response loss/duplicates/restarts and healthy-receiver isolation; prepare native/SFU fixtures within existing authority.
- [ ] Loop3: integrated candidate required builds, canonical player unit/integration/fault, actual backend DB/routes, CMS browser and real SFU/media tests. Production-mode packaged Windows against actual CMS/server/data/media/OBS/Valkey; receiver1/9/10/25 and reject above25; requested network, renewal, takeover, cache, successive schedule, lifecycle/display/audio/ordinary/offline/pairing/screenshot/reporting matrix. No mock or skip promoted to physical verification.
- [ ] Loop4: artifacts, config preflight before restart, security-preserving rollback, Take Down→confirmed ordinary/default→disableLive with retained compatible schema/protocol. Pilot expansion/soak only where separately authorized; no new production authority inferred.
- [ ] Final: every original+added acceptance gate supported; exact owned cleanup on both hosts; unavailable Windows10/six-role/SFU/fleet/approved profiles/monitoring/site identity recovery remains explicit, never waived.

Concurrency: exclusive component owners above; shared contracts/root evidence edited by lead after interface messages. Current constrained Linux host cannot host heavy six-role/fleet runs; use existing bounded disposable validation or identified remote hardware. Every issue ledger entry records trigger, expected result, cause, fix, evidence and remaining risk; evidence reuse requires source/scope match.

## Whole-goal counter —2026-11-29

Count unit: planned work packages, not individual tests or feature percentage. The original ten loops, added four Live loops and final acceptance/cleanup checkpoint total15. Original implementation loops0–6 and added Live Loop1 have completed their scoped implementation/regression/review exits:8 complete,7 remaining. Original loops7–9, added Live loops2–4 and final checkpoint remain partial/open. Passing an implementation loop does not qualify later changed source or close representative release acceptance. All12 added Live defects have implemented corrections and focused regressions; combined/native qualification remains open. Refresh this same counter after completed laps.

### Final targeted lap checkpoint —2026-11-29

Runtimecandidate19b52ac is frozen; all mandatory player gates and targeted installed Windows11 startup/default, close/reopen, Take Down, emergency/clear, strictsignedcapabilityenable/withdrawal and user-confirmed reboot/autostart passed. Confirmed owned cleanup completed on both hosts; installer/evidence/private identity/configuration/certificates/diagnostics retained. QA256cases/254mappings/58risks, originalhumanfields/bytespreserved. Whole-goal work-package counter stays8/15complete,7partial/open: original7–9, added2–4 andfinalacceptance. Externalfullqualification and originalLinuxpublicidentityrecoveryauthority remain unavailable; no criterion waived, no percentage claimed. See currentcheckpoint and completionaudit for exactscopes, historicalfailures and cleanupobservation.


## Offline site time scope expansion —2026-11-29

User explicitly resumed and added four implementation loops. Existing8/15 becomes **8/19 complete,11 open** (seven preservedqualificationpackages plus four time loops). No previous evidence discarded or release criterion waived. See [expanded plan](offline-site-time-plan-2026-11-29.md). Goal control confirms ACTIVE; originalbranch/goal unchanged.


ExpandedtimeLoop1scopedexitcomplete2026-11-29: **9/19complete10open** (original8+timeLoop1; originalsevenretained+timeLoops2–4open). Implementationongoing, releaseNO-GOuntilrequirednewcode/gatesresolved. No hostclockchanges/publicNTP/downloads/VMcreation. Coreproof/rootNTPfixtureandrealPG/API/CMS/nativeWindowsACL+patch-filefixtures recordedunder /tmp/darshan-site-time-qa-20261129; exactdeployedclock/nativeclockqualificationNOTRUN. Seeexpandedplan andsite-time-contract-v1.

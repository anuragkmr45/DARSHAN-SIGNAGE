# Transport implementation evidence — 2026-11-28

Branch `codex/take-down-reliability`, planning baseline `a7ad077`. Developer evidence only; native Windows, two full API processes and six-VM release acceptance remain unverified.

## Reproduced failures

Node 20.20.2, locked `npm ci --no-audit --no-fund` installed 634 server packages (npm warned that the inherited lockfile is invalid/damaged; lockfile was not changed).

`DATABASE_URL=postgresql://transport:fixture@127.0.0.1:1/darshan_transport_test npx vitest run src/realtime/valkey-resp-client.test.ts` on the unchanged transport implementation with new tests: **2 failed, 1 passed**.

- TD-50: after A timed out, its delayed RESP bulk reply `a` resolved B. Expected rejection; actual result `a`.
- Additional handshake race: concurrent callers emitted `AUTH,PING,SELECT,PING`, proving a caller could run before authentication/database selection completed.

## Corrections

- Command timeout/write failure retires the socket and rejects all pending FIFO callers. A later request reconnects; old socket callbacks cannot affect the new stream.
- Connecting/handshake promise takes precedence over socket presence, so concurrent callers wait for AUTH/SELECT.
- TCP/TLS connection establishment and subscriber establishment have deadlines using the configured timeout. Pending connection sockets are tracked for close cleanup. Reconnect promise rejection is consumed and reported.
- Valkey bus keeps independent node and broadcast subscriber connections, each with its own reconnect generation. Registering one channel no longer replaces the other. Async handler rejection is reported rather than becoming unhandled.

## Passing checks

Prefix all commands with `PATH=/home/hexmon/.nvm/versions/node/v20.20.2/bin:$PATH`.

Disposable test service created with:

```
docker run --detach --rm --name darshan-takedown-transport-test-20261128 --publish 127.0.0.1::6379 valkey/valkey:8.1-alpine valkey-server --save '' --appendonly no
```

Container ID `2fa456a8ac037dfe7b313ab4d0613394019a97ef7dc21c0cc18f695aa4c4bd9e`; mapped endpoint `redis://127.0.0.1:32768`. This is isolated disposable infrastructure, not an existing application service. It remains running for cumulative checks; remove only this exact container when no longer needed. The new integration suite requires the explicit `TAKE_DOWN_TEST_VALKEY_URL` opt-in because it kills Pub/Sub connections during reconnect testing; it does not inherit ordinary VALKEY_URL.

```
DATABASE_URL=postgresql://transport:fixture@127.0.0.1:1/darshan_transport_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_TEST_VALKEY_URL=redis://127.0.0.1:32768 npx vitest run src/realtime/valkey-resp-client.test.ts src/realtime/realtime-bus.test.ts src/realtime/realtime-bus.integration.test.ts
```

Result on final rerun: **3 files, 16 tests passed**. Actual Valkey exercised both node-first and broadcast-first registration, both deliveries, forced Pub/Sub disconnect and both reconnects. TCP fault tests exercised late FIFO reply, concurrent AUTH/SELECT, a black-holed TLS server, and remote socket closure followed by a fresh successful connection. No database connection is used by these transport tests; the fixture `_test` URL satisfies the existing global safety guard.

`npm run build`: passed (TypeScript and tsc-alias).

## Remaining scope

- TD-49 outbox concurrency was implemented in the follow-up slice below; representative fleet timing remains open.
- Full two-API process topology, socket receipt evidence, representative multi-VM faults, native Windows and long soak remain open.
- Tests do not establish player renderer observation or withdrawal convergence by themselves.
- Protocol and renderer independent review findings were sent to the lead: subtract clock skew from authority lease, freeze exact envelope shapes/paths, verify witness integrity, PDF duplicate-size rendering generation race, and final caller fallback fencing.

## Follow-up: bounded outbox delivery (TD-49)

Regression on the original dispatcher: `npx vitest run src/services/outbox-dispatcher.test.ts` with the dedicated fixture DATABASE_URL produced **1 failed, 2 passed**. A controlled first recipient never completed; the healthy second recipient had not been attempted within the test barrier. Cleanup released the first send and drained the batch.

The first correction used waves of at most eight rows. Review then exposed the cross-wave blocking problem documented below, and the final implementation uses sliding workers. It attempts up to the requested batch budget, capped at 1,000, excluding already-attempted IDs. Each send has a deadline capped at 10 seconds or half the configured lease, whichever is smaller. Late send completion cannot change persisted results. Outcome writes compare the claimed timestamp as well as ID/status; a reclaimed row cannot be completed by an old dispatcher. Retry outcomes distinguish PENDING/deferred from exhausted/FAILED. All worker promises drain before the next tick, including outcome-persistence errors.

Independent disposable PostgreSQL was created:

```
docker run --detach --rm --name darshan-takedown-outbox-test-20261128 --publish 127.0.0.1::5432 --env POSTGRES_USER=fixture --env POSTGRES_PASSWORD=fixture --env POSTGRES_DB=darshan_outbox_test postgres:16-alpine
```

Container `ed7678f340379f33cf5e974a45f202eec7c3084ea71390b9db4f9d99bba9cb89`, endpoint `postgresql://fixture:fixture@127.0.0.1:32769/darshan_outbox_test`. It remains running for cumulative checks. `TEST_DATABASE_URL=<that endpoint> npm run test:db:reset` applied **68 migrations**, status ready. This did not reset the lead's separate database.

The first SQL test caught an array-parameter interpolation syntax defect in the new wave exclusion query; corrected with an explicit bound SQL parameter, then reran actual PostgreSQL tests. A test mock call-history leak was also corrected. No failed run was counted as passing.

Final combined command (Node 20 PATH above):

```
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_outbox_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_OUTBOX_SQL_TEST=1 TAKE_DOWN_TEST_VALKEY_URL=redis://127.0.0.1:32768 npx vitest run src/services/outbox-dispatcher.test.ts src/services/outbox-dispatcher.integration.test.ts src/realtime/valkey-resp-client.test.ts src/realtime/realtime-bus.test.ts src/realtime/realtime-bus.integration.test.ts
```

**5 files, 23 tests passed.** PostgreSQL tests proved bounded eight-send concurrency over 19 recipients, single attempts, deferred/exhausted outcomes, actual claim SQL, timestamp fencing and no stale success. Controlled dispatcher tests proved healthy delivery proceeds before release of a blocked recipient, a stuck send times out and its late success does not rewrite state. `npm run build` passed after the production changes.

The send deadline is a wake-delivery budget, not a player application guarantee. Existing transport work has its own socket deadlines; PostgreSQL outage/statement-deadline behavior, full API topology and native fleet acceptance are still separate requirements.

### Adversarial refinement: recipients beyond the first eight

A new actual-PostgreSQL test seeded 12 recipients with descending priorities, held the first send open and required the twelfth healthy recipient to be delivered before releasing the first. The wave implementation failed (**1 failed, 3 passed**); its seven idle slots could not advance beyond the first wave. The final dispatcher uses eight independent sliding workers. Each claims exactly one row only when ready to send, then claims another after its own outcome settles. Claim budget reservation is synchronous, and the batch-start eligibility cutoff plus attempted-ID exclusion prevents a retry from being reattempted within the same batch when concurrent claim snapshots overlap.

Final combined check above: **5 files, 24 tests passed**; backend build passed. The 19-recipient concurrency test now holds a barrier until all eight workers are active, then verifies every recipient and exactly one attempt. This removes a timing-sensitive assertion that previously observed only five simultaneous sends under load, without weakening the eight-worker bound. The 12-recipient regression proves no head-of-line blocking across the old wave boundary. A lifecycle test expectation was updated from one claim to eight parallel claims; an earlier failed expectation hung its unresolved barrier, so only that owned Vitest process was terminated before rerun. Test cleanup releases and drains the SQL barriers.

After the last test-cleanup adjustment, focused dispatcher rerun passed **2 files, 8 tests**. Independent review of the updated withdrawal path sent two further counterexamples to the lead: conflicting retained-operation request owner after legacy linkage changes, and unindexed retained publish-array containment/overlap lookup. The updated two-phase command insertion design was reviewed and closes the same-screen cross-chunk key/desired-state cycle while preserving original per-screen semantic order.

## Required screens and schedule dry runs

Created a separate database `darshan_dryrun_test` on the owned PostgreSQL port 32769; did not reset outbox or lead databases. Command `TEST_DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_dryrun_test npm run test:db:reset` applied **68 migrations**, ready.

Created ephemeral storage, with no mounted host volume:

```
docker run --detach --rm --name darshan-takedown-minio-test-20261128 --publish 127.0.0.1::9000 --env MINIO_ROOT_USER=fixtureminio --env MINIO_ROOT_PASSWORD=fixture-minio-password --tmpfs /data minio/minio:darshan-14cea493d9a34af32f524e53 server /data
```

Container `decd3cefdea744a86354f80d00a7959ad05e929ed7c0ce354ef5de987ce49d07`, MinIO endpoint `127.0.0.1:32770`. Kept available for cumulative checks.

Inspected both scripts before execution. They create ephemeral localhost APIs and own fixtures; schedule script deactivates active emergencies, so runs were sequential in the dedicated dryrun database. Scripts do not initialize job workers. LIVE remained disabled. Both used this prefix (Node 20 PATH above):

```
NODE_ENV=test DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_dryrun_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ENDPOINT=127.0.0.1 MINIO_PORT=32770 MINIO_ACCESS_KEY=fixtureminio MINIO_SECRET_KEY=fixture-minio-password DEVICE_AUTH_MODE=legacy LOG_LEVEL=warn
```

- `npm run screens:dry-run`: **12/12 passed**, exit 0. Exercised dashboard/detail HTTP, socket subscribe, heartbeat state event, emergency refresh hint, deletion guard and deletion refresh event against actual PostgreSQL/MinIO. Expected queue-not-initialized warnings confirm inline telemetry fallback; durable emergency worker convergence is not established by this script. Ephemeral API port 33211.
- Initial `npm run schedule:dry-run`: **4/5 passed**, exit 1, item creation returned400 because script's SQL-created presentation/media defaulted RESTRICTED while its ADMIN-created API schedule is ORGANIZATION. Corrected only fixture `owner_scope: 'ORGANIZATION'` for media and presentation. This keeps the production ownership check intact.
- Corrected `npm run schedule:dry-run`: **8/8 passed**, exit 0. Schedule created/published, authenticated device snapshot and paired ETag304 verified. Ephemeral API port39487. This script alone does not prove withdrawal or native player application.

The AWS SDK emitted its future Node22 support notice during screens execution; the prescribed current Node20 toolchain was retained.

## Monitoring slice (TD-52/53 and inventory portion of TD-54)

Added actual scrape-label and low-volume regression fixtures to Prometheus rule tests. Baseline promtool reported five failures: each of HTTP5xx, player REST fallback and command ACK failure ratios was **0.01667 instead of1** for one failed event/minute; two APIs exposing the same five-player database counted10 instead of5; fleet-heartbeat alert did not fire because its full scrape labels could not join the site-only recording rule.

Corrections:

- Ratios divide by actual positive traffic rates, with no denominator floor; zero-traffic is separate from100% low-volume failure.
- Replicated database gauges use max by site/state before population aggregation, while per-process event counters remain summed.
- Heartbeat stall alert aggregates to site before matching; persistent FAILED outbox rows alert independently of short-lived error rates.
- SQL collection failure emits unavailable health plus NaN evidence, rather than healthy zero, for command/outbox/fleet/media collectors. Registered-but-never-seen screens are counted distinctly. Asynchronous collector runs are coalesced; related scalar/health/error samples await the same collection so availability and heartbeat counts are not one scrape behind.
- Added current-generation transition target phase/command-state and oldest-unobserved age metrics without operation/screen IDs in labels. Pending renderer observation alerts separately from dispatch.
- Added collector-unavailable, never-observed-player and empty-player-inventory alerts. A notification receiver actually reaching an operator still requires the chosen release environment and is not claimed passed.

`bash scripts/verify/validate-observability-assets.sh` first failed before validation because the image's unprivileged user cannot traverse its mktemp700 mount. The verifier was not altered outside ownership. Used an explicitly owned readable temporary asset copy `/tmp/darshan-promtool-8zCUJZ`, mechanically substituted signed disk-threshold placeholders with test constants, and ran the same promtool image:

```
docker run --rm --entrypoint promtool --mount type=bind,src=/tmp/darshan-promtool-8zCUJZ,dst=/workspace,readonly -w /workspace/tests prom/prometheus:v3.3.1 test rules rules.test.yml
```

Final result **SUCCESS**, including pre-existing rules and new actual-label/ratio/deduplication/persistent-failure/collection-unavailable/never-seen/inventory/renderer-pending assertions. This validates rules, not production receiver routing or a full deployed OBS VM.

With the same Node20 PATH, actual isolated PostgreSQL/MinIO prefix used above:

```
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_outbox_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ENDPOINT=127.0.0.1 MINIO_PORT=32770 MINIO_ACCESS_KEY=fixtureminio MINIO_SECRET_KEY=fixture-minio-password LOG_LEVEL=error npx vitest run src/observability/metrics-collection.test.ts src/observability/metrics.test.ts
```

Final result **2 files, 9 tests passed**, including actual SQL collector-health assertions and controlled SQL-failure/NaN semantics. Initial new collector tests exposed same-scrape asynchronous ordering and prom-client's `Nan` spelling; both were corrected without hiding unavailable evidence. `npm run build` passed. No lead database fixtures were modified; no production service was accessed.

## Ordinary witness, revision triggers and boundary/retained-target reconciliation

Added the production protected-file reader/epoch guard, migration0068, explicit maintenance CLI, runbook and API-owned reconciliation worker. The guard preserves decimal bigint generation, requires exact database deployment/generation/epoch under a shared transaction lock, pins file identity, and becomes sticky unavailable after replacement. Production reads require an absolute no-follow regular root-owned file, no group/world write, bounded4KiB read and unchanged identity/metadata around reading. Absence of configuration is explicit legacy compatibility; configured invalidity is503. LIVE is not consulted.

Migration0068 adds selection/checkpoint/deadline/lease fields and a provisioned-only epoch singleton. Statement transition-table triggers union and sort affected screen IDs before revision UPSERT. Publish-target delivery ACK-only and screen telemetry-only updates are filtered. Publications, frozen snapshots/media references, reservations, memberships, default settings, emergencies and selection-bearing screen metadata invalidate authority independently of command insertion. A target-row mutation targets its own screen/group audience rather than repeating the whole publication fleet. Verified raw-array default-target shape against the actual extractor. Frozen media status mutation regression affects only its actual publication audience. No drizzle historical journal modification was needed; managed loader enumerates SQL/checksums.

Only the owned Postgres container on `127.0.0.1:32769` was used. Created independent `darshan_authority_test` and `darshan_witness_cli_test` databases. Reset command `TEST_DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_authority_test npm run test:db:reset` applied **70 migrations**, including frozen0068. Lead databases were not reset. Later lead0069 is a separate historical-emergency guard and is not claimed covered by this70-migration reset.

With Node20 PATH and fixture secrets used above:

```
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_authority_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_AUTHORITY_SQL_TEST=1 LOG_LEVEL=error npx vitest run src/services/playback-authority-reconciliation.test.ts src/services/ordinary-authority-epoch.test.ts
```

Focused verification passed **9 tests**. Witness tests cover missing/mismatched DB generation, unsafe file rejection, sticky replacement and exact bigint precision; real SQL tests prove rollback and audience targeting. Worker tests use actual PostgreSQL/production command/outbox/control code with only witness-reader readiness substituted and injected durable-write failure. They prove a prior HTTP capture cannot consume the legacy wake checkpoint; command failure rolls back the new fingerprint/checkpoint; real wall-clock emergency expiry with no intervening UPDATE/trigger or emergency command history wakes current empty state and clears desired emergency; retained missing/terminal work is replaced with current authority, preserves original actor/publication/generation audit, respects fresh-active-command grace and stops command growth at five attempts. Failure counters are counted only after commit, and target writes recheck latest generation/status under the same authority-before-target lock order as receipts.

The worker runs four sliding slots with one-at-a-time claims, recoverable30-second leases, <=32 default authority rows and <=32 retained targets per sweep. Boundary capture + REFRESH/outbox + notification checkpoint share one transaction. A separate retained-target pass ignores authority checkpoint equality, uses30-to300-second bounded exponential backoff, and leaves full control/receipt convergence available after the command cap. It never increments a user repair generation or replays a withdrawn snapshot. System-generated intent uses dedicated system actor UUID with explicit actor_kind, after verifying actual device_commands.created_by has no FK. API start/stop wiring is additive; shared createTestServer explicitly disables this background worker.

The CLI is included in production-CLI/scripts tsconfigs and package scripts. Actual protected-file provisioning used an owned root-only Docker fixture directory `/tmp/darshan-witness-cli-RHsWnY`, root-owned readable `ordinary.json`, Node20 container, repository bind mount `/work`, fixture bind mount `/witness`, localhost network and `darshan_witness_cli_test` only. `--action write` generation1, `--action reconcile --maintenance-confirmed`, then non-root host `npm run authority:check -- --file /tmp/darshan-witness-cli-RHsWnY/ordinary.json` succeeded. Rotated explicitly to generation2/epoch22222222-2222-4222-8222-222222222268: check correctly exited1 before DB reconciliation, reconcile succeeded, and non-root check then returned ready generation2. Exclusive maintenance locking, root-only mutation, fsync+rename+directory fsync and explicit retained identity protect retry semantics. No production/LIVE enablement occurred.

`npm run build` and `npm run typecheck:scripts` passed with the new worker/CLI. Native Windows, genuine external-witness restore/distribution, fleet measurements and deployed operator notification delivery remain untested acceptance gates; these local SQL/CLI checks do not establish them.

### Legacy repair and two real API-process composition

Closed the witness-disabled compatibility gap: periodic retained-target repair runs in legacy mode too, while only epoch/boundary capture remains witness-gated. It reads current active frozen publication items/default/emergency under the global target-reference and authority locks, issues existing REFRESH intent, and does not manufacture a control envelope. Exported `requestRetainedPlaybackRepair(screenId)` for the authenticated rejected applied-publication report hook; it preserves due timestamps, active-command grace, five-attempt cap and backoff even under repeated stale reports. The lead owns that route integration. New actual PostgreSQL regression retains withdrawn A, selects current B, asserts B's desired snapshot, no witness readiness reads, original operation actor/generation unchanged, and repeated report requests cannot bypass backoff/cap. Added witness replacement-during-DB-read regression.

Reset only owned `darshan_authority_test` to the full current **72 migrations** (includes lead0069/0070); final same focused command now passed **11 tests: witness6 + worker5**. This supersedes the earlier70-migration/9-test count above.

Created independent owned `darshan_topology_test` on PostgreSQL32769 and applied **72 migrations**. New `src/realtime/two-api-process.integration.test.ts` forks two actual `createServer` API processes with distinct node IDs, actual PostgreSQL and isolated Valkey32768, unique namespace, explicitly enabled realtime/outbox only inside child fixture environment, and background workers disabled for deterministic driving. It authenticates an RSA-signed device socket on nodeB, completes HELLO registration, consumes broadcast, performs actual withdrawal and outbox dispatch on nodeA, and observes the device COMMAND_AVAILABLE on nodeB. It then kills only disposable Valkey Pub/Sub clients, proves both broadcast and per-node resubscription, disconnects the socket and proves an intentionally undispatched new command can be claimed from nodeB's actual durable command service. Historical publication remains TAKEN_DOWN. Both API children shut down; no leftover child processes were observed.

```
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_topology_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_TEST_VALKEY_URL=redis://127.0.0.1:32768 TAKE_DOWN_TWO_API_TEST=1 LOG_LEVEL=error npx vitest run src/realtime/two-api-process.integration.test.ts
```

Result **1 test passed, 9.4s**, exit0. Initial test-fixture failures exposed missing device_id on directed broadcast, omitted HELLO registration and omitted explicit OUTBOX_DISPATCH_ENABLED=true; those fixture prerequisites were corrected, with no production bypass or forced dispatch. The test exercises real API processes, socket auth, bus/fanout, SQL withdrawal/outbox and durable claim services. Withdrawal/claim are invoked through fixture IPC to isolate topology; this is not a new claim of end-to-end admin HTTP authorization or native renderer disposal. The explicit Valkey URL/test flag and dedicated-test-DB check prevent inheriting an ordinary service endpoint for destructive Pub/Sub disconnection.

After new worker wiring, reset only owned `darshan_dryrun_test` to72 migrations and reran `npm run screens:dry-run`: **12/12 passed**, ephemeral API41559, then `npm run schedule:dry-run`: **8/8 passed**, ephemeral API36839. Expected telemetry inline fallback/job-not-initialized warnings and409 deletion guard remain visible; they do not prove job worker delivery. Final `npm run build`, `npm run typecheck:scripts` and `git diff --check` passed. No production endpoint, deployment, commit or push was used.

## Independent control/receipt/repair review

Created only owned `darshan_review_test` on PostgreSQL32769, fresh72 migrations, for new `src/services/playback-control-review.test.ts`. Read actual control, signed receipt, explicit repair, queued refresh, emergency transition and0069/0070 code. The review confirmed authority-before-target serialization for receipt phase updates and retained-repair rechecks; phase evidence is separate from generic ACK. Scoped parent membership and current role grants are rechecked transactionally.

Found and reproduced optional-media coupling with an actual HTTP request: a READY default plus injected media-access/signing failure returned500 for `snapshot?include_urls=false`, losing otherwise valid complete control. Baseline **1 failed/3 passed**. With lead-approved ownership only of the default serializer helper, skipped optional media access entirely when URLs were not requested. That focused suite then passed4/4. Added `include_urls=true` failure regression: again500 (**1 failed/4 passed**). The helper now catches only optional access failure, retains the captured default media identity/version and control revision, returns null media/playback URLs with `default_media_resolution.availability: UNAVAILABLE`, and does not serialize storage exception secrets. It does not reselect authority or old content.

```
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_review_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_CONTROL_REVIEW_TEST=1 LOG_LEVEL=fatal npx vitest run src/services/playback-control-review.test.ts src/routes/playback-control.test.ts
```

Final review5 + existing control6: **11 tests passed**. Negative tests prove a guessed foreign operation returns404 and rolls back any attempted parent withdrawal; a read-only parent role sees no ungranted screen UUID or repair action and cannot reconcile; role revocation takes effect on the next request; and a browser with a genuine server-signed control token still cannot post renderer evidence through heartbeat. Existing actual routes retain complete/304/epoch failure and phase separation checks.

Reported two remaining review boundaries to the lead without editing outside assignment: scheduled snapshot optional-media hydration can still fail independently (heartbeat/desired-state control paths are separate), and ordinary media hash/size descriptors appeared dropped by serializeMediaRecord/buildResolvedMediaRepresentation despite resolver arguments containing hashes. Those findings must not be represented as closed by the default-only serializer regression. Arbitrary SQL multi-statement authority writer lock order, deployed restore, native renderer and fleet latency gates remain outside this local review evidence.

### Immutable ordinary delivered-media descriptors

Lead subsequently assigned the dropped-descriptor finding. Added unit and actual HTTP regressions first: **3 failed/7 passed**, proving serializer dropped ready checksum/timestamp, media_assets dropped hash/size/object identity, and invalid byte sizes were exposed as trusted values. Fixed only `utils/media.ts` and `utils/resolved-media.ts` plus owned tests. Canonical `sha256` is a validated lowercase64hex string from the resolved READY object; `size` is a positive safe integer for delivered bytes. `ready_object_id`, `ready_object_sha256` and `ready_object_created_at` accompany it in ordinary serialized media and media_assets. Hydrated presentation items/slots, snapshot default and the separate device default-media endpoint preserve the same representation. A converted document regression uses stored PDF size314/checksumab…ab despite DOCX source_size9999/content type, so source descriptors cannot be mislabeled as ready-file integrity. Unknown/malformed checksum or invalid byte size stays absent/null; no source hash is invented for legacy source-only objects.

Player owner received exact wire fields and the distinction that `default_media_version` remains a configuration/selection hash, not content checksum. Separate parser/evaluator/default-cache adoption belongs to that agent. Ordinary legacy records without a stored READY checksum remain explicitly unknown; this propagation does not backfill historical storage checksums.

Combined command (same review fixture environment above) `npx vitest run src/utils/resolved-media.test.ts src/services/playback-control-review.test.ts src/routes/playback-control.test.ts src/utils/media-access.test.ts`: **4 files,18 tests passed**. Actual HTTP test exercises production database lookup/serializer/hydration, with only S3 HEAD/signing substituted to isolate immutable metadata from storage availability. Optional default access-failure regression remains green. Final additional separate-default-endpoint assertion/build verification follows the same scoped gate.

Final descriptor check added the independent `/device/:id/default-media` route: review6 + resolved4 rerun **10/10 passed**, exact delivered checksum/byte/object descriptors and selection-version distinction preserved. Backend build passed; source frozen for lead checkpoint.

## Loop2 historical owner and review-state guards

On the independently owned72-migration review database, the new root TD08 test reproduced23503 `Reservation screen no longer exists` when Take Down changed a historical missing-screen reservation toRELEASED. Added additive migration0071: the existing0069 function is replaced with only the reservation branch changed to require a live Screen for HELD/RESERVED/PUBLISHED states. Inactive historical owners can be released without recreating their identity; all other target guards remain identical. No existing migration checksum was edited. Fresh reset of only `darshan_review_test` applied **73 migrations**. An independent negative SQL test verifies missing-screen reactivation to each active state and new HELD admission all remain23503, while the RELEASED row retains its screen/publication/release audit and the screen stays absent.

Reviewed root lifecycle code against actual global target-reference and live capacity locks. Three further actual SQL counterexamples failed before the shared guard: regressed APPROVED status permitted stale approve despite PUBLISHED screen ownership, allowed reject despite a proven ACTIVE publication, and released retained PUBLISHED LIVE history during rejection. Added a shared promote/reject/cancel guard which holds target-reference then live-capacity lock until commit and checks concrete PUBLISHED screen/LIVE ownership or ACTIVE publications linked explicitly or through retained reservation/occurrence IDs. It never infers ownership from schedule UUID alone. Normal HELD/RESERVED rejection with an unrelated same-schedule publication is explicitly tested and remains allowed. Published request/owner audits are preserved on rejected review.

The valid-constraint LIVE fixture exposed one additional red: the guard correctly required Take Down, but Take Down returned400 when the request status had regressed and its publication was alreadyTAKEN_DOWN while its LIVE owner remainedPUBLISHED. With lead authorization, adjusted only the withdrawal eligibility predicate to accept those retained proven PUBLISHED screen/LIVE owners, after existing exact publication linkage validation. Original operation identity/audit logic remains untouched. Test now proves Take Down releases LIVE bookkeeping while preserving frozen policy and original published_at. Failed-test cleanup releases only its own occurrence; an initial rerun encountered an old red fixture occupying capacityslot1, so only the disposable review database was reset before the clean gate.

```
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_review_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_CONTROL_REVIEW_TEST=1 LOG_LEVEL=fatal npx vitest run src/services/playback-withdrawal.test.ts src/services/scheduling/ordinary-lifecycle.test.ts src/services/playback-control-review.test.ts
```

Fresh73-migration result: **37 tests passed** (withdrawal18, lifecycle12, review7); backend build and diffcheck passed. The relocated two-API harness (`test/fixtures/two-api-process.fixture.ts`, moved by lead to avoid production packaging) was actually rerun: **1 test passed,8.8s**, both children cleaned up. That path-only rerun used its existing independent topology database at72 migrations;0071 itself is exercised by the fresh73-migration SQL review gate above.

### Required emergency dry run

Inspected `scripts/emergency-dry-run.ts` before running against the wholly disposable `darshan_dryrun_test` on PostgreSQL32769 and owned MinIO32770, normal fixture environment above. Initial existing script failed400: it omitted the required Idempotency-Key. Fixture-only corrections added one key per trigger, explicit synthetic message capability for its created screen, and actual ADMIN manage-all grants (the old update-Screen-only fixture correctly failed403 under transactional global-emergency authorization). A residual unsupported screen from the first failed run correctly caused409 for target_all; reset only the disposable dryrun DB rather than changing old player capability claims. After passing admission, the old script's LOW-GLOBAL-over-CRITICAL-GROUP expectation failed against both actual severity-first code and the existing emergency route regression; corrected that expectation to exact CRITICAL group identity and added a stronger check that the remaining global emergency resumes after group clear.

Lead trimmed only trailing blank lines in prerelease0069/0071 before checkpoint, changing managed checksums without changing SQL semantics. Reset the owned dryrun database again after that change; current manifest applied **73 migrations**, no ledger checksum override. Other older owned test databases require a fresh managed reset before reuse with the final checksums; their earlier semantic test evidence above is retained, not relabeled as a post-trim managed-ledger check.

```
NODE_ENV=test DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_dryrun_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ENDPOINT=127.0.0.1 MINIO_PORT=32770 MINIO_ACCESS_KEY=fixtureminio MINIO_SECRET_KEY=fixture-minio-password DEVICE_AUTH_MODE=legacy LOG_LEVEL=fatal npm run emergency:dry-run
```

Final result **10/10 steps passed**, exit0, ephemeral API45149: global/group trigger, actual priority selection, group clear, remaining-global resume, global clear and inactive state. This exercises HTTP/API/database lifecycle, not initialized job delivery or a native physical display. All source changes in this loop are frozen for the lead's checkpoint. No commit/push/deploy or production service access was performed by this agent.

## Retained authenticated applied-report audience and read-only inventory

After backend checkpoint5123429, implemented0072 `playback_applied_reports`, logical retained report provenance, actual signature-authenticated heartbeat capture and withdrawal audience union. Baseline actual signedHTTP/pruned-target regression was **1 failed/2 passed** on fresh73 migrations: APPLIED target pruning lost the reported recipient. The74-migration implementation fixes that loss. Auth method is explicitly SIGNATURE_AUTHENTICATED_TRANSPORT, signature_version=v1 and body_signature_verified=false: existing v1 authenticates identity/method/path/time, not heartbeat body or renderer disposal. Certificate UUID comes from verified middleware identity; exact stored publication/snapshot match and current certificate/Screen are rechecked transactionally. First certificate/runtime/server receipt stay immutable; last provenance advances monotonically. Old genuinely signed runtime strings are retained as unknown/null UUID, not fabricated.

The hook captures before telemetry locks the Screen row, preserving target-reference-first lock order. A later report of a withdrawn exact pair may materialize missing generation0/current-generation targets only for one already committed canonical operation. It creates no operation, user repair generation, authority revision or business mutation. Existing phase/attempt/backoff/cap data is never reopened. The existing current-selection worker supplies the bounded REFRESH; it never replays the withdrawn snapshot. Transaction rollback and accidental autocommit executor rejection are tested. A real two-connection HTTP report blocked behind withdrawal proves postcommit materialization reaches that same canonical operation.

Independent lead review plus the new rotation test exposed rawDate timezone inflation of receipt timestamps; fixed explicit ISO::timestamptz AT TIME ZONE UTC. Known03:04:05.123Z storage/decoder assertions and out-of-order server timestamp provenance are exercised under TZ=Asia/Kolkata. A separate inventory timestamp regression fixed unqualified timestamp output to explicit ISOZ strings.

Added bounded read-only inventory service/CLI, package scripts and production CLI packaging. Actual PostgreSQL READ ONLY rejects an injected write25006, rolls back, and never reports a healthy-empty result on query failure. Candidate pages/limits/cursors are bounded, target current-generation filtering precedes LIMIT, and >100 proven links emit partial/incomplete evidence. Lead review found successful generic terminal commands omitted from pending-target findings: COMPLETED/ACKED_SUCCESS red cases now flag DELIVERY_TERMINAL with all canonical terminal states. Legacy ACKNOWLEDGED is neither canonical terminal nor currently claimable; it flags LEGACY_ACK_WITHOUT_RENDERER separately. No command ACK promotes renderer status. Cross-page writes are explicitly not a frozen snapshot; run complete reviews on a frozen disposable copy/drained maintenance or restart pagination when writers change. The runbook includes bounded READY-object checksum/size rollout preflight without inventing source hashes or automatic backfill.

Final dedicated `darshan_reports_test` reset applied **74 migrations** on owned PostgreSQL32769. With Node20 and fixture environment:

```
TZ=Asia/Kolkata DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_reports_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_APPLIED_REPORTS_TEST=1 LOG_LEVEL=fatal npx vitest run src/services/playback-applied-reports.test.ts src/services/playback-legacy-inventory.test.ts src/services/playback-withdrawal.test.ts src/services/scheduling/ordinary-lifecycle.test.ts src/routes/playback-control.test.ts
```

Result **5 files,61 tests passed**: reports9, inventory15, withdrawal18 (including4,682-target realSQL), lifecycle12 and control7. Initial combined inventory negatives assumed their random operation was within the first1000 rows; the large withdrawal fixture correctly disproved that test assumption. Corrected only test cursor scope to the owned operation, retained the1000-row cap, and cleaned only deterministic owned cursor fixtures for repeatability; no production inventory scope was broadened.

`npm run build`, `npm run build:production` and `npm run typecheck:scripts` passed. Both actual source `npm run playback:inventory -- --kind reports --limit 2` and source-free `node dist-cli/scripts/playback-legacy-inventory.js --kind targets --limit 2` returned bounded complete_page JSON/next_cursor, exit0, against only the disposable reports DB. This proves CLI packaging/read-only page behavior, not a fleet-wide clean inventory. Report/inventory sources frozen for the next lead checkpoint; new timezone deadline regressions are authored separately before changing worker/outbox source.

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

## UTC worker/outbox deadlines and claim identity

After report checkpointb5aba27, authored an actual PostgreSQL non-UTC baseline before source edits: **5 failed/1 passed**. A supposed30-second authority lease was19,829.966seconds; outbox claim timestamps drifted19,799.99seconds; future available_at/next_attempt_at work dispatched early and a fresh DISPATCHING lease was reclaimed prematurely. An independently set short authority lease still reclaimed after actual database wall-clock expiry, separating eligibility semantics from the wrong stored deadline.

Corrected only raw SQL Date boundaries in authority lease SET/CAS and outbox batch eligibility/stale-claim/claim timestamps. Explicit ISO::timestamptz AT TIME ZONE UTC is used for Date values; existing Drizzle column encoders remain unchanged. Claim RETURNING also emits a UTC microsecond text identity, and success/failure CAS uses that exact DB text token rather than a driver-decoded timestamp Date. An adversarial actual-PG test shifts the returned Date while retaining the DB token and still requires the correct outcome to commit; a stale owner remains fenced by existing tests.

The same Node process exercises native UTC and Asia/Kolkata offsets0/-330, exact default30-second lease bounds, actual300ms fixture lease expiry, actual2-second available/retry deadlines and1.5-second remaining stale-claim expiry. No fake clock or enlarged future timeout hides the defect. Vitest worker threads do not apply TZ environment changes to Date; the exact new file is assigned to a fork pool. Fork/thread pools can run concurrently even with fileParallelism=false, which first caused fixture collisions; the TZ suite now requires a separately named validated dedicated test DB via TAKE_DOWN_UTC_DATABASE_URL and refuses sharing DATABASE_URL. Other SQL suites use a different owned database. This corrects test isolation, not production behavior.

Both owned databases `darshan_transport_cumulative_test` and `darshan_tz_test` were reset to the74-migration manifest on PostgreSQL32769. Cumulative gate:

```
TZ=Asia/Kolkata DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_transport_cumulative_test TAKE_DOWN_UTC_DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_tz_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_UTC_SQL_TEST=1 TAKE_DOWN_OUTBOX_SQL_TEST=1 TAKE_DOWN_AUTHORITY_SQL_TEST=1 TAKE_DOWN_TEST_VALKEY_URL=redis://127.0.0.1:32768 LOG_LEVEL=fatal npx vitest run src/services/playback-utc-deadlines.test.ts src/services/outbox-dispatcher.test.ts src/services/outbox-dispatcher.integration.test.ts src/services/playback-authority-reconciliation.test.ts src/realtime/realtime-bus.integration.test.ts src/realtime/valkey-resp-client.test.ts
```

Result **6 files,34 tests passed**: dual-timezone14, worker5, outbox SQL4, outbox lifecycle4, real Valkey subscription/reconnect2 and transport5. Final build and diffcheck passed. Fresh74-migration owned dryrun DB + owned MinIO rerun `npm run screens:dry-run`: **12/12 passed**, API39767. Node20 retained; the existing AWS future-Node22 notice is not a gate failure. Source frozen for lead checkpoint; no production service access/commit/deploy was performed by this agent.

## Frozen ordinary READY descriptors and publication producer

An actual DEVICE snapshot regression initially failed **3/3**: changing current media READY pointer replaced the published object's URL/hash/size, removing the published object still substituted its successor, and conflicting frozen item/slot UUIDs were accepted. DEVICE hydration now extracts the selected ordinary snapshot's frozen references, rejects malformed/conflicting UUIDs or expected descriptors, resolves only the frozen object and preserves current media soft-deletion admission. CMS inspectors continue to resolve current catalog media. A converted PDF's missing old object never reintroduces DOCX source size9999. Explicit soft-deleted media is unavailable even when its retained old object exists.

Further code tracing found actual processing `upsertStorageObject` updates checksum/size for the same bucket/key and stable READY UUID. A same-ID metadata rewrite was reproduced red, so UUID-only freezing was insufficient. NEW publisher items and slots now freeze delivered READY `sha256` and positive safe-integer `size` from one PostgreSQL storage-object lookup; no MinIO HEAD/signing is needed. DEVICE hydration compares both expected checksum and bytes against the frozen object. Missing/mismatched storage metadata or missing MinIO bytes produce FROZEN_UNAVAILABLE with null playable URL/hash/size, never current/source substitution. Existing snapshots without expected immutable descriptors remain LEGACY_UNKNOWN; compatible URLs may remain but trusted checksum/size/identity are stripped. No control envelope fields or global producer object-key versioning changed. A storage service returning changed bytes despite unchanged DB metadata remains detectable by the player's verified checksum download, not by asserting that UUIDs are immutable.

Fresh owned `darshan_ready_test` and `darshan_dryrun_test` on PostgreSQL32769 applied the complete **75-migration** manifest. Focused gate:

```
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:32769/darshan_ready_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture LOG_LEVEL=fatal TAKE_DOWN_FROZEN_READY_TEST=1 TAKE_DOWN_CONTROL_REVIEW_TEST=1 TAKE_DOWN_CONTROL_SQL_TEST=1 npx vitest run src/routes/frozen-ready-media.test.ts src/utils/resolved-media.test.ts src/utils/video-loop.unit.test.ts src/services/playback-control-review.test.ts src/routes/playback-control.test.ts
```

Result **5 files,37 tests passed**: actual HTTP frozen READY12, helper7, video-loop4, independent control/default-media review7 and control7. HTTP coverage includes frozen old object despite current replacement, current CMS semantics, missing row, missing MinIO bytes, same-ID hash/size rewrite, converted-source size separation, soft deletion, conflicting references, unknown legacy descriptors and NEW publisher item/slot DB-only descriptors. Initial MinIO404 fixture attempt was invalid because its GET helper overwrote the injected failure; corrected the helper, then required exact unavailable/null byte fields. Actual HTTP route fixtures replace only S3 HEAD/signing; SQL/publication/hydration/control run real code against the disposable DB.

Fresh75 required `schedule:dry-run` initially failed403 at item creation (**4/5**) because its old ADMIN fixture omitted new source Presentation/Media/Layout read admission. Added only explicit fixture read grants plus response-body failure diagnostics. Corrected **8/8 passed**, API38919; `screens:dry-run` **12/12 passed**, API38981, using owned MinIO32770 and the fixture environment above. The AWS future Node22 notice remains informational. Parent review correctly identified ordinary_authority_delete's authority row lock serializes deletion classification with receipts; the initial speculative0073 target-lock-cycle concern was withdrawn after verifying actual trigger names/order on fresh75. No migration or receipt changes were made for that concern.

## Default selection version and capture/hydration binding

Actual default endpoint baseline failed1/1: changing only storage_objects checksum/size changed delivered default bytes while media.updated_at and default_media_version stayed identical. Default version now hashes the selected READY object ID/checksum/size, media type and delivered content type, using only PostgreSQL. Captured selection fingerprint therefore advances the authority revision even if catalog updated_at does not change. Snapshot, default endpoint, desired-state and an actual RSA-signature-authenticated heartbeat agree on the new version. Heartbeat may advance revision further through its existing Screen metadata trigger; the test requires monotonicity rather than incorrectly requiring identical revisions after a telemetry mutation.

A second controlled actual-HTTP baseline failed1/2 after the hash fix: a storage rewrite between capture and optional hydration paired the old version with new bytes. The internal resolver now retains the expected descriptor used in the version. The shared default serializer checks delivered ID/hash/size/content type against that capture and returns unavailable URLs/checksums on disagreement. Both standalone default endpoint and new-control snapshot fallback are covered by actual capture→rewrite→hydrate barriers. Metadata-only fallback uses captured DB descriptors and makes no MinIO call. Descriptor-less legacy defaults retain compatible URLs but do not acquire retroactive trusted checksum/size/identity. No control envelope fields changed.

Intermediate frozen packet on current75 owned READY DB: **40/40 passed**, full server `test:unit` **204/204 across33 files**, `build`, `build:production` and `typecheck:scripts` all exited0. The final focused default3/3 was rerun after removing redundant representation rebuilding from the standalone endpoint. These results precede the separately authorized deleted-default eligibility correction below; they are preserved as a distinct evidence point.

Defensive historical admission follow-up: a normal UPDATE setting deleted_at while a default setting references that media is already rejected23503 by migration0050's media_reference_delete_guard, and new settings cannot reference deleted media. Do not describe the inconsistent state as reachable through admitted current writes. To exercise restored/historical inconsistency, the isolated test transaction disables only that named guard, changes deleted_at without updated_at, re-enables it before commit, and retains authority triggers throughout; any error rolls back the transaction and trigger change. The initial valid historical baseline was **1 failed/3 passed**: the deleted direct default retained selection authority.

The shared isReadyMedia predicate now requires READY and not deleted; target selection and explicit control aspect/global branches all use it. A real PostgreSQL/HTTP regression advances SCREEN→GROUP→ASPECT_RATIO→GLOBAL→empty as each historical selected row becomes deleted, verifies unchanged catalog timestamps, checks the legacy resolver and new-control metadata/default endpoints, and requires authority revision/selection fencing. A pure precedence regression skips deleted direct/high-priority targets. No deletion/restoration API or DB guard was weakened. The opt-in fixture validates a dedicated test database before startup.

Final current-source focused packet (same command above plus `TAKE_DOWN_DEFAULT_AUTHORITY_TEST=1`, `src/services/default-media-authority.test.ts` and `src/utils/default-media.test.ts`): **7 files,46 tests passed**. Current `npm run test:unit` rerun: **33 files,204 tests passed**; `npm run build` passed. Legacy-profile snapshot selection still uses its existing compatibility resolver when the witness is disabled; it gains the shared deleted-row eligibility exclusion but no new control authority. New-control fallback/default-endpoint descriptor comparison does not turn descriptor-less compatibility delivery into verified bytes. Native byte verification remains the player's responsibility.

Final frozen-source `npm run build:production` and `npm run typecheck:scripts` both exited0 after the deleted-row predicate correction; diffcheck also passed. No new schema, control envelope field, production service access, deployment or agent-authored commit was used in this default slice.

## Command claim cutoff falsification and actual west-of-UTC defect

Completion-audit plain node-pg read-only probe under Asia/Kolkata selected a future lease and decoded it19,800seconds early. That probe did not initialize the production Drizzle driver; it was insufficient evidence for the initially suspected premature command expiry. Actual production lifecycle tests first passed **12/12 UTC/Kolkata before any source edit**. The locked Drizzle driver deliberately installs timestamp string parsers, and parseDbTimestamp correctly adds UTC before its active-lease recheck. The proposed Kolkata expiry/raw-return defect was withdrawn; the functioning parser was not changed.

The remaining raw SQL eligibility parameters still used local-time Date encoding. Adding a real west-of-UTC process timezone Etc/GMT+8 reproduced **3 failed/15 passed**: genuinely elapsed leases and legacy claimed_at fallback were excluded for hours before the protective application recheck could run, preventing replacement-token recovery. Fixed only those two raw comparison parameters to ISO::timestamptz AT TIME ZONE UTC. Typed Drizzle writes/returns, per-Screen filtering, SKIP LOCKED, token fencing and ACK semantics remain unchanged.

New opt-in command-lifecycle-utc.test.ts runs native offsets0/-330/+480 in a fork pool, dedicated DB validation, actual350ms database-clock lease expiry, future/expired command eligibility, legacy lease fallback, old-token rejection and replacement-token ACK success. Owned darshan_command_utc_test on PostgreSQL32769 was freshly created/reset to75 migrations. Gate with fixture environment and TAKE_DOWN_COMMAND_UTC_TEST=1: **18/18 passed**. Separate affected production-command endpoint/refresh-dispatch packet: **22/22 passed** (13 endpoint,9 dispatch), including claim race/token/reclaim/rollback and real chunk lock-order cases. The real-clock test does not inflate future deadlines or replace the production database parser.

The UTC claim correction also passed server build and diffcheck. A completion audit found unclosed local acceptance beyond native prerequisites: large withdrawal overlap with API/scrape and measured contention, actual writer process-kill/restart phase coverage, retained repair storm/index/cleanup rehearsal and compatible runtime writer rollback. The per-ID audit was sent to the lead separately; source/test assertions were inspected, not inferred from this progress prose.

Following user steering about local disk/spec limits and SSH Windows qualification, all new local load/soak/large-retained execution is on hold. Before that steering, an empty owned darshan_acceptance_test database on PostgreSQL32769 had been created/reset to75 migrations; no fleet/retained population or benchmark ran. NEW test/fixtures/withdrawal-crash.fixture.ts and src/services/playback-crash-restart.test.ts are AUTHORING ONLY / NOT EXECUTED. They propose real SIGKILL at BEGIN/operation/authority/command/history/desired/history/outbox/target/before-COMMIT/after-COMMIT, then fresh-process retry and durable claim, but their correctness/results are not established. No new crash child job was started. No runtime rollback/compaction or performance acceptance is claimed. The owned PostgreSQL/Valkey/MinIO resource inventory above remains available for explicitly scoped task cleanup; no shared or production service was used.

## Small TD04 retained-command / missing-proof recovery

After the resource-limit steering, executed only small functional fixtures, not a fleet/load/full-suite run. Actual dedicated75-migration acceptance DB regression reproduced23505 on device_commands_screen_idempotency_key_idx: a successful generation0 withdrawal retained its original command/key, lost the outbox and target relationship, then was repeated after current publicationB appeared. Repeated withdrawal/reconcile could not reach repair.

The historical/already-withdrawn path now tolerates only existing stable-key conflicts using the existing command-writer option; fresh business withdrawal keeps strict insertion and full atomic intent. The retained original command is never reset, replayed or rewritten. A reconstructed target with no newly inserted command remains explicitly PENDING with null command and no renderer confirmation. That durable placeholder is due for the existing bounded current-selection worker. Explicit reconcile restores the relationship then creates its normal one generation1 currentB command/outbox; same repair key repeats without growth. A newly inserted retry command uses the current DB publication map rather than resetting desired selection to null.

Two actual small regressions passed: explicit same-key reconcile preserves original operation/command audit and materializes exactly one currentB generation1 intent; the real existing worker repairs restored null-command generation0 to currentB, retains generation0, backoff/attempt state and PENDING observation, and repeated retry/worker calls do not grow commands. This does not claim that plain retry immediately dispatched/applied content: worker/explicit repair and renderer evidence remain separate. No generic writer/worker/protocol/schema change was made. Further large tests remain held.

## Lightweight native Windows LAN fixture (active; cleanup required)

Root authenticated to the authorized Windows QA host192.168.1.3 and owns all Windows operations. This agent inspected only Linux route:192.168.1.3 is directly reachable via wlp1s0 with Linux source192.168.1.9. No SSH tunnel is used by this fixture, so Windows reboot does not remove backend reachability. Created executable scripts/qa/native-windows-fixture.py and nonproduction test/fixtures/native-windows-qa.fixture.ts. The harness uses actual server routes, PostgreSQL, MinIO, signatures/CSR pairing, HTTPS, command dispatcher and ordinary authority worker; no real local player identity is read.

Current owned fixture directory /tmp/darshan-native-windows-qa-ebx5wa1d contains manifest.json (DB/ports/PID/source identity/cleanup), private environment/admin-token files, public fixtureCA/server leaf, private keys and three tinyPNG images. DB darshan_native_d0407bcbd93a_test applied75 migrations on goal-owned PostgreSQL32769. Object prefix native-qa/d0407bcbd93a/ in goal-owned MinIO32770 contains Ared/Bgreen/defaultblue image bytes; metadata/presentations/default are seeded, schedules/publish/withdraw are actual authenticated API writes. API https://192.168.1.9:34443 and streaming media gateway https://192.168.1.9:34444 currently share ownedPID404712. The gateway preserves Host/path/query for actual S3 presign verification. Ordinary witness is root-owned0644 in a root-owned0755authority directory, deployment native-qa-d0407bcbd93a/generation1, reconciled by the maintenance CLI. No production endpoint is used.

Initial local Python3.14 strictTLS verification correctly rejected fixtureCA missing keyUsage. Added explicit critical CA:TRUE/keyCertSign/cRLSign, reissued the leaf and restarted the fixture before native use; validation was not weakened. Final public ca.crt SHA2568624aa7b902163083bb7c96d19218b377ab238e5f88c4cc2cf5b5a67b3466d49. Actual authenticated HTTPS mediaGET passed; actual signed media URL downloaded through the gateway with strictCA verification and matched the stored defaultPNG SHA256/1485bytes. Setting default through the real API also passed. Native observation is pending root execution, not inferred from these Linux checks.

From repository root, operate with python3 -B scripts/qa/native-windows-fixture.py ACTION --fixture /tmp/darshan-native-windows-qa-ebx5wa1d. ACTION confirm --code CODE uses the actual Windows player's displayed code; publish --content A/B creates an active schedule and publishes; withdraw removes the last publication; default --content default/none/A/B changes the actual default setting; status reads snapshot/correlated operation and redacts signedURLs/control tokens; offline/online pauses/resumes only the validated owned backend/gatewayPID; restart restarts only this fixture; stop/cleanup are explicit. Player apiBase is origin-only https://192.168.1.9:34443, wsUrl wss://192.168.1.9:34443, with transportTLS enabled/strict and copied public fixtureCA. Never copy private CA/server keys to Windows or disable TLS checks.

Cleanup owner is root after native evidence capture: stop then cleanup through the executable harness. Cleanup validates the fixture manifest/PID environment, removes only prefixed/deviceUUID objects, drops only its native_*_test DB and removes its local certificate/witness/temp directory. It does not delete the shared goal-owned PostgreSQL/MinIO containers or any other fixture. Root separately restores/removes only Windows QA paths/config/CA/app/startup changes against its clean baseline; no Windows mutation was performed by this agent. Crash drafts remain NOT EXECUTED and all load/soak remains held.

Native harness follow-ups (fixture-only): API schedule date validation rejected Python +00:00 datetimes422; changed CLI publish dates to canonicalUTCZ and actual A publication succeeded. Root observed red A and owns all subsequent TakeDown/physical evidence. Status previously queried a retained operation under the newer publication and correctly received404; fixed the helper to preserve each raw withdrawal response's own id/publish_id association, keep future completed-operation history, and tolerate null latest values. No API call was made for that author-only association correction.

Added idempotent seed-extra plus publish --content pdf/video without resetting native device or restarting/resuming its API. It inserts only the owned READY asset/object/presentation rows and namespaced MinIO bytes. Tiny PDF862bytes has2pages320x180 with explicit page1/page2 presentation items; actual pdfinfo confirms2pages/PDF1.4/noJavaScript/noencryption. Tiny MP411711bytes is2seconds320x18012fps yuv420p H264ConstrainedBaseline, confirmed by actual ffprobe; no audio claim. Host ffmpeg and cached Media image lacked a binary; cached darshan-server-api:latest supplied ffmpeg5.1.9 in a network-none, CPU0.5/memory192M/single-thread container for24frames. No image pull, full transcoding workload, load test or production service was used. Actual native rendering/TakeDown observations remain root's responsibility. Cleanup automatically includes these namespaced objects/local files.

Added a separate video_audio fixture at root request, without publishing/resuming/withdrawing or modifying existing immutable bytes/device/operation. New READY media f01eedb5-9239-47b4-acf2-f95f88a927ac, object98da2cbf-662c-458b-96d3-c33c0f87d4da, SHA256d84d02bc035f96adcdbdfba02f9ade82db83a17fb477b0806ed920623eb28cbd, video/mp4/25482bytes/2seconds. Actual ffprobe confirms H264ConstrainedBaseline320x180yuv420p plusAAC-LC44100Hzmono. Tone is440Hz with FFmpeg sine amplitude halved (~-24dBFSpeak); no host/player volume changed. Nativepublish --content video_audio is supported. Only the new asset map is merged into the latest manifest to retain root's pending generation1/history. Namespace cleanup covers it. Encoded audio is not evidence of audible output or audio-active TakeDown; root/user must observe that separately while audio is actually playing.

Native audio presentation correction: actualschema has loop/audio fields only on presentation_slot_items, not legacy presentation_items. The owned unpublished audio presentation was converted to a16:9single-slot layout with audio_enabled=true and loop_enabled=true; SQL verified both flags. The original audio media/READY UUID/hash/bytes remain unchanged. Root will verify published frozen slot flags and audible behavior.

Root observed the original PDF render but its long fixture label clipped the page number. Added a NEW immutable pdf_readable asset instead of replacing published bytes: mediae14bcd94-0d63-46cc-9cd9-1e822541f060/object47ab5df6-0748-4e15-9401-ebc4490a04a3, application/pdf838bytes, SHA25689a146f10d569e18a7227b1f639d22a6f034666310749e1f870a6600267181b9. Two pages label PAGE1/PAGE2 atx80/y90/font28 within320x180. pdfinfo confirms2pages and pdftotext reads both complete labels. publish --content pdf_readable is available; only namespaced new asset metadata/bytes were seeded, no APIpublish/withdraw/resume or Windows action occurred. The old PDF and audio layout remain intact; namespace cleanup covers the additional file/object.

## Actual native screenshot command/upload

At root request, sent exactly one real authorized POST /screens/bb80fd75-7cab-4b8a-b89c-65d2d272d767/screenshot, then bounded-poll/read only. Command70c65acb-a66d-464c-88a2-8827b9ea9d60 created2026-11-28T16:14:20.975Z; actual native capture/upload timestamp16:14:26.236Z; processed26.576Z; token-bound command ACKCOMPLETED/ACKED_SUCCESS27.798Z, attempt1. Server stored object683718f9-478e-4854-92be-f791a533a07e in device-screenshots under that deviceUUID. Downloaded its actual presigned URL through the owned HTTPS media gateway with fixtureCA verification; PNG16878bytes/SHA256704e49ddc66bdd901388d49f834975c3e29aa059b6e38708a85f9479f8e06114.

PNG and summarized JSON sidecar: /tmp/darshan-windows-qa-ssh-goe58ilp/app-capture-20261128T161420Z-70c65acb.png. Visual inspection confirms full1920x1080red renderer with its ONLINEstatusoverlay and no Terminal/desktop obstruction. This proves the actual Electron capture/upload feature; it is not mislabeled as a physical desktop photograph. Publication/default remained unchanged; no Windows SSH/action occurred. Existing cleanup object matching by the exact fixture deviceUUID includes this screenshot object. Root retains/removes local evidence according to its final cleanup manifest.

PDF page screenshot follow-up: first actual capture command7ec1fc04-7e38-4072-b8ec-2a497ac44749 captured2026-11-28T16:23:10.632Z/ACK11.888Z; local app-capture-pdf-20261128T162308Z-7ec1fc04.png visibly shows complete PAGE2. Second command8d60d652-0c51-41c3-b1b0-feaf69e41d7c correctly failed Rate limited/ACK16:23:35.847Z: actual CommandProcessor protects non-REFRESH commands with a60second window, so the requested5second cadence was not bypassed. Third/final authorized command03f612e3-067a-4be8-b828-5bb9c3fed891 had already been posted16:24:33.396Z when root sent STOP after the user's physical PAGE1/PAGE2 confirmation. It completed capture36.700Z/ACK38.141Z and was downloaded to app-capture-pdf-20261128T162433Z-03f612e3.png with a JSON correlation sidecar; no further command was sent. Root was explicitly told it had already been queued, then told it was terminal and no capture remained pending. Only the first PAGE2 label was visually qualified by this agent; root/user's physical alternating-page confirmation is separate evidence. No publication/default or Windows state changed.

## Narrow post-cleanup acceptance authoring (execution held)

At lead instruction after completion auditdbf4256, authored opt-in playback-retained-reconnect.test.ts and nonproduction retained-receipt-api.fixture.ts. Proposed single real PostgreSQL sequence: authenticated oldA control from an initial API process; withdrawal/currentB; five bounded worker retries; terminal-command/outbox/history pruning scoped only to that Screen; a fresh actual API process with the same protected witness; signed oldA report cannot close the operation; matching freshB control/renderer reports close its retained generation0 without command growth or audit changes. Real pg-boss queues accept unrelated heartbeat telemetry without registering workers/object-store side effects. This requires a separately supplied protected root-owned witness matching the dedicated DB; no witness/auth mock or real profile is used. Also authored ordinary-lifecycle-concurrency.test.ts: two actual connections, publish transaction held after production finalization, observed pg_blocking_pids relationship, stale different-actor approve/reject then409 after commit with immutable published audit/ownership.

These new cases are AUTHORING ONLY / NOT EXECUTED. No dependency installation, DB/service creation, test execution or product edit was performed for this slice. Await lead dependency/database/witness readiness and narrow execution authorization. Existing actual crash11/11 evidence is not reopened by this authoring note.

### Narrow acceptance executed on the new capped fixture

After lead readiness authorization, ran only the new single composite and two race cases, each with Vitest maxWorkers/minWorkers1. Lead-owned darshan-takedown-completion-pg-20261128 at127.0.0.1:32771 is capped256MiB/0.5CPU; DBdarshan_completion_fb77c579da_test has75 migrations. Private environment remains in /tmp/darshan-completion-followon-7fuDau9D/backend-environment.json and is not reproduced here. The actual protected witness was version1/deploymentcompletion-qa/generation1/epoch73b1bba6-78fc-4690-893b-9949e44a737b; code validates the file/DB dynamically rather than substituting mocked identity or hardcoded expected generation.

TAKE_DOWN_RETAINED_RECEIPT_TEST=1 vitest run src/services/playback-retained-reconnect.test.ts --maxWorkers=1 --minWorkers=1: **1/1 passed**,6.425seconds test/12.38seconds invocation, logretained-reconnect-first.log in the owned root above. Two actual API processes were started and stopped sequentially. A signed oldA control could not confirm its later withdrawal. After five worker repairs and scoped pruning of all six terminal command rows plus their outbox/history, the fresh API accepted genuine RSA-signature-authenticated matching currentB CONTROL_ACCEPTED and then RENDERER_APPLIED reports; generation0/attempts5/original operation/publication audit stayed unchanged and no command regrew. Heartbeat telemetry used the real pg-boss queue with no registered workers/object store. This is authenticated software-observation/API restart evidence, not physical renderer/player restart evidence and not retention-policy/compaction acceptance.

TAKE_DOWN_LIFECYCLE_RACE_TEST=1 vitest run src/services/scheduling/ordinary-lifecycle-concurrency.test.ts --maxWorkers=1 --minWorkers=1: **2/2 passed**,481ms tests/5.56seconds invocation, loglifecycle-concurrency-first.log. Both different-actor stale approve/reject were observed blocked behind the actual uncommitted publishing transaction via pg_blocking_pids, then returned409 after commit with published request audit/reservation/publication unchanged. This closes those service-level two-connection combinations, not every expiry/group/deletion/emergency matrix permutation or new HTTP authorization proof.

No product change was needed. Child APIs/job clients exited cleanly; this agent created no additional infrastructure, dependencies or personal-profile data. Source frozen and diffcheck passed; lead owns the current server build and final fixture cleanup. Broader load/soak/retained-cost/compaction and unexecuted combinations are not waived by these three small passes.

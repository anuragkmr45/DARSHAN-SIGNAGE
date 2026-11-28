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

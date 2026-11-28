# Take Down execution ledger

## 2026-11-28 — loop 0 / loop 1 prerequisites in progress

- Objective: complete the entire plan and companion QA matrix; native Windows and representative six-VM gates remain required.
- Baseline: `a7ad077`; branch `codex/take-down-reliability`; initially clean worktree.
- Read all three component AGENTS, implementation plan, QA plan and database safety rules.
- No production access, deployment, push or release-01 changes authorized or performed.
- Environment: Node 20.20.2 available; dependencies installed using component lockfiles. Disposable PostgreSQL 16 container `darshan-takedown-goal-postgres-test`, loopback port 55439, database `darshan_test`. This container was created for this goal; no shared database is used.
- Ownership: lead owns backend withdrawal/schema/control and integration; CMS specialist owns CMS and mutation inventory; transport specialist owns Valkey RESP/bus; player specialist owns renderer/PDF. All share this branch.
- Loop 0 contract freeze: see `take-down-control-protocol.md`. Protocol review and all migration/implementation gates remain open until exercised.
- Next: capture actual PostgreSQL large-command failure, add bounded transactional materialization, then build atomic operation service and route integration. Agent evidence records are inputs to integration, not release passes.
- Pending external gates: native Windows 10/11 NSIS/reboot/suspend/file-lock/physical display and representative six-VM fleet; not yet requested because independent implementation remains.

### Backend SQL prerequisite evidence

- Baseline migration reset succeeded: 67 managed migrations, disposable PostgreSQL 16 only.
- Regression TD-18 extends real `playback-refresh-dispatch.test.ts` fleet materialization from 40 to 4,682 screens. Baseline failed with PostgreSQL `08P01: bind message has 12 parameter formats but 0 parameters` at command INSERT.
- Correction: globally screen-sort then 100-row command chunks within the original caller transaction; all command/history/desired-state/outbox statements bounded. Caller result order retained. This is a prerequisite, not the atomic withdrawal service itself.
- Independent player review found same-screen inputs were incorrectly key-sorted before desired-state processing. Fixed by stable screen/input ordering; added 101 same-screen reverse-key inputs crossing a chunk boundary and checked final snapshot and command version.
- Added later-chunk invalid-command injection: all five command/evidence tables remain empty after rollback. Added retained idempotency conflict plus caller-order check.
- Exact focused command from darshan-server: Node 20.20.2 PATH, NODE_ENV=test, DATABASE_URL=postgresql://postgres:takedown-local-test@127.0.0.1:55439/darshan_test, JWT_SECRET=local-test-only-secret-at-least-32-characters, MINIO_ACCESS_KEY=local-test, MINIO_SECRET_KEY=local-test; `npx vitest run src/services/playback-refresh-dispatch.test.ts`: **8 passed**, 9.48 seconds tests / 11.91 seconds invocation. Large fixture has explicit 30-second functional timeout; this is not a latency/capacity pass. Concurrent fleet/heartbeat/metrics lock-duration benchmarking still required.
- `npm run build`: passed before latest test-only additions. `npm run test:unit` initially failed collection without required test environment; rerun with the above environment: **33 files, 199 tests passed**. These are baseline/component evidence, not full goal acceptance.
- Scope left: cross-chunk duplicate-key lock graph still requires two-transaction challenge along with withdrawal writer locks; do not claim fleet concurrency closed.

### Integrated specialist slices and next checkpoint

- CMS: two baseline signal-ownership regressions red; corrected shared transport/aborted buffered-response publication and Screen inspector cancellation. 124-write caller inventory added. CMS unit 289 tests, build/budget and 22 existing Screens browser tests passed; final focused API suite 21 tests passed. Full mutation-effects/forms/scoped freshness/operation UX still open. Browser screenshot output was restored to the historical tracked image; no historical human QA is replaced.
- Transport: FIFO and AUTH interleaving regressions red, corrected connection/handshake retirement and separate subscriptions. Final 16 tests / 3 files passed, including both real Valkey registration orders and forced reconnect. Server build passed. Isolated Valkey `darshan-takedown-transport-test-20261128` at loopback 32768 retained for cumulative tests. Outbox concurrency/two actual API nodes remain open.
- Renderer: four initial real production-method regressions red. Corrected stale-error/clear-active/PDF acquisition disposal. Cross-review caught same-size resize invalidating an in-flight frame and outer callback fallback races; added regressions and repaired. Final renderer suite 49 tests passed. See component progress docs for exact commands. Player dependencies remain an inherited baseline problem: checked-in pnpm lock omits exact package.json LiveKit 2.23.0. Current renderer test dependencies are read-only main-checkout dependencies, not yet reproducible branch install evidence.
- Control contract cross-review tightened clock-skew subtraction, exact selection/resource shapes and witness ownership/integrity requirements. Implementation and runtime protocol validation remain open.
- No loop is declared fully closed. Next lead action: (1) reproducible player lock provenance/installation; (2) canonical operation/linkage/authority schema and atomic withdrawal service with real PostgreSQL request/direct/retry/rollback regressions; (3) full authority/player integration, then remaining lifecycle/cache/outbox/CMS/monitoring loops and cumulative QA. Do not replace the objective with these completed slices.
- Maintain native Windows/six-VM gates as Not Tested; full plan, QA catalogs, contracts/runbooks and final acceptance audit remain required. Goal remains active.

## Loop 1 — atomic initial withdrawal, subsequent continuation

Previous turn classification: progress (`e9da1b2` and executed regressions). This continuation re-read the external objective and verified the clean branch before work.

### Implemented slice

- Added migration 0066, canonical operation/target tables, explicit nullable publication→request linkage and an initial per-screen revision table. The complete authority writer/witness/control/receipt protocol is **not yet implemented** or advertised as a client capability.
- Both reservation-service withdrawal entrypoints delegate to one transaction-owned `withdrawPlayback`. Routes retain current transaction-scoped permissions, move publication row locking after schedule/request ordering, and no longer create commands after authority commit.
- Proven request/publication/retained-operation linkage resolves a canonical UUID. Original actor/time/reason are preserved; missing/ambiguous/conflicting retained ownership returns conflict rather than guessed schedule ownership.
- Audience unions reservation, concrete/saved publication, snapshot and frozen occurrence recipients, with current ordinary group members only supplementing wake recipients. Missing current screens are retained as historical MISSING targets on initial materialization. Trusted applied-publication report union and deletion-after-operation reconciliation remain open.
- Initial commands use operation UUID/generation0; target/revision/command/history/desired-state/outbox writes are atomic and bounded in 100-row SQL chunks. Disabled intent flags reject before authority changes.
- Optional browser notifications are postcommit and cannot report a committed withdrawal as failed. Existing route regression injects a throwing socket emitter and still requires HTTP200 plus the operation UUID.

### Failure → correction evidence

- New `playback-withdrawal.test.ts` on old code: **4 failures** — no service-owned command intent, retry overwrote audit, reservation-free legacy audience omitted, outbox fault did not roll authority back. Initial corrections passed those cases and the existing real request/direct routes.
- Independent review found cross-chunk unique-key/desired-state lock inversion. The new deterministic real two-connection barrier regression run against checkpoint `e9da1b2` failed with PostgreSQL **40P01 deadlock detected**. Current writer performs all globally screen/key-sorted bounded INSERTs before desired-state locks, then applies side effects in screen/original-input order. Same-screen semantics and original result order remain tested.
- Retained history survives reservation pruning; conflicting retained request ownership and ambiguous cross-request reservation ownership have explicit regressions. Added GIN publication-array lookup index after review flagged retained-history scans.
- First index declaration used an API unavailable in pinned Drizzle0.29; tests rejected runtime initialization. Corrected to the installed `.on(column).using(sql\`gin\`)` API and reran all affected tests; no dependency update.
- Repeated route suite exposed inherited fixture email reuse: a new UUID was suppressed by the old constant email's uniqueness conflict. Fixture now uses its UUID in the email. Live fixture summary assertion also expected six values although the existing contract has seven statuses; replaced it with exact named seven-status zero counts.
- Live regression fixtures intentionally require port55455 and clone older schema in owned random databases. Added disposable `darshan-takedown-live-source-test` on loopback55455, database `darshan_live_source_test`, and amended the owned clones to include transactional intent schema/migration66. No production LIVE flag enabled.

### Executed verification

Use Node20.20.2 PATH and the local test-only environment recorded above; `LOG_LEVEL=fatal` suppresses expected negative-case logs. These are developer checks, not native/release acceptance.

- Fresh root `npm run test:db:reset`: **68 migrations**, ready. Migration66 SHA256 `69ccf913a1443cbed5a1a01831239d35c39d776138dda4a5d65c771ce25ec0f5`.
- `npx vitest run src/services/playback-withdrawal.test.ts src/services/playback-refresh-dispatch.test.ts src/routes/schedule-reservations.test.ts`: **3 files / 24 tests passed** (11 withdrawal,9 command,4 route); 44.43s invocation. Includes two4,682-recipient fixtures and actual transaction rollback. This does not close the concurrent fleet/heartbeat/metrics capacity gate.
- Dedicated source55455 `npx vitest run src/routes/live-publishing.test.ts src/services/live-scheduling.test.ts`: **44 tests passed**,38.48s. Migration66 index does not change these fixture semantics; final full cumulative gate remains separate.
- `npx vitest run src/deployment/playback-withdrawal-migration.test.ts`: **1 passed**,9.07s. Created/dropped only an exact random owned `_test` DB; applied67 migrations, inserted original historical publication audit, injected migration66DDL failure and proved rollback/no ledger success, then applied actual68 and repeated with checksum verification. Existing history unchanged except additive nullable link; GIN index verified.
- Server `npm run build`: passed before the last test-only additions; a final build is in progress/recorded separately before checkpoint.
- CMS next slice: **295 unit tests**,build/bundle budget and **23/23 frozen-source Screen browser tests passed**. Unversioned socket data now causes bounded REST reconciliation; list keys/nulls/preview ordering and socket-denied REST access tested. Full business mutation effects/dirty forms/Queue UX remain open. Historical screenshot output restored.
- Player canonical npm lock adopted with unchanged direct specs/pins and SHA provenance; install/build/integration6/fault22 passed. Cumulative unit originally545passed/4 cold-import timeouts; measured cold compile5.71s vs constructor3.8ms, moved cold imports to bounded suite setup while retaining5s behavior and fake-clock gates. A cumulative rerun exposed one fixture-order dependency (security file written after preload); the fixture now applies identical fields to ConfigManager and retains all secure-lock assertions. Final cumulative rerun still pending at this ledger update. Engine/audit warnings remain explicit in player progress doc.
- Outbox second review reproduced recipient12 blocked behind recipient1 despite free worker slots. Sliding8workers now claim as slots free, retain deadlines and timestamp claim fencing; **24 cumulative tests passed** on independent PostgreSQL32769 and Valkey32768. See transport progress for exact commands and final reruns.
- Post-integration server `npm run test:unit`: **199 passed/33 files**,14.73s. Final server build passed after the GIN API correction and migration test addition.
- Review follow-up TD-08: without the retry-time missing-target correction, a deleted historical Screen remained PENDING (actual red test). Reconciliation now marks that retained initial target MISSING without recreating the Screen or enqueuing another initial command. The dedicated withdrawal suite then passed12 tests.
- Early loop2 TD-13: a proven active publication under regressed APPROVED request status could be withdrawn but left a historical RESERVED sibling ownership stranded (actual red test). Withdrawal now releases all associated HELD/RESERVED/PUBLISHED ownership, with original operation audit retained. Final affected backend rerun: **26 tests/3 files passed**,43.00s (13withdrawal,9commands,4routes). Final server build passed after this change. Broader lifecycle approval/expiry/target guards remain open.
- Required real-service dryruns on separate disposable PostgreSQL/MinIO: `npm run screens:dry-run` **12/12 passed**; `npm run schedule:dry-run` initially failed because SQL fixture media/presentation defaulted RESTRICTED while its API-created Schedule was ORGANIZATION. Corrected only the two fixture ownership fields; **8/8 passed**. Both temporary APIs shut down. Container/endpoint evidence is in transport progress; no production service was used.

### Next work and unclosed gates

Loop1 is still partial: explicit idempotent repair generations/read/reconcile resources, initial-intent drift recovery, legacy proof inventories and full deletion/report union remain. Then integrate every authority mutation/recovery witness/control/renderer receipt before claiming end-to-end stop convergence. Continue lifecycle/audience/expiry/stale-job fixes, player acceptance/persistence/ETag/replay/cache/offline clocks, monitoring, broad CMS write effects/forms, complete docs/QA catalogs and full compatibility/load/native gates. No broad QA case is marked passed solely from this slice. No production services, deployment, push, merge or release-01 changes.

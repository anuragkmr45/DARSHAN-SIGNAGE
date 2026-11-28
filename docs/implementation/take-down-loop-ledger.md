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

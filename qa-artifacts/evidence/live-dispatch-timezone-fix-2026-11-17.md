# Live dispatcher timezone fix — developer verification, 2026-11-17

## Code boundary

Source branch: `codex/live-dispatch-timezone-20261117`, based on `c89bd28`.
The original failure and five-zone SQL reproduction are in
[live-dispatch-timezone-analysis-2026-11-17.md](live-dispatch-timezone-analysis-2026-11-17.md).

- `live-runtime.ts` now supplies UTC `Date` values for each immediate CREATE,
  REVOKE_ADMISSION and REVOKE_RUN enqueue, plus run/presenter/receiver creation.
  Retry availability and processing leases retain their existing UTC writes.
- Migrations `0064` and `0065` respectively set UTC SQL defaults and immutable
  first-authorization age anchors, then advance only pre-upgrade `PENDING`,
  `attempts=0` operations with `available_at=created_at` and a future UTC time.
  All these operations were queued for immediate delivery. The backfill does
  not replay grants, change operation revisions, adjust retries or leases, or
  free an occupied runtime slot.
- Existing run/admission `created_at` remains unchanged because the binding
  freeze triggers protect it. New UTC age anchors give pre-upgrade rows without
  a first authorization a bounded 10-second grace period. The same anchors
  govern new rows, avoiding the previous positive/negative offset age error.
- The dispatcher continues to compare UTC-naive timestamps with UTC-naive
  timestamps. It does not compare them to session-local `now()`.

## Executed tests

Isolated PostgreSQL 15 Docker container `darshan-live-timezone-test-20261117`
was bound only to `127.0.0.1:55455`, with ephemeral tmpfs storage. A schema-only
local test fixture was loaded into `darshan_test`; Vitest created and removed
its own database/schema. No deployed or unrelated database was touched.

| Test | Result |
| --- | --- |
| Server `npm run build` | Passed |
| `src/routes/live-runtime.test.ts` against Docker PostgreSQL | 44/44 passed |
| Direct upgrade of populated pre-fix UTC and IST tables with exact migrations: immediate rows advanced; retries, processing leases, completed rows and historical `created_at` unchanged; new UTC defaults and age anchors present | Passed in both zones |
| UTC, Asia/Kolkata and America/New_York PostgreSQL sessions: Fastify presenter Start, durable operation claim, signed device receiver admission/ticket, Stop, confirmed teardown | Passed in all three zones |
| Simulated pre-upgrade IST CREATE and REVOKE_RUN rows: initially ineligible, then recovered by exact `0065` SQL and dispatched | Passed |
| Future UTC retry after failed teardown: not claimed early, including after repeated backfill; due retry eventually confirms teardown | Passed |
| UTC defaults from `0064` under a non-UTC SQL session | Passed |
| Unrenewed IST presenter: UTC authority anchor expires at the normal 10-second boundary and queues Stop | Passed |
| Focused player LIVE snapshot/cache/authority integration and authority transport fault suites | 1/1 and 1/1 passed; no source files changed |
| Focused ESLint | 0 errors; six pre-existing `no-explicit-any` warnings in the route test file. A `--max-warnings=0` invocation therefore exits 1. |

The route suite uses the real Fastify endpoints, RSA-signed player request,
PostgreSQL transactions and an instrumented fake Media transport. It proves
Backend admission and durable dispatch behavior, including authorization and
retry logic. It does **not** prove an Electron player decoded a live frame or
that the real Media node accepted and removed a participant. No CMS publish or
physical display journey was executed in this packet.
One focused rerun received `ECONNREFUSED` because its disposable PostgreSQL
container had already been stopped. The container was restarted, its schema
fixture restored, and that test plus the complete 44-test suite passed.

## Remaining acceptance

- Apply migrations `0064` and `0065` before deploying the updated worker.
  Confirm actual Backend database session timezone and that pending first
  attempts progress without a 5h30m wait. Preserve the ledger and the old
  operation/slot state until confirmed media teardown.
- Independently run the real CMS presenter, Media node and packaged Ubuntu and
  Windows players with UTC/IST database sessions. Include receiver join, real
  frame/audio, live-to-fallback, Stop, lost response, process restart and
  retry. Current unit transport is simulated.
- Run mixed writer/worker timezone cases, processing lease expiry and
  competing claims, multiple real players, and physical-display
  fault measurements from `LIVE-12..13` before production sign-off.

This is developer verification for the focused Backend repair, not a release
or independent QA approval.

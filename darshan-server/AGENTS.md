# AGENTS.md

## Purpose
This repo is the backend for DARSHAN. Future agents must treat route, repository, schema, realtime, test, and docs alignment as one feature surface.

## Required workflow
1. Trace the feature end-to-end before editing.
2. Inspect the real entrypoint first:
   - route
   - service/repository
   - schema/migration
   - realtime emitter/consumer if applicable
   - existing tests
   - docs/runbooks
3. Edit the smallest correct set of files.
4. If behavior or contract changes, update tests and docs in the same change.
5. Do not declare a feature complete until required local validation passes.

## Backend-specific tracing rules
- For HTTP/API work: trace route -> repository/service -> schema -> docs.
- For lifecycle/realtime work: also trace websocket namespace, dry-run scripts, and emitted event payloads.
- For DB-sensitive work: inspect migrations and repository query behavior before patching routes.
- For recovery/auth work: inspect request auth, JWT/session logic, and device auth middleware before changing behavior.

## Testing policy
Every feature change must include one or more of:
- focused Vitest route/repository test
- realtime namespace test
- dry-run script coverage if lifecycle/realtime behavior is affected
- docs update if API or operator behavior changes

Utility-only tests are not enough when public behavior changes.

## Minimum validation before completion
- `npm run build`
- focused Vitest suites for the touched area
- `npm run screens:dry-run` if screen/device lifecycle or realtime behavior changed
- `npm run jobs:repair-pgboss-queues` only when job bootstrap/pg-boss state is part of the task

## File change guidance
- Take Down reliability work follows `docs/implementation/take-down-reliability-plan-2026-11-28.md` at the platform root. Authority mutation, operation targets, desired state and outbox intent must share the authorized transaction. Preserve original audit and canonical operation identity on retries.
- Sort the whole screen audience before bounded SQL chunks, preserve same-screen input semantics, and test rollback after a later chunk fails. A command ACK or routed wake is not renderer evidence. Lock-order, missing-command repair and real PostgreSQL/Valkey tests are required for those invariants.
- Prefer route-local tests beside the route area already used in this repo.
- Prefer additive docs in `docs/` over hidden knowledge in comments.
- Keep machine-readable error codes stable when possible.
- Never widen scope to unrelated modules just to silence unrelated failures.

## Transaction crash QA
- The opt-in process-kill withdrawal fixture belongs outside production artifacts. Use a disposable migrated `_test` database, real child termination at SQL/commit boundaries and a fresh process to check rollback, retained audit and exactly one durable intent; never infer crash durability from an in-process thrown exception alone.
- Qualify retained withdrawal recovery across the repair cap, scoped terminal-command pruning and a fresh API process with real protected-witness and authenticated receipt checks. This proves software receipt validation, not physical disposal or an approved history-retention policy.
- Current-generation target eligibility is a database-derived query optimization, never delivery or renderer evidence. Preserve the authoritative parent-generation join and reference-before-row lock order; migration tests must cover backfill/rollback, old SQL insert/flip orders, forged flags and status-only writes without a new canonical lock. Measure actual worker plans against retained rows without claiming site capacity.

## LIVE recovery follow-on
- Receiver recovery must revoke and confirm teardown of the exact expired admission before allocating fresh admission/participant identity. Retain old receipts/tombstones and the recent-other-runtime credential fence; response-loss replays cannot reuse expired ACTIVE authority.
- A superseded authorization operation is denied without revoking its newer winner. Genuine current permission/window/Take Down failures still revoke. Historical host death proofs require the exact recorded node, managed instance and epoch; an unknown historical node is not proof of death.
- Run the configuration-only `live:preflight` (packaged `production:live-preflight`) in the intended protected environment before enabling/restarting LIVE. Disabled LIVE must preserve compatible schema and ordinary/default operation. Never substitute a readiness marker or weaken TLS/capability checks.

## Branch without protected site-time admission
- This branch intentionally removes application collector/config and DB/site clock-probe admission prerequisites; see `../RELEASE_VARIANT.md`. Standalone validators/tools remain independent. Do not reintroduce those prerequisites into startup, jobs, pairing, signing, schedules, shared leases or Live.
- Keep actual dependency validation, DB transactions, job initialization and authority witnesses required. Native clock maintenance still matters for scheduled windows, signatures and certificate validity. Do not fabricate time-health success or claim independently verified UTC.
- Keep explicit Take Down and genuine revocation/teardown available. Verify cryptographic signatures before normal timestamp/expiry checks; expired or revoked credentials remain denied.
- Completion retries must bind a durable request UUID, CSR public key and protected pairing credential to one consumed approval and the exact active issued certificate. Never make an OTP reusable or trust client device_info as a server receipt. Prove transaction rollback and concurrent retries on an owned PostgreSQL fixture.

## Actual transport recovery checks
- Apply the canonical protected CA and certificate-verifying PostgreSQL SSL configuration to pg-boss as well as the primary database pool. A primary-pool TLS check does not qualify job-queue connections; inspect actual pg_stat_ssl clients after startup. Pass only queue-compatible connection/SSL options, not the entire pg.PoolConfig type.
- A media404/410 is a hint, never teardown proof. For expired ticket/renew recovery, obtain the exact assigned node/epoch/run/generation/admission status over verified TLS and require REVOKED, confirmed teardown and zero lease before returning terminal authority. Unknown status stays unavailable; never forward raw error bodies or transient tickets.

- Observe PostgreSQL errors for the lifetime of owned pool clients, including borrowed transactions between queries. Preserve transaction rejection/rollback and dead-client eviction; never replace this with a global uncaught-error handler or implicit transaction retry. Reproduce connection loss with an exact owned backend PID in an isolated test database.
- Retained standalone database time-probe diagnostics (not an application prerequisite on this branch) must retain the canonical SQL/timing envelope and500ms uncertainty guard. Report safe probe categories, elapsed duration and explicitly global pool counts; never infer per-query queue time or clock skew from those counts, and never log SQL, credentials or raw connection errors.

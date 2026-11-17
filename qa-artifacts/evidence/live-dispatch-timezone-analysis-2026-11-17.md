# Live dispatcher timezone defect: confirmed source analysis

Date: 2026-11-17 IST. Source: `release-01`,
`c89bd28a7a323a224f0ce377cec744d4aff8d5a3`.
Status: **defect reproduced; runtime fix pending**. This is developer diagnostic
evidence, not integrated CMS/player or production acceptance.

## Read first

- Yes, this can occur in production when live runtime is enabled and an
  enqueueing PostgreSQL session uses a positive UTC offset such as Asia/Kolkata.
- The defect mixes local SQL-default wall times with the application's existing
  UTC-without-timezone convention. It is not caused by the user's schedule
  timezone, Windows versus Ubuntu, or a wrong system clock.
- IST delays new CREATE, REVOKE_ADMISSION and REVOKE_RUN intents by 19,800
  seconds relative to the dispatcher clock. A short live event can finish
  before its initial operation is eligible. "Forever" describes the visible
  event failure, not a literally infinite timestamp delay.
- Changing a database/role/session setting to UTC helps subsequent inserts on
  sessions that actually pick up the setting; it does not rewrite old rows.
- A UTC-only local live run cannot close this defect or prove audio, fan-out,
  cross-VM faults, Windows/hardware, capacity or recovery acceptance.
- Recording is excluded from current v1 and has no integrated recording path;
  it is not merely an unexecuted supported option.

## Code map and causal chain

| Source | Relevant behavior |
| --- | --- |
| `darshan-server/src/runtime/bootstrap.ts` | Starts the live dispatcher for worker/all roles. |
| `darshan-server/src/services/live-runtime.ts:enqueueMedia` | All three operation kinds omit `available_at`; database supplies the default. |
| `darshan-server/src/db/schema.ts:liveMediaOperations` and migration `0060_live_runtime_authority.sql` | `available_at timestamp NOT NULL DEFAULT now()`; no timezone is stored. |
| `live-runtime.ts:dispatchOneLiveMediaOperation` | Claims against `(now() AT TIME ZONE 'UTC')`; no eligible row returns `false` before transport/retry/error handling. |
| Same dispatcher | Claims and retries write JavaScript Dates, serialized by Drizzle as UTC ISO values; they differ from the session-local default. |
| `darshan-server/src/services/live-runtime-worker.ts` | Empty packets simply finish and retry about 100 ms later. Exceptions are also caught without logs; a skipped row itself throws no exception. |
| `darshan-server/src/db/index.ts:createDatabasePoolConfig` | Does not explicitly enforce a UTC connection timezone. PostgreSQL session settings can come from cluster/database/role/connection configuration. |
| `deploy/production/docker/data/docker-compose.yml` | Does not explicitly enforce PostgreSQL UTC; do not infer the session setting from the host, CMS or backup timezone. |
| `darshan-server/src/routes/live-runtime.test.ts:beforeAll` | Test pool explicitly uses `-c timezone=UTC`. These tests do not exercise this non-UTC condition. |

The installed Drizzle mapper was inspected and exercised: a JavaScript Date is
serialized with `toISOString()` for this column; a database string without a
timezone is read with `+0000` appended. SQL compilation using the actual schema
and enqueue payload confirmed `available_at`, `created_at` and `updated_at`
are emitted as `default`.

At 10:00 UTC / 15:30 IST, an IST enqueue therefore stores `15:30` and the
dispatcher compares it with `10:00`. Repeated polling does not repair that
disagreement. `attempts` can stay zero and `last_error_code` null because no
operation was claimed and no Media HTTP request was attempted.

## Disposable PostgreSQL reproduction

Ran the [reproducible SQL](live-dispatch-timezone-2026-11-17.sql) against locally
available PostgreSQL 15 Alpine image
`sha256:fceb6f86328c36f2438fae3b851b0cc57c4a7e69a58c866d9ce24281f2cf0c9c`.
The container used no network/host port, temporary in-memory database storage,
256 MiB memory and one CPU. Only temporary tables and synthetic values were
used. The SQL reuses the actual default/type and claim predicate/order/locking,
not the entire application schema or Media transport.

| PostgreSQL session zone | Default offset (seconds) | New operation kinds immediately claimable (of 3) |
| --- | ---: | ---: |
| UTC | 0 | 3 |
| Asia/Kolkata | 19,800 | 0 |
| Asia/Kathmandu | 20,700 | 0 |
| America/New_York | -18,000 | 3 |
| Pacific/Auckland | 46,800 | 0 |

In every zone, an overdue UTC-written retry and expired UTC-written lease were
claimable, while a future UTC retry and unexpired UTC lease were not. A control
column with explicit `(now() AT TIME ZONE 'UTC')` default was immediately due in
all five zones. All SQL assertions passed.

After inserting a default row in IST and switching the same session to UTC,
the existing row remained 19,800 seconds ahead and unclaimable. Therefore the
reported immediate recovery after a UTC setting change could involve new
intents, another data change or a different path; it does not prove that the
setting alone repaired the original pending rows.

## Production consequences and limits

- Presenter Start can commit a PREPARING run/admission while CREATE never
  reaches Media inside the CMS's ten-second startup window.
- New player admissions use the same queue; players can remain on the approved
  fallback/Content unavailable instead of receiving live video.
- Stop, disable and other paths using REVOKE_ADMISSION/REVOKE_RUN can commit
  intent but delay physical teardown confirmation. Occupied runtime slots stay
  reserved until confirmed teardown or authenticated node-death evidence.
- `liveRuns.created_at` and `liveAdmissions.created_at` also use local defaults.
  Drizzle reads them as UTC. The age checks in `reconcileLiveRuntime` and
  `createLiveAdmission` can consequently be delayed in positive-offset zones
  or expire prematurely in negative-offset zones before a UTC-written
  `last_authorized_at` exists. These consequences are source-derived, not
  separate integrated runtime reproductions.
- Other defenses still exist: current REST authorization/window checks,
  generation fences and independent player/presenter/Media leases. This
  queue defect does not by itself prove unbounded unauthorized video/audio;
  physical cutoff still requires the integrated fault test.
- First-registration `liveMediaNodes.last_seen_at` and other default metadata
  share the convention mismatch. They require review during the fix, but this
  analysis does not claim every timestamp column causes a dispatch stall.

## Original fix boundary and implementation follow-up

The focused repair is now recorded in
[live-dispatch-timezone-fix-2026-11-17.md](live-dispatch-timezone-fix-2026-11-17.md).
The points below are the original diagnostic recommendations; the fix report
states which were implemented and what still requires release QA.

1. Preserve the current UTC-without-timezone convention for a focused patch:
   set explicit UTC database defaults in both Drizzle schema and a new forward
   migration, covering operation availability plus age-sensitive run/admission
   defaults. Review related live defaults and direct inserts as one set.
2. Use consistent UTC values for enqueue, retry and lease writes. Enforcing UTC
   on runtime connections is useful containment/defense, not the sole repair.
3. Do **not** change only the claim comparison to plain `now()`: PostgreSQL
   interprets a naive timestamp in the session timezone when comparing it with
   `timestamptz`. The reproduction showed that this would make even a UTC retry
   thirty seconds in the future immediately due in IST, and can reclaim an
   unexpired UTC lease early.
4. Review existing affected data under controlled maintenance. Values already
   written by SQL defaults and JavaScript may be mixed. Do not subtract 5:30
   from every timestamp or blindly replay CREATE/free occupied slots. Preserve
   current authority, generations and teardown confirmation.
5. Add real dispatcher tests with non-UTC writer and worker sessions, positive
   and negative offsets, new intents, retries, claim expiry/concurrency,
   authority expiry, teardown and restart after configuration changes. Existing
   UTC tests should continue to pass. Run the CMS/presenter/player journey with
   the repaired build. Add diagnosable pending-age/claim progress without
   logging credentials or treating legitimately future retries as failures.

A wider `timestamptz` conversion is a possible later design, but requires an
explicit migration for existing mixed historical values and aligned readers,
writers and comparisons. It is not a safe one-line column-type change.

## Acceptance boundaries in the quoted claim

Current presenter and receiver code implements optional microphone/captured
audio, policy-filtered subscription and audio cleanup; physical sound and its
cutoff were not tested here. The source supports multiple frozen receiver
targets and capacity bounds; one player does not establish fan-out quality or
capacity. No recording implementation was found in CMS/Backend/player/Media;
the v1 contract explicitly excludes it. Other local pipeline results need
their exact artifact/runtime evidence before any broader acceptance claim.

The original reproduction container was stopped and automatically removed; its
database was ephemeral. This diagnosis did not change application code. The
later focused implementation and Docker-backed API tests are in the linked fix
report. Existing unrelated QA/skill edits were preserved.

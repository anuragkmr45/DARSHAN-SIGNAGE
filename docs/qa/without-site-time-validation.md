# Validation of release-01 without protected site-time

Date: 2026-12-01. Branch: `codex/release-01-without-site-time`.
Base: `0ae597ee2d43c1b49e8b1aef6afaf14802ddf970`.
Decision: **source-only candidate**, not staging or production qualification.

The application runtime no longer depends on protected site-time admission.
Take Down/default restoration, Live renewal, emergency behavior, identity and
signed authority protections remain. Native OS clock maintenance is still needed
for certificate validity, request timestamps and schedule windows.

## Executed checks

| Check | Result | Observed evidence |
| --- | --- | --- |
| Player `npm run build` | PASS | Main, renderer and asset compilation; no installer packaging |
| Backend `npm run build` | PASS | TypeScript and alias resolution |
| Backend `npm run test:unit -- --maxWorkers=1 --minWorkers=1` | PASS | 49 files, 304 passed, 1 opt-in test skipped |
| Backend database/route suites | PASS | 91 tests in 8 suites: pairing, signed telemetry, atomic withdrawal, reservations, outbox, bootstrap, S3 and pg-boss processing recovery |
| Backend Live, UTC command and authority reconciliation suites | PASS | 73 tests: Live 47, command UTC 18, authority 8 |
| Backend completion/revocation/heartbeat suite | PASS | 17 tests: actual PostgreSQL/Fastify, exact receipt replay, concurrent completion, rollback, signed Take Down and heartbeat, expired/revoked credential denial, explicit disabled time endpoint |
| Backend `npm run screens:dry-run` | PASS | All 12 steps using owned PostgreSQL/MinIO and loopback API/WebSocket |
| Player full `npm run test:unit`, first run | FAIL | 760 passed; one new test expected null instead of the store's documented undefined absence value |
| Player pairing-completion suite after correcting that assertion | PASS | All 22 tests; no product behavior changed for this correction |
| Player `npm run test:integration` | PASS | All 36 tests, including signed ordinary authority, Take Down/default restoration and pairing |
| Player `npm run test:fault` | PASS | 23 fault tests plus 39 authority/cache/command regressions |
| Media `npm test` | PASS | 122 passed, 10 opt-in tests skipped, 0 failed |
| `git diff --check` | PASS | No whitespace errors |
| Installed Windows upgrade/playback/reboot and native continuity | NOT RUN | No Windows machine used for this branch |
| Five/six-VM deployment, mixed-version upgrade/rollback, fleet/soak | NOT RUN | No deployed services or release packages changed |
| Production activation | NOT RUN | Source branch only |

The full Player unit suite was not repeated after the one assertion-only fix;
the complete affected 22-case suite was rerun successfully. There are no known
unresolved failures from these source checks. Skipped tests remain unqualified.
Local mocks, loopback API behavior and SQL fixtures do not prove visible playback.

## Fixture boundaries and resolved setup failures

Used local Ubuntu and cached Node 20.20.2. Dependency trees were copied from the
existing checkout; package manifests and lockfiles were unchanged and no packages
or container images were downloaded. No production environment file was copied.

Two disposable containers were created specifically for these checks:
`darshan-without-time-pg-20261201` (cached `postgres:15-alpine`) and
`darshan-without-time-minio-20261201` (cached
`minio/minio:darshan-14cea493d9a34af32f524e53`). Both were bound only to loopback,
with capped memory/CPU, temporary storage and test-only credentials. The existing
five local containers were not changed. PostgreSQL test reset was scoped to the
owned `darshan_without_time_test` database; all 77 migrations applied.
The Live suite created and removed its own additional test database/schema.
Fixture private keys and the protected ordinary-authority witness were temporary.
Both owned containers and that temporary CA/witness directory were removed after
validation; the existing containers remain running.

Earlier setup attempts failed because required unit environment variables were
absent, the Live fixture expected a different loopback port, or the newly created
ordinary-authority witness did not yet have its required root ownership. These
were corrected only in owned fixtures; application guards were not relaxed to
make tests pass. The added signed-empty assertion was corrected from `none` to
the actual protocol value `empty`; the whole 17-test receipt suite then passed.

Runtime source scans show no application callers of the protected site-time
reader or extra database/site clock probe. Retained standalone validators and
historical provisioning scripts are not runtime prerequisites. CMS, migration
history, Live player coordinator/receiver lease, production renderer, and the
Live media client remain unchanged from the base commit.

## Reproduction commands

Use the isolated worktree, Node 20 and its existing dependencies. Component-local
commands used:

```text
# darshan-player
npm run build
npm run test:unit
node_modules/.bin/mocha --config .mocharc.json --spec test/unit/services/pairing-completion.test.ts
npm run test:integration
npm run test:fault

# darshan-server
npm run build
npm run test:unit -- --maxWorkers=1 --minWorkers=1
npm run test:db:reset
node_modules/.bin/vitest run --maxWorkers=1 --minWorkers=1 <selected suites below>
npm run screens:dry-run

# darshan-media
npm test
```

Backend test configuration used `NODE_ENV=test`, explicit dummy JWT/S3 credentials,
a dedicated loopback PostgreSQL URL, `DARSHAN_SITE_TIME_CONFIG` pointing to a
nonexistent owned fixture path, and a temporary signing CA. There was no site-time
policy/collector. For opt-in suites, `SITE_TIME_PAIRING_PG_TEST=1`,
`TAKE_DOWN_COMMAND_UTC_TEST=1` and `TAKE_DOWN_AUTHORITY_SQL_TEST=1` were set.
`DARSHAN_LIVE_TEST_PG_PORT` matched the owned dynamic port. Only the completion/
negative-authority suite enabled `DARSHAN_PLAYBACK_AUTHORITY_FILE` with its actual
protected witness and matching database epoch. Never point reset/dry-run commands
at an existing site database.

Selected Backend suites:

```text
src/routes/device-pairing.test.ts
src/routes/device-telemetry-auth.test.ts
src/routes/live-runtime.test.ts
src/services/playback-withdrawal.test.ts
src/services/playback-authority-reconciliation.test.ts
src/services/command-lifecycle-utc.test.ts
src/services/outbox-dispatcher.test.ts
src/routes/schedule-reservations.test.ts
src/runtime/bootstrap.test.ts
src/s3/index.test.ts
src/jobs/media-time-recovery.test.ts
src/routes/device-pairing-time-replay.test.ts
```

## Local log references

Logs are local development evidence under `/tmp`; they are not a signed release
manifest. Times below are log modification times in UTC, not physical qualification
timestamps. Failed initial runs are identified above rather than counted as passes.

| Log path | Last written UTC | SHA-256 |
| --- | --- | --- |
| `/tmp/darshan-no-time-player-build.log` | 2026-12-01T10:35:04.396504+00:00 | `2b3e8db0f6220f45ec9caec47efe901f29d388b488615cde5168d6f8e71dae6d` |
| `/tmp/darshan-no-time-server-build.log` | 2026-12-01T10:35:04.636511+00:00 | `168a19478ec53e54528368182600e578cd418ba15322768c9811246cf5cd7d4c` |
| `/tmp/darshan-no-time-server-unit.log` | 2026-12-01T10:29:45.219351+00:00 | `61f6acecbfc966fdd552d610bd504bb8ed026ea9be9588561e3afa06f2dabf11` |
| `/tmp/darshan-no-time-server-integration.log` | 2026-12-01T10:32:35.739805+00:00 | `59623d912ce29f2a8d7bc7028072fb9f769949d1c50f1fcc6145d663953dd41d` |
| `/tmp/darshan-no-time-server-live-command.log` | 2026-12-01T10:34:05.191638+00:00 | `49ecbbd331d2688a8ce57db6840d09da642255f1e15afbdeca76e05927dee33d` |
| `/tmp/darshan-no-time-server-replay.log` | 2026-12-01T10:35:39.596610+00:00 | `5127ff99eb68a693979d7fd225e96077db1b9e611c7be501663251788581f0a4` |
| `/tmp/darshan-no-time-server-screens.log` | 2026-12-01T10:34:56.726263+00:00 | `9d2714a8ec4ee6ea3a923bdb5a76a0471d4a3ccf72d4457f50c36a9839a677db` |
| `/tmp/darshan-no-time-player-unit.log` | 2026-12-01T10:30:24.288608+00:00 | `a21dacd44304acec95bcfeef76ed6b879ab8b3b2557c7d347895871de3019790` |
| `/tmp/darshan-no-time-player-pairing-unit.log` | 2026-12-01T10:33:14.634039+00:00 | `570fec0b1cc8693aac3e95de764412a741f941e3e1a34cf2aac767a33f709faa` |
| `/tmp/darshan-no-time-player-integration.log` | 2026-12-01T10:32:23.046402+00:00 | `5b818e7ec80e3fce4b2b9975ec9897f0383c39e39c11e924053166288e5512f6` |
| `/tmp/darshan-no-time-player-fault.log` | 2026-12-01T10:34:27.962356+00:00 | `0edaabed041dc3eec098626f6f43bad13856b4452cfe691dde72962370e25093` |
| `/tmp/darshan-no-time-media-tests.log` | 2026-12-01T10:23:47.598558+00:00 | `1f60aa7903b29ae41788b844173ab841e06391d68f0212ad0dca945a874f9066` |

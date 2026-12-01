# SSO removal validation — 2026-12-01

Branch: `codex/release-01-without-site-time`, changes after
`9ac6efc67db4fa6a0ee310ff928e5c3c4613102c`.

The active CMS router and Backend registrations already excluded SSO. This
change removes the unused page, client, types, route/repository implementations,
endpoint constants, permission metadata option and obsolete positive SSO API
report actions. Current feature contracts and the mutation inventory are aligned.
Local email/password authentication remains available. Historical migration
files and `sso_configs` storage remain; the read-only legacy-secret deployment
preflight is retained. No database cleanup or deployment gate bypass was added.

| Check | Result | Evidence |
| --- | --- | --- |
| CMS `npm run build` | PASS | Vite build and bundle budget; entry JS 218.5 KiB / 69.7 KiB gzip |
| CMS `npm run test:unit -- --maxWorkers=2 --minWorkers=1` | PASS | 339 tests, 56 files |
| Backend `npm run build` | PASS | TypeScript compilation and alias resolution |
| Backend `npm run build:production` | PASS | Clean production runtime and CLI compilation using Node 20.20.2 |
| Backend auth and admin route suites | PASS | 15 tests, real disposable PostgreSQL database; local login/session/logout, authenticated and anonymous SSO 404, permission metadata, retained API-key and webhook behavior |
| Backend focused unit suites | PASS | 19 tests: login throttling, production command contracts, Live authorization |
| CMS SSO browser checks | PASS | Two Chromium cases: ADMIN and OPERATOR; no SSO navigation, direct route is not-found, no SSO API requests |
| CMS existing admin guards browser case | PASS | One Chromium case |
| CMS existing broader admin surfaces case, first run | FAIL | Dynamic import of `AuthenticatedAppShell.tsx` failed on later `/requests` navigation; SSO assertions had already completed |
| Same broader admin surfaces case, rerun | PASS | One Chromium case; no application change made to address the transient module-load failure |
| Compiled output and source scan | PASS | No SSO page/client or compiled Backend route/repository; legacy preflight CLI remains; API catalog no longer advertises SSO |
| `git diff --check` | PASS | No whitespace errors |
| New deployment archives / Windows installer / site deployment | NOT RUN | This task changes source and generates local validation builds only |

Initial standard builds and CMS units used the existing Node 22.23.2 installation.
Backend production compilation, Backend route/unit checks and browser commands
used the existing Node 20.20.2 installation. No dependencies were downloaded.

## Test isolation and commands

Backend fixtures used an owned, loopback-only, temporary PostgreSQL container
`darshan-sso-removal-pg-20261201`, with cached image
`darshan-retained-postgres:aae6554de426`, limited to 1 CPU / 512 MiB, and database
`darshan_sso_removal_test`. The standard test reset applied the managed migration
history only to that disposable database. It was removed after the checks. The
five pre-existing local containers were not changed.

With that test-only environment, the exact focused test commands were:

```bash
node_modules/.bin/vitest run src/routes/auth.test.ts src/routes/admin-ops-contracts.test.ts --poolOptions.threads.singleThread
node_modules/.bin/vitest run --config vitest.unit.config.ts src/routes/auth-throttle.test.ts src/deployment/production-command-contracts.test.ts src/rbac/live-authorization.unit.test.ts --poolOptions.threads.singleThread
```

CMS used an owned Vite server on `127.0.0.1:40591`, mocked API responses and the
existing Chromium installation. The focused browser command was:

```bash
E2E_BASE_URL=http://127.0.0.1:40591 node_modules/.bin/playwright test tests/admin-stabilization.e2e.spec.ts --grep 'omits SSO navigation'
```

Full local logs, the fixture runner, initial failure context/video and subsequent
results are retained at `/tmp/darshan-sso-removal-20261201/`. This is a local
temporary evidence location, not a distributable deployment package.

No Player, Media, authentication implementation, migration SQL or bundle scripts
were changed. Existing signed archives and Windows files were not regenerated.
Backend and CMS packages must be rebuilt from the resulting source before this
removal is included in a deployment handoff. This does not require a Windows EXE
rebuild solely for SSO, and does not qualify Take Down, Live, physical playback,
single-VM capacity or production deployment anew.

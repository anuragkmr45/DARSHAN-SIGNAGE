# Take Down reliability checkpoint — 2026-11-28

**Latest completion-audit follow-on:** scoped native Windows11 QA and cleanup are preserved under candidate fc7e144/dbf4256. Subsequent source audit found Queue saved/refresh-failed/audit-null handling and player hung-disposal/legacy clock gaps. CMS correction8890e7d passed39 affected browser/318unit/build; backend coverage52c3377 passed the actual cap/prune/fresh-API receipt chain and two publishing/review lock races, plus204unit/build. Player0b9da82 has40focused/build/29integration/22fault+38authority passes and independent review; fullunit aborted134 at the768MiB heap cap and remains unpassed. New player source requires renewed SSH authentication and packaged Windows revalidation and is not qualified by the older native pass. Remaining cases/explicit requirement scopes are in [the completion audit](../qa/take-down-completion-audit-2026-11-28.md). Whole-goal/release acceptance and original Linux identity recovery remain incomplete.

Implementation source checkpoint: `520eb9a90e682021a92c6ab71482bde3e4a76102`, branch `codex/take-down-reliability`, in the authorized isolated worktree. No deployment, push, merge or production access occurred. The whole Goal is not complete.

## Historical developer evidence (superseded where dated below)

| Surface | Verified local result |
| --- | --- |
| Server | 204 unit tests; final media/default packet46; build, production/CLI build and scripts typecheck passed |
| Withdrawal/database | 28 affected tests including0/1/8/9/10/12/20/100/101/4682/5000 recipient cases;75-migration worker/deletion/upgrade packet19 passed |
| Player | 604 unit tests,15 integration tests,22 original +23 composed fault tests, build passed; exit markers verified |
| CMS | 318 unit tests, build/budget,34 latest browser cases including all25 Screens cases passed |
| Actual CMS/API journey | One real-backend SPA withdrawal/repair/navigation journey passed on a random75-migration database; DB/JWT cleaned up |
| Recovery/monitoring | Actual isolated database dump/restore with protected external generation; Prometheus rules, scrape validation and local synthetic notification delivery passed |

These are separate source checkpoints and scoped tests, not one native or production fleet run. Full CMS TypeScript still exits2 for120 existing diagnostics, compared with125 in the read-only baseline; zero introduced diagnostic blocks. Human QA statuses remain unchanged. Exact failures, corrections, commands and scope are retained in the loop ledger and specialist progress files. Machine-readable evidence: `docs/qa/take-down-developer-evidence-2026-11-28.json`.

Take Down is a hybrid: realtime messages wake REST command/control/snapshot reads, with heartbeat/polling and durable repair recovery. Withdrawal commit, dispatch, control acceptance, renderer observation and replacement readiness remain distinct. Missing/offline/legacy/unknown targets cannot become confirmed from a generic command ACK.

Windows code registers a normal player launch as a per-user login item. It starts after that user's Windows login when registration is enabled; it does not configure pre-login service startup or auto-logon. Paired identity is validated before playback; pending/missing identity shows pairing/recovery. Production/QA uses kiosk output on the saved unambiguous pinned display or primary fallback. A persisted new-protocol watermark requires fresh authority after restart. Installed Windows11 behavior was inspected on frozen fc7e144: automatic launch after login was delayed about33 seconds, and the supplied host returned to blue after actual sleep/wake. Current0b9da82 player changes require new native execution.

## External prerequisites still required

- Reauthenticated Windows SSH and a new package/full-unit/native run for current0b9da82. Historical Windows11 NSIS qualification does not cover later source.
- Windows10 qualification, successful installed executable path containing spaces, and remaining native physical/fault matrix; historical Windows11 install/upgrade/autostart/suspend evidence is retained.
- Representative six-role/fleet qualification: per-target1/8/9/10/12/20 mixed conditions, measured stop/readiness/boundary/offline timing, fault/soak and approved capacity profile. Local SQL cardinalities are not those measurements.
- Approved site legacy inventory/canary, all-node witness distribution/recovery, packaged old/new compatibility and deployed OBS scrape/notification receiver verification. Production actions remain outside current authorization.

## Local certificate test incident requiring recovery input

A failed integration fixture reused a configuration singleton and wrote synthetic certificates under `/home/hexmon/.config/darshan-player/certs`. The private key is unchanged. Prior `client.csr`, `client.crt`, `ca.crt`, `cert-meta.json` contents cannot be established/recovered from known local backups/logs/fixtures. No unknown identity files were removed during investigation. Test teardown and a pre-construction temporary-path guard now prevent recurrence; guarded pairing3/3passed.

Recovery requires the original backup location or an explicitly identified, approved backend/device for local certificate renewal. No recovery or production renewal has been attempted. This incident is not hidden by passing test results.

Next action: obtain the Windows QA environment/operator and local certificate recovery information, then execute the remaining gates without changing historical QA results or marking the whole Goal complete prematurely.

## Current76 backend follow-on (after a48bd14)

Additive0074 derives current-target query eligibility, retaining the parent-generation guard and audit/history. Actual retained selector red1001 visits/3042 hits → green2 visits/22 hits; the11-case migration/worker/query packet,30 ordered action/reference/emergency cases,1 shared-endpoint retry/cap fairness case,39 legacy writer/receipt cases and8 strict subset cases passed. Server204unit/build/production-CLI/scripts typecheck passed. Required actual API dryruns: screens12/12, schedule8/8, emergency10/10 on an isolated fresh database. Earlier cross-script emergency409 correctly rejected an unsupported fixture screen. Descriptive capped-fixture evidence does not approve capacity/retention/soak. Exact overlap result and cleanup are in dated JSON/loop ledger.

## Mounted caller evidence follow-on

Three newly identified controlled-browser caller gaps passed together3/3 in13.1s: successful MediaLibrary upload refreshes warmed library/picker; direct Composer drop verifies exact upload/stages attachment/refreshes picker; LIVE admin STOP/ENABLE retains actual revision and STOPPING state. No product source changed. Exact tested source hashes and scoped evidence/cleanup are in dated JSON; owned dependencies/temp/browser artifacts removed. Windows matrix now links historical per-stage native evidence without changing human status rows or qualifying the current player. SSH control socket is still absent; user-authenticated reconnect requested.

## External access blocker — three consecutive no-progress goal turns

After the substantive3-case CMS checkpoint5fbf0d5 and cleanup, three consecutive goal turns revalidated the same absent Windows SSH control socket/authentication requirement. Direct BatchMode reached the trusted host but returned255 Permission denied; both known task control sockets are absent. No live runner/session/job is being treated as a verified wait. The remaining required current-player full-unit/package/native gates cannot run on the constrained Linux host under the user's resource limit. Representative hardware/approved capacity, site compatibility/restore/monitoring evidence and original identity recovery authority remain unavailable as enumerated in the completion audit.

Blocked threshold is satisfied; Goal is being marked blocked, not complete. Reconnect the requested SSH master at `/tmp/darshan-windows-qa-recheck-20261128/control.sock` and keep the Windows desktop signed in/unlocked to resume current-player packaging/full-unit/native testing. Source, regression evidence and cleanup are preserved; only the pending0700 reconnect reservation remains. No new execution pass or identity restoration is claimed.

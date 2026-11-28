# Take Down reliability checkpoint — 2026-11-28

**Latest native follow-on:** frozen player candidate `fc7e144` passed Windows build,612 unit/9pending,29 integration,22 fault and38 authority tests; CMS11 browser/318 unit/build-budget passed. Actual installed NSIS upgrade/pairing retention, reboot/login autostart, fallback Take Down/default/standby, corrected offline expiry/recovery, PDF, video/audio withdrawal, screenshot, renderer crash and Modern Standby recovery passed on one Windows11 host. Backend process-kill durability passed11/11. Windows and owned Linux QA cleanup passed; source and evidence are retained. See machine-readable evidence and `../environments/player-windows-ssh-validation.md`. Windows10/fleet/soak gates and the original Linux identity recovery remain unresolved. The historical source checkpoint below is preserved and is not current whole-goal completion.

Implementation source checkpoint: `520eb9a90e682021a92c6ab71482bde3e4a76102`, branch `codex/take-down-reliability`, in the authorized isolated worktree. No deployment, push, merge or production access occurred. The whole Goal is not complete.

## Current developer evidence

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

Windows code registers a normal player launch as a per-user login item. It starts after that user's Windows login when registration is enabled; it does not configure pre-login service startup or auto-logon. Paired identity is validated before playback; pending/missing identity shows pairing/recovery. Production/QA uses kiosk output on the saved unambiguous pinned display or primary fallback. A persisted new-protocol watermark requires fresh authority after restart. Installed Windows behavior has not been inspected here.

## External prerequisites still required

- Windows build environment, or Wine prerequisite for Linux NSIS packaging. The unchanged packaging probe exited1 with `wine is required`; no installer exists. Partial QA app.asar is diagnostic only.
- Native Windows10/11 install/upgrade/reboot/login-autostart/suspend/file-lock and physical-output evidence, bound to a frozen executable/config hash.
- Representative six-role/fleet qualification: per-target1/8/9/10/12/20 mixed conditions, measured stop/readiness/boundary/offline timing, fault/soak and approved capacity profile. Local SQL cardinalities are not those measurements.
- Approved site legacy inventory/canary, all-node witness distribution/recovery, packaged old/new compatibility and deployed OBS scrape/notification receiver verification. Production actions remain outside current authorization.

## Local certificate test incident requiring recovery input

A failed integration fixture reused a configuration singleton and wrote synthetic certificates under `/home/hexmon/.config/darshan-player/certs`. The private key is unchanged. Prior `client.csr`, `client.crt`, `ca.crt`, `cert-meta.json` contents cannot be established/recovered from known local backups/logs/fixtures. No unknown identity files were removed during investigation. Test teardown and a pre-construction temporary-path guard now prevent recurrence; guarded pairing3/3passed.

Recovery requires the original backup location or an explicitly identified, approved backend/device for local certificate renewal. No recovery or production renewal has been attempted. This incident is not hidden by passing test results.

Next action: obtain the Windows QA environment/operator and local certificate recovery information, then execute the remaining gates without changing historical QA results or marking the whole Goal complete prematurely.

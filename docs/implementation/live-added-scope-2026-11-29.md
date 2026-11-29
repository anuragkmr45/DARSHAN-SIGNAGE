# Added scope for the existing Take Down goal

User instruction preserved below; supplements the original plan without replacing its acceptance conditions. Existing goal identity/budget unchanged; no goal-field mutation was requested through an unsupported API.

Update the working plan for the CURRENT ACTIVE GOAL with the instructions below, then continue implementation immediately.

We have limited time. Accelerate the current lap and the remaining goal through parallel work, small fixes and targeted testing. Preserve correctness and required release checks.

CONTINUE THE EXISTING WORK
- Read the active goal, current lap, outstanding tasks, current changes and latest test evidence.
- Preserve completed work, existing acceptance conditions, goal identity and budget. Do not restart discovery or recreate the goal.
- Continue in the existing isolated goal branch/worktree. Keep all implementation, tests and documentation on that branch; leave release-01 untouched.
- Incorporate this scope into the existing plan/checklist using supported tools. Do not claim to have changed persisted goal fields unless that operation succeeds.
- Finish the current lap’s essential outstanding work, then proceed directly to the remaining fixes.
- Reuse valid evidence. Repeat investigation or testing when changes, failures or unresolved concerns justify it.
- Avoid unrelated refactoring and repeated plan-only reviews.

ADDITIONAL LIVE FEATURE SCOPE
The audit baseline was release-01 at a706834. Verify each finding against the current goal worktree; some fixes may already exist. Do not overwrite or duplicate them.

1. Receiver recovery:
   Expired media admissions can remain ACTIVE in the backend, leaving the player retrying a permanently revoked identity. Reconcile the old admission, confirm exact teardown, then create a fresh admission and participant identity. Coordinate backend/player compatibility; preserve tombstones and protection against another runtime using copied credentials.

2. Presenter reconnect:
   Disconnect during an in-flight renewal can lose the reconnect attempt. Queue or retry ticket acquisition after renewal finishes. Preserve lease/window deadlines and cancel queued work on Stop, logout, disposal or attempt replacement.

3. Video health:
   Separate renderer heartbeat, first-frame evidence and ongoing media health. Do not treat a healthy static slide or low-frame-rate screen share as failed video solely because no new frame arrives.

4. Cache validity:
   Clearing cache must invalidate fallback readiness. Deleted or corrupt files must never remain reported as READY.

5. Upcoming fallback protection:
   Restore cache protection and validate files when a previously prefetched schedule becomes current or next.

6. Presentation pagination:
   Correct handling of the server’s pagination.total response. Verify 101/201 presentations, later-page selection and page-fetch failure.

7. Superseded authorization callbacks:
   Reject stale operation revisions without revoking newer valid admissions. Genuine permission loss, Take Down and expired windows must still revoke access.

8. Historical media recovery:
   Accept authenticated historical death proofs only when they match the recorded old media instance exactly. Preserve replacement instances, replay protection and capacity fencing.

9. Production “Upgrade player” restriction:
   Implement a supported production capability path after runtime fixes pass. Preserve production mode, signed capability reports, TLS and capability withdrawal when disabled. Do not bypass backend eligibility checks.

10. Polling:
    Reduce aggressive idle discovery through bounded polling/backoff and jitter while preserving timely scheduled starts, realtime wakeups and active renewal deadlines.

11. Deployment and rollback:
    Validate Live configuration before service restart. Preserve security checks. Test Take Down → confirmed ordinary/default playback → disable Live, including retained compatible schema/protocol support.

12. CMS updates:
    Fix related Live source/fallback/status refresh behaviour without requiring a hard page reload. Preserve drafts and frozen approval data.

EXECUTE FOUR LOOPS

LOOP 1 — REPRODUCE AND FIX IN PARALLEL
Use backend/media, Windows-player and CMS specialists where available.
Assign explicit file ownership so agents do not overwrite shared files.
Convert existing reproductions into permanent tests expecting correct behaviour.
Implement independent fixes concurrently and cross-review them.

LOOP 2 — INTEGRATE AND CHALLENGE
Connect backend, media, player and CMS fixes.
Test actual PostgreSQL/API/controller flows, protocol compatibility, delayed callbacks, response loss, duplicate requests and worker restart.
Verify that recovering one receiver does not interrupt healthy receivers.
Prepare Windows and real-media testing while implementation continues.

LOOP 3 — PACKAGED WINDOWS AND REGRESSION
Use the packaged production-mode player against the six-role test deployment: CMS, server, data, media, OBS and Valkey.
Test 1, 9, 10 and 25 receivers and the configured rejection above 25.
Cover partial network loss, presenter renewal contention, Start/Stop/Take Down, emergency takeover, cache clearing/corruption, successive schedules, restart, close/reopen, sleep/resume, monitor changes, microphone and shared audio.
Verify ordinary/default/offline playback, pairing, screenshots and reporting.
Run required builds, player unit/integration/fault suites, backend database/route tests, CMS browser tests and real-media/SFU tests. Parallelize independent suites.
Do not count skipped tests or mocked media as physical Windows verification.

LOOP 4 — RELEASE READINESS AND AUTHORIZED PILOT
Prepare artifacts, preflight checks, rollback instructions and evidence.
Where deployment is already authorized, expand through one pilot → small group → 9/10 screens → 25 screens.
Run soak testing alongside pilot observation. Stop expansion on correctness failures.
Do not infer new permission for production deployment, reboot, process termination or destructive tests.

LEARN FROM EVERY LOOP
Use:
reproduce → failing regression test → smallest fix → focused verification → affected prior regressions → review.

Maintain one concise issue ledger: trigger, expected behaviour, cause, fix, test evidence and remaining risk.
Add newly discovered related failures to permanent tests.
Update relevant AGENTS.md guidance, contracts, runbooks and QA trackers alongside each fix.
Run focused checks during development and all required checks on the integrated candidate. Avoid repeating unchanged passing suites without a reason.

AUTONOMY AND COMPLETION
Continue implementation within existing permissions without routine confirmation.
Ask only for genuinely missing access, a consequential unresolved product decision, or an action requiring new authority. Continue independent work while waiting.
If Windows/SFU access is unavailable, complete all feasible work and report the exact missing verification; do not claim production readiness.
Keep progress updates brief: current lap, completed fixes, test results and next blocker.
Mark the goal complete only when its original and added acceptance conditions are supported by evidence.

Start by reconciling this with the current lap, assign the parallel work, and perform the next concrete implementation step. Do not stop after presenting another plan.

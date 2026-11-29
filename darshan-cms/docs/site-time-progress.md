# CMS offline site-time progress — 2026-11-29

Scope: Pair Device / Recover Screen operator UI, preserving the existing pairing permissions, API session ownership and freshness transport. No protocol eligibility/credential bypass, automatic write replay, physical synchronization or native-player completion claim.

Verified production path: Screens derives the selected recovery object from current list data; the modal previously initialized its form on whole-object changes and overwrote edited name/location after code generation. HTTP503 `TIME_SYNC_REQUIRED` previously produced a generic transient error toast without persistent in-dialog reason or bounded retry state. The actual backend response contract is `services/site-time-health.ts` (`details.time_health`, schema1, `retry_after_ms`). Diagnostic GETs remain separate reads; no invented polling endpoint was added.

Implementation: schema/code/status-aware error parser; actual reason/source/status/UTC accuracy displayed; relative1–30second retry gate, explicit action retry only; same-screen draft preservation; generated code updates only its own field. Invocation-owned modal origin/session guards suppress stale local success/errors after close/reopen, identity switch or disposal. Global committed-write freshness remains generation-fenced.

Executed local evidence (Node20.20.2, heap512MiB, one worker, existing browser cache):

- Controlled mounted RED: two new `site-time` browser cases failed with missing in-dialog status on old modal, exit1. `/tmp/darshan-site-time-qa-20261129/cms-site-time-red.log`.
- Parser unit:3/3 PASS,696ms, exit0. `./node_modules/.bin/vitest run src/lib/siteTimeWait.test.ts --minWorkers=1 --maxWorkers=1`; `cms-site-time-unit.log`.
- Controlled mounted GREEN:2/2 PASS,14.2seconds, exit0. `./node_modules/.bin/playwright test tests/screens.e2e.spec.ts -g 'site-time' --workers=1 --timeout=15000`; `cms-site-time-green.log`. Assertions cover retained approval code/name/location, actual backend reason/source/unknown UTC, no automatic POST, explicit retry, recovery retry and canonical refresh preserving dirty details.

Additional held-response origin regression execution is recorded below when terminal. Full unit/build/affected Screens suite are pending lead-serialized integration; no full-scope acceptance or original external gate is closed by these controlled fixtures. Dependencies were restored offline by the lead; retain until integrated gates/authorized cleanup. Raw logs are task temporary evidence, not yet a permanent archived stdout artifact.

- Held503 close/reopen browser regression:1/1 PASS,8.4seconds (case3.5seconds), exit0. `./node_modules/.bin/playwright test tests/screens.e2e.spec.ts -g 'site-time response from closed' --workers=1 --timeout=15000`; `cms-site-time-origin.log`. It waits for original mutation settlement (new confirm enabled), verifies no stale wait/toast and retains the reopened draft. This additional origin guard test was run against the new source; it is not claimed as an independently observed old-source RED.

Focused source review and `git diff --check` passed. CMS source frozen pending lead review and serialized affected/full gates; no runtime/dependency cleanup performed while integration still needs them.

Lead-serialized integrated gate update: full CMS unit suite340PASS reported by lead on2026-11-29 (includes these3 new parser cases plus prior337). Full build was in progress at that report; no build success inferred. Focused browser evidence remains the2+1 mounted controlled cases above; full affected Screens suite is still pending unless separately recorded.

Lead confirmed serialized CMS build39241 terminalPASS/exit0 after full340 unitPASS. This records the reported integration gate; the two-case+one-case browser scopes remain unchanged. No further CMS production edits or additional full suite runs performed.

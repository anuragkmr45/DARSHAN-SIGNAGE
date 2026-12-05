# CMS test-sheet fixes — 2026-12-04, with 2026-12-05 follow-up

Source baseline: release-01, 3e8604b4e5fad73999bb5b58a147bb005d187430. Changes are local working-tree changes; existing signed packages remain unchanged.

Current user scope: address test-sheet issues 1–12. The 2026-12-04 work excluded issue6 and subsequently added points11/12. On 2026-12-05 the user authorized point6's administrator-entered New password plus confirmation workflow, removing misleading temporary wording. This later authorization supersedes the earlier exclusion for that specific existing reset action. Source document: https://docs.google.com/document/d/1OHZPvvvIpF4wXy_0P9v-MXdFm4RrfcbaY9pmvX1G9pY

## Page-by-page outcome

| Issue | Page | Correction |
|---|---|---|
|1|Create Schedule → Select Media|One accessible close control; Upload action has reserved space; Escape restores focus to Add Media.|
|2|Media Library → Upload|Saved but processing is neutral pending, not failed. Transient readiness GETs retry within the original observation bound; Refresh status performs reads only. Genuine FAILED and permission errors remain failures.|
|3|Create Schedule → Layout|Ownership badges wrap within cards, preserving preview aspect. The reported screenshot is the creator's layout picker, rather than the Queue list.|
|4|Create Schedule → Media|Constrained panes and the local Radix scroller's intrinsic-width wrapper; long names and media controls stay within the assigned-media panel at desktop and narrow widths.|
|5|Users → Create New User|Hints, validation and enabled state follow the effective server password policy. Account creators can read only that policy without general settings access. A failed current policy read blocks creation and supports read-only retry, even if old policy data was cached. Edit behavior is unchanged; the separately authorized reset change is point6.|
|6|Operators → Actions → Reset Password|Administrator enters New password and Confirm new password. Exact-target policy and matching validation gate submission; no generated-password display/copy. Credentials clear on dispatch/close/session change, and failed refresh or uncertain response offers read-only recovery without replaying a reset. No reset action is added to the Users page.|
|7|Schedule submission/review → Notifications|Submission notifies eligible other reviewers; approval/rejection notifies the requester when readable. Durable notification row and unread counter share the authorized request transaction. Socket wakeup failure cannot misreport a committed review; repeated review statuses do not duplicate notices.|
|8|Conversations|Readable conversation-member identity projection supplies sender names and mention choices, including a participating departmentless administrator, without widening the generic user directory. Unrelated mention targets retain existing directory restrictions.|
|9|Application sidebar|Authoritative conversation unread count and notifications badge on permitted pages, with private inbox hints, reconnect/REST recovery and no implicit mark-read. Malformed/failed reads do not crash the shell or invent zero.|
|10|Dashboard/Screens → Details|Edit action and close control no longer crowd one another.|
|11|Media Library → Deleted Media|Authorized retained image/video/PDF previews, metadata and unavailable fallback; preview does not restore.|
|12|Media Library → Deleted Media|Exact-name permanent-delete confirmation, Cancel without deletion, record/reference/ownership checks, durable pending cleanup and explicit retry.|

Chat upload follow-through recognizes saved/pending uploads too; they cannot attach as READY. Operators choose the existing media after it becomes READY rather than uploading again.

## Notification transaction details

Candidates are snapshotted before authorization. Their identity IDs enter the existing sorted lock set before session/schedule/request locks. Recipient roles, active state, memberships, schedule/request read permissions and record-scoped approval permission are rechecked through the same transaction. Submission fanout is O(active accounts); large-account performance is not qualified. The durable list/counter remains authoritative when socket delivery is lost.

No migration is needed: existing notifications and counter tables are used. Deploy matching CMS and Backend code together; the new policy and participants read endpoints are required by these CMS flows.

## Verification and retained evidence (2026-12-04)

- CMS production build and entry bundle budget: PASS.
- Full CMS unit suite: 350/350 PASS.
- Full Screens browser suite: 32/32 PASS.
- Full Users browser suite: 12/12 PASS.
- Media Library browser cases: all11 have PASS evidence across bounded runs; intermediate cross-chat failure was fixed and its exact case rerun PASS.
- Layout workflow: focused2 PASS and affected long-filename scheduling flow PASS (1280/1024/390 widths), with inspected screenshots.
- Chat/Notifications browser regression: 22 original cases PASS; new identity case exceeded its default5s observation timeout under concurrent test load, then PASS with an explicit15s test-only budget. No application deadlines changed.
- Backend password-policy route2, chat participant/send/read7, notification eligibility/transaction10 focused unit cases: 19/19 PASS.
- Actual PostgreSQL/Fastify requests: Users13 PASS; complete reservation suite5 PASS on final run. The new notification case proves submit/approve/reject notices, unread counters, repeat-review deduplication, socket-failure survival and notification-persistence rollback of request/reservations. Its multi-request fixture has an explicit20s test-only budget after a parallel-load5s harness timeout; final full reservation run completed all5 cases in3.56s.
- Test database is a dedicated `darshan_cms_issues_20261204_test`, created from schema only over pinned, verified TLS. No staging application data was copied. Existing application database was preserved.
- Backend build/final focused-unit receipt: `.local/cms-issues-20261204/` (final result recorded in RESULTS.json).
- Standalone CMS TypeScript check is NOT PASS: repository compiler configuration and pre-existing type errors remain (including duplicate chat types / older React Query options). The required Vite build and complete unit suite pass; do not substitute that for a clean standalone typecheck.
- Actual deployed-site operator/admin WebSocket delivery, large account/fleet scale and Windows physical playback for this change: NOT RUN. No production deployment, Windows rebuild, signed-package mutation or final ZIP.

Logs: `.local/cms-issues-20261204/`. Browser screenshots/traces: `.local/layout-screen-suite`, `.local/layout-long-name-tests`, `.local/upload-issue-tests`, `.local/upload-cross-chat-final`, `.local/chat-notification-regression`, `.local/users-issue-tests`. Users generated screenshots were copied to `.local/cms-issues-20261204/users-screenshots`; prior tracked baseline images were preserved.

See also [layout detail](2026-12-cms-layout-fixes.md), [upload detail](2026-12-cms-upload-fixes.md) and [chat detail](2026-12-cms-chat-notification-fixes.md).

## Follow-up verification: points11/12

- CMS build and350 full unit cases PASS; Backend build and8 preview/namespace unit cases PASS.
- Real verified-TLS PostgreSQL/MinIO:4 new integration cases and21 existing route cases PASS. Only new UUID-owned fixtures were deleted. Confirmation, object erasure, conditional authorization, shared-key protection, pending storage failure and retry were exercised.
- Real Chromium with controlled API fixtures:10 new feature cases and11 existing Media Library cases PASS; environment classification SIMULATED. Desktop/mobile preview and exact-name confirmation screenshots were inspected.
- Independent review and the then-excluded point6 source-hash preservation checks PASS for the 2026-12-04 follow-up. The later authorized point6 change is recorded below. Existing evidence is retained; new sanitized results append to the same Google Sheet. Actual deployed-site operation remains NOT RUN.
- No schema migration; matching CMS, Backend and worker code are required. Permanent removal retains a harmless audit tombstone and does not claim erasure of backups, object versions or offline player caches.

Details: [preview/confirmation behavior](2026-12-deleted-media-preview-permanent-delete.md), [Backend contract](2026-12-deleted-media-backend.md). Evidence: `outputs/cms-evidence-20261204/evidence/issues11-12-evidence-manifest-r1.json`.

## Follow-up verification: authorized point6 (2026-12-05)

- CMS production build and entry bundle budget: PASS (exit0); full CMS unit suite:352/352 PASS across59 files (exit0).
- Real Chromium with controlled API fixtures:16/16 PASS (nine new reset cases plus seven existing Operators regressions). The environment is SIMULATED; blank1280px/390px screenshots were inspected and contain no credentials. Two focused API-contract unit cases PASS within the aggregate suite.
- Cases cover target-specific policy, failed/malformed policy read and GET retry, empty/weak/mismatched input, Cancel without a write, update-only permission, exact chosen-password body, deterministic denial, committed-reset/read-failed recovery, late close/reopen completion, same-account session changes, malformed success, and server500 after simulated commit with no credential replay.
- Independent frontend review found no remaining blocker after pending-close wording, generation-scoped policy caching and unknown transport/server-error handling were corrected. Existing DeletedMediaDialog source SHA-256 remains `84992642942b239e92a26e7357d78caba5443748e72ced3adc96b819fcc7b772`, preserving points11/12.
- Actual deployed-site reset/login/session behavior remains NOT RUN. No real account was reset by browser automation; no production deployment, signed-package mutation or ZIP was performed.

Details: [operator reset behavior and scope](2026-12-operator-password-reset-point6.md). Execution: `.local/cms-point6-20261205/` (`browser-final.log`, `cms-build.log`, `cms-unit.log`, `api-unit.log`). Frontend receipt: `frontend-results.json` in that directory.

## Actual first-pair follow-up (2026-12-05)

Normal fresh Windows pairing completed and its Screen appeared automatically, but the already-open CMS retained fleet totals0 and an old orphan finding. Fresh authenticated API reads returned total1/online1 and zero orphan records; clock evidence did not show a material skew. The Screens caller now includes fleet summary and pairing diagnostics among the existing realtime hook's fenced REST dependencies. It uses cancellation/reconciliation rather than constructing counts from socket payloads. Pairing Health labels explicitly say **Orphan** certificates/records/heartbeats/commands; zero here is not the total number of issued credentials.

A separate confirmed diagnostic false positive classified the legitimate initial OTP as orphaned before protected completion creates its Screen. List and count now share the same narrow exclusion for an unused, unexpired initial request without canonical certificate, completion or consumed/legacy-unknown history. Issued or consumed missing-Screen identities remain findings even with a newer open OTP. Existing expired/history classification and all authentication, approval, completion, identity and revocation behavior remain unchanged; untrusted device_info is not evidence of issuance.

New regressions cover normal request/approval without premature orphaning, preserved expired/consumed identity findings and one-SPA realtime card/totals/diagnostic reconciliation. After the actual observation window closed, **PASS**:3 focused PostgreSQL/Fastify cases (18 intentionally skipped) in the NEW normally migrated verified-TLS `darshan_pairing_health_r3_20261205_test`; neither actual nor older UAT database was seeded/reset. Existing true-orphan and duplicate-identity cases pass. **PASS**: CMS build/budget and352 units. **SIMULATED**, assertions PASS: all35 Screens browser cases have evidence across the full run34PASS plus one exact rerun. The older manual-count Retry fixture raced the newly correct automatic recovery and was made deterministic with a quiet accepted test socket and a settled-read prerequisite; the first failed log remains. No product deadline changed or unchanged cases repeated. New no-reload reconciliation case passed in the full run. Logs use `r3-pairing-*` under `.local/cms-issues-20261205-r2/`.

The coordinator still owns the matching Backend production build and actual post-update CMS observation; these are **NOT RUN** by this correction. No active Backend, Player, identity or pairing state was replaced or restarted by these tests.

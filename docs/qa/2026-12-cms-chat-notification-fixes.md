# CMS conversation identity and unread fixes — 2026-12-04

Scope: test-sheet issues 8 and 9; issue7 schedule notification creation is handled separately. Temporary-password lifecycle is excluded.

## Measured causes and changes

- Conversation message labels and composer mentions used `/users?page=1&limit=100`. That directory correctly filters an operator's scope, so a departmentless administrator already in a conversation was missing and their sender UUID was shown.
- Added authenticated `GET /api/v1/chat/conversations/:id/participants`. It checks readable/nondeleted conversation and current ban state, then returns only active, nondeleted, current member identity labels (`id`, first/last name, email). It exposes no role-management roster or broader user directory. New-DM and invite directory permission checks are unchanged.
- Conversation and composer fetch this scoped projection with AbortSignal. Existing administrator/peer names and mention choices are available without user-management permission. A current participant mention is accepted by the send route; unrelated targets must still pass the existing directory predicate. Special mentions and conversation write/ban/mute checks remain required. A participant-list failure never falls back to granting broad directory access.
- The application sidebar previously rendered no unread state. Its global conversation observer now reads authoritative list counts on all permitted pages and listens to private authenticated-user inbox refresh hints. It never joins or leaves conversation rooms, changes read position, or trusts an unrevisioned hint as a count.
- Message sends emit a private inbox hint to current members after saving; failure to emit is logged without misreporting the committed message. Reading emits a same-user hint so other sessions reconcile. A 60-second REST interval and reconnect read recover from missed hints.
- Notifications also show an unread badge in the sidebar, using the existing notification count/refresh contract. Unknown/error conversation results do not crash the shell or fabricate a zero count. Collapsed navigation retains accessible unread labels.
- Conversation membership mutations now invalidate participant labels too.

## Upload follow-through

Chat composer and attachment picker recognize a committed upload whose bounded readiness observation ends as saved/pending, not verification failure. The neutral notice tells the operator to choose the existing file when it is READY, without reupload. Pending local queue entries may be cleared. A pending media asset is not attached or admitted as READY. Genuine terminal verification failures still fail.

## Validation

- Browser fixtures use the real CMS application with controlled API evidence: an operator's generic directory contains self only; an existing administrator is correctly named and selectable in the conversation mention list. A separate Notifications-page case shows the conversation unread count without entering chat.
- Unit regression exercises stale-read cancellation after a private inbox hint, unknown/malformed/error count handling, and listener cleanup without room ownership.
- Fastify route regressions exercise authorized operator reads, nonreader, banned, deleted, unauthenticated denial, active-member mention acceptance, unrelated inaccessible mention rejection and post-send private wake.
- These are controlled browser/route checks, not a real two-machine deployment qualification. Real authenticated operator/admin WebSocket delivery and target-site operation remain NOT RUN here.

### Recorded execution

- PASS: `vitest run --config vitest.unit.config.ts src/routes/chat-participants.unit.test.ts --pool forks --maxWorkers 1 --minWorkers 1` —7/7, including saved read receipt despite injected socket failure.
- PASS: CMS focused inbox/notification/hint unit suites —6/6.
- Browser regression:22/23 passed in the combined chat-navigation + notifications execution. The sole new identity assertion exceeded the default5second browser observation budget while source HMR/other tests were active; its final bounded15second observation rerun passed in6.3seconds. No runtime or authority deadline was changed. The earlier isolated two-case execution passed2/2. All six existing notification browser cases passed.
- Browser screenshots inspected: `.local/chat-identity-final/.../operator-participant-name-and-mention.png` and `.local/chat-issue-screenshots/.../sidebar-unread-outside-chat.png` (full exact paths retained in test outputs).
- Supplemental CMS `tsc --noEmit` is NOT PASS: repository config uses `ignoreDeprecations:6.0` with an installed compiler that rejects it; overriding that value only for the read-only diagnostic exposes pre-existing type issues across the application. Required Vite build/unit results are recorded by the main task. No unrelated type cleanup was attempted.

## Real-user follow-up: typing expiry (2026-12-05)

Actual normal CMS UAT showed an operator's typing hint still visible well beyond the server's7second lifetime after the sender left Chat. The source defect is in recipient ownership: a subscription effect cleanup canceled its expiry timers but retained `typingMap`. A changed REST conversation list can replace the subscription lifecycle, permanently orphaning the displayed hint. Disconnect also retained hints, and a disposed listener did not reject late typing events. The exact historical cleanup trigger was not instrumented; the stale UI was captured before this correction.

The recipient now clears both hint state and timers on subscription/session replacement, disconnect and reconnect. Events must belong to a current connected subscription, exclude self, and retain their lifecycle ownership. Renewals own their exact timer; an old timeout cannot clear a newer hint. Server TTL is bounded to7seconds (legacy/invalid TTL falls back to4seconds), so losing a best-effort stop packet cannot leave permanent typing. Sender behavior, chat authorization, message persistence and server rate limits are unchanged. No polling was added.

**PASS:**7 focused unit cases, including4 new hook lifecycle regressions for expiry without stop, TTL bounds, renewal/stop, disconnected/late/disposed events and route/auth replacement. **SIMULATED**, assertion PASS:1 Chromium case using the real current CMS with controlled APIs/socket events, proving metadata-driven resubscription cleanup, actual7second expiry without stop, disconnect cleanup and zero main-frame navigations. Logs: `.local/cms-issues-20261205-r2/r3-chat-typing-focused-unit.log` and `r3-chat-typing-browser.log`; the after-image is retained in the matching browser output. Full CMS build/unit gates and actual post-update two-user UAT remain coordinator-owned; neither is inferred from these focused tests. No browser controlled by the user, active Backend, Player or real message was modified by these tests.

## Real-user follow-up: notification list fallback (2026-12-05)

Actual normal OP schedule submission produced the owner's request notification and changed the header unread count1→2, but an already-warmed Notifications All list remained old. Before-fix evidence: `outputs/cms-issues-20261205-r2/real-user-r3/39-notification-count-list-fallback-mismatch.{png,txt}`. Normal filter navigation then fetched and displayed the request (`40-request-notification-present-filter-read.{png,txt}`), proving the durable row existed; this is a diagnostic read, **not** post-fix acceptance. No browser refresh was used. Backend notification persistence and the list's missing fallback are separate outcomes.

The global unread-count query polled without a socket, while the mounted list had no periodic reconciliation. Notifications now gives its existing signal-owned list query a60second visible-page safety interval, enabled only for a current user. It does not depend on the count changing or install another socket owner, so same-count row/read-status replacements reconcile too. Existing query keys preserve the current page/filter, except the existing server-total page clamp. No writes, navigation, read marking or draft resets are performed by the interval. Existing transport session-generation and QueryClient cancellation ownership remain unchanged.

**SIMULATED**, assertion PASS: a focused Chromium case denies the notification namespace, keeps the unread count unchanged, advances the test browser clock across the real60second interval, and confirms a replacement row on Unread page2 with unchanged selection and zero navigation/API writes. Log: `.local/cms-issues-20261205-r2/r3-notifications-fallback-browser.log`. The test uses controlled APIs/socket failure and clock; it does not establish actual post-update delivery. Final canonical CMS build/unit and actual warmed-list/typing observations are recorded by the coordinator after both source fixes freeze.

### Final frozen CMS validation for these two follow-ups

- **PASS:** one canonical `npm run build`, including entry budget215.2KiB/68.7KiB gzip; one canonical full unit run356/356 across60 files. Logs: `r3-chat-notifications-cms-build.log` and `r3-chat-notifications-cms-unit.log` in the same local evidence directory.
- **SIMULATED**, assertions PASS: six affected existing Chromium flows for phone Chat draft/navigation, notification totals/paging/read, read/list failures, mark-all/filter recovery and stale-counter handling. Log: `r3-chat-notifications-existing-browser.log`. The two new passing cases above were reused rather than repeated.
- Actual post-update two-user typing expiry and warmed-list delivery remain **NOT RUN** by this implementation agent. The before-fix real-user failures remain retained. No user browser, Backend or Player was restarted by these tests, and no real notifications/messages were changed.

### Coordinator's actual post-update two-user observations

The coordinator subsequently used the new normal built CMS cohort at `http://127.0.0.1:5185`, observing JavaScript `index-C7RKx0Hn.js` and CSS `index-DVmf3Ifi.css`. These are actual ordinary account/cookie/API interactions, separate from the controlled browser regressions above.

- **PASS:** the OP Notifications view was warmed empty, then the owner approved the exact owned request `REQ17eb483f846e` without publishing it. The OP's already-open view automatically displayed **Schedule approved**, badge1 and list1 without navigation/refresh. Evidence in `outputs/cms-issues-20261205-r2/real-user-r3/`: `41-new-cms-operator-inbox-warm.{png,txt}`, `42-new-cms-approval-notification-no-refresh.{png,txt}` and `42a-new-cms-approved-no-publication.txt`.
- **PASS:** the owner's already-warmed Notifications list subsequently received the selected real OP mention message3 automatically, with list/badge changing2→3 and no navigation/refresh. Evidence: `45-new-cms-owner-list-updated-no-refresh.{png,txt}`. Both recipient directions now have actual automatic-list-delivery observations; this does not imply every notification type or role combination was tested.
- **PASS:** genuine unsent OP typing appeared to the owner, then cleared within the coordinator's8.5second observation without sending, navigating or refreshing. Evidence: `43-new-cms-genuine-typing-before-expiry.{png,txt}` and `44-new-cms-typing-cleared-without-refresh.{png,txt}`. This verifies visible expiry in that session, not an exact7second instrumentation result.
- The owner's existing PDF schedule draft remained intact. This approval did not publish or qualify Player playback. Whole application, native restart/media pipeline, fleet/soak and production acceptance remain separate outstanding work; these observations do not finalize the overall decision.

## Actual Chat follow-up: Jump control hidden by Composer

The coordinator measured the normal OP Chat at1280×720: Jump's rectangle was approximately `{x:1080.287,y:520,width:146.913,height:36}`, but its exact center hit a **TEXTAREA**. Normal clicking focused the Composer rather than scrolling. Evidence: `outputs/cms-issues-20261205-r2/real-user-r3/46-jump-control-covered-by-composer.{png,txt}` and `46-jump-control-hit-test.json` (`buttonIsActualHit:false`). Normal wheel scrolling to the end cleared own unread1→0 and removed Jump; no Backend unread failure was established.

The button used a fixed `bottom-24` offset against the whole Chat pane, while the later sticky Composer could be taller than that offset and had the same stacking level. A bounded relative wrapper now contains the unchanged message scroll node and Jump sibling, so the button anchors to the message area above the variable-height Composer. The same `messageViewportRef`, scroll handler, smooth jump and read-marker logic remain. Composer, typing, existing moderation layout and drafts are preserved.

**SIMULATED**, assertion PASS: one focused real-Chromium case covers1280×720 and390×844. It uses actual mouse-wheel scrolling, an incoming controlled socket hint, `elementFromPoint` center hit (BUTTON in both), and an ordinary non-forced click. It verifies the button lies inside the scroll area and above the Composer, scrolling reaches the end, the original read POST carries the latest sequence, the unsent draft remains and no main-frame navigation occurs. Log: `.local/cms-issues-20261205-r2/r3-chat-jump-browser.log`; corresponding per-viewport hit JSON and screenshots are retained. **PASS:** one matching final CMS build/budget and356 full unit cases across60 files, logs `r3-chat-jump-cms-build.log` and `r3-chat-jump-cms-unit.log`. Built assets are `index-Dhs1cbPU.js` and `index-DbgtsUrP.css`. Actual new-layout pointer verification remains coordinator-owned at this checkpoint; the earlier actual notification/typing passes remain valid.

**PASS — coordinator's actual final UI:** a fresh normal OP tab loaded those exact assets, scrolled upward, and received the owner's genuine message4. Unread1 and Jump appeared. The button center now hit **BUTTON** at approximately `{x:1092.287,y:421.600,width:146.913,height:36}`. An ordinary pointer click reached the end (`scrollTop346.4`, `scrollHeight678`, `clientHeight331`, remaining0.6pixels), removed Jump and cleared the unread badge without navigation/refresh. No API/auth mocks or forced click were used. Evidence: `47-final-cms-jump-visible-button.{png,txt}`, `48-final-cms-jump-scrolled-read-cleared.{png,txt}` and `48-final-cms-jump-actual.json` under the same real-user evidence directory. The old R46 failure remains preserved. This verifies the Chat action, not Player playback or overall deployment acceptance.

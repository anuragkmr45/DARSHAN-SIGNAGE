# Chat reminders, reactions and deleted-message previews

Source review on 2026-12-07 confirmed the three reported issues:

- Pins were visible only as message badges and inside Details → Pins; nothing rendered above the timeline.
- The React action stored `:thumbsup:` and the reaction chip rendered the stored string literally.
- The restore-administrator deleted-message API returned identifiers and deletion metadata only, although message text was retained for restoration. The dialog could not distinguish the text of several deleted messages.

## Resulting behavior

Pinned reminders now appear in a bounded, scrollable region below the conversation header. Clicking one uses the existing around-message navigation, including the exact thread root/reply route for thread-only pins. Details → Pins shares the same navigation helper. History is not reordered. The existing pin query, realtime hints and canonical mutation updates own freshness.

React now opens six Unicode emoji choices. Previously stored common colon aliases render as emoji, while clicking a legacy reaction removes its exact original storage value. Equivalent legacy/Unicode keys share one chip and count each user once. The chooser cannot add an equivalent reaction the user already owns. Removing a grouped chip removes only that user’s exact original keys, sequentially; the pending operation is single-flight and remaining keys are canceled when the message unmounts or the session changes. No reaction records are rewritten.

The existing audited deleted-message list is still restricted to ADMIN/SUPER_ADMIN with Conversation management authority. It adds at most 1,000 characters of retained plain text, a truncation indicator, original sent/deleted times, sender name, conversation title and attachment names/types. It does not expose attachment bytes, raw object keys or presigned URLs. The ordinary conversation/thread APIs continue returning deleted-message tombstones. Restoring one row uses its existing message ID and existing restore checks; it does not restore all messages.

## Focused validation

- `src/lib/chatReactions.test.ts`: legacy presentation preserves storage keys; new choices contain Unicode, not colon aliases.
- `tests/chat-reminders-recovery.e2e.spec.ts`: pin → top reminder → jump → unpin without document reload; legacy removal and Unicode addition; three distinct deleted previews and restoring only one; HTML-like message text remains literal.
- `src/routes/chat.test.ts`: administrator-only preview, 1,000-character bound, attachment metadata without storage capabilities, unchanged ordinary tombstones and required audit. Requires the normal disposable `_test` database harness; do not run it against UAT/application databases.

Controlled browser tests use a stateful HTTP contract fixture and are SIMULATED. They do not replace the separate actual CMS observations or native Windows Player qualification recorded in the main evidence report.

## Recorded focused results

- Reaction units: **PASS**, 3 assertions/cases.
- Final focused browser run: **SIMULATED**, 6/6 cases passed in 36.6 seconds at the final source, including equivalent-key grouping, pending route cancellation and failed-first removal. Receipt: `outputs/cms-issues-20261205-r2/points19-24-20261207/chat-reminders-browser-final.json`.
- Actual PostgreSQL chat routes: **PASS**, 3/3 focused cases on a new `darshan_doc_points19_24_20261207_test` database migrated through 78 managed migrations with the canonical CA and certificate validation enabled. Existing UAT databases were unchanged.
- The separate newly added login compatibility route case also passed on this disposable database.
- Logs: `outputs/cms-issues-20261205-r2/points19-24-20261207/chat-route-focused-2026-12-07T12-15-41-256Z.json` and `chat-route-focused-2026-12-07T12-16-59-153Z.json`.

- Thread-only pin correction: **SIMULATED**, 1/1 focused browser case passed in 11.4 seconds. Both the top reminder and Details → Pins opened the exact thread reply. Receipt: `outputs/cms-issues-20261205-r2/points19-24-20261207/chat-thread-pin-browser.json`. This is an affected-case extension to the earlier six-case run, not a claim of a new aggregate seven-case run.

## Actual cross-user restore follow-through

The actual owner restored one disposable message and its deleted-content row disappeared, but the other Operator's existing background SPA still displayed its tombstone after ten seconds. This established a missing immediate refresh hint, not a claim that the 60-second history fallback could never update (background polling may defer). The root receipt preserves that failure.

The restore routes committed retained content and audits but emitted no realtime hint. They now publish existing empty-payload message/conversation refresh hints after commit; conversation restore also emits a content-free inbox hint so recipients can rediscover the conversation. The message return contract remains unchanged. An authorized idempotent restore request reissues a safe hint without rewriting content. A failed hint publication logs a warning and preserves the successful committed response, avoiding a misleading failed-write retry.

The existing CMS cache merge rules remain unchanged: consumers ignore event body claims and use canonical permission-checked GETs, canceling older reads through the normal hint refresher. The global inbox-hint handler additionally refreshes administrator deleted lists as described below. Focused unit coverage passed four cases including a held pre-restore tombstone GET and replayed old delete/update events in both directions. Real Socket.IO/HTTP integration verified message restore, idempotent retry, visible canonical history and restored-conversation inbox delivery. The controlled emit-failure route test verified saved content and HTTP200 even when publication throws. Its first run had a test-assertion failure comparing encapsulated Fastify instances; that failed receipt remains, and the corrected payload-only assertion passed.

Focused receipts: `restore-hint-cms-focused.json`, `chat-route-focused-2026-12-07T12-28-21-631Z.json` (three pass, one test-assertion fail), and `chat-route-focused-2026-12-07T12-28-56-162Z.json` (corrected affected case pass). Actual two-user retest is recorded separately by the primary agent after the Backend runtime update.

### Already-open administrator recovery lists

Restored messages also emit the existing content-free inbox hint. Its shared CMS handler invalidates only normal active query observers for deleted-conversation and deleted-message lists through the same cancellation/refetch helper; no new polling interval is introduced. An administrator need not be a member of the restored conversation to refresh an already-open recovery list, and all content still comes from the permission-checked REST endpoints.

- Actual PostgreSQL/Socket.IO affected checks: **PASS**, 2/2, including both throwing post-commit publishers, idempotent retry, empty inbox payload, canonical message-history reads and conversation restoration (`chat-route-focused-2026-12-07T12-31-09-550Z.json`).
- Two independent administrator SPA windows with controlled API/socket transport: **SIMULATED**, 1/1 passed in 10.7 seconds (`restore-two-admin-browser-r2.json`). Only B was restored; both windows retained A/C; releasing the canceled pre-restore ABC GET could not reinsert B.
- The first browser fixture attempt expected a fresh GET on reopening within the application's existing 60-second freshness cache and failed before restoration. It is preserved as `restore-two-admin-browser-r1-fixture-failed.*`. The corrected test ages that cache with the browser clock before the ordinary dialog reopen; it does not add a manual page refresh or alter the product's cache duration.

## Actual final CMS acceptance

The retained normal QA runtime and final production CMS client were tested with the existing SUPER_ADMIN and Operator accounts. Three open views were used: owner, Operator, and a second independent browser tab using the same SUPER_ADMIN account. No business-data reload, fabricated authentication, response substitution or direct business SQL was used.

All three deleted QA messages had readable previews. Restoring only blue B immediately updated the Operator's existing timeline and removed B from the second already-open administrator list. The action plus observation checks took about 1.5 seconds; this is a functional observation, not a latency benchmark. Red A and green C stayed deleted, and the Operator's unsent composer text survived. The draft was then discarded without sending. The earlier missing-hint failure is retained.

Actual pin/unpin changes propagated between both accounts, exact-message navigation worked, and a retained colon alias plus a new Unicode reaction produced one chip with two distinct users. Removing the owner’s legacy key left the other user's count at one.

Final gates: **PASS**, 488 CMS unit tests, CMS production build/budget, Backend build and versioned production compile. Actual receipts and the full source/evidence scope are listed in `docs/qa/2026-12-issues19-24-verification.json`. Native Windows default playback remains separately verified with the unchanged AC1 Player. These results do not establish new Live, fleet, soak or production qualification.

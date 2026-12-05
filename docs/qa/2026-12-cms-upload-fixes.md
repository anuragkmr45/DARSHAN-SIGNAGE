# Media Library post-upload status correction — 2026-12-04

## Reproduced cause

The test-sheet popup corresponds exactly to MediaLibrary's post-commit `waitForMediaReady` timeout. After a successful session completion, the two-minute observation bound raised the same verification pipeline error as a server-confirmed FAILED result. The destructive toast then advised correcting the source and uploading again. A temporarily unavailable readiness GET also aborted that observer. Neither condition proves the saved media failed. The library otherwise refreshed every45minutes, so processing rows could remain stale after the observer ended.

## Change

- Keep the original120second observer bound; no upload, verification or TLS guard is weakened.
- Retry only transient readiness GET failures (408/429/5xx), never create/storage/complete writes.
- Represent an expired readiness observation as `MediaReadinessPendingError`; Media Library shows neutral "Media still preparing", explicitly says the upload is saved, and offers "Refresh status" (read-only library GET).
- Poll visible PROCESSING records every2seconds so they can become READY in the same SPA. Normal lists retain their prior interval.
- Actual server FAILED remains a verification failure. Access denials are not retried as readiness success. READY is never fabricated.

## Validation

- PASS: `npm run test:unit -- --run src/lib/mediaUploadFlow.test.ts`:32tests, including transient503→PROCESSING→READY, processing/unavailable timeout, actual FAILED,403 and account-switch cancellation before further reads.
- PASS: two controlled Playwright cases use real browser file selection/upload controller/XHR and assert exactly one create/storage/complete sequence. Transient status failure reaches READY; slow committed media shows a non-destructive pending notice then read-only refresh shows READY.
- The initial pending browser assertion used an incorrect toast role selector; corrected to the real rendered toast root. No product bypass was introduced.
- Actual deployed-server upload/transcoding performance and actual Windows playback: NOT RUN in this source correction.
- Other shared readiness callers (chat upload attachment/composer) retain their existing UI lifecycle. Their timeout messaging is outside the reported Media Library correction; shared PendingError preserves the "upload saved, do not upload again" explanation.

## Intermediate integrated run

`npx playwright test tests/media-library-ui.e2e.spec.ts`:10/11passed. The existing warmed-library→Chat-picker case hit an intermediate concurrent Chat change (`Cannot access routeConversationId before initialization` in Conversations), before invoking upload. Reported to the lead for correction and affected-case rerun; not attributed to upload and not marked PASS. Its failure snapshot is preserved under `.local/upload-issue-tests-intermediate/`. The two new upload tests passed in this run and are separately rerun with isolated output `.local/upload-issue-tests/`.

Final isolated upload browser run: PASS2/2 (`--output ../.local/upload-issue-tests`). Screenshot review confirms a neutral saved/pending notice next to the Preparing card, then the same card's server-reported Ready state after read-only refresh. These screenshots use a controlled PDF status fixture; no claim that this validates live server transcoding or playable object bytes.

## Final affected cross-Chat rerun

PASS: `npx playwright test tests/media-library-ui.e2e.spec.ts -g 'CMS-FRESH15 caller MediaLibrary upload' --output ../.local/upload-cross-chat-final`: 1/1 passed after the Conversations initialization order correction. This supersedes the intermediate failure above for this exact case; the earlier evidence remains retained. Combined with the other10 cases' PASS evidence, all11 Media Library cases have passed across these bounded runs; this is not a claim of a single rerun of the entire suite.

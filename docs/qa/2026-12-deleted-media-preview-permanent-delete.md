# Deleted media previews and permanent deletion — 2026-12-04

Scope: test-sheet points11 and12. Point6 password-reset behavior is unchanged. These are local source changes on release-01, alongside the earlier nine CMS corrections. No deployment or existing media deletion was performed by the frontend checks.

## Media Library → Deleted Media

- Each retained row includes its type, deleted time and available dimensions/page count, with a thumbnail when supplied by the authorized backend.
- Preview opens an image, a muted video with explicit controls and no autoplay, or the first page of a prepared PDF. Missing/unavailable retained files have a clear fallback. Merely previewing never restores the item.
- The browser uses the privileged deleted-list preview URLs. It does not call the ordinary live-media detail API for a deleted record or infer that deleted media is READY for playback.
- `has_more` comes from the backend's raw page before record-level permission filtering. An empty eligible page can still advance to later authorized entries. Legacy servers fall back to the old bounded item count.
- Restore remains available for ordinary deleted items. Rows whose permanent deletion is pending cannot preview or restore.

## Permanent deletion

- An administrator first selects the exact retained item, then types its current name in a separate confirmation dialog. Cancel sends no DELETE request. Empty or mismatched confirmation cannot submit.
- The client sends only `DELETE /api/v1/media/:id/permanent` with `{confirm_name}` after explicit confirmation. There is no automatic destructive retry.
- The client accepts only a matching-ID receipt with either `cleanup_status:complete` plus `permanently_deleted:true`, or `cleanup_status:pending` plus `permanently_deleted:false`. A malformed/contradictory receipt never removes the cached item optimistically or claims permanent success. It reconciles through a read; an unavailable read disables further writes until the list can be refreshed.
- Pending cleanup is described as pending, not deleted successfully. Restore/preview are disabled. Retrying cleanup requires another explicit confirmation.
- The backend remains authoritative for permissions, record references, retained-object cleanup and denial. A409 preserves the item and shows the server's actionable error.
- On an acknowledged completion, cancel reads predating the commit, patch all cached deleted lists, then refresh the existing media dependency set. A failed dependent read is saved/refresh failed, with read-only retry, never a replay of DELETE.
- Session generation, current dialog opening and mounted ownership fence post-await local UI effects. Global committed-write dependencies still refresh. Closing and reopening does not retain an obsolete saved-refresh error. Nested Preview/Cancel returns focus to the originating row action when available.

## Focused verification

Controlled Chromium browser checks: **10/10 PASS**,39.3seconds. These tests use the real current CMS with controlled API responses, so their environment classification is SIMULATED, not target-site acceptance.

1. Retained image thumbnail, PDF page rendering, unavailable preview fallback and1280/390 dialog containment.
2. Empty/wrong exact-name confirmation disabled, Cancel issues no DELETE, one correctly confirmed request, successful restore preserved.
3. Server in-use409 preserves the item, error and typed confirmation.
4. Pending202 disables Preview/Restore and retry requires a fresh confirmation.
5. Committed deletion with failed refresh offers GET retry without repeating DELETE.
6. Read-only Media capability exposes no deleted-content mutation entry.
7. A canceled older list read cannot resurrect the item after confirmed deletion.
8. A generated, decodable WebM preview loads metadata with controls, remains paused and has autoplay false.
9. Empty record-scoped page with `has_more:true` advances to a later authorized item.
10. Malformed deletion receipt plus read failure never claims success, never optimistically removes the row and never automatically replays the write.

Command:

```sh
E2E_BASE_URL=http://127.0.0.1:5177 node_modules/.bin/playwright test tests/deleted-media.e2e.spec.ts --output ../.local/deleted-media-browser-verified --workers=1
```

Existing Media Library regression: **11/11 PASS**,31.3seconds. This includes earlier upload-pending behavior, normal delete/restore, cross-chat picker freshness and read-only/error paths. No production deadline was widened. The additional confirmation screenshot check waits for the destructive button's enabled state before capturing the image.

Logs:

- `.local/cms-issues-20261204/deleted-media-browser-verified.log`
- `.local/cms-issues-20261204/deleted-media-library-regression.log`
- `.local/cms-issues-20261204/deleted-media-video.log`
- `.local/cms-issues-20261204/deleted-media-confirmation-settled.log`

Screenshots: `.local/deleted-media-browser-verified` and `.local/deleted-media-confirmation-settled`. Image/page/confirmation screenshots were visually inspected. Actual deployed-site operation remains NOT RUN. Backend real PostgreSQL/object-storage test results are recorded separately by the coordinating agent.

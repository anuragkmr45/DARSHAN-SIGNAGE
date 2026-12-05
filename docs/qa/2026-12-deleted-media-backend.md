# Deleted media preview and confirmed permanent deletion — 2026-12-04

Issues11/12 extend the completed CMS test-sheet fixes. Password/reset behavior (issue6) is untouched.

## Contract

- `GET /api/v1/media/deleted`: current authorized `manage Media` identity receives per-record manageable deleted items, using the full record in CASL condition evaluation. Adds `preview_url`, `thumbnail_url`, `content_type`, `source_content_type`, dimensions/page/duration metadata, `preview_unavailable_reason` and `permanent_delete_state` (`none` or `pending`). `has_more` is based on the unfiltered 100-row page, so a scoped manager can continue past an empty authorized page. URLs use the CMS media gateway, five-minute expiry and the existing protected TLS client. Missing/unsupported previews return an explicit unavailable state without suppressing Restore. Normal media/playback resolution still denies deleted rows. Object-store preview requests run outside the current-identity database transaction.
- `DELETE /api/v1/media/:id/permanent` requires JSON `{ "confirm_name": "the exact current media name" }`, current account/session authorization, record-scoped `manage Media`, and an already soft-deleted row. Unconfirmed old `?hard=true` remains disabled. Wrong name400; live row409; unauthorized401/403; references/unknown storage ownership409.
- 200 `{id, permanently_deleted:true, cleanup_status:"complete"}` means the selected private source/derived blobs were deleted and a nonrestorable metadata tombstone remains for historical identity/audit. It disappears from Deleted Media. Repeating the same authorized/confirmed request returns200.
- 202 `{id, permanently_deleted:false, cleanup_status:"pending"}` means irreversible intent is committed but physical cleanup has not finished. Restore and new previews are denied. Retry is explicit and identically confirmed; the existing hourly cleanup worker also retries bounded pending work. This response never claims storage erasure.

## Preservation and failure handling

The authorized intent transaction first locks current role/user/session, then media, then its tracked storage rows. It checks ordinary/chat/default/emergency/PoP/live references and frozen published snapshots, active upload sessions and queued/retrying/active processing jobs (including thumbnails). Physical bucket/key aliases and all tracked storage reference surfaces are also checked. Only exact media UUID-owned source/derived namespaces may be purged automatically; unfamiliar legacy/shared keys are blocked.

The pending marker commits before object I/O. A later cleanup transaction holds the media lock and rechecks guards; partial object-store failure or SQL failure retains the previously committed, nonrestorable pending row and original exact pointers for retry. Repeated object deletes are idempotent. Derived HLS objects are enumerated only beneath the exact media UUID prefix in application-derived buckets. No bucket-wide delete or unrelated key scan is performed.

Legacy direct canonical PUT capabilities last one hour. Cleanup waits until that time has passed when there is no resumable upload-session record; the database compares canonical UTC timestamps directly, avoiding Node timezone parsing of timestamp-without-time-zone values. Completed metadata retains no object/source URL pointers. Harmless storage-object metadata remains for ordinary orphan collection; historical audit identity stays in the media tombstone. This is application removal, not a claim of cryptographic erasure, destruction of backups/storage versions, revocation of previously issued GET capabilities, or removal from offline player caches.

## Validation

- Privileged preview unit tests7/7 PASS: source image, converted PDF/thumbnail, HLS-ready safe original MP4 fallback, CMS audience+five-minute expiry, unsupported/WEBPAGE denial, object unavailability, pending/purged URL denial.
- Namespace guard unit1/1 PASS: exact owned source/derived prefixes vs substring, shared legacy and live-fallback namespace rejection.
- TypeScript `tsc --noEmit`: initial check PASS (final aggregate build is owned by coordinating agent).
- Real verified-TLS PostgreSQL/MinIO and actual CMS browser tests are recorded by the coordinating agent, separately from these mocked unit predicates.

The current code change uses the existing `status_reason` and soft-delete fields; no schema migration is required. Install matching CMS/Backend/worker code together. Existing signed artifacts are not modified by this source change.

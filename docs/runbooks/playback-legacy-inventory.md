# Read-only playback legacy inventory

Use `npm run playback:inventory -- --kind <category> --limit 100` from source, or `node dist-cli/scripts/playback-legacy-inventory.js --kind <category> --limit 100` from the production CLI artifact. Select the approved site's normal DATABASE_URL/TLS configuration explicitly. A read-only database identity is appropriate; the tool itself also opens a repeatable-read READ ONLY transaction and sets a five-second statement timeout. It never starts an API/worker, rotates authority, writes data, repairs ownership or scans MinIO payloads.

Categories are `publications`, `requests`, `targets` and `reports`. Each call scans at most100 candidates by default (maximum1000), returns findings plus an opaque next_cursor, and records server transaction observed_at. Pass the exact cursor to the same category with `--cursor '<value>'`; do not reuse another category's cursor. An empty items array is only the scanned page, not a fleet-wide clean result. Continue until next_cursor is null. Separate pages/categories observe separate transactions and can change while the system is active.

Concurrent repairs/new targets can appear before a previously returned cursor and be skipped in a later page. For a complete point-in-time review, use a frozen disposable copy or a maintenance interval with writers drained; otherwise repeat from the first page when writers change. Do not hold an unbounded read transaction or interpret complete_page as a frozen fleet inventory.

Publication findings distinguish direct/no-proven-request publishing from conflicting proven request owners. Direct publishing can legitimately have no request owner. Request findings flag regressed status or missing proven publication linkage. Ownership is collected only from explicit request fields, retained reservations/LIVE occurrences and operation publication IDs; a shared schedule UUID never links a request automatically.

Target findings cover the current delivery generation, historical missing Screen, missing/terminal command/outbox work and the automatic command retry cap. A pending target after the command cap can still converge through full control and authenticated software receipts; the CLI does not create more work or treat dispatch as renderer proof. Report findings flag absent/ambiguous canonical operations, changed historical snapshot relation and missing retained current targets. These are review inputs, not permission to invent an operation or mutate business authority.

Generic successful terminal states COMPLETED/ACKED_SUCCESS still flag DELIVERY_TERMINAL when the target lacks renderer evidence. Historical ACKNOWLEDGED is not in the current command service's terminal-state set and is not claimed for delivery either; it is reported separately as LEGACY_ACK_WITHOUT_RENDERER. Neither observation promotes a target to rendered.

Per-row provenance expansion is capped at100 links. A truncated row carries PROVENANCE_LINKS_TRUNCATED and the page reports partial_page/incomplete=true; do not treat it as fully classified. Timeout, unavailable schema or another query error exits nonzero with unavailable/incomplete evidence, never a fabricated healthy zero. A cursor does not preserve one global snapshot across multiple invocations.

Authenticated applied reports retain first and last server receipt/certificate/runtime provenance. SIGNATURE_AUTHENTICATED_TRANSPORT/v1 with body_signature_verified=false means the existing signature authenticated device identity over protected transport. HTTP signature v1 does not sign the report body. These rows expand safe historical withdrawal recipients and delivery-only recovery; they do not prove renderer disposal, physical output or content authorization.

## READY descriptor rollout preflight

Before enabling the witness or canarying the strict ordinary-cache player, review READY media with no stored delivered-object checksum/positive byte size. On an approved frozen disposable copy or drained maintenance database, run a bounded read-only page such as this, replacing the cursor UUID with the prior page's last media UUID:

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='5000ms';
WITH candidate AS (
  SELECT id,name,type,ready_object_id FROM media
  WHERE status='READY' AND deleted_at IS NULL
    AND id>'00000000-0000-0000-0000-000000000000'::uuid
  ORDER BY id LIMIT 100
)
SELECT media.id,media.name,media.type,media.ready_object_id,
       ready.id AS stored_ready_id,ready.sha256,ready.size,ready.content_type,
       NOT COALESCE(ready.id IS NOT NULL AND ready.sha256 ~* '^[0-9a-f]{64}$'
                    AND ready.size>0,false) AS descriptor_unavailable
FROM candidate media
LEFT JOIN storage_objects ready ON ready.id=media.ready_object_id
ORDER BY media.id;
COMMIT;
```

Review rows with descriptor_unavailable=true. The query pages all READY candidates before the join, so continue from the last returned media UUID even when every row in a page is healthy. A legacy READY source-only record is unknown to strict ordinary integrity checking until its delivered representation is reviewed and a trusted descriptor/backfill is separately performed. That cohort can remain unavailable to the new strict cache; do not silently mark it verified or enable a cohort-wide canary before reviewing the exceptions. The tool/query never invents a source hash, copies a source byte size onto a converted representation or performs an automatic backfill. Converted Office/PDF integrity must describe the stored READY bytes, not the uploaded source.


READY catalog metadata alone does not prove which bytes an older publication froze. Also review the published snapshot itself before enabling strict control. The read-only page in `scripts/qa/take-down-snapshot-descriptors.sql` checks100 active publication UUIDs at a time and returns `published_descriptor_unknown`; change the initial zero UUID to the previous page's last publication UUID for the next page. It handles ordinary presentation items/slots, validates the frozen READY UUID/checksum/positive safe-integer size, and excludes approved LIVE graphs. Its5s statement deadline and READ ONLY transaction prevent a slow or mistaken write from becoming silent repair. A timeout is incomplete inventory, not a clean page. Run against the approved frozen copy/drained database, using existing protected connection configuration; do not point the developer fixture command at production.

A historical READY UUID without the expected checksum and delivered byte size is LEGACY_UNKNOWN even when today's storage row has both. Processing can reuse a bucket/key and update that UUID's metadata. Do not backfill today's hash into an old publication as proof of its original bytes. Review and publish a new explicitly authorized snapshot through the normal workflow, or retain the documented legacy/unknown cohort; strict playback may remain unavailable until that is resolved. No automatic republish/backfill occurs.

The snapshot page checks expected-descriptor completeness only. A false `published_descriptor_unknown` does not prove that the old object still exists, its stored metadata still matches, or its bytes can be downloaded. The DEVICE hydration check and strict player verification remain necessary; unavailable or rewritten frozen objects require separate review. A passing inventory query is not a healthy-fleet or release result.

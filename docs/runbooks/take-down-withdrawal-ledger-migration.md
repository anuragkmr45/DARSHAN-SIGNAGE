# Withdrawal ledger expand migration — implementation candidate

This runbook describes migration0066 and its initial atomic withdrawal writer.
It is not a deployment approval or a claim that control/receipt/repair acceptance
is complete. The ordinary recovery witness protocol remains a prerequisite for
the later control capability. Do not enable production LIVE for this work.

## Upgrade prerequisites

1. Freeze the exact candidate commit and component lockfile hashes. Preserve old
   migration files/checksums; never edit0066 after it is released/applied to a
   retained environment. Development disposable databases may be recreated when
   developing the uncommitted migration.
2. Run the existing migration planner against the intended environment under its
   normal authorization, backup and maintenance procedures. Review ambiguous
   request/publication links; a shared schedule UUID is not sufficient proof.
3. Drain and upgrade **all** authority API/worker writers before claiming atomic
   withdrawal. An older writer can still create the old authority/intent gap even
   if the new tables exist. Existing queued jobs need their separate current-state
   fencing gate before promotion.
4. Apply through the managed migration runner, preserving the ledger checksum.
   0066 adds nullable publication linkage, historical operations/targets and an
   initial authority-counter table; it does not rewrite historical audit values.
5. Verify `COMMAND_OUTBOX_WRITE_ENABLED` and `DEVICE_DESIRED_STATE_ENABLED` are
   enabled. The new withdrawal service intentionally fails503 before authority
   changes if either guarantee is disabled. Socket/outbox dispatch availability
   affects delivery speed, not whether persisted intent exists.

## Read-only developer/support evidence

On an authorized database session, inspect the operation correlated by the API's
`operation_id`. Preserve normal request/Schedule/Screen permissions when exposing
this evidence through support tools; direct database access is not a substitute
for endpoint authorization.

```sql
SELECT id, operation_key, schedule_request_id, publish_ids,
       actor_id, reason, committed_at, latest_generation
FROM playback_transitions WHERE id = :operation_id;

SELECT screen_id, generation, required_revision::text, command_id, status,
       control_accepted_at, renderer_applied_at, replacement_ready_at
FROM playback_transition_targets
WHERE operation_id = :operation_id
ORDER BY screen_id, generation;
```

PENDING means unconfirmed; DISPATCHED outbox intent and generic command success do
not prove physical disposal. MISSING retains a historical Screen UUID without
recreating the Screen. Keep original actor/time/reason on retries. Do not delete
commands or operations to conceal pending evidence. Do not invent a retention
period or compact unresolved authority; retention/repair tooling remains gated by
the implementation plan.

## Validation and rollback boundaries

The early developer migration regression used only a newly created random `_test`
database. That historical rehearsal applied the prior67 migration set, seeded retained publication audit,
injected failed0066DDL and verified rollback/no false ledger success, then applied
the exact candidate and repeated it while verifying checksum/index/history. That early fresh
test-database reset applied all68 migrations available at that checkpoint. The earlier native fixture and11 process-kill durability cases used the75-entry manifest through0073. The current managed manifest derives76 entries through0074 from SQL files (`loadMigrationManifest` in migration-ledger.ts). The new eligibility regression checks fresh apply/repeat, populated75→76, injected-DDL rollback and direct SQL writer ordering. Use the complete current managed manifest, never the historical68-entry subset. See [current developer evidence](../qa/take-down-developer-evidence-2026-11-28.json).

Native Windows, representative fleet, restored-generation witness, complete
authority-writer coverage and operator repair UX remain separate gates. Schema
expansion compatibility does not make an older writer safe. Prefer maintenance
and a reviewed roll-forward repair if a previous build can recreate known gaps;
do not drop the operation ledger or overwrite its historical proof to downgrade.

Current execution evidence: [loop ledger](../implementation/take-down-loop-ledger.md).

## Subsequent additive migrations and compatibility

0067 retains operator repair request keys/generations.0068 adds selection fingerprints, boundary notification checkpoints/leases and the ordinary epoch singleton; it deliberately does not mint the recovery epoch.0069 permits historical emergency deactivation without validating removed targets.0070 retains exact device software receipt evidence.0071 permits inactive reservation history to retain removed Screen IDs while HELD/RESERVED/PUBLISHED admission still validates live references. Apply the complete managed manifest; do not cherry-pick a table from a later migration or edit an applied checksum. Witness provisioning/restore is in [the ordinary recovery runbook](ordinary-playback-authority-recovery.md).

Operation list/detail/reconcile paths remain authorized through their request/publication parent. An Idempotency-Key identifies one operator repair request; repeated responses cannot create another generation or replace original audit. Internal repair is separate, bounded/backed off and rereads current selection. Pending authority is retained after command growth caps; legacy evidence remains unknown. Rollout requires every writer to use the corrected current-state job and lock-order paths.

## Bounded read-only linkage inventory

Run only through the site's approved support access and maintenance process. The following is a read-only publication page, not a mapping/repair command. Change the UUID keyset cursor between pages; never infer a request owner merely because it shares schedule_id. A zero-owner direct publication can be legitimate. Multiple proven owners require reviewed correction before action. A single proven owner is linkage evidence, not permission to bypass current endpoint scope.

```sql
BEGIN TRANSACTION READ ONLY;
WITH page AS (
  SELECT id,schedule_id,schedule_request_id,status FROM publishes
  WHERE id > '00000000-0000-0000-0000-000000000000'::uuid ORDER BY id LIMIT 100
), owners AS (
  SELECT id AS publish_id,schedule_request_id AS request_id FROM page WHERE schedule_request_id IS NOT NULL
  UNION SELECT r.publish_id,r.schedule_request_id FROM schedule_reservations r JOIN page p ON p.id=r.publish_id WHERE r.schedule_request_id IS NOT NULL
  UNION SELECT r.publish_id,r.schedule_request_id FROM live_schedule_occurrences r JOIN page p ON p.id=r.publish_id WHERE r.schedule_request_id IS NOT NULL
  UNION SELECT p.id,o.schedule_request_id FROM page p JOIN playback_transitions o ON o.publish_ids @> ARRAY[p.id] WHERE o.schedule_request_id IS NOT NULL
)
SELECT p.id,p.schedule_id,p.status,
  (SELECT count(*) FROM owners o WHERE o.publish_id=p.id) AS proven_owner_count,
  ARRAY(SELECT request_id FROM owners o WHERE o.publish_id=p.id ORDER BY request_id LIMIT 20) AS first_proven_owners
FROM page p ORDER BY p.id;
ROLLBACK;
```

For each PUBLISHED request with no proven publication link, inspect explicit publication.request, reservation, frozen occurrence and retained operation references first. Schedule-level publication candidates may be listed for human investigation but are not an automatic link. Preserve original audit, unresolved ownership and every pending target. Use current parent-authorized operation APIs for scoped status; a screenshot, command success or routed wake cannot supply missing renderer proof. Legacy trusted-report inventory and any reviewed backfill must identify its provenance and cannot fabricate historical receipts.


Migration0073 classifies unresolved current-generation targets as MISSING when their Screen is legitimately deleted, in the same deletion transaction. It also classifies already-absent current identities during upgrade. It retains historical Screen UUIDs, original audit/attempt/backoff values, old generations and completed receipts. The existing ordinary authority deletion trigger runs before target classification; canonical reference locking precedes Screen tuple locks. Apply the whole managed manifest under the same drained-writer upgrade procedure. MISSING is not renderer or physical-output confirmation.


## 0074 current-generation repair eligibility

Apply the complete76-entry manifest under the same drained-writer maintenance process before starting the new worker.0074 acquires the canonical Screen-target reference lock before table locks/backfill and adds `is_current_generation` as a database-derived optimization. It preserves original operation audit, old target statuses/attempts and all historical generations. Identity/flag inserts/updates derive the bit from the parent; parent generation changes activate preinserted repair targets and retire only old eligibility. Status, receipt, command-pointer and attempt/backoff writes acquire no new canonical lock. Do not set this bit as an operator repair or interpret it as a receipt.

The new eligible index covers bothPENDING andCONTROL_ACCEPTED current targets below the existing five-attempt cap, ordered by next attempt/operation/screen/generation. The worker retains its parent.latest_generation equality as an independent authority guard. Small real PostgreSQL evidence changed1001target-rowvisits/3042bufferhits into2/22 for one due target among6000 retained target rows; this is not a fleet, latency-SLO or approved-capacity result. No operation/history compaction or new retention period is introduced.

Raw column-omitting writer compatibility and both generation/target insert orders are tested. That does not qualify an old executable, make an unsafe old withdrawal writer acceptable, or permit downgrade of the ledger. A previous worker may ignore the new index and retain its old query cost; preserve the documented maintenance/roll-forward boundary when guarantees would be lost.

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

The developer migration regression uses only a newly created random `_test`
database. It applies the prior67 migration set, seeds retained publication audit,
injects failed0066DDL and verifies rollback/no false ledger success, then applies
the exact candidate and repeats it while verifying checksum/index/history. Fresh
test-database reset also applies all68 managed migrations.

Native Windows, representative fleet, restored-generation witness, complete
authority-writer coverage and operator repair UX remain separate gates. Schema
expansion compatibility does not make an older writer safe. Prefer maintenance
and a reviewed roll-forward repair if a previous build can recreate known gaps;
do not drop the operation ledger or overwrite its historical proof to downgrade.

Current execution evidence: [loop ledger](../implementation/take-down-loop-ledger.md).

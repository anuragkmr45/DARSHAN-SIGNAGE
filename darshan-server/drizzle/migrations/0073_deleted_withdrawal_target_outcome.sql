-- Retain the historical identity and receipts while classifying an unresolved
-- current delivery to a legitimately deleted Screen. This is not confirmation.
-- Take the canonical reference lock before DELETE tuple locks, including SQL
-- callers, so deletion and receipt/withdrawal writers use the same ordering.
CREATE TRIGGER screens_withdrawal_delete_statement_lock
  BEFORE DELETE ON screens FOR EACH STATEMENT
  EXECUTE FUNCTION lock_screen_target_reference_statement();

CREATE FUNCTION mark_deleted_withdrawal_targets_missing()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE playback_transition_targets target
  SET status = 'MISSING'
  FROM playback_transitions operation
  WHERE operation.id = target.operation_id
    AND operation.latest_generation = target.generation
    AND target.status IN ('PENDING', 'CONTROL_ACCEPTED')
    AND EXISTS (SELECT 1 FROM deleted_screens deleted WHERE deleted.id = target.screen_id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER screens_withdrawal_target_deleted
  AFTER DELETE ON screens REFERENCING OLD TABLE AS deleted_screens
  FOR EACH STATEMENT EXECUTE FUNCTION mark_deleted_withdrawal_targets_missing();

-- Existing absent identities are provably missing; do not create Screens,
-- reset attempts/backoff, modify original audit, or rewrite older generations.
UPDATE playback_transition_targets target
SET status = 'MISSING'
FROM playback_transitions operation
WHERE operation.id = target.operation_id
  AND operation.latest_generation = target.generation
  AND target.status IN ('PENDING', 'CONTROL_ACCEPTED')
  AND NOT EXISTS (SELECT 1 FROM screens screen WHERE screen.id = target.screen_id);

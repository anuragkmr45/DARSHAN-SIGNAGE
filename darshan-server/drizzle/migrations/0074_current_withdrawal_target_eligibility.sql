-- Derived query eligibility only. Preserve every historical outcome/audit and
-- retain the worker's authoritative operation/generation join as a guard.
-- Follow the live writers' reference-before-table order even during upgrade.
SELECT pg_advisory_xact_lock(hashtext('darshan_screen_target_references_v1'));

ALTER TABLE playback_transition_targets
  ADD COLUMN is_current_generation boolean NOT NULL DEFAULT false;

UPDATE playback_transition_targets target
SET is_current_generation = (target.generation = operation.latest_generation)
FROM playback_transitions operation WHERE operation.id = target.operation_id;

-- Serialize direct/old SQL writers before tuple locks, in the existing global
-- reference order. Status/receipt and attempt/backoff updates are unaffected.
CREATE TRIGGER playback_operation_generation_statement_lock
  BEFORE UPDATE OF latest_generation ON playback_transitions
  FOR EACH STATEMENT EXECUTE FUNCTION lock_screen_target_reference_statement();

CREATE TRIGGER playback_target_generation_statement_lock
  BEFORE INSERT OR UPDATE OF operation_id,screen_id,generation,is_current_generation ON playback_transition_targets
  FOR EACH STATEMENT EXECUTE FUNCTION lock_screen_target_reference_statement();

CREATE FUNCTION derive_playback_target_current_generation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT NEW.generation = operation.latest_generation INTO NEW.is_current_generation
  FROM playback_transitions operation WHERE operation.id = NEW.operation_id;
  -- The existing operation FK rejects missing parents. Never accept a caller's
  -- supplied flag, including a forged current flag for historical generations.
  NEW.is_current_generation := COALESCE(NEW.is_current_generation,false);
  RETURN NEW;
END;
$$;

CREATE TRIGGER playback_target_current_generation
  BEFORE INSERT OR UPDATE OF operation_id,screen_id,generation,is_current_generation ON playback_transition_targets
  FOR EACH ROW EXECUTE FUNCTION derive_playback_target_current_generation();

CREATE FUNCTION refresh_playback_target_current_generation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.latest_generation IS DISTINCT FROM NEW.latest_generation THEN
    UPDATE playback_transition_targets target
    SET is_current_generation = (target.generation = NEW.latest_generation)
    WHERE target.operation_id = NEW.id
      AND target.is_current_generation IS DISTINCT FROM (target.generation = NEW.latest_generation);
  END IF;
  RETURN NULL;
END;
$$;

-- Repair currently inserts its next targets before publishing latest_generation;
-- this activates those rows and retires only the derived eligibility of old rows.
CREATE TRIGGER playback_operation_current_generation
  AFTER UPDATE OF latest_generation ON playback_transitions
  FOR EACH ROW EXECUTE FUNCTION refresh_playback_target_current_generation();

CREATE INDEX playback_transition_targets_eligible_idx
  ON playback_transition_targets(next_attempt_at,operation_id,screen_id,generation)
  WHERE is_current_generation AND status IN ('PENDING','CONTROL_ACCEPTED') AND attempts < 5;

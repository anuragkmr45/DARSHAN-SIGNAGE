-- Runtime timestamps are UTC wall-clock values in timestamp-without-time-zone
-- columns. The old now() defaults used the PostgreSQL session timezone and
-- could put fresh operations hours ahead of the UTC dispatcher clock.
-- Existing created_at values are immutable and may have unknown provenance.
-- The new anchor is stamped at upgrade, giving any active first-authorization
-- check a bounded grace period without rewriting historical timestamps.
ALTER TABLE live_runs
  ALTER COLUMN created_at SET DEFAULT (now() AT TIME ZONE 'UTC'),
  ALTER COLUMN updated_at SET DEFAULT (now() AT TIME ZONE 'UTC'),
  ADD COLUMN authority_age_anchor_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC');
ALTER TABLE live_admissions
  ALTER COLUMN created_at SET DEFAULT (now() AT TIME ZONE 'UTC'),
  ALTER COLUMN updated_at SET DEFAULT (now() AT TIME ZONE 'UTC'),
  ADD COLUMN authority_age_anchor_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC');
ALTER TABLE live_media_operations
  ALTER COLUMN available_at SET DEFAULT (now() AT TIME ZONE 'UTC'),
  ALTER COLUMN created_at SET DEFAULT (now() AT TIME ZONE 'UTC'),
  ALTER COLUMN updated_at SET DEFAULT (now() AT TIME ZONE 'UTC');

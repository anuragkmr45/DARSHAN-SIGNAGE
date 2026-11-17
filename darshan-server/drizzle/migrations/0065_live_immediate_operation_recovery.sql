-- An unattempted operation with available_at=created_at was enqueued for
-- immediate delivery by the previous implementation. Under a positive-offset
-- PostgreSQL session it can be hours ahead of the UTC dispatcher clock.
-- Advance only these still-pending first attempts. Preserve retry delays,
-- processing leases, completed rows, immutable bindings and history.
UPDATE live_media_operations
  SET available_at = (now() AT TIME ZONE 'UTC')
  WHERE state = 'PENDING' AND attempts = 0
    AND available_at = created_at
    AND available_at > (now() AT TIME ZONE 'UTC');

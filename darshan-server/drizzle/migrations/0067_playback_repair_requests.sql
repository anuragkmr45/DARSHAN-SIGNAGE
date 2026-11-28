CREATE TABLE playback_transition_repairs (
  operation_id uuid NOT NULL REFERENCES playback_transitions(id) ON DELETE RESTRICT,
  idempotency_key varchar(128) NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  requested_by uuid NOT NULL,
  requested_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  PRIMARY KEY(operation_id, idempotency_key),
  UNIQUE(operation_id, generation)
);

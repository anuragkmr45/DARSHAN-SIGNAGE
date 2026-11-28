-- Retain the exact software observation behind each phase; no live Screen FK.
CREATE TABLE playback_transition_receipts (
  operation_id uuid NOT NULL,
  screen_id uuid NOT NULL,
  generation integer NOT NULL,
  phase text NOT NULL CHECK (phase IN ('CONTROL_ACCEPTED','RENDERER_APPLIED','REPLACEMENT_READY')),
  authority_generation bigint NOT NULL CHECK (authority_generation >= 0),
  authority_epoch uuid NOT NULL,
  authority_revision bigint NOT NULL CHECK (authority_revision >= 0),
  runtime_session_id uuid NOT NULL,
  content_epoch uuid NOT NULL,
  selection jsonb NOT NULL,
  observed_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  PRIMARY KEY (operation_id, screen_id, generation, phase),
  FOREIGN KEY (operation_id, screen_id, generation)
    REFERENCES playback_transition_targets(operation_id, screen_id, generation) ON DELETE RESTRICT
);

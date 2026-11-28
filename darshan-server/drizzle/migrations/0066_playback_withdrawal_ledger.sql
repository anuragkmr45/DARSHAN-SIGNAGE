-- Additive ordinary playback authority and withdrawal intent. Historical IDs
-- intentionally have no live Screen FK: deletion must preserve audit/proof.
ALTER TABLE publishes ADD COLUMN schedule_request_id uuid;
CREATE INDEX publishes_request_idx ON publishes(schedule_request_id);

CREATE TABLE playback_authority (
  screen_id uuid PRIMARY KEY,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);
CREATE TABLE playback_transitions (
  id uuid PRIMARY KEY,
  operation_key text NOT NULL UNIQUE,
  schedule_request_id uuid,
  publish_ids uuid[] NOT NULL,
  actor_id uuid NOT NULL,
  reason text,
  committed_at timestamp NOT NULL,
  latest_generation integer NOT NULL DEFAULT 0 CHECK (latest_generation >= 0)
);
CREATE INDEX playback_transitions_request_idx ON playback_transitions(schedule_request_id, committed_at);
CREATE INDEX playback_transitions_publications_idx ON playback_transitions USING gin(publish_ids);
CREATE TABLE playback_transition_targets (
  operation_id uuid NOT NULL REFERENCES playback_transitions(id) ON DELETE RESTRICT,
  screen_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation >= 0),
  required_revision bigint NOT NULL CHECK (required_revision >= 0),
  provenance jsonb NOT NULL,
  command_id uuid,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONTROL_ACCEPTED', 'RENDERER_APPLIED', 'MISSING')),
  control_accepted_at timestamp,
  renderer_applied_at timestamp,
  replacement_ready_at timestamp,
  next_attempt_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  PRIMARY KEY(operation_id, screen_id, generation)
);
CREATE INDEX playback_transition_targets_pending_idx ON playback_transition_targets(status, next_attempt_at, operation_id, generation) WHERE status = 'PENDING';
CREATE INDEX playback_transition_targets_screen_idx ON playback_transition_targets(screen_id, operation_id, generation);

-- Device-authenticated transport reports are audience evidence, never renderer
-- proof or new authority. Identity survives live row/certificate deletion.
CREATE TABLE playback_applied_reports (
  publish_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  screen_id uuid NOT NULL,
  auth_method text NOT NULL DEFAULT 'SIGNATURE_AUTHENTICATED_TRANSPORT'
    CHECK (auth_method='SIGNATURE_AUTHENTICATED_TRANSPORT'),
  signature_version text NOT NULL DEFAULT 'v1' CHECK (signature_version='v1'),
  body_signature_verified boolean NOT NULL DEFAULT false CHECK (NOT body_signature_verified),
  first_received_at timestamp NOT NULL,
  last_received_at timestamp NOT NULL,
  first_certificate_id uuid NOT NULL,
  last_certificate_id uuid NOT NULL,
  first_runtime_session_id uuid,
  last_runtime_session_id uuid,
  PRIMARY KEY (publish_id,snapshot_id,screen_id),
  CHECK (last_received_at>=first_received_at)
);
CREATE INDEX playback_applied_reports_screen_idx ON playback_applied_reports(screen_id,publish_id,snapshot_id);

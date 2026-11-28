-- Ordinary authority is independent of LIVE and command INSERT success.
ALTER TABLE playback_authority ADD COLUMN selection_fingerprint text;
ALTER TABLE playback_authority ADD COLUMN next_check_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC');
ALTER TABLE playback_authority ADD COLUMN last_notified_revision bigint NOT NULL DEFAULT 0 CHECK (last_notified_revision >= 0);
ALTER TABLE playback_authority ADD COLUMN reconciliation_lease_until timestamp;
CREATE INDEX playback_authority_next_check_idx ON playback_authority(next_check_at, screen_id);
CREATE INDEX playback_authority_unnotified_idx ON playback_authority(screen_id) WHERE revision > last_notified_revision;
CREATE TABLE playback_authority_epochs (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  deployment_id text NOT NULL CHECK (length(deployment_id) BETWEEN 1 AND 255),
  generation bigint NOT NULL CHECK (generation >= 0),
  epoch uuid NOT NULL,
  updated_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);
-- Provision explicitly from the external recovery witness; never mint an
-- epoch automatically inside a restored database or ordinary API restart.

CREATE FUNCTION ordinary_safe_uuid(value text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN value::uuid ELSE NULL END
$$;
CREATE FUNCTION ordinary_json_ids(value jsonb) RETURNS SETOF uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ordinary_safe_uuid(id) FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(value) = 'array' THEN value ELSE '[]'::jsonb END) item(id)
  WHERE ordinary_safe_uuid(id) IS NOT NULL
$$;
CREATE FUNCTION bump_playback_authority(ids uuid[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO playback_authority(screen_id, revision, next_check_at)
    SELECT DISTINCT id, 1, now() AT TIME ZONE 'UTC' FROM unnest(ids) id WHERE id IS NOT NULL ORDER BY id
  ON CONFLICT (screen_id) DO UPDATE SET revision = playback_authority.revision + 1,
    updated_at = now() AT TIME ZONE 'UTC', next_check_at = now() AT TIME ZONE 'UTC';
END;
$$;

CREATE FUNCTION ordinary_authority_row_audience(kind text, row_value jsonb) RETURNS SETOF uuid LANGUAGE plpgsql AS $$
DECLARE schedule_uuid uuid;
BEGIN
  IF kind IN ('screens', 'screen_group_members', 'schedule_reservations') THEN
    RETURN NEXT ordinary_safe_uuid(row_value->>CASE WHEN kind = 'screens' THEN 'id' ELSE 'screen_id' END);
  ELSIF kind = 'publish_targets' THEN
    RETURN NEXT ordinary_safe_uuid(row_value->>'screen_id');
    RETURN QUERY SELECT * FROM ordinary_json_ids(row_value->'resolved_screen_ids');
    RETURN QUERY SELECT screen_id FROM screen_group_members WHERE group_id = ordinary_safe_uuid(row_value->>'screen_group_id');
  ELSIF kind IN ('publishes', 'schedules', 'schedule_snapshots', 'schedule_items') THEN
    schedule_uuid := ordinary_safe_uuid(row_value->>CASE WHEN kind = 'schedules' THEN 'id' ELSE 'schedule_id' END);
    IF kind = 'publishes' THEN
      RETURN QUERY SELECT a.id FROM publish_targets target
        CROSS JOIN LATERAL ordinary_authority_row_audience('publish_targets', to_jsonb(target)) a(id)
        WHERE target.publish_id = ordinary_safe_uuid(row_value->>'id');
    ELSE
      RETURN QUERY SELECT a.id FROM publish_targets target
        JOIN publishes publication ON publication.id = target.publish_id
        CROSS JOIN LATERAL ordinary_authority_row_audience('publish_targets', to_jsonb(target)) a(id)
        WHERE publication.schedule_id = schedule_uuid;
    END IF;
    RETURN QUERY SELECT screen_id FROM schedule_reservations WHERE
      (kind = 'publishes' AND publish_id = ordinary_safe_uuid(row_value->>'id')) OR (kind <> 'publishes' AND schedule_id = schedule_uuid);
  ELSIF kind = 'emergencies' THEN
    IF row_value->>'target_all' = 'true' THEN RETURN QUERY SELECT id FROM screens; END IF;
    RETURN QUERY SELECT * FROM ordinary_json_ids(row_value->'screen_ids');
    RETURN QUERY SELECT member.screen_id FROM screen_group_members member
      WHERE member.group_id IN (SELECT * FROM ordinary_json_ids(row_value->'screen_group_ids'));
  ELSIF kind = 'settings' THEN
    IF row_value->>'key' IN ('default_media_id', 'default_media_variants') THEN
      RETURN QUERY SELECT id FROM screens;
    ELSIF row_value->>'key' = 'default_media_targets' THEN
      RETURN QUERY SELECT ordinary_safe_uuid(assignment->>'target_id')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(row_value->'value') = 'array' THEN row_value->'value' ELSE '[]'::jsonb END) assignment
        WHERE assignment->>'target_type' = 'SCREEN';
      RETURN QUERY SELECT member.screen_id FROM screen_group_members member
        JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(row_value->'value') = 'array' THEN row_value->'value' ELSE '[]'::jsonb END) assignment
          ON member.group_id = ordinary_safe_uuid(assignment->>'target_id')
        WHERE assignment->>'target_type' = 'GROUP';
    END IF;
  ELSIF kind = 'media' THEN
    -- Frozen publication references and default assignments are the authority
    -- audience; an unrelated media edit does not invalidate the whole fleet.
    RETURN QUERY SELECT audience.id FROM publishes publication
      JOIN schedule_snapshots snapshot ON snapshot.id = publication.snapshot_id
      CROSS JOIN LATERAL ordinary_authority_row_audience('publishes', to_jsonb(publication)) audience(id)
      WHERE publication.status = 'ACTIVE' AND jsonb_path_exists(snapshot.payload,
        '$.**.media_id ? (@ == $media)'::jsonpath, jsonb_build_object('media', row_value->>'id'), true);
    IF EXISTS (SELECT 1 FROM settings setting WHERE
      (setting.key = 'default_media_id' AND (setting.value = to_jsonb(row_value->>'id') OR setting.value->>'media_id' = row_value->>'id'))
      OR (setting.key = 'default_media_variants' AND EXISTS (
        SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(setting.value) = 'object' THEN setting.value ELSE '{}'::jsonb END) variant
        WHERE variant.value = to_jsonb(row_value->>'id') OR variant.value->>'media_id' = row_value->>'id')))
    THEN RETURN QUERY SELECT id FROM screens; END IF;
    RETURN QUERY SELECT audience.id FROM settings setting
      CROSS JOIN LATERAL ordinary_authority_row_audience('settings', jsonb_build_object('key','default_media_targets','value',
        (SELECT jsonb_agg(assignment) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(setting.value) = 'array' THEN setting.value ELSE '[]'::jsonb END) assignment
          WHERE assignment->>'media_id' = row_value->>'id'))) audience(id)
      WHERE setting.key = 'default_media_targets';
  END IF;
END;
$$;

CREATE FUNCTION ordinary_authority_statement_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sources text; changed_rows text; ids uuid[];
BEGIN
  sources := CASE TG_OP WHEN 'INSERT' THEN 'SELECT to_jsonb(r) AS value FROM ordinary_new r'
    WHEN 'DELETE' THEN 'SELECT to_jsonb(r) AS value FROM ordinary_old r'
    ELSE 'SELECT to_jsonb(r) AS value FROM ordinary_new r UNION ALL SELECT to_jsonb(r) AS value FROM ordinary_old r' END;
  -- Telemetry and delivery ACK updates must not invalidate authority on each
  -- heartbeat. Filter by actual selection-bearing columns for these tables.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'screens' THEN
    sources := 'SELECT to_jsonb(n) AS value FROM ordinary_new n JOIN ordinary_old o USING(id) WHERE
      (n.status,n.width,n.height,n.aspect_ratio,n.orientation) IS DISTINCT FROM (o.status,o.width,o.height,o.aspect_ratio,o.orientation)';
  ELSIF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'publish_targets' THEN
    sources := 'SELECT to_jsonb(n) AS value FROM ordinary_new n JOIN ordinary_old o USING(id) WHERE
      (n.publish_id,n.screen_id,n.screen_group_id,n.resolved_screen_ids) IS DISTINCT FROM (o.publish_id,o.screen_id,o.screen_group_id,o.resolved_screen_ids)
      UNION ALL SELECT to_jsonb(o) FROM ordinary_old o JOIN ordinary_new n USING(id) WHERE
      (n.publish_id,n.screen_id,n.screen_group_id,n.resolved_screen_ids) IS DISTINCT FROM (o.publish_id,o.screen_id,o.screen_group_id,o.resolved_screen_ids)';
  END IF;
  EXECUTE 'SELECT array_agg(DISTINCT audience.id ORDER BY audience.id) FROM (' || sources || ') changed
    CROSS JOIN LATERAL ordinary_authority_row_audience($1, changed.value) audience(id) WHERE audience.id IS NOT NULL'
    INTO ids USING TG_TABLE_NAME;
  IF ids IS NOT NULL THEN PERFORM bump_playback_authority(ids); END IF;
  RETURN NULL;
END;
$$;

DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['publishes','publish_targets','schedule_reservations','screen_group_members','settings','emergencies','screens','schedules','schedule_items','schedule_snapshots','media'] LOOP
    EXECUTE format('CREATE TRIGGER ordinary_authority_insert AFTER INSERT ON %I REFERENCING NEW TABLE AS ordinary_new FOR EACH STATEMENT EXECUTE FUNCTION ordinary_authority_statement_changed()', target);
    EXECUTE format('CREATE TRIGGER ordinary_authority_update AFTER UPDATE ON %I REFERENCING OLD TABLE AS ordinary_old NEW TABLE AS ordinary_new FOR EACH STATEMENT EXECUTE FUNCTION ordinary_authority_statement_changed()', target);
    EXECUTE format('CREATE TRIGGER ordinary_authority_delete AFTER DELETE ON %I REFERENCING OLD TABLE AS ordinary_old FOR EACH STATEMENT EXECUTE FUNCTION ordinary_authority_statement_changed()', target);
  END LOOP;
END;
$$;

-- Diagnostic for c89bd28; run ONLY in a disposable database/session.
-- Temporary tables reproduce the production timestamp defaults and claim
-- predicate. No application rows, services or media connections are involved.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE live_media_operations (
  id text PRIMARY KEY,
  kind text NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'PENDING',
  available_at timestamp NOT NULL DEFAULT now(),
  lease_expires_at timestamp
);
CREATE TEMP TABLE utc_default_control (
  available_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);
CREATE TEMP TABLE timezone_results (
  session_timezone text,
  default_offset_seconds numeric,
  new_operations_claimed integer,
  overdue_utc_row_claimed boolean,
  future_utc_row_claimed boolean,
  expired_utc_lease_claimed boolean,
  unexpired_utc_lease_claimed boolean,
  explicit_utc_default_claimed boolean,
  unsafe_plain_now_claims_future_utc boolean
);
DO $$
DECLARE
  zone text;
  offset_seconds numeric;
  claimed text[];
  default_count integer;
  utc_default_due boolean;
BEGIN
  FOREACH zone IN ARRAY ARRAY['UTC','Asia/Kolkata','Asia/Kathmandu','America/New_York','Pacific/Auckland'] LOOP
    PERFORM set_config('TimeZone', zone, true);
    TRUNCATE live_media_operations, utc_default_control;
    -- enqueueMedia omits available_at for all three kinds.
    INSERT INTO live_media_operations(id,kind) VALUES
      ('new-create','CREATE'),('new-revoke-admission','REVOKE_ADMISSION'),('new-revoke-run','REVOKE_RUN');
    SELECT extract(epoch FROM available_at - (now() AT TIME ZONE 'UTC'))
      INTO offset_seconds FROM live_media_operations WHERE id='new-create';
    -- These represent the UTC wall times serialized by Drizzle Date writes.
    INSERT INTO live_media_operations(id,kind,state,available_at,lease_expires_at) VALUES
      ('retry-due','CREATE','PENDING',(now() AT TIME ZONE 'UTC')-interval '1 second',NULL),
      ('retry-future','CREATE','PENDING',(now() AT TIME ZONE 'UTC')+interval '30 seconds',NULL),
      ('expired-lease','CREATE','PROCESSING',(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC')-interval '1 second'),
      ('unexpired-lease','CREATE','PROCESSING',(now() AT TIME ZONE 'UTC'),(now() AT TIME ZONE 'UTC')+interval '10 seconds');
    -- Same production selection/order/lock/limit; repeatedly drain candidates.
    claimed := ARRAY[]::text[];
    LOOP
      DECLARE picked text;
      BEGIN
        SELECT id INTO picked FROM live_media_operations
          WHERE (state='PENDING' AND available_at <= (now() AT TIME ZONE 'UTC'))
             OR (state='PROCESSING' AND lease_expires_at <= (now() AT TIME ZONE 'UTC'))
          ORDER BY available_at,id FOR UPDATE SKIP LOCKED LIMIT 1;
        EXIT WHEN picked IS NULL;
        claimed := array_append(claimed,picked);
        UPDATE live_media_operations SET state='ACKED' WHERE id=picked;
      END;
    END LOOP;
    SELECT count(*) INTO default_count FROM unnest(claimed) AS c WHERE c LIKE 'new-%';
    INSERT INTO utc_default_control DEFAULT VALUES;
    SELECT available_at <= (now() AT TIME ZONE 'UTC') INTO utc_default_due FROM utc_default_control;
    ASSERT default_count = CASE WHEN offset_seconds > 0 THEN 0 ELSE 3 END, 'Unexpected default timestamp behavior';
    ASSERT 'retry-due'=ANY(claimed) AND NOT ('retry-future'=ANY(claimed)), 'UTC retry boundary changed';
    ASSERT 'expired-lease'=ANY(claimed) AND NOT ('unexpired-lease'=ANY(claimed)), 'UTC lease boundary changed';
    ASSERT utc_default_due, 'Explicit UTC default failed';
    INSERT INTO timezone_results VALUES(zone,offset_seconds,default_count,
      'retry-due'=ANY(claimed),'retry-future'=ANY(claimed),
      'expired-lease'=ANY(claimed),'unexpired-lease'=ANY(claimed),utc_default_due,
      ((now() AT TIME ZONE 'UTC')+interval '30 seconds') <= now());
  END LOOP;
END $$;
TABLE timezone_results;

-- Changing TimeZone cannot rewrite timestamps already stored without a zone.
SET LOCAL TIME ZONE 'Asia/Kolkata';
TRUNCATE live_media_operations;
INSERT INTO live_media_operations(id,kind) VALUES('old-ist-row','CREATE');
SET LOCAL TIME ZONE 'UTC';
SELECT current_setting('TimeZone') AS timezone_after_change,
  available_at <= (now() AT TIME ZONE 'UTC') AS old_ist_row_now_due,
  extract(epoch FROM available_at-(now() AT TIME ZONE 'UTC')) AS seconds_still_in_future
  FROM live_media_operations;
DO $$ BEGIN
  ASSERT (SELECT NOT (available_at <= (now() AT TIME ZONE 'UTC')) FROM live_media_operations),
    'Changing timezone unexpectedly repaired an existing timestamp';
END $$;
ROLLBACK;

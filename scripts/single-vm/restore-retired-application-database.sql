-- Replacement-only logical recovery. Both database objects are retained.
-- This is NOT an in-place schema downgrade. The original old OID must never
-- have been migrated by the fresh replacement. All application processes must
-- already be stopped/fenced by the caller's durable replacement controller.
-- Required psql variables: app_db, retired_db, failed_db, expected_old_oid,
-- expected_new_oid, expected_owner. Connect to postgres as maintenance superuser.
\set ON_ERROR_STOP on
SELECT set_config('darshan_restore.app_db', :'app_db', false),
       set_config('darshan_restore.retired_db', :'retired_db', false),
       set_config('darshan_restore.failed_db', :'failed_db', false),
       set_config('darshan_restore.expected_old_oid', :'expected_old_oid', false),
       set_config('darshan_restore.expected_new_oid', :'expected_new_oid', false),
       set_config('darshan_restore.expected_owner', :'expected_owner', false);
-- Same session lock as logical retirement; cooperating operations serialize.
SELECT pg_advisory_lock(hashtextextended('darshan-logical-db-reinitialize-v1', 0));
DO $validate$
DECLARE
  app_name text := current_setting('darshan_restore.app_db');
  retired_name text := current_setting('darshan_restore.retired_db');
  failed_name text := current_setting('darshan_restore.failed_db');
  owner_name text := current_setting('darshan_restore.expected_owner');
  old_oid_text text := current_setting('darshan_restore.expected_old_oid');
  new_oid_text text := current_setting('darshan_restore.expected_new_oid');
  old_db pg_database%ROWTYPE;
  new_db pg_database%ROWTYPE;
BEGIN
  IF current_database() <> 'postgres' OR NOT EXISTS
      (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'MAINTENANCE_DATABASE_AND_SUPERUSER_REQUIRED';
  END IF;
  IF app_name !~ '^[a-z][a-z0-9_]{0,62}$' OR
     retired_name !~ '^[a-z][a-z0-9_]{0,62}$' OR
     failed_name !~ '^[a-z][a-z0-9_]{0,62}$' OR
     owner_name !~ '^[a-z][a-z0-9_]{0,62}$' OR
     app_name IN ('postgres','template0','template1') OR
     retired_name IN ('postgres','template0','template1') OR
     failed_name IN ('postgres','template0','template1') OR
     app_name=retired_name OR app_name=failed_name OR retired_name=failed_name OR
     old_oid_text !~ '^[1-9][0-9]{0,9}$' OR
     new_oid_text !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION 'UNSAFE_REPLACEMENT_RECOVERY_INPUT';
  END IF;
  IF old_oid_text::numeric > 4294967295 OR new_oid_text::numeric > 4294967295 OR
     old_oid_text::oid=new_oid_text::oid THEN
    RAISE EXCEPTION 'DISTINCT_PINNED_DATABASE_OIDS_REQUIRED';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_database WHERE datname=failed_name) THEN
    RAISE EXCEPTION 'FAILED_DATABASE_ALREADY_EXISTS_REVIEW_JOURNAL';
  END IF;
  SELECT * INTO old_db FROM pg_database WHERE datname=retired_name;
  IF NOT FOUND OR old_db.oid <> old_oid_text::oid OR old_db.datistemplate OR
     old_db.datallowconn OR pg_get_userbyid(old_db.datdba) <> owner_name THEN
    RAISE EXCEPTION 'RETIRED_DATABASE_IDENTITY_OR_CONNECTION_STATE_MISMATCH';
  END IF;
  SELECT * INTO new_db FROM pg_database WHERE datname=app_name;
  IF NOT FOUND OR new_db.oid <> new_oid_text::oid OR new_db.datistemplate OR
     NOT new_db.datallowconn OR pg_get_userbyid(new_db.datdba) <> owner_name THEN
    RAISE EXCEPTION 'CURRENT_DATABASE_IDENTITY_OR_PARTIAL_STATE_MISMATCH';
  END IF;
  IF old_db.datlocprovider <> 'c' OR new_db.datlocprovider <> 'c' OR
     old_db.encoding <> new_db.encoding OR old_db.datcollate <> new_db.datcollate OR
     old_db.datctype <> new_db.datctype THEN
    RAISE EXCEPTION 'REPLACEMENT_DATABASE_LOCALE_MISMATCH';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_prepared_xacts WHERE database IN (app_name,retired_name)) OR
     EXISTS (SELECT 1 FROM pg_stat_activity WHERE datid=old_db.oid) THEN
    RAISE EXCEPTION 'RETIRED_SESSIONS_OR_PREPARED_TRANSACTIONS_REQUIRE_REVIEW';
  END IF;
END
$validate$;
-- First database effect: never terminate sessions for the retired or unrelated DB.
SELECT format('ALTER DATABASE %I ALLOW_CONNECTIONS false', :'app_db') \gexec
SELECT pg_terminate_backend(pid,5000)
FROM pg_stat_activity WHERE datid=:'expected_new_oid'::oid AND pid<>pg_backend_pid();
DO $quiet$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_stat_activity
             WHERE datid=current_setting('darshan_restore.expected_new_oid')::oid) THEN
    RAISE EXCEPTION 'REPLACEMENT_DATABASE_SESSIONS_STILL_PRESENT';
  END IF;
END
$quiet$;
SELECT format('ALTER DATABASE %I RENAME TO %I', :'app_db', :'failed_db') \gexec
SELECT format('ALTER DATABASE %I RENAME TO %I', :'retired_db', :'app_db') \gexec
SELECT format('ALTER DATABASE %I ALLOW_CONNECTIONS true', :'app_db') \gexec
SELECT json_build_object('status','PASS', 'scope','REPLACEMENT_DATABASE_IDENTITY_RECOVERY_ONLY',
  'restored_database', :'app_db', 'restored_oid', :'expected_old_oid'::bigint,
  'retained_failed_database', :'failed_db', 'retained_failed_oid', :'expected_new_oid'::bigint,
  'schema_downgrade_performed', false, 'coordinator_identity_verification_required', true);
SELECT pg_advisory_unlock(hashtextextended('darshan-logical-db-reinitialize-v1', 0));

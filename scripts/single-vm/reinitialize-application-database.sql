-- Guarded logical retirement, never a PostgreSQL volume reset.
-- Run with psql -X -v ON_ERROR_STOP=1 connected to maintenance DB postgres.
-- Required psql variables: app_db, retired_db, expected_old_oid, expected_owner.
-- The caller owns the durable retirement journal, application/worker fences,
-- pinned server identity and expected new-OID verification. No transaction
-- wrapper: CREATE DATABASE must run outside a transaction block.
\set ON_ERROR_STOP on
SELECT set_config('darshan_reinit.app_db', :'app_db', false),
       set_config('darshan_reinit.retired_db', :'retired_db', false),
       set_config('darshan_reinit.expected_old_oid', :'expected_old_oid', false),
       set_config('darshan_reinit.expected_owner', :'expected_owner', false);
-- Session lock serializes cooperating retirement attempts for this cluster.
SELECT pg_advisory_lock(hashtextextended('darshan-logical-db-reinitialize-v1', 0));
DO $validate$
DECLARE
  app_name text := current_setting('darshan_reinit.app_db');
  retired_name text := current_setting('darshan_reinit.retired_db');
  owner_name text := current_setting('darshan_reinit.expected_owner');
  oid_text text := current_setting('darshan_reinit.expected_old_oid');
  old_db pg_database%ROWTYPE;
BEGIN
  IF current_database() <> 'postgres' OR NOT EXISTS
      (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN
    RAISE EXCEPTION 'MAINTENANCE_DATABASE_AND_SUPERUSER_REQUIRED';
  END IF;
  IF app_name !~ '^[a-z][a-z0-9_]{0,62}$' OR
     retired_name !~ '^[a-z][a-z0-9_]{0,62}$' OR
     owner_name !~ '^[a-z][a-z0-9_]{0,62}$' OR
     app_name IN ('postgres','template0','template1') OR
     retired_name IN ('postgres','template0','template1') OR
     app_name=retired_name OR oid_text !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION 'UNSAFE_DATABASE_RETIREMENT_INPUT';
  END IF;
  IF oid_text::numeric > 4294967295 THEN
    RAISE EXCEPTION 'INVALID_EXPECTED_DATABASE_OID';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_database WHERE datname=retired_name) THEN
    RAISE EXCEPTION 'RETIRED_DATABASE_ALREADY_EXISTS_REVIEW_JOURNAL';
  END IF;
  SELECT * INTO old_db FROM pg_database WHERE datname=app_name;
  IF NOT FOUND OR old_db.oid <> oid_text::oid OR
     pg_get_userbyid(old_db.datdba) <> owner_name OR old_db.datistemplate OR
     NOT old_db.datallowconn OR old_db.datconnlimit < -1 THEN
    RAISE EXCEPTION 'OLD_DATABASE_IDENTITY_OR_PARTIAL_STATE_MISMATCH';
  END IF;
  -- ICU/provider conversion is deliberately outside this replacement contract.
  IF old_db.datlocprovider <> 'c' THEN
    RAISE EXCEPTION 'ONLY_EXISTING_LIBC_LOCALE_SUPPORTED';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_prepared_xacts WHERE database=app_name) THEN
    RAISE EXCEPTION 'PREPARED_TRANSACTIONS_REQUIRE_REVIEW';
  END IF;
END
$validate$;
SELECT pg_encoding_to_char(encoding) AS encoding, datcollate AS collate,
       datctype AS ctype, datconnlimit AS connection_limit,
       (SELECT spcname FROM pg_tablespace WHERE oid=dattablespace) AS tablespace
FROM pg_database WHERE oid=:'expected_old_oid'::oid AND datname=:'app_db'
\gset old_

-- First application effect. If interruption occurs here, the existing DB is
-- retained under its original name with connections disabled. Do not erase or
-- automatically re-enable it: inspect the caller's journal and exact OID.
SELECT format('ALTER DATABASE %I ALLOW_CONNECTIONS false', :'app_db') \gexec
SELECT pg_terminate_backend(pid, 5000)
FROM pg_stat_activity WHERE datid=:'expected_old_oid'::oid AND pid<>pg_backend_pid();
DO $quiet$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_stat_activity
             WHERE datid=current_setting('darshan_reinit.expected_old_oid')::oid) THEN
    RAISE EXCEPTION 'OLD_DATABASE_SESSIONS_STILL_PRESENT';
  END IF;
END
$quiet$;
SELECT format('ALTER DATABASE %I RENAME TO %I', :'app_db', :'retired_db') \gexec

-- CREATE FRESH DATABASE: a failure retains the renamed old DB. No automatic
-- retry can erase either DB; a second invocation fails its admission checks.
SELECT format('CREATE DATABASE %I WITH OWNER %I TEMPLATE template0 ENCODING %L LOCALE_PROVIDER libc LC_COLLATE %L LC_CTYPE %L TABLESPACE %I CONNECTION LIMIT %s',
              :'app_db', :'expected_owner', :'old_encoding', :'old_collate',
              :'old_ctype', :'old_tablespace', :'old_connection_limit') \gexec
SELECT json_build_object(
  'status','PASS', 'scope','LOGICAL_DATABASE_RETIREMENT_ONLY',
  'retired_database', :'retired_db', 'retired_oid', :'expected_old_oid'::bigint,
  'new_database', datname, 'new_oid', oid::bigint, 'owner', pg_get_userbyid(datdba),
  'encoding', pg_encoding_to_char(encoding), 'collation', datcollate,
  'ctype', datctype, 'locale_provider', datlocprovider,
  'coordinator_new_oid_verification_required', true)
FROM pg_database WHERE datname=:'app_db';
SELECT pg_advisory_unlock(hashtextextended('darshan-logical-db-reinitialize-v1', 0));

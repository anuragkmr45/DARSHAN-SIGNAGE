-- Version 1 security-only database replacement transfer.
-- Python supplies fixed, quoted table/column identifiers from its source contract.
-- Source: READ ONLY REPEATABLE READ, after application/worker quiescence.
-- Target: one transaction after canonical migrations, BEFORE bootstrap/start.
-- Never disable constraints/triggers, update the source DB, restore a whole DB,
-- replay jobs, or insert positive content/Live authority.
-- The packet and its source context are private and independently hash-bound by
-- the existing lifecycle journal. This file is not a standalone psql actuator.

BEGIN ISOLATION LEVEL REPEATABLE READ __READ_ONLY__;
-- Canonical authority trigger bodies resolve their own public functions/tables.
-- pg_catalog stays first so public objects cannot shadow native builtins.
SET LOCAL search_path = pg_catalog, public;
SET LOCAL TimeZone = 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';
SET LOCAL statement_timeout = '__STATEMENT_TIMEOUT__ms';
SET LOCAL lock_timeout = '__LOCK_TIMEOUT__ms';
__BODY__
COMMIT;

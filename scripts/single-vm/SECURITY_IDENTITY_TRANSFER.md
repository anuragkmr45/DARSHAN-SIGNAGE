# Security-preserving staging database replacement

This module supports the explicit operator choice to reset application data while
retaining existing pairing and security records. It is a phase of the existing
locked replacement lifecycle. It has no standalone reset command. The retained
database is only read; normal retirement keeps its OID and contents intact.

The source contract is the canonical `3e8604b` schema through migration 0075. The
current schema adds 0076, which changes presentation reference integrity outside
the retained cohort. Native tests apply the canonical baseline and migrations,
with all foreign keys and triggers enabled. Unknown columns, unsupported foreign
key closure, row security, target conflicts, and schema drift refuse the transfer.
The canonical `users_deleted_by_fk` is intentionally `NOT VALID`; its exact
definition/state remains bound to the target schema, and INSERT still enforces it.
An unresolved historical user reference therefore refuses atomically.
Each selected catalog entry also binds one stable public-routine closure SHA
using the existing complete database fingerprint's routine projection and sorted
ACL normalization. Identity, definition, owner and execution/security attributes
must match the fresh canonical target. Unknown old trigger/helper logic is never
copied or adopted. This adds the required routine_closure_sha256 catalog field;
packet top-level and lifecycle context fields remain unchanged.

## Retained records

The exact column lists are `TABLE_COLUMNS` in `security_identity_transfer.py`.

| Records | Treatment |
| --- | --- |
| roles, departments, users, user_additional_departments, sessions | Preserve every row and field, including password hashes, permissions, disabled/deleted accounts, session JTIs and absolute expiry. |
| production_bootstrap_states | Preserve the recorded active SUPER_ADMIN and bootstrap audit state. |
| screens, screen_groups, screen_group_members | Preserve device and duplicate-runtime fences, identity, membership and configuration. Clear only current_schedule_id, current_media_id, current_scene_id and active_slots. |
| device_certificates | Preserve all active, expired and revoked certificates, serials, public keys, auth versions and revocation times. No expiry extension or certificate regeneration. |
| device_pairings, device_pairing_sessions, device_pairing_completions | Preserve consumed OTP/completion anti-replay records, credential hashes, generation, expiry and revocation. No approval is reset or recreated. |
| device_auth_rollout_observations | Preserve the existing signed/legacy transport observation state. |
| playback_authority_epochs | Require the exact protected external witness deployment/generation/epoch. Never mint a witness or generation. |
| playback_authority | Preserve historical screen counter identities and last-notified counters. Advance revision monotonically by the canonical insertion bumps plus one reset fence; clear positive selection fingerprint and reconciliation lease, and make the next check immediately due. |
| publishes | Retain only existing TAKEN_DOWN negative publication facts used by playback-revocation. ACTIVE publications are excluded. |

Every other public application table must be empty in the new database, apart
from the canonical migration/deployment control tables. This excludes old Live
runs/admissions, scheduled content, snapshots, settings/default assignments,
commands/outbox, desired state, playback transition grants, jobs and receipts.
Target constraints and triggers remain enabled. Only the authority counter rows
created by this transaction's canonical Screen/member INSERT triggers are
reconciled; unexpected generated rows or values abort the whole transaction.

## Callable phase contract

The controller supplies `psql(sql, *, database) -> str | bytes` using its qualified
existing PostgreSQL engine, native tools and strict TLS configuration. The module
also verifies native TLS and zero other client connections. It accepts no URL,
shell command, runtime bypass or policy defaults.

1. After application/worker quiescence and under the lifecycle lock, derive the
   full context from verified input and actual protected observations, then call
   `export_security_identity(psql, database=old, context=context, bounds=bounds,
   output_path=packet)`. Retain its SHA receipt in the journal before retirement.
2. Immediately before setting the old database's ALLOW_CONNECTIONS false, call
   `recheck_source_security(psql, database=old, context=context, bounds=bounds,
   packet_path=packet, packet_sha256=receipt_sha)`. A changed security row/schema
   refuses retirement. Existing whole-database admission remains required.
3. Retire the old database through the canonical inverse-capable operation, create
   a distinct empty application database and run canonical migrations only.
4. At INSTALL/RUNNING/MIGRATIONS_APPLIED, before bootstrap/API/worker startup,
   call `restore_security_identity(psql, database=new, expected_new_oid=new_oid,
   context=context, bounds=bounds, packet_path=packet, packet_sha256=receipt_sha)`.
   It locks the named target tables, rechecks admission and emptiness, inserts and
   verifies the complete projected cohort within one PostgreSQL transaction.
   A late error rolls back all inserted rows. Exact replay only verifies matching
   rows; partial contents or later drift are never overwritten.

Context fields are exactly site, environment (`staging`), parent_transaction_id,
transaction_id, from_release, to_release, old_database_oid, source_schema_sha256,
new_role_manifest_sha256, and ordinary_witness. The source schema pin must come
from the actual locked full database fingerprint. The witness must come from its
validated protected external file, rather than policy self-claim. The packet is
bound to this full context and protected by owner-only directory/file permissions,
single-link/no-follow reads, bounded payload and an independently recorded SHA.

Bounds are explicit signed values: max_rows_per_table, max_payload_bytes,
statement_timeout_ms and lock_timeout_ms. Tests use disposable fixture limits;
they do not establish limits for the deployment target.
Native observation SQL checks its materialized snapshot's byte size before
returning output, so an oversized row set yields only a small refusal marker.

## Signed-role guard

`security-identity-guard.py` accepts no command-line arguments. The signed Backend
role contains the exact `SECURITY_IDENTITY_REQUIRED.json` marker defined by its
source. It resolves the transaction only under
`/var/lib/darshan/single-vm/<site>/replacement-transactions/<transaction_id>`.
It verifies the role signature/code closure, sealed replacement contract,
checksum journal, immutable supersession parent, export/source-recheck receipts,
database split, preserved files, ordinary witness, native engine/volume identity,
quiescence and exact migration phase before using the restore API.

The controller passes DARSHAN_SECURITY_GUARD_LOCK_FD and
DARSHAN_SECURITY_GUARD_LOCK_OWNER_PID for the actual inherited lifecycle lock.
The guard verifies its kernel FLOCK identity and a live root caller ancestor; it
never acquires or releases the lock. A stale journal without a live controller
cannot activate an ordinary install. The immutable restore receipt is recorded
only after native restore/readback succeeds, and never substitutes for readback.

The Data PostgreSQL exporter is an owned dependency because its monitoring URI
uses the application database. The guard pins the new exporter to the preserved
image, exact site/service/name/working directory, current container ID and disabled
restart policy. It durably records an intent before stopping only that exporter.
After successful native restore, it records a new intent before restarting the
same ID and verifies the running identity. No other client is exempted from the
zero-client guard. An existing monitoring attempt is retained and blocks replay
for lifecycle review; normal rollback remains responsible for recovering the old
cohort. These records are never interpreted as a successful stop/start after an
uncertain process boundary.

## Bootstrap and acceptance prerequisites

The preserved production_bootstrap_states row causes canonical bootstrap to
return `already_initialized` before password hashing or system-role reconciliation.
The new role must preserve backend deployment/environment/server identity, CA,
JWT and credential files. It must use the preserved bootstrap administrator's
email and existing password for acceptance. Collect the password locally through
the existing protected input/visible-terminal path; never return it in evidence.
Choosing a new password does not change the retained user and cannot satisfy
acceptance. Do not run seed, re-pair devices, or overwrite roles as a substitute.

## Verification scope

The opt-in `security-identity-transfer.test.py` uses one cached PG15 image,
network-none, tmpfs, 384 MiB, verify-full TLS, no published ports or persistent
volumes. It checks preserved security/revocation, populated old Live and queued
work exclusion, atomic rollback, replay/drift refusal, phase/client/schema/source
denials, unrelated database preservation and exact owned cleanup. Its auth values
are unusable fixture strings; it does not prove an actual HTTP login or paired
Socket.IO reconnection. Guard structural tests use simulated records/kernel
inventory plus actual owned file-safety checks, rather than signed target authority.
Target transfer, full guarded lifecycle, existing-admin login and existing-device
signed authentication remain separate actual acceptance requirements.

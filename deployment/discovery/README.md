# Discovery and admission API v1

`collect_inventory(descriptor)` adapts the existing read-only
`scripts/single-vm/inspect-single-vm.py` collector. It supplements that collector
with all named volumes, all container users of volumes, installed unit files,
host addresses, installation/authority paths and existing replacement journals.
It snapshots the protected installed release public key and records its DER
SHA-256 fingerprint. A missing installed key is distinct from an unreadable,
unprotected or corrupt key. Every action requires agreement between a present
installed key and the independently verified external release anchor; discovery
never writes or replaces installed trust.
Unmounted volumes count as prior state. Missing marker/folder, copied release
directories, an incomplete Docker/systemd probe or authority without matching
installation evidence cannot prove an empty machine.

`normalize_inventory(raw_collector, supplemental, descriptor)` is pure. It reports
`EMPTY`, `MANAGED`, `LEGACY_CMS`, `INTERRUPTED` or `UNMANAGED_INCONSISTENT`.
Managed classification requires coherent protected model/marker, owned containers
and storage, ordinary authority and effective unit corroboration. Database storage
presence does not claim SQL database identity, schema, migration ledger or actual
owner acceptance. Legacy CMS requires an exact cohort and separately verified
remote Backend relationship. An incomplete/corrupt existing journal remains an
interruption requiring reconciliation, never an invitation to start fresh.

`plan_operation(intent, descriptor, inventory, trust_receipt=None, now=None)` is
pure and returns `status`, `plan_status`, blockers and explicit scope. A coherent
logical classification may have `plan_status: READY`; every mutating action still
has `status: BLOCKED` until a qualified runtime adapter and gates exist. No action
fallback, new journal, database/cache mutation, service control or engine dispatch
is implemented here. Read-only `status` can successfully report a complete read
of inconsistent prior state; incomplete/unreadable probes remain BLOCKED.
Read-only `verify` requires coherent discovery. Neither permits runtime
effects. The existing reset engine remains fixed to its separately approved
staging transaction and is not a general production adapter.

Update/reset require the original release and environment. Update also requires
verified current database schema/ledger; both require actual database ownership.
Resume/recover require the exact protected, checksummed original transaction,
its environment, independently verified original signed package and manifest pin.
The generic collector leaves facts it cannot prove pending. Saved or stale
observations cannot pass fresh mutation planning. QA maps to isolated `qa` runtime;
staging and production map to production runtime with distinct signed policies.

The single PostgreSQL helper is
`scripts/single-vm/database_fingerprint.py`, a trusted sibling of the existing
engine. `SQL` runs through the existing qualified connection in a read-only
transaction with `search_path=pg_catalog`; `readonly_sql()` supplies that wrapper
for fixtures. `validate_and_fingerprint(raw, expected_database, expected_owner,
expected_oid)` returns canonical database/schema/complete migration-ledger
metadata and SHA-256 fingerprints, or BLOCKED. `capture_fingerprint(query, ... )`
also turns missing-table/column/query errors into a safe BLOCKED result.

The helper queries PG15 catalogs and the authoritative eight-column
`public.darshan_schema_migrations` table. It records schema/relations/columns,
constraints/indexes, routines, enums/domains, triggers/policies/rules, sequences,
inheritance and extensions; unsupported application catalog categories explicitly
block. Comparison version 2 also hashes exact extension membership, base/array
type I/O/layout/ACL metadata, operators, operator classes, complete operator-family
operators/support routines, and routine ACLs. References use stable names/signatures
so logical restore can allocate new internal OIDs without changing schema hashes.
Unowned custom base types/operators/classes/families and event triggers still block;
version 1 observations require new version 2 collection rather than relabeling.
The baseline-plus-migration0038 and runner-created ledger column orders are the
only accepted physical layouts; their actual ordinals remain distinct in the
schema digest, and other orders are refused.
Definition/default/options literals are hashed inside PostgreSQL using
its built-in SHA-256 function and are never returned. Application rows and
sequence current values are excluded. These are integrity fingerprints, not
signatures, compatibility approval, backup evidence or deployment acceptance.
The generic collector does not invoke SQL without a qualified connection adapter.

The opt-in native fixture reuses the existing isolated PG15/TLS harness, requires
an already local image, adds `--pull=never`, uses ephemeral localhost TLS and a
384MiB network-none/tmpfs container, and verifies exact scoped cleanup and unrelated
fixture data preservation:

```
DARSHAN_NATIVE_PG_FINGERPRINT=1 PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deployment/discovery/tests -p test_database_fingerprint.py -v
```

Focused checks:

```
python3 -m unittest discover -s deployment/contract/tests -v
python3 -m unittest discover -s deployment/discovery/tests -v
python3 scripts/single-vm/inspect-single-vm.test.py
```

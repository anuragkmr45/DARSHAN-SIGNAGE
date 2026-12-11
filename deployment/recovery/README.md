# External-sidecar restore evidence v1

This is a bounded evidence protocol and unsigned-evidence producer. It does not
run a restore, sign evidence, operate a deployment, modify trust or supply a new
lifecycle engine. Actual EXTERNAL_SIDECAR restoration and an approved native
observer remain qualification prerequisites. No real recovery keys, real restore
receipts or accepted production evidence are supplied by this implementation.

The source authority is
`darshan-server/src/deployment/restore-evidence.ts`: RSA-SHA256 attestations,
externally pinned recovery authority, exact site/policy, safe target identity,
object counts/bytes/inventory hashes, zero unfinished backup/upload state,
freshness and at most five minutes of future clock tolerance. Its
APPLICATION_OFFHOST evidence-version-2 path remains authoritative and unchanged.
This sidecar protocol uses version 3 and an explicit backup mode; it does not
fabricate the off-host URI fields expected by the version-2 validator.

LOCAL_SIDECAR evidence can satisfy only a signed policy that permits local
protection. It never proves off-host disaster protection. All sidecar
OFF_HOST_COPY evidence is explicitly BLOCKED until a qualified independent
retrieval adapter exists; loopback/unspecified/localhost aliases are also refused.
An endpoint string and a claimed different destination host are insufficient.

## Callable API

Only these files belong in a verified runtime closure:

- `deployment/recovery/__init__.py`
- `deployment/recovery/crypto.py`
- `deployment/recovery/evidence.py`

The verifier loads the single trusted sibling
`scripts/single-vm/database_fingerprint.py`; it does not copy its SQL or validation.
Keep `producer.py`, tests, signing tools and fixture keys out of runtime delivery.

`prepare_unsigned_evidence(policy_document, artifact_root, backup_root,
release_key, release_pin, expected_policy_sha256, observer_key=None,
recovery_key=None, now=None, expected_context=None)` returns BLOCKED or
READY_FOR_INDEPENDENT_SIGNATURE with `unsigned_evidence`.

`verify_evidence(document, ...same inputs...)` verifies the recovery signature and
recomputes the entire unsigned document from the original inputs. PASS is scoped
to evidence admission; `runtime_actions_enabled` remains false. Neither function
accepts a typed PASS summary as a substitute for raw artifacts.

`expected_context` must come from the independently verified current site and
explicit operation: exactly `site`, `environment`, `operation`, `data_mode`,
`release`, and `descriptor_sha256`. Supported data modes are keep-data/update,
reset/reset, and full-recovery/recover (or mode-specific verify). Policies cannot
propagate between sites, environments, operations, modes or descriptor versions.

## Trust and policy

The policy is a release-authority RSA-SHA256 signed JSON envelope. Its unsigned
canonical SHA-256 must match the independently supplied site-policy digest.
Release and recovery keys must be protected external public-key inputs with
independently approved DER fingerprints. The recovery authority must differ from
the release signer. The existing recovery authority may sign both the native
observer receipt and the final evidence. A separate observer authority is required
only if signed policy explicitly sets `independent_observer_required: true` and
supplies `observer_authority_sha256`.

Signatures use the existing server verifier's property-order-preserving
`JSON.stringify(evidence)` representation, represented by
`crypto.signing_bytes(document)`. The algorithm/signature fields are excluded from
the signed payload. Duplicate JSON keys and nonfinite numbers are refused.
`crypto.canonical_hash(payload)` supplies the independently pinned policy digest;
it is distinct from a package/file-byte manifest hash.

The signed policy binds schema version, backup mode, current context, validity,
daily interval/30-day retention, evidence freshness, RPO/RTO limits, local/off-host
requirement, source host/database identity, existing recovery authority, approved
native collector hash, exact approved isolated target host/image identities,
production container IDs, and mode-specific cache/job obligations. Unknown policy
fields fail closed. See the controlled test fixture for the complete shape; those
synthetic observations are not examples of accepted real restore evidence.

## Required actual observations

`artifact_root/restore-receipt.json` must be a recovery-authority signed
ACTUAL_ISOLATED_RESTORE receipt from the approved collector with NATIVE execution
class. SIMULATED is refused. It binds the policy, backup set and recovery point,
run, target, measured elapsed time, restored database identity, and exact artifact
paths/byte counts/SHA-256 values. No unrelated or unlisted artifact files are
accepted. A signature is an attestation by the approved observer, not hardware
proof of execution; the collector itself must be qualified before real use.

The artifact roles are `backup_manifest`, `source_database`, `restored_database`,
`source_objects`, `restored_objects`, `target_runtime`, `target_before`,
`command_receipts`, and `application_checks`. Full recovery additionally requires
`cache_jobs` and a native restore/reconstruction command receipt. Reset adds only
the obligations explicitly required by its signed recovery policy; no data reset
is inferred or performed by this protocol.

`backup_root` contains the original copied sidecar set: `SHA256SUMS`,
`postgres.dump`, `metadata.env`, `minio-buckets.txt` and `minio/<bucket>/...`.
Every listed payload is hashed and the closure must be exact. Metadata binds the
original database, sidecar format, daily/IST policy and backup-set/recovery-point
identity. All durable bucket directories and manifest entries must exist.

Database artifacts contain the complete read-only PG15 catalog/ledger query
outputs. OID/name/owner, actual schema structure, every authoritative migration
ledger field, encoding/collation/provider and exact engine version must validate.
Source and restored schema/ledger hashes and locale/owner/engine must agree.
Application rows and credentials are never requested by the database helper.

Object artifacts contain `{buckets, objects}` with the complete observed bucket
names and all durable objects `{bucket, key, bytes, sha256}`. Empty required buckets
are preserved explicitly. Source object hashes and sizes must match the actual
backup payload files; restored object identities/content must equal source.
Selections follow `backup-contract.ts` and `storage-buckets.ts`: durable buckets,
only `archives/logs/`, no traversal/duplicate object identities. Transient
media-staging may be present empty; transient objects are not silently discarded.

Runtime observations bind each object/Postgres container to the approved observed
host ID, exact image and owned run. Targets must have been empty, use network none,
publish no ports, and have no persistent/writeable bind/volume storage. Read-only
input binds under canonical `/input/` paths are allowed. Production IDs are denied.

Command receipts must follow causal order, succeed and bind the approved native
collector. Manifest, isolation, observed database/object and consistency stdout
digests must match their actual artifact bytes. Measurements bound the overall
restore duration and current recovery-point age against signed RTO/RPO limits.
Freshness is rechecked at consumption; a successful old drill cannot create a
current recovery point. Full recovery requires qualified cache/job reconstruction
and an obligation to start fresh guarded Media, never restart an ended instance.

## Producer and future integration

The trusted `producer.py` CLI reads these exact inputs, creates a new mode-0600
unsigned payload with no overwrite, fsyncs it and its directory, and stops at
READY_FOR_INDEPENDENT_SIGNATURE. An existing approved recovery authority signs
those bytes independently. No private-key option or signing operation exists in
the producer or runtime verifier. Missing policy, authority, raw receipt, source
backup, actual observations or signature returns BLOCKED.

The generated Backend `upgrade-preflight.sh` currently invokes the server's
APPLICATION_OFFHOST validator with off-host destination fields, while the
sidecar recovery wrapper is a deliberate manual gate. A future assembler change
must dispatch by signed BACKUP_MODE before service interruption: preserve the
APPLICATION_OFFHOST path and invoke this sidecar verifier with an approved
context/policy/authority plus actual qualified receipts for EXTERNAL_SIDECAR.
It must recheck final consistent recovery-point policy before mutation. Do not
replace that gate with fresh INSTALL, unsigned summaries, local-as-off-host claims,
or a manual-approval bypass. The assembler/preflight was not changed here, and its
mode switch remains BLOCKED pending actual producer/observer qualification and
independent evidence approval.

Focused checks use only ephemeral RSA protocol fixtures:

```
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deployment/recovery/tests -v
```

They prove parser/crypto/policy/artifact denial and consistency behavior. They do
not prove a native sidecar restore, disaster protection, a production backup,
application recovery, or deployment acceptance.

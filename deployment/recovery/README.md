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
- `deployment/recovery/preflight.py`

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

## Mode-aware admission contract v1

`verify_recovery_preflight(request, *, now=None, application_verifier=None)` is
the callable API. The CLI is `python3 -m deployment.recovery.preflight --request
<absolute-file>`. Both return safe JSON and exit/block on missing raw input. PASS
is recovery-evidence admission only and always has
`runtime_actions_enabled: false`; the lifecycle caller owns authority, locking,
service interruption, mutation, inverse and acceptance.

The exact version-1 request fields are:

| Field | Required input |
| --- | --- |
| `schema_version` | Integer `1` |
| `backup_mode` | `APPLICATION_OFFHOST` or `EXTERNAL_SIDECAR`, from verified deployment configuration |
| `context` | Exactly the six externally derived `expected_context` fields above |
| `phase` | `before-interruption` or `before-mutation` |
| `evidence_path`, `recovery_key` | Absolute canonical paths to signed evidence and protected external public key |
| `external_sidecar` | Exactly `policy_path`, `artifact_root`, `backup_root`, `release_key`, `release_pin`, `policy_sha256`; optional `observer_key` |
| `application_offhost` | Exactly `backend_root`, `env_file`, `destination`, `endpoint`, `interval_hours`, `retention_days` |
| `prior_checkpoint` | Earlier PASS's `checkpoint`, required only at `before-mutation` |

Exactly one mode-specific object is accepted. Paths must be absolute, canonical
and unlinked. The sidecar policy digest and authority DER pins must come from
independently approved inputs; there are no defaults or supplied real values.
The context is derived from the verified site descriptor plus explicit operation,
never from the submitted recovery policy. Update maps to keep-data, reset maps to
reset, and recover maps to full-recovery. The descriptor hash is the shared site
contract's canonical SHA-256. Runtime `production` settings do not distinguish
staging from production; use the verified descriptor's deployment environment.

The application branch calls the existing released
`production:verify-restore-evidence` CLI with its unchanged version-2 inputs and
requires its `valid` result. Its original attestation scope is retained. This
does not invent version-2 cache/job or operation-specific attestations; the caller
must enforce any additional operation obligations. The sidecar branch uses
`verify_evidence` and recomputes the signed mode/site/operation/descriptor-bound
policy and all native raw observations and original backup bytes. No typed PASS,
local-as-off-host claim, or missing observer artifact is accepted.

The caller validates once before interruption and again under the same lifecycle
lock immediately before mutation, passing the earlier checkpoint. The final gate
revalidates evidence freshness/RPO, raw artifacts and signatures, then requires
the same recovery-point/input binding. Changed input or an expired receipt blocks.
This is a recheck of the admitted point; it does not quiesce the application or
create a newer consistent backup. The caller must arrange its required consistent
point before admission. `--expect-site`, `--expect-environment`, `--expect-release`,
`--expect-operation`, `--expect-data-mode`, `--expect-descriptor-sha256` and
`--expect-backup-mode` allow a verified CLI caller to pin the current context.
`--phase` and `--checkpoint` (or `--checkpoint-json`) support the final call.

The canonical generated Backend now dispatches in `recovery-preflight.sh` by its
signed `BACKUP_MODE`. APPLICATION_OFFHOST retains its original TS verifier and
root-owned public-key checks. EXTERNAL_SIDECAR requires
`DARSHAN_RECOVERY_PREFLIGHT_REQUEST`, `DARSHAN_SITE_DESCRIPTOR_SHA256`, and
`DARSHAN_DEPLOYMENT_ENVIRONMENT` supplied from approved descriptor/operation
inputs; it pins site, release, update/keep-data and the deployment environment.
`upgrade-preflight.sh` calls admission before interruption. `upgrade.sh` retains
the checkpoint in its locked parent process and rechecks before migration after
maintenance starts. No fresh-install substitution exists. A failed final gate
can leave services interrupted but cannot start the migration.

## Producer and qualification boundaries

The trusted `producer.py` CLI reads these exact inputs, creates a new mode-0600
unsigned payload with no overwrite, fsyncs it and its directory, and stops at
READY_FOR_INDEPENDENT_SIGNATURE. An existing approved recovery authority signs
those bytes independently. No private-key option or signing operation exists in
the producer or runtime verifier. Missing policy, authority, raw receipt, source
backup, actual observations or signature returns BLOCKED.

The Recovery role's sidecar restore wrapper remains a deliberate manual gate;
this change admits existing qualified evidence and does not automate or sign a
real sidecar restore. Target/site mode admission remains BLOCKED until actual
approved policy, raw observer receipts and independent evidence approval exist.

Focused checks use only ephemeral RSA protocol fixtures:

```
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s deployment/recovery/tests -v
PYTHONDONTWRITEBYTECODE=1 python3 scripts/single-vm/backend-upgrade-preflight.test.py
```

They prove parser/crypto/policy/artifact denial and consistency behavior. They do
not prove a native sidecar restore, disaster protection, a production backup,
application recovery, or deployment acceptance.

`PYTHONDONTWRITEBYTECODE=1 python3 deployment/recovery/tests/native_data.py` runs
serial bounded native fixture tests using cached images and ephemeral localhost
TLS material. `--only migration|postgres|valkey|objects` limits a correction run.
PostgreSQL and object targets use network none, no published ports and tmpfs data;
clients join only the exact owned target's network namespace. The checks cover
the cached released migration ledger's synthetic predecessor/current transition,
dump/restore and transaction rollback; the existing scoped PostgreSQL retirement
and inverse SQL with unrelated database preservation; scoped Valkey reset with
another database index preserved; and actual local object restore/GET hashes,
empty durable buckets and TLS hostname refusal. Only exact owned labelled
containers are removed. No existing deployment private key is read, no packages
or images are downloaded, and no existing services/volumes are changed. Evidence
goes to `outputs/unified-deployment-20261211/recovery-native/` and does not become
an approved observer receipt or signed site recovery attestation. These fixtures
do not establish target, fleet, staging, or full application recovery acceptance.

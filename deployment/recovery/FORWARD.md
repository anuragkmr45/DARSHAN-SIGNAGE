# Managed update forward recovery source contract

The supported recovery strategy completes the **new** release after a known
terminal upgrade failure. It retains the migrated database, cache and current
object contents. It does not restore a backup or select an older binary.
An incomplete migration or an unknown SQL/activation outcome remains BLOCKED.

The public package may contain `site/update-forward-recovery.json`, version 1.
The generator verifies its release signature and the outer package manifest
authenticates the runtime input. Update preparation requires this strategy before
interrupting services. Its exact fields are:

| Field | Required binding |
| --- | --- |
| `schema_version` | Integer `1` |
| `strategy` | `COMPLETE_VERIFIED_NEW_RELEASE` |
| `site`, `environment`, `transaction_id` | Exact signed operation context |
| `from_release`, `to_release` | Original journal release pair |
| `descriptor_sha256`, `execution_sha256` | Exact descriptor and execution contract bytes |
| `migration_manifest_sha256` | New image's canonical migration-plan manifest fingerprint |
| `schema_fingerprint_sha256` | New image's canonical migration-plan database fingerprint |
| `complete_schema_sha256` | Complete PG15 catalog/ledger-shape schema fingerprint |
| `object_bounds` | Exact positive integer `max_buckets`, `max_objects`, `max_payload_bytes` |
| `probe_deadline_ms` | Explicit positive integer deadline, at most 2147483647 |

Limits and pins require actual site/release approval. The source supplies no
real-site defaults. The release-signed strategy adds code/catalog approval; the
independent recovery authority remains required. Before forward effects and
before service finalization, the existing verifier admits the signed, mode/site/
environment/operation-bound `recover` request at both recovery checkpoints. Its
artifact, restore, freshness and cache/job obligations remain active. A strategy
cannot substitute for missing or expired recovery evidence.

## Admission proof

The host requires the original pre-upgrade effect receipts and the exact
upgrade command's protected intent, output hashes and terminal result. A normal
nonzero exit can be admitted after SQL committed. A lost coordinator/CLI does
not prove that its migration child stopped: a surviving process session,
Compose one-off child or command without a terminal receipt blocks progress.
A later start/stop without its typed terminal receipt also blocks replay.

The fixed probe runs the canonical verifier from the authenticated new Backend
image. In one repeatable, read-only, strict-TLS PostgreSQL transaction it takes
the canonical migration advisory lock, refuses another active application
transaction, loads the release migration manifest, and requires a complete
checksum-valid ledger with no pending or unmanaged migrations. It also executes
the existing full PG15 catalog query inside that same transaction. The complete
validator rejects unsupported object kinds and verifies the signed full schema
pin. Database name, owner, OID, server/locale identity and every historical
ledger row must remain exact. New ledger rows must belong to the new release and
carry the canonical successful applied state. This proof authorizes no downgrade
and infers no compatibility from equal schema hashes.

Before SQL, the fixed `OBSERVE_OBJECTS` step runs a bounded S3-only observer after
the original cohort is quiesced. It verifies the unchanged original database on
both sides of the observation and publishes an immutable, checksum-protected
inventory bound to the original baseline, transaction, strategy and terminal
command. The journal must contain that exact typed step receipt before upgrade
or forward recovery. Historical transactions without this observation remain
BLOCKED; current contents cannot be substituted for a missing pre-SQL baseline.
Before either inventory probe, a read-only guard binds the old/new TLS endpoint,
port, region, private address and protected credential bytes to the original
Data-owned MinIO image, running container, published port and named-volume
identity. Credential hashes are compared internally and are not emitted.

The object observer lists every accessible bucket, including empty and unrelated
buckets, follows complete pagination, and hashes each current object through a
TLS GET stream. Counts, payload bytes and the explicit deadline bound the
observation. Deadline cancellation aborts requests and active response streams,
closes the PostgreSQL connection and releases its transaction lock. The host also
bounds its owned command process group; an unproven Docker child stays BLOCKED.
Timeout never yields PASS. Existing object contents and bucket names observed
before SQL must remain present and exact before the first forward effect, after
every forward step and after service finalization; additional keys are allowed.
The first admitted post-failure inventory is preserved as well. The adapter
issues no object PUT, DELETE or restore command. This preserves the recorded
pre-SQL/current objects and does not claim to restore historical object versions
or reconstruct unobserved earlier contents.

## Effects and retries

The existing journal and site locks own the operation. Recovery reuses canonical
deployment-run transitions to acknowledge proven migrations and complete Backend
readiness, starts the new Backend only when its complete configured service set
is unavailable, then uses the existing CMS, acceptance, authority, fresh Media,
observability, health, metadata and restart-policy adapters. No migration apply,
database inverse, cache reset or old-role start is in this path. An ended old
Media instance is never restarted. The new managed UUID must differ from it.

Each effect has a durable intent and checksum-protected terminal record, exact
command receipts, and container/authority/outbox observations. A missing terminal
record prevents replay. Failed read-only admission can be retried through a
separate typed read-only progress record before any effect intent exists.
Completed forward steps are verified and skipped. Source/classification records
remain truthful about this direction; no journal phase is forced to PREPARED.

The engine durably saves the forward recovery receipt before service
finalization. Its finalizer runs the ordinary manager outside the global site
lock, under the journal writer lock. An uncertain manager start is not repeated.
Readback requires the canonical effective unit and manager, permanently enabled
and active systemd state, the loaded maintenance guard, exact committed new
metadata/modes and the fresh Media identity. The post-manager receipt accounts
for canonical replacement of owned auxiliary containers. Only then may the
journal end in `EXECUTION_RECOVERED` with scope
`APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION`.

Repeated explicit `recover` performs read-only verification under the existing
locks. Discovery accepts its new catalog only after verifying the exact original
manifest, strategy, recovery and service-finalization receipts. Reset and pre-SQL
recovery receipts cannot impersonate this new-release catalog. Forward `resume`
after a recovery direction was chosen remains refused.

Before completion, the public read-only admission path can corroborate an exact
interrupted update whose SQL has already changed the old catalog. It verifies
the original journal/package/contract/baseline, current signed old/new role
membership and preserved resources, terminal upgrade evidence, the complete new
catalog pin, original pre-SQL object observation and exact historical ledger rows. The actual sorted ledger's
`migration_id:checksum` digest must equal the signed canonical manifest pin. It
creates no container or state and keeps classification `INTERRUPTED`; locked
recovery must still perform the new image's canonical probe and independent
recovery-evidence gates before any effect. This also admits a verified forward
receipt waiting for service finalization, without treating it as completed.
The same exact-journal path admits pre-SQL update/reset recovery only when the
actual database fingerprint still equals the protected original baseline. It
validates the signed mixed old/new cohort and preservation without demanding a
SQL terminal receipt or creating an object baseline. Wrong databases, foreign
cohorts and transaction bindings remain refused; the existing locked recovery
and uncertain-effect guards still determine whether an action can proceed.

## Evidence scope

`tests/native_forward.py` uses cached images, ephemeral localhost-only TLS and
one owned `network=none` namespace with no published ports. PostgreSQL, MinIO and
the serial new-image client declare at most 1152 MiB combined container memory.
It creates a synthetic canonical predecessor omitting the final migration,
captures the actual S3-only pre-SQL inventory, commits the new migrations, then
actually exits with code 17 before activation.
This exercises the canonical migration library, not a real installed r1 inventory
or the complete role `upgrade.sh`. The same production probe and full catalog
validator admit the new release; existing canonical deployment-run transitions
complete without another migration apply. The fixture verifies an original
application row, full historical ledger, database OID, object payloads, unrelated
bucket contents and an empty bucket. Actual pending migrations, a held canonical
migration lock, an expired probe deadline and an overwritten object are refused.
Cleanup selects only the exact random fixture ownership label and container IDs.

Host effect, crash-retry, systemd and public catalog tests use injected adapters.
They do not qualify an actual six-role site, target resources, fresh Media,
jobs executing, authenticated desktop transport or visible playback. Existing
R2 original hashes/journal/snapshot and packages remain unchanged. No staging,
route change, release package, production action or push is part of these checks.

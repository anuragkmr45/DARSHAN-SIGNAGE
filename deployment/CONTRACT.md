# Unified DARSHAN deployment contract v1

Status: IMPLEMENTATION IN STAGES; no release qualification or target activation.
Canonical branch: release-01. Original signed artifacts, evidence and R2 state are
immutable inputs, not files this implementation may rewrite.

## 1. Explicit operation, verified site and independent trust

Public commands are `sudo bash ./deploy.sh` and `./Deploy-Player.exe` on Windows.
Both require an explicit operation: fresh, update, reset, legacy-cms, resume,
recover, verify or status. They may prompt locally for omitted choices; unattended
execution with a missing choice is BLOCKED. Never infer reset or adoption from a
failure, a missing marker, stale pairing or a copied directory. Update preserves
data by default; reset authorization names exact database/cache scope and site.

A signed descriptor binds schema version, site, environment, release, host/address,
HTTPS/WSS/service ports, transport trust, volumes and compatibility.
`tls.ca_sha256` means SHA-256 of the raw canonical
`production/backend/certs/transport-ca.crt` file bytes, not an X509 or SPKI
fingerprint. The canonical direct API family binds cms to
CMS_PUBLIC_HOST/CMS_HTTPS_PORT, api to BACKEND_PRIVATE_HOST/API_HOST_PORT, media to
MEDIA_PRIVATE_HOST/MEDIA_CONTROL_PORT, object_store to
DATA_PRIVATE_HOST/MINIO_HOST_PORT, and optional live WSS to
MEDIA_PRIVATE_HOST/MEDIA_SIGNAL_PORT. Handoff verification compares these with
actual rendered ports, bind addresses, TLS configuration, CA copies and leaf
certificate SAN/issuer/key identity. A CMS-proxy API or a different device alias
requires an implemented explicit mapping; it is currently BLOCKED. Operation
intent is separate; a resume/recover intent must bind the original transaction.
The single-VM Linux execution family is
`STRICT_TLS_SINGLE_VM_PRODUCTION_ROLES`: QA, staging and production all use the
canonical strict-TLS `.env.production` role scripts, with separate signed site,
state, volumes, endpoints and environment approval. The file/profile name is not
an environment authorization. Older plaintext QA exports are not adopted by this
adapter. Windows QA retains its separate `qa` runtime/profile; ordinary staging
and production use production runtime. Approval/waivers never propagate
from staging to production. One ordinary stage/prod Player per Windows account
is supported initially. QA's profile/session/autostart isolation remains intact.

Independent first-use trust is a prerequisite, not obtained from the package's
own key/checksums. The operator verifies bootstrap bytes using a separately
approved bootstrap SHA-256 or allowed publisher through a trusted OS tool BEFORE
executing them. The controller requires an independently supplied expected package
manifest SHA-256 and an external protected release-public-key anchor/fingerprint
(or built-in independently provisioned key pin). It verifies the signature and
complete payload closure before importing delivered modules or executing role
helpers. A supplied key cannot approve itself. Existing protected site trust
must agree; disagreement blocks rather than replaces it. No signing private key
is provisioned to the target by trust bootstrap. Rotation needs its own approved
cross-signed trust transition; no arbitrary replacement switch is provided.

## 2. One existing lifecycle, not a second engine

Extend scripts/single-vm/replacement_transaction.py, replacement_host.py,
replacement_actuation.py and update_metadata.py. Pure discovery/contract modules
may precede them; they must not introduce another destructive journal/controller.
Canonical role INSTALL/UPGRADE/ADOPT, migration ledger, compatibility, authority,
TLS, witness, watchdog and teardown gates remain the underlying effects. Existing
fresh/legacy wrappers are adapters during migration, never an update bypass.
Unsupported host/operation adapters are explicitly BLOCKED. A passing pure plan
is not permission for runtime effects.

Lifecycle: DISCOVERED -> VERIFIED -> PLANNED -> STAGED -> RECOVERY_READY -> FENCED
-> QUIESCED -> DATA_READY -> ACTIVATED -> ACCEPTED -> METADATA_PUBLISHED ->
FINALIZING -> COMPLETE. Every persisted state/STARTED/DONE effect has a read-only
reconciliation decision; correctness never depends on except/finally executing.
Reconcile proves NOT_STARTED, COMPLETED or AMBIGUOUS per effect from independent
actual state and durable receipts. AMBIGUOUS mutation is BLOCKED pending approved
recovery. Do not replay uncertain SQL, cache resets, migrations or Media starts.

Effect intent and verified results are fsynced with parent-directory durability.
Global/transaction/role locks keep one coordinator. Do not call systemd while
holding a lock acquired by its manager. Metadata restoration and owned fence
removal are separate durable obligations. An already RESTORED publisher must
still run idempotent finalization. Installed release publication follows accepted
cohort state; INITIALIZING/resource receipts do not claim an installed release.

## 3. Complete stable preservation and R2 import

Version the canonical snapshot schema. Sort all unordered containers/mounts/
files/volumes/databases/drop-ins; preserve complete typed fields including mount
Mode/Propagation/driver/options, full Compose ownership/config files, object IDs,
file sets/hash/uid/gid/mode/link count, selectors, credentials, PKI, ordinary/Live
authority, schema/ledger, unit/drop-in and launch policy. Reject duplicate identity
keys. Separate volatile observations from preserved identity. Compare every field
of the defined baseline, not only the current file-hash preservation digest.
Authorized mutations are explicit phase-specific expected deltas.

The original R2 preservation/journal/package bytes remain unchanged. An import or
continuation record binds their original hashes, original signed package, source,
site, exact transaction and canonical comparison version. Revalidation may derive
a canonical view of an old snapshot; never overwrite/rebaseline it. FAILED_PRE_DATABASE
alone is not no-effects proof. A pre-fence continuation needs actual absent fence,
no persistent guard changes, original metadata/DB identity/cohort/policies intact,
no started activation effect and complete baseline equality. It records a new
continuation obligation, not a journal reset to PREPARED. No live R2 mutation is
authorized in development tests.

## 4. Data/recovery modes

Fresh proves no conflicting prior data/authority or proves resources were created
by this transaction. Keep-data update requires compatible original schema/ledger
and mode-appropriate independently signed isolated restore evidence. Sidecar
restore attestation must not pretend off-host protection. If policy requires
off-host recovery, local evidence remains insufficient. Restore admission precedes
service interruption; the final consistent recovery point must satisfy policy
before mutation. Preserve existing engine-image compatibility.

Reset is separate authorization: retain original unmigrated DB identity; create
and bind new DB identity; scope Valkey reset to the approved index/keys. Retained
DB identity is not disaster backup. Full recovery also requires cache/job restore
or qualified reconstruction, object consistency and fresh guarded Media. Never
restart an ended instance or resurrect revoked admissions/identities. After a
keep-data migration begins, old binaries/metadata are not schema rollback: require
proven compatibility, forward repair or approved DB/object restoration.

Legacy CMS discovery pins its exact cohort/config/mounts/images/ports and remote
Backend relationship. Retiring CMS grants no implicit database adoption/reset.

## 5. Concrete Windows helper and recovery

Implement a native C# .NET Framework 4.6.2 Deploy-Player.exe bootstrapper, compiled
by the existing approved Windows toolchain. It must NOT load blocked PowerShell
scripts indirectly, set Bypass or alter execution policy. .NET is an explicit
offline prerequisite; if absent/unapproved the helper is BLOCKED. Bootstrap bytes
still need independent first-use trust. Reuse the existing full NSIS payload and
native cache guard; no app rebuild unless its own code changed.

Normal-player SID owns the per-user operation. Preflight every canonical/legacy
path selector, profile and Chromium/session path BEFORE Electron constructors,
then verify actual doctor paths again. Preserve protected identity/certificates,
cache, pending queues, profile, installer state, exact environment values, owned
shortcuts and autostart/Run/task registrations. Acquire a per-user lock and durable
transaction outside replaceable program files. Stage without changing active
selectors. NSIS fixed application registration means a second install directory
is not assumed atomic. Qualified update/recovery must include installer registry,
cached installer and shortcuts as well as runtime bytes. Missing recovery assets
or incompatible candidate-written profile state block rollback.

Record intent/results before/after each registry/trust/runtime/selector effect.
On failure restore only the transaction's changed selectors/trust/owned launch
registration and compatible runtime via the supported installer repair path;
never overwrite live profile data or restore revoked credentials from backup.
No reset pairing or cache erasure is inferred from fresh Backend records.
Actual visible candidate playback and login/reboot are distinct qualification.

## 6. Canonical source and complete offline handoff

Canonical new layout is deployment/{contract,discovery,recovery,assets,offline,windows,package}.
Existing tested engine/role sources remain single-owned under scripts/single-vm
and scripts/bundle during staged migration. Move asset dependencies by byte-identical
copy with provenance and rendered-behavior tests; keep deploy/production until the
entire required builder closure is migrated and tested. Historical docs/compatibility
entry points can remain but may not create a competing lifecycle engine.

One generator reuses canonical signed role bundles and matching Windows installer.
It emits a complete immutable folder with six roles + recovery, controllers,
Windows payload, verified site descriptor, public trust, independent bootstrap
receipt, host prerequisite closures, manifests/signatures, FDE/recovery manual and
scoped evidence. No incident-specific supplements, final ZIP or target downloads.
Host closures bind OS/version/architecture/dependency hashes and must not silently
downgrade compatible Docker/image stores. Transport-CA and release signing private
keys are excluded. Device issuer key distribution defaults to denied; only an
explicit signed staging Backend-only exception with exact path/fingerprint may
reuse the operator's staging approval. Such an exception never enables production.

Required gate IDs: contract-v1, discovery-v1, preservation-v1, transaction-crash-v1,
recovery-modes-v1, windows-helper-native-v1, windows-paired-update-v1,
windows-playback-v1, offline-closure-v1, asset-parity-v1,
lifecycle-final-commands-v1, package-integrity-v1. Gate receipts bind source/component
hashes, scenario/environment, inputs and evidence; only applicable PASS may close
a required gate. SIMULATED cannot substitute for actual runtime/desktop evidence.
Unsupported scenarios remain BLOCKED and cannot be advertised as supported.

## 7. Execution records (implementation continuation)

The single command consumes manifested `site/execution.json` v2. It binds the
strict Linux role family, exact role archives and installer/manager, approved
database schema/ledger mapping, mode and byte-pinned target recovery requests,
scoped cache snapshot bounds and optional exact legacy CMS scope. Target password
files are protected local inputs; omitted fresh/reset bootstrap passwords are
requested only through the attached terminal before interruption. Never put
passwords into the handoff or evidence. Every mutating operation names a durable
transaction ID. A completed same-version command is read-only only after its
original signed manifest, exact contract, operation/site/environment/release and
actual installed health agree.

New operations use schema-v2 records in the existing ReplacementTransaction
engine. Original replacement records remain schema-v1 and are not rewritten.
`site/continuation.json` v1 binds the historical R2 transaction/package and
independently approved import policy to the current outer controller. Only locked
import/no-effects proof can create an immutable extension and child; all later
effects recheck its binding. Orphan child creation can finish its missing atomic
authority publication without replacing the child or parent.

Runtime adapter registration means source implementation availability, not
acceptance. Actual target, rollback, desktop and prerequisite gates remain
independently source-bound. In particular a scoped database/cache inverse must
not claim complete application/job/object/fresh-Media recovery without its
remaining acceptance. Unknown effects remain BLOCKED, not replayed.

Preserve existing application fixes; do not restore SSO or removed site-time
admission. Deployment changes do not resolve the historical Live reply-drop issue.
No production activation, push, ZIP, signed-artifact deletion or staging mutation.


## Staging test-candidate local safety semantics v2

`darshan.staging-candidate-local-safety.v2` is eligibility for an unqualified,
complete staging test delivery. It does not qualify a production release or
assert that an unknown target has passed admission. The existing production
handoff's twelve qualification gates and all runtime guards remain unchanged.

All four source/helper/full-installer-bound local checks must still pass:

- `source-regressions`: actual affected checks and explicitly scoped reusable
  unchanged-source evidence, with exact source bindings.
- `native-helper`: current compiled helper, complete committed build sources and
  actual native safety fixtures. This does not assert NSIS effect acceptance.
- `paired-start-identity-preservation`: actual owned Windows execution of the
  current helper and matching current payload, authenticated connection,
  unchanged pairing/certificates and visible assigned default evidence.
- `candidate-public-commands`: actual current public **read-only verify** and an
  actual **expected pre-effect refusal** of an observed unsafe ordinary
  installation. This check is a command-safety test, not a successful update.

The public-command evidence must retain the raw verifier's `PASS` with
`VERIFIED_BYTES_ONLY`, and the unsafe updater's raw `BLOCKED`/exit 20/exact
expected supported refusal reason/`application_effects=NONE`. A hash-bound native
local-facts report must prove the command reached ordinary-profile inspection
under the admitted package/policy/binding; a missing-package or descriptor error
cannot qualify. Both bind the
current source, helper and full installer. Both require equal before/after
application preservation hashes and proof that no baseline, adoption or NSIS
intent was created. A generic native error, fixture-only claim, relabelled raw
result or changed application state does not pass this safety check. Inspection
reports/private transaction evidence may be written; application effects may not.

The signed v2 safety record must separately declare ordinary Windows full
install/update acceptance `BLOCKED` or `NOT RUN`, with a precise reason;
staging lifecycle `NOT RUN`; and production `NOT_QUALIFIED`. These limits are
included in the generated handoff record. The assembled private evidence closure
is revalidated before publication against the signed safety record; late source
changes cannot acquire fresh copy hashes and bypass its references. The delivery must contain the actual
supported local-admission entry and its signed release capabilities, not a
collection-only stub or a fabricated target plan. Locally discovered SID, paths,
registration, tasks and profiles remain native facts, not release authority.

This distinction permits a complete test candidate to collect missing target
acceptance. It does **not** permit an unsafe target to proceed: actual local
admission, ownership, predecessor, pairing, compatibility, TLS, recovery,
migration, activation and teardown checks still run normally and may stop the
operation. No prior unsafe profile/ACL/registration is repaired, reset or adopted
merely to satisfy this delivery gate. Conditional R2 admission remains bound to
its exact immutable parent and locked target revalidation.

V1 safety evidence retains its original scope; it is not silently reinterpreted
as a successful current local update. Full installer effects, normal launch,
autostart, desktop playback, target lifecycle and production qualification are
separate acceptance claims and must retain their actual statuses.

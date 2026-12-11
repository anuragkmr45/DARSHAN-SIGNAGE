# Legacy R2 continuation implementation and evidence

11 December 2026. Source implementation and controlled development evidence only.
The actual `replacement-20261211-f3ceb27-r2` transaction has not been imported,
continued, reset or retried by this work. No new signed package or supplement was
created. The existing staging host was not contacted, and its network routes were
not changed.

## Preserved original and new records

The original `journal.json` stays at `FAILED_PRE_DATABASE`. The original
`preservation.json` and signed payload remain byte-identical. Metadata publication
continues to use the original transaction and its original protected backups.
Import never changes the original journal to `PREPARED`.

`legacy_import.import_continuation` calls the existing transaction engine's
continuation hook. The engine holds the parent journal lock and the existing
global lifecycle lock while the hook verifies an independently signed, explicitly
pinned import policy, the independently pinned original package signer, original
manifest and original journal/snapshot/metadata hashes. The complete original
identity, reset authorization, metadata cohort and historical preservation fields
must agree. Any effect marker, uncertain SQL outcome, maintenance fence, guard,
effect sidecar or restarted ended Media instance refuses admission.

The host collector reuses the real Docker, strict-TLS PostgreSQL, volume, file,
unit, authority, Valkey and ended-Media admission methods. It does not stage roles,
load images, request a password, synthesize missing captured bindings, create
bytecode in the original package, or write command/admission observations during
import. The publisher independently verifies all original metadata backup bytes
and the currently installed original metadata.

A successful hook creates `legacy-import.v1.json`, a private, immutable 0400
observation extension. Publication uses a temporary file, fsync, atomic rename and
directory fsync. Exact retries may reuse the same extension; a different policy,
source binding or observation fails. The record archives the exact original raw
journal, preservation and metadata bytes, binds the current controller manifest
and implementation hashes, and contains the complete newly observed preservation
baseline. Newly observed schema/ledger fingerprints and named-volume identities
are explicitly marked `UNKNOWN_NOT_CLAIMED` historically. They are not invented
values for the old snapshot.

The engine then independently repeats its actual no-effects/no-drift proof under
the same locks. Only that proof can produce `continuation.v1.json` in phase
`PRE_FENCE_CONTINUATION_ADMITTED` and the parent's durable continuation authority
sidecar. The extension itself always says `runtime_actions_enabled: false`.
A separate apply invokes the existing engine and repeats full live preservation
admission before its first effect. Every engine effect checks the immutable
extension hash and the parent's exact retained bytes. The host compares the full
new baseline, including schema/ledger and volume objects. The old ended Media
instance must remain ended; later activation must use a fresh managed instance.

The controller resolves only the canonical child, with exact parent hash,
identity, phase, authority marker and extension context. Apply, status,
reconciliation, recovery and bootstrap select that same active journal. Selection
reads the child's atomically saved record without taking its effect lock, because
the bootstrap subprocess must perform read-only admission while apply owns that
lock. Mutation methods still acquire the existing locks themselves.

The old signed bootstrap calls parent-only admission code. For an imported child,
the current trusted host source creates an immutable bootstrap entry with separate
provenance. It changes exactly the two recognized admission invocations to the
current verified controller and fixes their working directory to the original
sealed package. All original signed bootstrap bytes and guard semantics remain
intact. Unexpected source shape or call counts refuse rendering.

## Public command binding

The existing launcher verifies and seals the complete current outer delivery
before loading Python. Its narrow argument allowlist now recognizes
`import-legacy` and `reconcile`, and forwards no caller-supplied Python command,
package override or arbitrary option. Import requires an explicit
`--original-manifest-sha256` selector plus policy, signature, public-key paths and
independent policy/authority/original-signer SHA-256 pins. The current and original
model/contract bytes must be identical. The original sealed package is selected
from the transaction's canonical state directory. The current controller manifest
and original payload manifest are recorded separately.

These are implemented source interfaces, not instructions to run this source on
staging. A qualified trusted delivery and independently issued exact import policy
remain actual-target prerequisites. No real policy was issued by this work.

## Saved staging evidence and controlled execution

The saved staging handoff attachment
`~/.codex/attachments/fdf7fc35-181e-4dac-9675-ea48a5ade426/Pasted text.txt`
reports these historical diagnostic bindings:

| Record | SHA-256 |
| --- | --- |
| Corrected signed original manifest | `9900ff1c94b6cb80be6e0bb48fb982e92895cc5cadaa24d087f5f044e0eec8f8` |
| Original replacement contract | `c7abd6e161d3260d6a7248ab2cedd44a77f315d7bac88f9525de99fc60032c10` |
| Failed journal raw bytes | `4dba116e6511b5f4eacffd442cba0f357defbdc096f6d8df26a529310e0d708c` |
| Original preservation raw bytes | `eeaf08343640ebb8f99090333059b60cc8204f3d0e3a06ece4c204f051c9f203` |
| Original metadata record raw bytes | `b2acbce55c146b0720de53f8d5ee2855cec1849dd6b15a9b77594858cd81a444` |

That attachment reports original database OID 16384, strict TLS 1.3, a complete
24-container/63-protected-file match, all six volume mappings, no retired/failed
databases, no fence/guard, and the original Media instance still exited 137.
These are saved observations, not fresh qualification. The local
`installed-single-vm-inventory.json` is zero bytes; it contributes no evidence.
The actual raw original journal/snapshot/metadata files are not available locally.
Their historical hashes cannot be substituted with fixture bytes.

The existing corrected local signed package was independently verified read-only:
all 150 manifest entries and the RSA signature matched the saved manifest and
contract above. No package file was changed.

`legacy-continuation.test.py` executes the exact R2 identity through real RSA
verification, owned filesystem locks, immutable extension publication, the actual
StatePublisher, engine continuation, canonical active-child selection and a full
injected-host apply to `COMMITTED`. Runtime Docker/service/database effects are
SIMULATED. The fixture's schema, database OID, container and volume observations
are explicitly synthetic; they are never staging observations. Negative cases
cover independent signers, wrong identity, known-field and post-import drift,
started/uncertain effects, ended Media restart, extension tampering, wrong child
path, concurrent operation, retry after proof failure and active-child bootstrap
admission while apply's child lock is held.

## Remaining gates

Actual R2 import, fresh locked no-effects/no-drift observation, independently
issued policy, supported trusted-source delivery, final-command apply and crash /
recovery qualification on the original target are NOT RUN. These require staging
access and cannot be supplied by saved diagnostics or the fixture. Whole-site
restore, fresh Media activation, health, visible playback, Windows pairing and
production qualification are not inferred. Public generic deployment capability
gates remain controlled by the source-bound capability registry.

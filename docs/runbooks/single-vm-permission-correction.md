# R2 permission correction v1 — staging only

The canonical builder inherited umask 0002 for ordinary files and role signature
metadata. The installer restored those archive modes exactly. Replacement input
reads correctly refused group/other-write. A separate contract mismatch required
root-only Valkey URL permissions despite the canonical root:docker 0640 container
secret contract. Neither failure permits weakening the no-write or private-state
guards.

Correction v1 removes group/other write before signing and after authenticated
extraction, preserving read/execute bits. Role manifests/signatures are explicitly
0640. Private keys remain 0600 and container secrets remain 0640. The Valkey input
accepts only root-owned 0600 or root:docker 0640; its transaction copy remains
0600. Unsafe reads now identify exact path, UID, mode and link count without
printing file contents.

Existing R2 payload bytes and Windows installer remain unchanged. The correction
has its own signed package manifest and provenance. SINGLE_VM.json and
REPLACEMENT.json remain byte-identical, keeping the release and transaction
identity. The old sealed package is retained. Corrected packages use an immutable
manifest-addressed transaction package slot, including bootstrap admission. If an
old journal exists and no corrected slot was previously prepared, STOP: this
migration is only for the reported failed pre-prepare transaction.

## Operator continuation

1. Stop retrying the original R2 prepare. Do not activate or restart old Media.
2. Copy the new correction folder alongside R2. Independently verify delivered
   launcher/verifier/manifest and repair-script hashes, then run verify-package.sh.
3. Run `sudo python3 -I repair-replacement-permissions.py` from the new verified
   folder. This PLAN authenticates every existing role's manifest/signature and
   each declared file hash before reporting exact permission changes.
4. Only after PLAN passes, run the same command with `--apply`. It records a
   root-only before-image, then changes only authenticated file/directory modes.
   Signed bytes, identities, keys, data, volumes and services are unchanged. The
   canonical 0640 secret contract is restored, including the manually changed
   valkey-url file, only with authenticated bytes and root:docker ownership.
5. Run corrected `start-replacement.sh prepare <new-manifest-hash>`. Existing Data
   is verified and reused. Missing roles use the corrected installer. If blocked,
   preserve the exact error path/mode; do not apply, delete state or chmod broadly.
6. Activation is a separate step, allowed only after prepare succeeds. Use the
   corrected package for subsequent status/apply/recovery. Never mix its manifest
   with the original package launcher.

The migration refuses a prepared/mutated transaction, changed installed release,
active maintenance fence, wrong host/address, unsafe trust key, changed role
contents, links or non-root file owners. It does not delete either release or
replace either signed package in place. An unexpected failure after some chmods
requires inspection of its receipt; it is not permission to reset the transaction.

## Verification scope

Real signed fixture installer matrix: all six roles under umasks 0002/0022/0077,
root:docker ownership, preserved non-root group reading, secret/key modes and
executable helpers. All six actual R2 payloads pass original signed role
verification after write-bit removal; no services or images are started/loaded.
Canonical signing function tested on all six fixture roles under umask 0002.
Continuation/journal refusal and exact-path guard regressions are controlled
fixtures. Actual staging repair/prepare/activation remain NOT RUN here.

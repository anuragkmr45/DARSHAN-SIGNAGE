# Offline handoff and recovery

This folder is a transfer artifact, not evidence that a target was changed. Use
only the explicitly selected fresh, update, reset, legacy-cms, resume, recover,
verify or status operation supported by the signed site descriptor and gates.

Before executing deploy.sh or Deploy-Player.exe, obtain their exact SHA-256,
checksums/PACKAGE_SHA256SUMS.txt SHA-256, and the release-public-key fingerprint through
the independently approved channel. Verify using a trusted OS utility. The public
keys inside this folder are reference copies; they cannot approve themselves.
Provision approved protected trust independently and stop on an existing pin
mismatch. No private signing key or transport CA private key belongs on a target.

Verify the complete handoff signature and every payload against the independently
pinned release public key before importing controllers or running role helpers.
The signed runtime/bundle/ tree retains its own bundle, transfer and role signatures;
install roles using the existing canonical install-signed-role.sh and lifecycle
adapters. Host discovery and the exact signed inventory must agree. An absent or
mismatched prerequisite blocks execution. Do not install from the network, change
Docker versions automatically or reuse an image store with unproved compatibility.
Use only the matching OS/version/architecture offline package dependency closure.

Follow the site's approved local access policy for this sensitive transfer
folder. Keep role secrets within their approved role and site.
The only permitted device issuer exception is an explicitly signed staging policy
for the exact Backend key bytes; it does not approve production or another role.

Keep-data update requires the original schema/ledger and independently signed,
isolated restore evidence meeting the site's recovery policy before interruption.
If off-host protection is required, local sidecar restore evidence is insufficient.
Reset additionally requires explicit database and cache scope authorization. A
retained original database is not a disaster backup. Full recovery must also prove
cache/job recovery or reconstruction, object consistency and new guarded Media.

For interruption, retain the original journal, original package and original
preservation evidence. Use resume/recover bound to that transaction. Reconciliation
must prove whether each effect did not start, completed, or is ambiguous. Do not
replay uncertain SQL, migration, cache reset or Media start. After migration, old
binaries alone are not a database rollback. Use proven schema compatibility,
forward repair or approved database/object restore. Metadata restoration and fence
removal are separate durable obligations and both must complete.

On Windows retain the supported full installer, compatible repair assets,
per-user durable transaction, exact selectors, trust and owned launch registrations.
An installer failure does not authorize pairing reset, profile replacement or cache
erasure. Recover only changed owned selectors/trust/launch state and compatible
runtime through the supported installer repair path. Candidate playback and
login/reboot qualification are distinct required evidence. Unsupported recovery
remains BLOCKED; do not use execution-policy bypass or download a substitute tool.

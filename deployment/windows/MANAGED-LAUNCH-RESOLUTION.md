# Read-only same-scope managed launch resolution

`ManagedLaunchResolver.cs` selects verified launch authority for an already signed,
fixed normal-user task. It never changes the task, package, installed record,
profile or lifecycle journal, and never starts a process. The caller holds the
existing user coordinator, retains the original task package, and keeps the
returned `ManagedLaunchSelection` alive through launch admission. Its selected
package, installed-record bytes, observation receipts and all actual journals
remain held read-only.

The old task's signed launch policy must explicitly include:

```json
"package_resolution": {
  "schema_version": 1,
  "strategy": "JOURNAL_BOUND_SAME_SCOPE_V1"
}
```

The optional `retained_installed_record_sha256` is an independent exact-byte old
record approval and is valid only with that opt-in. The normal no-opt-in path
returns the original fixed package; the caller's existing full admission remains
required. No mutable pointer or package path becomes authority.

A current observed record includes `manifest_sha256`, `launch_transaction_id`,
`launch_site_descriptor` and `launch_windows_descriptor`. The resolver derives
its package solely as the canonical actual transaction's `package` child. The
manifest comes from that transaction's held, chain-verified binding and must
match the record. `SignedPackage` verifies its complete manifested closure and
the compiled release key. The record must match its terminal installed-observation
intent/result, current marker and declared successful doctor acceptance, with a
`candidate-ready` transaction. This verifies the recorded observation; it does
not claim fresh server acceptance, playback, login or reboot.

A recovered original record may omit `manifest_sha256`, including the original
adopted record that cannot embed the future package hash without a cycle. Its
selectors are observations rather than authority. The resolver requires one
unique terminal recovered context whose independently signed policy
`retained_installed_record_sha256` or effect-plan `installed_record_sha256`
matches the exact actual record, whose signed runtime set matches the actual old
ordinary installation, and whose policy covers every actual transaction binding.
Conflicting pins fail. A historical current record with a manifest may use this
path only after its own complete observation is verified and the only inventory
missing from its old signed package consists of recovered transactions. Incorrect
declared bindings never become a fallback. Older recovered policies missing a
later cycle are ineligible; two complete matching recovered contexts are
ambiguous and block.

During recovered-context search only, a fully signed same-site/environment
package for a distinct canonical QA instance is ineligible before reading any
managed-launch policy. Its site, descriptor, journal release and effect envelope
must agree, including SID and canonical program/profile roots. This permits a
known recovered fresh QA instance with no managed task to coexist with a paired
instance. Malformed envelopes, mixed roots and signatures still fail; an explicit
installed selector for the wrong instance remains a strict refusal.

Every selection clamps SID, site, environment, program/profile roots, descriptor
context, exact task plan and helper image. Both the selected package's helper
asset and the original task asset must match the actual running assembly. The
selected policy's runtime sets and transaction bindings are used after selection.
Complete actual transaction inventory includes directories without journals;
unknown, torn, nonterminal, incomplete-recovery and uncertain native-child
evidence blocks launch. Normal mutable application data is not compared with an
old whole-profile baseline during later launch.

`ManagedLaunchResolverTests.cs` contains 23 pure method regressions for scope,
independent record pins, exact inventory binding versus missing later cycles,
and distinct QA instance eligibility versus malformed envelopes/mixed roots.
They exercise the actual resolver methods and provide no fake signature or native
launch authority. Compile with all eleven native source files and select
`/main:ManagedLaunchResolverTests`; zero arguments or the existing transport's
unused single fixture path are accepted. Native compilation, signed-package
integration, task launch, desktop use and target acceptance are separately
recorded by the Windows runtime owner. Source tests do not qualify those gates.

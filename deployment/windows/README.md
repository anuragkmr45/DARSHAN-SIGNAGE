# Native Windows deployment adapter — source, not a qualified release

This is the Windows implementation slice of [contract v1](../CONTRACT.md).
`Deploy-Player.exe` is a C#/.NET Framework 4.6.2 executable. It uses the existing
full Electron Builder NSIS installer and the Player's existing `--doctor` and
native cache guard. It does not run the old PowerShell helpers, change execution
policy, elevate, download a runtime, import certificates, or implicitly launch a Player UI. Explicit signed managed launch uses the same pinned helper.
No qualified helper or replacement release package is delivered by this change.

The source now routes authenticated `fresh`, `update`, `resume` and `recover` to
native collectors and receipt-v2 effects after a signed schema-v3 effect plan and
actual state checks. Reset, migration, custom registration, unknown partial
paired state, administrator-owned task writes and changing/unmanifested task actions fail closed. Declared normal-user enabled tasks using an unchanged pinned native helper can be suspended and restored exactly.
There is no `QUALIFIED` boolean or CLI switch that bypasses those checks.

This is **not a qualified public release**. Actual limited-user fresh and distinct
full-installer paired recovery passed in bounded disposable cohorts; see the
[continuation evidence](../../outputs/unified-deployment-20261211/continuation-windows/REPORT.md).
Those exact source snapshots precede the independently reviewed public wiring.
Final public-plan/runtime results are recorded separately under [public acceptance evidence](../../outputs/windows-public-acceptance-20261211/). Source and disposable fixture success alone do not qualify a release; login/reboot and the complete failure matrix remain separate gates.
The historical [native report](../../outputs/unified-deployment-20261211/windows/REPORT.md)
remains unchanged. [Supported scenarios](SUPPORTED-SCENARIOS.md) distinguish
implemented source, actual bounded effects and remaining acceptance.

## Build and isolated tests

An approved offline .NET Framework >= 4.6.2 is required (registry Release >=
394802). The existing Framework64 compiler is used; no compiler installation is
needed. From `cmd.exe`, using an output directory outside the active Player:

```bat
deployment\windows\build.cmd C:\Users\NORMAL_USER\AppData\Local\Temp\darshan-helper-build
deployment\windows\tests\run-fixtures.cmd C:\Users\NORMAL_USER\AppData\Local\Temp\darshan-helper-fixtures-UNIQUE
```

The fixture directory must not already exist. An additional explicit native collector test can be run unelevated with `tests\run-native-collector-tests.cmd NEW_ABSOLUTE_DIRECTORY`. It creates only new owned files, ADS and hardlinks, one unique HKCU key and one unique limited-user task; its `finally` removes that key/task. It does not start the task, NSIS or Player. This is separate from the mutation-free fixture harness.

The fixture directory must not already exist. The fixture harness creates only
its own files, synthetic RSA-signed payloads and one disposable limited-user task whose exact suspension/restoration is exercised. It never runs NSIS, Electron,
PowerShell, the cache guard or a Player process and never edits the registry or
an existing profile. Its alternate signing pin is an internal test constructor;
the public executable has no trust-override argument.

## Independent first-use trust

Before running any delivered EXE, verify its exact bootstrap SHA-256 using a
separately approved receipt and a trusted OS tool, for example:

```bat
certutil -hashfile C:\ApprovedMedia\Deploy-Player.exe SHA256
```

Compare the output with the external receipt. A hash printed by that EXE, its
own package, or these build instructions is not that independent approval.
The executable additionally requires an independently supplied package manifest
SHA-256 and embeds the release-public-key DER SHA-256:
`7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c`.
It verifies RSA/SHA-256 PKCS#1 v1.5 signatures over the exact manifest bytes,
then the complete listed file closure, before reading delivered descriptors or
running a payload. The supplied public key must match the compiled pin. Key
rotation is unsupported and BLOCKED rather than silently trusted.

Package layout follows the existing single-VM signed package convention:

```text
checksums/PACKAGE_SHA256SUMS.txt
checksums/PACKAGE_SHA256SUMS.sig
trust/release-signing.pem
<signed site descriptor>
<signed Windows adapter descriptor>
<signed portable Player config template>
<signed full NSIS installer and qualification assets>
```

Only manifested files may be referenced. Manifest paths are relative forward
slash paths, case-collision free, without traversal, ADS, junctions, device/UNC
paths, reserved names or ambiguous trailing dots/spaces. Source files stay open
without write/delete sharing through staging; staged files are hashed again.
Descriptors are bounded strict UTF-8 JSON with duplicate fields rejected.

## Explicit command and scope

Every call supplies an operation; absence is BLOCKED. Windows supports this
bounded vocabulary: `fresh`, `update`, `reset`, `resume`, `verify`, `recover`.
The broader shared contract's unsupported Windows actions are BLOCKED. No
failure or missing profile infers `reset`.

```bat
Deploy-Player.exe --operation update --package C:\ApprovedMedia\release ^
  --manifest-sha256 INDEPENDENTLY_APPROVED_64_HEX_SHA256 ^
  --site-descriptor site/descriptor.json ^
  --windows-descriptor windows/deployment.json ^
  --authorization-ref staging/update-approval --from-release installed-release-id ^
  --transaction-id preapproved-transaction-id
```

With managed launch, choose the transaction ID before signing: its full binding,
including the adoption flag and current manifest substitution, must already be
in the signed policy. Forward update/resume checks the actual task bootstrap
package, policy capability, current binding, complete history and old/new runtime
sets before creating a new journal or starting an installer. A different package
requires explicit opt-in in that actual bootstrap policy.

Without `--execute`, a successful preparation still reports `BLOCKED` with
`PREPARED_EXECUTION_NOT_REQUESTED`; it grants no activation authority. `--execute` requests signed native effect-plan admission. Valid supported inputs may run the full installer and the non-UI Doctor command; missing plan, adoption, ownership or actual transport evidence blocks at its specific gate. Exit 20 means BLOCKED. Fresh installation with an actual strict API/config Doctor result and no paired identity reports `INSTALLED_AWAITING_PAIRING` with exit 10; authenticated WSS admission and playback remain NOT RUN. Authenticated paired readiness reports PASS/exit0 with scope EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED after joined proof and current runtime/registration readback. Fresh unpaired remains exit10. Exit 0 from `verify` means installed bytes only. None of these results means visible playback,
authenticated LIVE, reboot or native autostart passed.

`verify` is read-only: after authenticated package and path preflight, it checks
the complete installed runtime file set, including EXE, ASAR and native guard.
It does not stage files, create a transaction journal or start Electron.
`resume` and `recover` require an existing SID/site/environment/release/manifest
bound journal; they cannot silently create an interrupted transaction.

## Read-only native adoption report

A prepared, fixed-key signed discovery input can omit `recovery_report` and
reference a manifested `inspection_plan`. Run the same EXE as the normal user:

```bat
Deploy-Player.exe --inspect-profile --package C:\ApprovedMedia\discovery ^
  --manifest-sha256 INDEPENDENTLY_APPROVED_64_HEX_SHA256 ^
  --site-descriptor site/descriptor.json --windows-descriptor windows/adapter.json
```

The schema1 inspection plan has exactly `schema_version`, `sid`, `site`,
`environment`, `target_machine`, `os_version`, `from_release`, `profile_schema`,
`program_root`, `profile_root`, `retained_installer`, `runtime_files`,
`original_uninstaller_sha256` and `preserved_tasks`. These are signed facts;
`os_version` is the helper's .NET-reported comparison value, not a Windows release
qualification. Normal ownership, strict config/path checks, complete ordinary
runtime/registration, actual task discovery and quiescence are mandatory.

This command never dispatches lifecycle effects or starts Electron. It writes a
new private evidence directory under `%LOCALAPPDATA%\DARSHAN\Inspections`,
containing the native canonical snapshot and unsigned `adoption-report.json`.
Keep the canonical snapshot private: registry/environment observations may
contain unrelated secrets. The report contains hashes, including required
`launch_security_sha256`; it is discovery input requiring independent review
and signing into the later update package. It does not approve its own update.
Existing managed markers, active Players, unsigned scope, unavailable queries or
unknown ordinary installation state block export. No profile, identity,
configuration or task is changed.

## Signed Windows adapter schema v1

The Windows adapter references the canonical signed site descriptor rather than
providing a second site/environment authority. The complete site v1 schema is
checked, including host/endpoints/ports/TLS, compatibility, volume closure,
allowed actions, policy validity and action-scoped authorization references.
`--authorization-ref` must match this exact site's environment/action policy.
Update additionally requires a distinct `--from-release` matching the bound
installed profile record. This adapter requires strict HTTPS/WSS.

```json
{
  "schema_version": 1,
  "site_descriptor": "site/descriptor.json",
  "site": "example-site",
  "environment": "staging",
  "release": "candidate-id",
  "profile": {
    "schema": "existing-player-config-v1",
    "compatible_from_schemas": ["existing-player-config-v1"],
    "config_template": "windows/config.template.json"
  },
  "runtime": {
    "installer": "windows/DARSHAN-Player-candidate.exe",
    "files": {
      "DARSHAN-Player.exe": "<sha256>",
      "resources/app.asar": "<sha256>",
      "resources/native/windows-cache-read-guard.exe": "<sha256>"
    }
  },
  "recovery_report": "windows/exact-target-recovery-qualification.json"
}
```

`runtime.files` must contain the **complete** runtime file set; the three shown
entries are mandatory examples, not a complete accepted manifest. No such
candidate/recovery descriptor is manufactured or signed by this source change.
The JSON template permits literal `@PROFILE@` in path strings; expansion is
restricted to the current SID-derived profile root before path validation.

The deployment policy's `qa`/`staging`/`production` label is separate from the
Backend identity environment. Only an explicit signed
`player.environment.name` sets that Player identity pin. When it is omitted,
normal persisted/file configuration resolution remains authoritative; the helper
does not synthesize a Backend pin from the deployment label. Ambient aliases are
cleared for both Doctor and normal launch. QA runtime isolation and all Backend
identity/TLS checks remain enforced. Authenticated Doctor success alone does not
prove the normal pairing-status/bootstrap or visible playback journey.

An existing nonempty canonical profile requires either an independently pinned
protected installed record, or explicit `--adopt-profile` plus a manifested signed
native discovery report. Adoption verifies old complete runtime/uninstaller,
standard registration, exact raw native discovery and actual paired identity
before publishing typed management observations. Caller flags never claim an
unknown directory. The report pins SID/site/environment/schema/roots/release,
full installer, discovery digest and eight identity hashes (device, certificate
DER, key, identity CA, credential, auth serial, raw device state and cert metadata).
Private material is never exported. Ownership/DACL, schema compatibility,
every configuration layer and ambient canonical/legacy selectors must pass.
An active Player/native guard blocks requested effects; staging and read-only
byte verification do not terminate or interrupt it.

Ordinary staging/production retain the established per-user
`%LOCALAPPDATA%\DARSHAN\Sites\<site>` root and production runtime policy. QA has
an explicit transaction-specific `%LOCALAPPDATA%\DARSHAN\QA\<site>\<transaction>`
root with separate `program` and `profile` children, `qa` runtime, and its own
Chromium session child. QA never changes the
ordinary autostart entry. QA still shares the installer's fixed registration identity. Effects require absent or exactly owned registration, quiescence and a complete declared task scope. An alternate directory does not authorize coexistence. Optional signed `qa_instance` selects a stable QA instance for an update while each transaction keeps a separate journal.

## Signed native effect plan v3

The signed `recovery_report` asset is now an effect plan, not a success label.
It requires `schema_version: 3`, `driver: owned-user-nsis-v2`, `operation`
(`fresh` or `update`), SID/site/environment, exact machine/OS, to-release,
profile schema and `PRESERVE_WITHOUT_MIGRATION`, exact program/profile roots,
candidate installer hash, manifested `candidate_uninstaller`, original cached
installer hash (or `ABSENT` for fresh), the complete `preserved_tasks` list and a `managed_tasks` array.
`runtime.uninstaller_sha256` must equal that manifested uninstaller's hash.
The optional profile `transport_ca_asset` is a manifested public CA file copied
only into a newly claimed profile; no OS certificate import occurs.

Update additionally requires `from_release`, manifested `retained_installer`,
complete old `runtime_files`, `original_uninstaller_sha256`,
`profile_preservation: RETAIN_ORIGINAL_NATIVE_PROFILE`, and transport expectations
(`compatibility_generation`, `maximum_age_seconds` 1–120; optional independently
approved exact `server_release_id`). Exactly one of `installed_record_sha256` or
manifested `adoption_report` is admitted; the report requires `--adopt-profile`.
The compatibility policy remains `PRESERVE_WITHOUT_MIGRATION`.

A same-volume hold retains the original profile's complete native IDs/security/
ADS/bytes/metadata. A private candidate copy has new IDs but must initially match
all logical data/security/streams/timestamps. Recovery retains the candidate
whole and restores the original directory. Before any old NSIS inverse and again
before profile moves, a complete candidate's credentials and durable state/work
closure must still match the original. Changed state/authority/revocation,
commands, queues/cache or unknown work blocks recovery and retains both profiles.
Even heartbeat-only state changes conservatively block. General after-use
rollback is unsupported; it needs a supported forward/compatible profile
procedure. Incomplete pre-Doctor copies reconcile typed hold/copy receipts.
No unknown profile data is recursively deleted.

Generated NSIS 1.0.0 registration is the supported shape; custom values/subkeys/
ACLs and unknown partial runtime are rejected. `managed_tasks` entries bind name,
raw XML/security hashes, manifested `action_asset` and exact arguments hash.
Only a normal-user owner, limited interactive principal and single pinned native
helper action qualify. Durable suspension precedes baseline; disabled task state
and zero instances are required. Only the native Settings.Enabled line may
differ while disabled. Restore requires exact original raw XML/security/enabled
state. Other declared tasks are read-only. Scripts, administrator-owned writes
and direct Player tasks whose image changes remain blocked. Canonical Electron
login-item/Run registration is observed and preserved.

Optional `managed_launch` references a manifested schema1 policy binding SID/site/
environment/roots/task, complete `runtime_sets` and exact transaction bindings.
The same helper accepts `--managed-launch --package PATH --manifest-sha256-file
PRIVATE_RECEIPT --site-descriptor ASSET --windows-descriptor ASSET`.
Only `@CURRENT_MANIFEST@` resolves to the already verified outer manifest; past
bindings use fixed digests. The task pins a manifested current or retained helper
asset; a future bootstrap update cannot silently change its launcher. Before
Electron the launcher checks exact enabled task XML/security/action, private
paired installed identity, complete runtime/registration/effective paths and
terminal journal/native child receipts. Immediately before process start it also
requires current security inputs to equal the genuine accepted Doctor seal.
Recovered adopted originals instead require the signed discovery report
`launch_security_sha256` projection of config/auth bytes, streams, owner and ACL,
without candidate file IDs or mutable heartbeat/work. Missing original security
authority and any security drift block launch. It holds the user coordinator for the
Player lifetime. Launch receipts measure an attempt, not playback/login.

An old immutable launch package can explicitly opt in with
`package_resolution: {schema_version: 1, strategy: JOURNAL_BOUND_SAME_SCOPE_V1}`.
The read-only resolver selects only a fixed-key verified package retained under
an actual private same-site/environment journal. It holds the original task
package, selected package, installed record and journal handles through launch.
The original task XML/security/action/helper hash and SID/site/environment/
program/profile scope remain exact; the original site's validity policy still
applies. Current records bind their transaction and signed descriptor assets to
completed installed-observation and Doctor receipts. A recovered old record
requires a unique complete recovered context independently pinning its exact
bytes (`retained_installed_record_sha256` or the signed original-record pin).
Every actual transaction must remain covered by exact bindings. Missing,
ambiguous, nonterminal or changed authority blocks; the resolver never writes a
pointer or edits signed folders. See [the exact resolution contract](MANAGED-LAUNCH-RESOLUTION.md).

Fresh claims an initially absent private profile atomically and records its file
identity before writing configuration. Recovery retains the entire new profile
under private transaction state, including unexpected files; it does not delete
that data. The retention intent, directory identity and normalized complete tree
are reconciled before recovery can succeed. Creation gaps preserve/block.

Doctor exit zero is insufficient. Each bounded read-only attempt declares a
private directory before child start, seals security inputs before even a failed
first attempt, and uses a fresh native random challenge. All prior children must
have bound terminal receipts before another attempt/effect. A late resume may
obtain a fresh proof without NSIS replay; identity/TLS/config security drift
blocks. Captures bind image, arguments, environment, cwd, full input closure and
stdout/stderr. Actual selected-config CA references, device-state and certificate
metadata are included. Fresh provisioning writes a minimal canonical runtime
layer before its first seal; signed CONFIG2 remains authority.

After joined exit, full current runtime/registration and retained original are
checked again before acceptance/publication. Acceptance checks actual loaded
configuration, paths, packaged runtime and strict API TLS. Paired updates require
signed-v1 namespace admission at the canonical approved Engine.IO URL, native
device/certificate hashes, fresh challenge/session/PONG, server connection/
release/compatibility, connected observation and joined close. Bare websocket
reachability cannot replace this proof. It proves admission at the recorded
instant, followed by closure. Visible playback, LIVE, offline, login and reboot
remain separate measurements.

## Durable boundary and remaining qualification

A SID-restricted named coordinator serializes operations across Windows sessions.
Before a new transaction can stage or create its journal, read-only admission
enumerates the actual private same-site/environment transaction directories.
Every other context must have a complete matching journal chain, terminal
candidate-ready/recovered direction and bound terminal native children. Unknown,
incomplete or busy contexts block without creating a new transaction. Managed
launch additionally requires the actual directory set to be covered by exact
signed transaction bindings; absent declared future IDs are allowed. Read-only
journal parsing never appends a missing binding.

The journal lives outside replaceable program files under
`%LOCALAPPDATA%\DARSHAN\Deployment\<site>\<environment>\<transaction>` in a
SID-owned private directory. A transaction file lock excludes concurrent writers.
Append records use write-through I/O and `Flush(true)` and reject torn/changed
records. They bind SID/site/environment/release/independent manifest, preserve
the initially selected operation, and record install/recovery/doctor intent
before starting each effect. NSIS start intent, exact PID/start/session/image
receipt and hash-bound terminal exit are separate durable obligations. Missing
start receipts, active processes, missing terminal results, changed receipts,
relevant installer processes or an existing NSIS appId mutex block recovery and
replay. Hash chains detect corruption; they do not replace
the SID/DACL authority boundary. Windows power-loss/directory durability is
still a native qualification case, not established by fixture tests.

After an uncertain installer result, `resume` inspects actual complete file sets.
Candidate bytes allow continued verification; original bytes cannot claim a
candidate success; a partial/unknown install requires explicit `recover`.
Reconciliation never blindly reruns NSIS. Recovery requires a retained full
installer, exact old runtime file manifest, proven profile compatibility and
actual registry/shortcut restoration. The public driver implements this narrow
signed scope; its actual source/build/runtime cohort must be identified
separately. Bounded fresh effects use native uninstall only when original
registrations/shortcuts were absent. File-hold v2 records the complete original
native entry, deliberately protects its Access inheritance while preserving all
ACE permissions and owner/group, and records the exact protected entry before
and after the same-volume move. Every later effect requires the complete held
entry to match. Recovery restores only the recorded Access descriptor and any
creation-time change caused by returning the original inode to its old name;
the complete original native entry must then match exactly. Missing protection
or move receipts and changed bytes, streams, links, IDs, ACLs or other metadata
block rather than authorize a metadata repair. Existing legacy receipts remain
unchanged; an already exact restored original can be verified read-only, while
a legacy held file without the new phase evidence remains blocked. The
paired adapter retains exact owned shortcut identities, invokes the pinned old
full installer once, restores held shortcuts and compares recursive typed
registration, profile and launch state. It never imports registry snapshots or
blindly replays terminal or uncertain installer effects. Unknown registration,
profile compatibility, credentials or durable work remain explicit refusals.

For an original unprotected descriptor without `AutoInherited`, the managed
Access setter can add that control bit. A bound metadata phase may recognize
only the exact original raw descriptor with that one bit added, with all other
native fields still proved. An additional versioned intent binds the original
descriptor and uses the file-specific DACL API to restore its exact bytes while
the inode is pinned. Full raw security and original native readback remain
required. Extra ACL changes, a missing metadata phase and drift after a completed
Access or full-restore receipt block; they do not authorize another repair.

New fresh installs also record the installed program root's native identity,
security, attributes and streams against the actual terminal install receipt.
After a known terminal uninstall, recovery can remove only that same empty root
through a pinned native delete handle. A swapped root, unknown child or stream,
missing ownership receipt or uncertain child is preserved and blocks recovery.
The final new fresh baseline requires the program root to be absent. Native
file-hold and empty-directory fixtures exercise these guards without NSIS or a
real profile; current public install/recovery qualification is a separate gate.

The final public acceptance record must distinguish the unchanged ordinary
portable baseline, a disposable ordinary NSIS seed with an approved paired
clone, and each current public helper effect. Older effect cohorts do not
qualify changed source. Logged-in desktop behavior, LIVE, offline playback,
native login, reboot, power loss, unusual names and concurrent sessions remain
separate measurements. Reset/migration and recovery after durable candidate
state changes are unsupported. Installed observations are published only after
current runtime/registration readback and accepted effective configuration and
authenticated transport; they do not grant release GO or playback acceptance.

Explicit recover may inspect configuration/ownership from the full native-proven
retained original when an active copy is torn; fresh quarantine requires the
durable created-directory ID receipt. Resume and launch never use this recovery
exception. Missing copy completion is treated as a true pre-effect copy gap only
when no later native, Doctor, installed-observation or lifecycle evidence exists;
later evidence makes a lost receipt an explicit refusal. Known durable-state
drift is rejected before choosing recovery direction, then rechecked before
each inverse effect.

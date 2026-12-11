# Native Windows deployment adapter — source, not a qualified release

This is the Windows implementation slice of [contract v1](../CONTRACT.md).
`Deploy-Player.exe` is a C#/.NET Framework 4.6.2 executable. It uses the existing
full Electron Builder NSIS installer and the Player's existing `--doctor` and
native cache guard. It does not run the old PowerShell helpers, change execution
policy, elevate, download a runtime, import certificates, or launch a Player UI.
No qualified helper or replacement release package is delivered by this change.

The source now routes authenticated `fresh`, `update`, `resume` and `recover` to
native collectors and receipt-v2 effects after a signed schema-v2 effect plan and
actual state checks. Reset, migration, custom registration, unknown partial
paired state, enabled managed tasks and administrator-owned tasks fail closed.
There is no `QUALIFIED` boolean or CLI switch that bypasses those checks.

This is **not a qualified public release**. Actual limited-user fresh and distinct
full-installer paired recovery passed in bounded disposable cohorts; see the
[continuation evidence](../../outputs/unified-deployment-20261211/continuation-windows/REPORT.md).
Those exact source snapshots precede the independently reviewed public wiring.
The final public signed-plan entry point, ordinary adopted profile, complete
failure matrix and candidate playback/login acceptance have not been qualified.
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
its own files and synthetic RSA-signed payloads. It never runs NSIS, Electron,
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
  --transaction-id operator-chosen-unique-id
```

Without `--execute`, a successful preparation still reports `BLOCKED` with
`PREPARED_EXECUTION_NOT_REQUESTED`; it grants no activation authority. `--execute` requests signed native effect-plan admission. Valid supported inputs may run the full installer and the non-UI Doctor command; missing plan, adoption, ownership or actual transport evidence blocks at its specific gate. Exit 20 means BLOCKED. Fresh installation with an actual strict API/config Doctor result and no paired identity reports `INSTALLED_AWAITING_PAIRING` with exit 10; authenticated WSS admission and playback remain NOT RUN. Exit 0 from `verify` means installed bytes only. It never means visible playback,
authenticated LIVE, reboot or native autostart passed.

`verify` is read-only: after authenticated package and path preflight, it checks
the complete installed runtime file set, including EXE, ASAR and native guard.
It does not stage files, create a transaction journal or start Electron.
`resume` and `recover` require an existing SID/site/environment/release/manifest
bound journal; they cannot silently create an interrupted transaction.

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

An existing nonempty ordinary profile must have an independently adopted
`.deployment-profile.json` binding `sid`, `site`, `environment`, `schema`, `release`; this
helper does not invent a marker for an unknown profile. Its owner/DACL must be
private, compatible schemas must explicitly include its existing schema, and
every existing config layer must pass path checks. Unknown compatibility,
unknown ownership, a different environment, or a conflicting ambient
canonical/legacy selector is BLOCKED with existing
identity/certificates/cache/queue bytes preserved.
An active Player/native guard blocks requested effects; staging and read-only
byte verification do not terminate or interrupt it.

Ordinary staging/production retain the established per-user
`%LOCALAPPDATA%\DARSHAN\Sites\<site>` root and production runtime policy. QA has
an explicit transaction-specific `%LOCALAPPDATA%\DARSHAN\QA\<site>\<transaction>`
root with separate `program` and `profile` children, `qa` runtime, and its own
Chromium session child. QA never changes the
ordinary autostart entry. QA still shares the installer's fixed registration identity. Effects require absent or exactly owned registration, quiescence and a complete declared task scope. An alternate directory does not authorize coexistence. Optional signed `qa_instance` selects a stable QA instance for an update while each transaction keeps a separate journal.

## Signed native effect plan v2

The signed `recovery_report` asset is now an effect plan, not a success label.
It requires `schema_version: 2`, `driver: owned-user-nsis-v1`, `operation`
(`fresh` or `update`), SID/site/environment, exact machine/OS, to-release,
profile schema and `PRESERVE_WITHOUT_MIGRATION`, exact program/profile roots,
candidate installer hash, manifested `candidate_uninstaller`, original cached
installer hash (or `ABSENT` for fresh), and the complete `preserved_tasks` list.
`runtime.uninstaller_sha256` must equal that manifested uninstaller's hash.
The optional profile `transport_ca_asset` is a manifested public CA file copied
only into a newly claimed profile; no OS certificate import occurs.

Update additionally requires `from_release`, manifested `retained_installer`,
complete old `runtime_files`, `original_uninstaller_sha256` and
`installed_record_sha256`. The latter pins an independently adopted private
`profile/.deployment-installed.json`, binding SID/site/environment/schema,
program root, release and full installer hash with scope
`SIGNED_ADOPTED_NSIS_PAIR`. The helper does not invent adoption for unknown data.
Currently supported generated registration is the observed NSIS 1.0.0 shape;
custom values, children, explicit ACLs and unknown partial runtime are rejected
before a new native effect. Product tasks are discovered and must match the
plan; they must already be disabled and owned by the normal user.

Fresh claims an initially absent private profile atomically and records its file
identity before writing configuration. Recovery retains the entire new profile
under private transaction state, including unexpected files; it does not delete
that data. The retention intent, directory identity and normalized complete tree
are reconciled before recovery can succeed. Creation gaps preserve/block.

Doctor exit zero is insufficient: its receipt binds image, arguments, environment,
working directory, input closure and captured output. Acceptance verifies the
actual loaded config, effective paths, packaged runtime, HTTPS/WSS and strict TLS,
and observed strict API readiness. A fresh unpaired profile can be installed awaiting pairing. A paired update additionally requires actual authenticated Socket.IO readiness; the current app Doctor's bare Engine.IO open is insufficient and its missing authenticated observation remains an explicit gate. A terminal-bound config/CA closure prevents
stale output from accepting changed inputs. Candidate pairing, visible playback,
LIVE, offline playback, login and reboot remain separate acceptance.

## Durable boundary and remaining qualification

A SID-restricted named coordinator serializes operations across Windows sessions.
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
actual registry/shortcut restoration. The public adapter refuses to claim this
proof today. Bounded fresh effects use native uninstall only when original registrations/shortcuts were absent. A same-volume hold retains the original cached installer file ID, ACL, streams and timestamps; recovery accepts only the pinned candidate cache before replacing it with that held original. Native directory metadata is restored and the complete canonical observations are compared. The internal disposable paired adapter retains exact owned shortcut identities, invokes the pinned old full installer once, restores those held shortcuts and compares recursive typed registration, profile and launch state. It never imports registry snapshots or blindly replays a terminal or uncertain installer effect. That proof does not extend to an arbitrary pre-existing installation or unknown profile. Core fixtures test the protocol independently of release gates.

Still required before a qualified release: adoption and preservation of an ordinary existing installed/profile baseline, signed compatible recovery-plan integration and scoped normal-user launch authority; fresh failure cleanup; reset's explicit retained-profile recovery;
effective doctor JSON/path/config acceptance; before/after-effect process loss;
actual partial-install and retained-installer recovery; concurrent sessions;
long/unusual names; active helper handles; power loss; logged-in fullscreen,
LIVE, offline playback, native login, reboot, and preservation of the existing
ordinary Player/profile. No installed-release publication is implemented by
this slice. The existing signed packages, R2 evidence and Player runtime remain
unchanged.

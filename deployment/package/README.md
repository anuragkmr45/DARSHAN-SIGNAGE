# Complete offline handoff generator

`handoff.py` consumes the canonical signed production bundle and existing verified
component exports. It never rebuilds applications, installs host tools, executes
NSIS, changes a target, creates a ZIP or downloads anything. `plan` and `validate`
are read-only. `generate` writes one new immutable directory outside the source
checkout only after the same complete gate succeeds. Existing outputs are never
overwritten. There is no bypass, partial-release or synthetic-release CLI option.

The implementation is governed by [contract v1](../CONTRACT.md). A real handoff is
currently **BLOCKED**: actual controller/lifecycle, exact Windows helper/recovery,
paired update/playback and full target qualification are not complete. The unit
suite's ephemeral authorities and fake image/EXE bytes qualify only the generator's
input handling. They do not produce usable or approved runtime releases.

Current qualification status (documentation, not an authorization receipt):

| Required evidence | Current status |
| --- | --- |
| Public Linux mutation adapters and actual full lifecycle/crash/recovery acceptance | Source adapters exist; actual complete source-bound target qualification remains BLOCKED |
| Exact native Windows helper recovery and actual paired update/playback acceptance | BLOCKED; native fixtures or an owned installer rehearsal cannot close these gates |
| Exact OS/version/architecture targets and complete offline prerequisite installation | NOT RUN for a releasable handoff |
| Contract/discovery/preservation, asset parity and package integrity | Fixture checks exist; source-bound independent release qualification remains NOT RUN |

All twelve gates below remain mandatory. A source change invalidates receipts
bound to the previous implementation inventory. Current fixtures, import plans
and read-only checks do not authorize a real folder or any target activation.
The generator also checks the public controller's immutable capability registry
before accepting artifact or gate claims. Its exact tracked `capabilities.py`
bytes must match this generator's trusted source; the supplied source is never
imported. Lazy adapter registration establishes implementation availability only;
all twelve actual qualification gates remain mandatory. An unavailable operation
still blocks even when signed claims say PASS. The source now supports the strict
TLS single-VM role family; split-VM execution is explicitly unsupported.
Complete handoff also requires the trusted source-owned `assess_complete_lifecycle()`
to report no unsupported cases. The implemented narrow managed-update forward
recovery and paired signed-transport Doctor paths now close their source cases.
This does not qualify arbitrary partial-SQL recovery or after-use profile merging.
Reset's retained-database/cache and fresh-Media recovery has concrete host
effects; actual restored jobs, candidate desktop/autostart and target acceptance
remain separate required gates. A callable adapter, operator boolean or authentic
signed PASS claim cannot clear a genuinely incomplete source case or replace
actual qualification. This whole-handoff guard does not disable individual
operations used in controlled tests.

```bash
python3 -B deployment/package/handoff.py plan --config /approved/private/handoff.json \
  --release-trust-key /independent/release-public.pem --release-trust-sha256 APPROVED_DER_SHA256 \
  --gate-trust-key /independent/qualification-public.pem --gate-trust-sha256 APPROVED_GATE_DER_SHA256
```

Use `validate` for the identical strict check. A future authorized `generate`
additionally requires `--output /approved/new-folder` and
`--signing-key /external/protected/release-private-key`. The private signer is
used locally and is never copied. Release and qualification authorities must
have different independently supplied public-key fingerprints. Errors expose
reason codes, never private inputs, subprocess output or environment values.

The JSON config has `schemaVersion: 1`, `contractVersion: 1`, `branch:
"release-01"`, `sourceCommit` for the committed clean deployment implementation,
`siteName`, `releaseId`, and `scenario` with `topology` (`single-vm` or `split-vm`),
`environment` (`staging` or `production`) and all eight explicit contract
`operations`. Paths resolve relative to the config file, except absolute supplied
input paths. Required input fields are:

| Field | Required content |
| --- | --- |
| `bundleRoot` | Complete canonical builder output, with bundle/role/transfer signatures and exact payload closure |
| `components` | Existing artifact directories `server`, `cms`, `media`, `player` |
| `componentSourceCommits` | Explicit original clean artifact source commits for those four components; these may precede the deployment implementation commit |
| `sitePolicy` | Signed JSON, with sibling `.sig`, binding exact sensitive input policy and descriptor |
| `linuxExecution` | `path` to signed execution v2 JSON (sibling `.sig`), `assets: {}`; static payloads use canonical paths already in the closure |
| `updateForwardRecovery` | Signed `path` (sibling `.sig`) to exact forward strategy v1; required for a complete handoff with update support. Binds transaction, original/new release, descriptor/execution hashes, canonical new migration/schema fingerprints, explicit probe deadline and object bounds. Independent recovery evidence is still required |
| `continuation` | Optional signed R2 continuation v1 JSON `path` (sibling `.sig`) and exact explicitly referenced `site/...` import-policy/signature/public-key `assets` |
| `nativeHelper` | `path` to actual `Deploy-Player.exe` and `manifestPath` |
| `windowsInstaller` | `path`, exact `sha256`, `kind: "full-nsis"`; must occur in verified Player export and canonical bundle |
| `windowsDeployment` | `path` to Windows descriptor and `assets` map of delivered `windows/...` names to supplied files |
| `prerequisites` | [Exact offline closure manifest](../offline/README.md) |
| `gateReceipt` | Independently signed gate receipt JSON, with sibling `.sig` |

The matching native helper manifest requires `contractSchemaVersion: 1`,
`sourceCommit`, `releaseId`, `architecture: "x64"`, `targetFramework:
".NETFramework,Version=v4.6.2"`, `executableSha256`, `installerSha256` and
`embeddedReleasePublicKeySha256`. The helper source and actual native tests are
also bound by the gate receipt. `build.cmd` and all twelve compiled C# source files
are mandatory provenance, while only the compiled helper ships. An MZ prefix is only a file-shape check; actual
native qualification is mandatory and cannot be replaced by it.

The [Windows adapter descriptor](../windows/README.md) must reference
`site/descriptor.json`, the exact full installer at `windows/<filename>`, complete
installed runtime hashes (EXE, ASAR and native cache guard included), a compatible
profile config template and a version-3 native effect plan at `recovery_report`.
The Windows descriptor remains schema 1. The plan requires driver
`owned-user-nsis-v2`, explicit fresh/update operation, exact site/environment/
release, target machine/OS/SID, derived user program/profile roots, compatible
profile schema, candidate full-installer pin, manifested candidate uninstaller
matching `runtime.uninstaller_sha256`, original cached installer pin (or ABSENT
for fresh) and exact preserved task scope. `QUALIFIED`/`PASS` labels cannot replace
this schema or grant effect authority. Config, plan and required installer assets
must be supplied in `windowsDeployment.assets`; its keys must exactly match the
plan/template's referenced assets, so unreferenced supplements are refused.
Update additionally requires the
original release, complete original runtime file map, original uninstaller and
either a protected installed-record hash or explicit native-discovery adoption
report, retained full installer and non-ABSENT cache pin. The native report must
include its measured `launch_security_sha256` over the content-only security
projection, in addition to the complete native discovery and paired identity
hashes. Missing older-report fields are refused rather than backfilled. Exactly one installed
record/adoption path is permitted. The signed plan also declares complete managed
and preserved task scopes, same-volume original-profile retention and actual
authenticated transport expectations. Unsupported custom or administrator-owned
tasks remain blocked. A complete handoff pins the expected Backend release;
transport compatibility does not require rebuilding unchanged Backend code. `windowsDeployment.retainedArtifact` must provide
the old verified Player export's `path`, `releaseId` and `sourceCommit`; the
retained installer must be present in its valid canonical artifact manifest,
which is copied as signed provenance. The generator does not manufacture recovery reports,
claim an old ASAR is rollback or infer an installed runtime from an installer name.
All these bytes are bound to the gate receipt and package signature; a valid plan
does not establish native or playback qualification. Current reset is unsupported
by the native effect-plan driver and cannot be advertised as qualified.

The Windows descriptor may also reference a manifested `inspection_plan` for
the same EXE's explicitly read-only `--inspect-profile` producer. Its schema-1
scope must exactly match the paired plan's predecessor, roots, machine/OS/SID,
runtime, retained installer, uninstaller and preserved tasks. The producer's
measured hash-only report is unsigned and grants no adoption authority; it must
be independently reviewed and signed into the later update. Inspection-only
inputs cannot satisfy this complete-handoff generator's required effect plan,
actual qualification gates or signed adoption report.

Signed `site/execution.json` v2 binds descriptor hash, strict single-VM profile,
model identity/volumes, six exact `runtime/bundle/transfer/...` role archives,
canonical signed-role installer, and `runtime/scripts/single-vm/manage-single-vm.sh`.
Password files and recovery-request inputs are explicit protected absolute target
references (or visible local terminal input where supported); the generator does
not read or copy them. Recovery bindings, cache bounds, database compatibility and
legacy scope remain typed inputs revalidated by the locked executor. Optional
`site/continuation.json` is restricted to the exact staging R2, immutable original
state/package paths and hashes, original package pin and separately signed import
policy/authority pin. Only its three explicitly referenced static policy assets
are copied. No arbitrary engine path or implicit secret collection is accepted.

The semantic verifier checks the descriptor against actual signed rendered artifacts,
not a receipt alone. `tls.ca_sha256` is SHA-256 of the exact bytes at
`production/backend/certs/transport-ca.crt` inside the canonical bundle. It is
neither an X509 certificate fingerprint nor a public-key fingerprint. CMS, object
store and Player CA copies must be byte-identical. Certificate fingerprints in
the canonical configuration manifest are checked separately.

| Descriptor endpoint | Exact canonical configuration fields |
| --- | --- |
| `cms` | HTTPS `CMS_PUBLIC_HOST`, `CMS_HTTPS_PORT` |
| `api` | HTTPS `BACKEND_PRIVATE_HOST`, `API_HOST_PORT` |
| `media` | HTTPS `MEDIA_PRIVATE_HOST`, `MEDIA_CONTROL_PORT` |
| `object_store` | HTTPS `DATA_PRIVATE_HOST`, `MINIO_HOST_PORT` |
| optional `live` | WSS `MEDIA_PRIVATE_HOST`, `MEDIA_SIGNAL_PORT` |

These are the real builder keys; `CMS_PRIVATE_HOST`, `BACKEND_HOST_PORT` and
`MINIO_API_HOST_PORT` are not substituted aliases. Descriptor ports and origins
must agree. The current family is `canonical-direct-backend-v1`: an API pointing
at the CMS proxy, or a different Backend device alias, is explicitly BLOCKED.
Only the currently rendered TLSv1.2 minimum family is supported; a descriptor
cannot claim a stricter minimum than the signed services implement.

Read-only native `docker compose config --format json` verifies actual role
publication ports, target ports, explicit bind addresses, TLS settings and read-only
certificate mounts against both role environments and configuration manifest.
External Compose include/extends references are refused before invoking the CLI.
It never contacts a target, starts a service or downloads an image. Canonical
Nginx directive blocks must select the signed CMS certificate, verify HTTPS
Backend/socket/object-store upstreams, use the correct trust file, and use the
builder's exact DNS verification names (role/site defaults for IP routes, or
explicit manifest overrides). Leaf certificates must have matching SANs, a valid
chain to the exact CA, matching private keys and the signed manifest fingerprints.
Player/template HTTPS/WSS and strict validation, CMS proxy origins and Media
control/witness/signaling origins must also agree. Missing media TLS artifacts
or any unsupported mapping blocks; no external certificate is inferred.
These derived mapping facts are bound into gate receipts and signed HANDOFF.json.

The site policy schema has `schemaVersion: 1`, `siteName`, `releaseId`,
`environment`, `defaultSensitiveDistribution: "deny"`, `descriptor` with
`path: "descriptor.json"`, `signaturePath: "descriptor.json.sig"`, exact `sha256`,
and `sensitiveInputs`. Every sensitive input entry names exact bundle-relative
`path`, `sha256`, `role`, and `classification` (`leaf-key`, `runtime-secret`,
`site-configuration`, `device-issuer-key`). The descriptor reuses the shared
snake_case `validate_site_descriptor` schema. Unlisted/stale sensitive files,
wrong roles and unsafe modes block. Transport CA and release signing private keys
are forbidden even when renamed. A private CA cannot claim leaf classification.

The only issuer exception is environment `staging`, path
`production/backend/certs/device-ca.key`, role `backend`, classification
`device-issuer-key`, with `deviceIssuerException` exactly containing those
`environment`, `role`, `path`, `sha256`, plus `publicKeySha256` (DER public key),
`siteName` and `releaseId`. The signed exception is scoped to those bytes and
cannot approve production or another role. Original artifacts are never edited.

Gate receipt schema `darshan.handoff-gates.v1` requires `schemaVersion: 1`,
`siteName`, `releaseId`, exact `scenario`, `syntheticOnly: false`, `qualifiedTargets`
and `bindings`. `bindings` must equal the freshly measured object containing:

- `sourceCommit`, complete `implementationFiles` provenance, separate `runtimeFiles` closure and four complete `componentFiles` maps;
- `runtimeCapabilities`, measured using the matching trusted public-operation registry;
- `lifecycleCoverage`, measured using the same trusted source-owned complete-case assessment;
- `siteInputs`, the exact signed execution/optional continuation/static-asset hash map;
- `bundleManifestSha256`, `sitePolicySha256`, `prerequisitesSha256`;
- `nativeHelperSha256`, `nativeHelperManifestSha256`, `windowsInstallerSha256`,
  `linuxEntrypointSha256`, derived `semanticMapping`, and the exact delivered `windowsAssets` hash map.

`implementationFiles` binds every tracked tested source under `deployment/**`
and canonical `scripts/{bundle,export,bootstrap,single-vm,site-time}/**`, excluding
Python cache bytes. It is provenance only. Ignored local inputs and untracked
private files are never copied. Source must be committed and clean.

`runtimeFiles` is a separate explicit allowlist: effect-free `deployment/__init__.py`,
`deployment/main.py`, shared `deployment/capabilities.py`, Linux execution and
continuation modules, direct
contract/discovery/offline Python modules, recovery `__init__.py`/`crypto.py`/
`evidence.py`/`preflight.py`/`forward.py` verifiers, and the required non-test Linux
single-vm engine Python/shell/SQL files. Only this map is copied beneath `runtime/`.
Windows C# sources, build scripts, test/fixture code (including local SID/QA
paths), generator/build/export tooling, recovery producer/signing tooling and duplicate
asset templates are excluded.
`scripts/single-vm/legacy_import.py` is included for the explicit public R2 bridge;
its tests and producer tooling remain excluded. Import planning does not qualify
the actual pre-fence readmission path.
The compiled helper, existing NSIS payloads and canonical bundle already provide
Windows and role runtime bytes. Scoped sanitized evidence is copied separately.

Artifact provenance is checked using the existing canonical verifier;
server/CMS/Player must satisfy its shared artifact-source constraint, and Media
is independently verified. Signed canonical bundle component provenance must
equal the verified manifests.

All twelve contract gate IDs are mandatory, unique and applicable to the exact
scenario. Each requires `status: "PASS"`, `evidenceClass: "actual"`, exact
`scenario`, and nonempty `inputs` entries with relative `path`, exact `sha256`,
and `classification: "public-scoped-evidence"`. Referenced evidence bytes are
verified and copied. Structured secret values/private keys are refused. Runtime
crash/recovery, Windows native/paired/playback, offline closure and final public
commands additionally require `executionScope: "qualified-target"` and exact
`targetIds`. Pure fixture scope cannot close those gates. Missing, FAIL, BLOCKED,
SIMULATED or NOT RUN evidence blocks. A signature authenticates an attestation;
only the independent qualified authority may attest actual test results.

The output contains root `deploy.sh` and `Deploy-Player.exe`, unchanged canonical
`runtime/bundle/`, implementation paths under `runtime/{deployment,scripts}/`, `windows/` payloads, `site/` descriptor
and policy, scoped `evidence/`, `offline/` exact closures, public-only `trust/`,
`RECOVERY.md`, provenance and `checksums/PACKAGE_SHA256SUMS.txt/.sig`. The supplied
release public key is copied to `trust/release-signing.pem` to match the native
helper. Every output file is covered; role/transfer/bundle signatures remain valid.
No final ZIP or incident-specific supplement is created. The signed BACKUP_MODE
must be explicit. EXTERNAL_SIDECAR update/reset/resume/recover requires the supplied
signed Backend role to contain the exact current canonical dispatcher, both
upgrade recovery gates and byte-matching current verifier runtime closure.
Existing exports lacking that closure remain BLOCKED; source availability or
receipt labels cannot substitute for the actual supplied role bytes. This check
does not qualify a target or authorize a new export/build.

The command returns an `independentBootstrapReceipt` outside the folder, with
the package manifest hash, bootstrap file hashes and public-key fingerprints.
Deliver and approve this through the independent channel before executing either
public command. An in-folder key or hash cannot approve itself. The packet is
sensitive site material; follow the [access and recovery manual](RECOVERY.md).

Run only isolated generator fixtures with:

```bash
python3 -B deployment/package/tests/test_handoff.py
```

All fixture directories and keys use temporary `darshan-SYNTHETIC-...` roots and
are removed after the suite. No real deployment folder or target is used.
Positive assembly fixtures patch the internal capability verifier in-process and
bind an explicit `SIMULATED` / `SYNTHETIC_SOURCE_ONLY` assessment. This is unit-test
code only; there is no CLI, policy or receipt override. A separate unmocked test
simulates an empty implementation registry and proves unavailable adapters still
refuse signed `PASS` / `actual` gate claims.
The positive fixture also patches complete-lifecycle assessment with an explicit
SIMULATED binding. A separate test leaves the current case assessment unmocked
and requires refusal despite authentic signed PASS/actual gate labels.

## Optional native managed launch

A schema-3 Windows effect plan may reference a manifested `managed_launch` policy.
It binds the exact SID/site/environment, effective program/profile roots, one
owned limited-user task, the complete verified candidate/retained runtime maps
and exact transaction bindings. The current transaction may use the literal
`@CURRENT_MANIFEST@`, resolved only to the independently verified enclosing
manifest hash; historical transactions require exact digests. This avoids a
self-referential manifest without creating a trust override. The task's fixed
manifest-digest file remains private user-owned input. No policy can authorize an
unknown executable, runtime set or transaction. Managed launch and native task
preservation require actual current-helper acceptance, independently of generator
fixture validation.

A fixed managed task may opt into `package_resolution` with exactly
`schema_version: 1` and `strategy: JOURNAL_BOUND_SAME_SCOPE_V1`. The same native
helper may then resolve the current observed installed record through its exact
private journal and staged, independently signature-verified package. SID, site,
environment, roots, task/action and complete actual transaction coverage remain
mandatory. An optional `retained_installed_record_sha256` pins a genuine old record
for uniquely verified recovered-context resolution. Unsigned pointers, arbitrary
paths, ambiguous candidates and unknown or nonterminal effects are refused. This
supports a task whose old immutable package does not preknow the new runtime;
neither the old signed folder nor the task XML is silently rewritten. Runtime
qualification must test that old-binding-to-new-release transition on Windows.

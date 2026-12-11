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
| Public Linux mutation adapters and actual full lifecycle/crash/recovery acceptance | BLOCKED; public commands currently plan and refuse unimplemented mutation adapters |
| Exact native Windows helper recovery and actual paired update/playback acceptance | BLOCKED; native fixtures or an owned installer rehearsal cannot close these gates |
| Exact OS/version/architecture targets and complete offline prerequisite installation | NOT RUN for a releasable handoff |
| Contract/discovery/preservation, asset parity and package integrity | Fixture checks exist; source-bound independent release qualification remains NOT RUN |

All twelve gates below remain mandatory. A source change invalidates receipts
bound to the previous implementation inventory. Current fixtures, import plans
and read-only checks do not authorize a real folder or any target activation.
The generator also checks the public controller's immutable capability registry
before accepting artifact or gate claims. Its exact tracked `capabilities.py`
bytes must match this generator's trusted source; the supplied source is never
imported. The current empty mutation-adapter registry therefore refuses a real
handoff even if a signed receipt claims every gate passed. This closes the earlier
gap where signed labels alone could accept unimplemented public operations.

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
| `nativeHelper` | `path` to actual `Deploy-Player.exe` and `manifestPath` |
| `windowsInstaller` | `path`, exact `sha256`, `kind: "full-nsis"`; must occur in verified Player export and canonical bundle |
| `windowsDeployment` | `path` to Windows descriptor and `assets` map of delivered `windows/...` names to supplied files |
| `prerequisites` | [Exact offline closure manifest](../offline/README.md) |
| `gateReceipt` | Independently signed gate receipt JSON, with sibling `.sig` |

The matching native helper manifest requires `contractSchemaVersion: 1`,
`sourceCommit`, `releaseId`, `architecture: "x64"`, `targetFramework:
".NETFramework,Version=v4.6.2"`, `executableSha256`, `installerSha256` and
`embeddedReleasePublicKeySha256`. The helper source and actual native tests are
also bound by the gate receipt. An MZ prefix is only a file-shape check; actual
native qualification is mandatory and cannot be replaced by it.

The [Windows adapter descriptor](../windows/README.md) must reference
`site/descriptor.json`, the exact full installer at `windows/<filename>`, complete
installed runtime hashes (EXE, ASAR and native cache guard included), a compatible
profile config template and an actual exact-target recovery report. Its config,
recovery report and different retained full installer must be supplied in
`windowsDeployment.assets`. `windowsDeployment.retainedArtifact` must provide
the old verified Player export's `path`, `releaseId` and `sourceCommit`; the
retained installer must be present in its valid canonical artifact manifest,
which is copied as signed provenance. The generator does not manufacture recovery reports,
claim an old ASAR is rollback or infer an installed runtime from an installer name.
All these bytes are bound to the gate receipt and package signature.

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
- `bundleManifestSha256`, `sitePolicySha256`, `prerequisitesSha256`;
- `nativeHelperSha256`, `nativeHelperManifestSha256`, `windowsInstallerSha256`,
  `linuxEntrypointSha256`, derived `semanticMapping`, and the exact delivered `windowsAssets` hash map.

`implementationFiles` binds every tracked tested source under `deployment/**`
and canonical `scripts/{bundle,export,bootstrap,single-vm,site-time}/**`, excluding
Python cache bytes. It is provenance only. Ignored local inputs and untracked
private files are never copied. Source must be committed and clean.

`runtimeFiles` is a separate explicit allowlist: effect-free `deployment/__init__.py`,
`deployment/main.py`, shared `deployment/capabilities.py`, direct
contract/discovery/offline Python modules, recovery `__init__.py`/`crypto.py`/
`evidence.py` verifiers, and the required non-test Linux
single-vm engine Python/shell/SQL files. Only this map is copied beneath `runtime/`.
Windows C# sources, build scripts, test/fixture code (including local SID/QA
paths), generator/build/export tooling, recovery producer/signing tooling and duplicate
asset templates are excluded.
`scripts/single-vm/legacy_import.py` is also excluded: it is an independent signed
legacy-baseline import planner with no public runtime caller or activation
authority. Its tracked bytes remain in source provenance; admitting an import
plan still requires a separately qualified actual pre-fence readmission path.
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
must be explicit. EXTERNAL_SIDECAR update/reset/resume/recover remains BLOCKED
while canonical Server role preflight still requires off-host evidence; the new
recovery evidence verifier does not create a fallback or qualify that integration.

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
requires the real current registry to refuse signed `PASS` / `actual` gate claims.

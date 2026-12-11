# Exact host prerequisite closure v1

`prerequisites.py` is a read-only validator. It has no installer, package-manager,
network or automatic Docker downgrade path. A controller must recheck the actual
host against the qualified inventory immediately before an effect. The generator
checking supplied inventory is not a fresh observation of a target.

The manifest has `schemaVersion: 1`, `kind:
"darshan.offline-prerequisites.v1"`, `networkPolicy: "deny"`,
`automaticDowngrade: false`, and nonempty `targets`. Every target binds:

- unique `id`, explicit `roles`, exact `platform` (`os`, `version`, `architecture`);
- `inventoryPath` and `inventorySha256` for captured JSON with exact `platform`
  and `packages: {requirement_id: {version, architecture}}`, `targetId`, exact
  descriptor `addresses`, and Windows `machine`/`sid` identity;
- nonempty `requirements`, each with exact `id`, `version`, `architecture`,
  the same `platform`, explicit exact-version `dependencies`, and one `provider`.

The independent gate receipt's `qualifiedTargets[id]` must exactly equal
`{platform, roles, inventorySha256}`. The manifest target ID set must exactly equal
the full qualified target ID set, including Linux and Windows; complete role
coverage cannot substitute for an omitted host's prerequisite closure.
All six Linux service roles, Recovery and
Windows Player are mandatory. Descriptor host IDs/addresses must exactly match
qualified inventory, every Linux role has one target, role image architectures must
agree, and single-VM/split-VM target counts must agree with the scenario. Exact
Windows machine/SID/OS version must match the supplied recovery report. This implementation understands Ubuntu
`amd64`/`arm64` `.deb` and Windows `x64` `.msi`/`.exe`. An OS/version combination
is supported only after the exact signed target qualification; this list alone
is not a claim that every Ubuntu or Windows version is qualified.

Available providers use `kind: "available"`, exact `installedVersion`, and the
same `inventorySha256`; the captured installed package version/architecture must
also agree. A Docker Engine already present at a different version blocks. The
validator never assumes a different engine is compatible with the existing image
store, chooses an older Docker package, or changes an installed version.

Offline providers require `kind: "offline"`, relative `path`, exact `sha256`,
`format` (`deb`, `msi`, `exe` as appropriate), relative `metadataPath` and exact
`metadataSha256`. Metadata is independently captured from the native package and
must exactly equal the requirement's `id`, `version`, `architecture`, `platform`,
and `dependencies`. The actual `offline-closure-v1` gate must prove native
metadata extraction, supplier/authenticity approval, image-store compatibility,
and a successful no-network install on the exact OS/version/architecture. A JSON
metadata claim by itself does not establish those facts. Every dependency must
be another exact-version requirement with its own available/offline provider.
Wildcards, ranges, architecture substitutions and OS-version substitutions block.

Linux capabilities required by this implementation are bash, python3, openssl,
coreutils, tar, jq, docker-engine, docker-compose-plugin, iproute2, systemd, curl,
util-linux, libc-runtime, sed, awk, grep, findutils and gzip. These map the existing
canonical host check's actual commands to explicit capability providers; native
package names and transitive runtime libraries remain explicit metadata/closure
requirements. Windows requires dotnet-framework plus every dependency measured
by native qualification for the installer, Player and cache guard. Exact approved .NET >=4.6.2 and native feature/policy behavior
must be proved by qualification. Every additional transitive prerequisite is
explicit; base OS availability is never inferred from a package's presence on
the build machine.

Inventories, native metadata and offline packages are copied preserving their
signed relative manifest paths beneath `offline/`; same-name OS/architecture
payloads should use separate directories. Paths reject links, traversal, ADS,
control characters and Windows device/reserved names. Targets never download a
missing package or substitute a package from another release.

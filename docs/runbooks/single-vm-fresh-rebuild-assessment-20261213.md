# Single-VM fresh rebuild assessment — 13 December 2026

This is a read-only package comparison and preparation checkpoint. It does not
implement a fresh deployment, qualify the application, or authorize replay of a
historical recovery transaction.

## Current staging report

The operator reports manually clearing the staging VM. The returned output from
`darshan-cms` shows Docker 29.1.3, Compose 2.40.3, no listed containers or volumes,
and 171 GiB available on `/`. `/opt/darshan` and `/var/lib/darshan` were not listed;
`/etc/darshan` remains. The earlier host report showed Ubuntu 26.04 x86_64,
6 CPUs and 9.2 GiB RAM. These are operator-returned observations, not a new
connection or acceptance test from this builder.

Do not apply old sequence/OID assumptions or invoke the old R2 continuations on
this reported cleaned state. Inspect remaining trust, authority and service
configuration before selecting a supported fresh-install operation. Empty Docker
output alone does not establish that every host installation record is absent.
Do not delete remaining certificates or trust material to make admission pass.

## Compared inputs and scope

The older retained role folders are:

```text
/home/hexmon/.local/share/darshan-production-packaging/single-vm-20261201-d6f3b2e/target/bundles/pxe-drdo-single/2026-12-02-3e8604b-single-vm/production
```

The newer retained expanded role folders are:

```text
/home/hexmon/Desktop/DARSHAN-SIGNAGE/outputs/fde-standard-20261212/linux-roundtrip/DARSHAN-pxe-drdo-SINGLE-VM-2026-12-12-580acf7-STAGING-PATCH/runtime/bundle/production
```

All six role-manifest detached signatures in both inputs verified against the
existing builder release public key. Data and Media `start.sh` and
`health-check.sh` bytes were also checked against their respective signed role
manifests before comparison. Image identities below are compared signed manifest
entries; this review did not rehash all large archives or execute their images.

The Downloads file
`DARSHAN-pxe-drdo-SINGLE-VM-2026-12-02-3e8604b-r2.zip` is zero bytes and cannot
serve as the original archive for end-to-end ZIP/TGZ comparison. Retained signed
folders provide the comparison input instead. Previous installation is not proof
that every service or feature was qualified.

| Component | Comparison |
| --- | --- |
| PostgreSQL | Same image identity, `sha256:aae6554de426ae1990f1a939ff183a0299146cf7142a6f4c379c3357af9cc2d8` |
| MinIO | Same image identity, `sha256:bfd38b976f36680ac25c4b69fa059493f188e03d5d971502a434fefb4c0479d3` |
| Valkey | Same image identity, `sha256:f8c1a646f4b31ae4dc3980ff06723a20b533ea1123b9796d450d78ed53ad6d3e` |
| Monitoring/base web images | Corresponding signed image references and native IDs match |
| Backend | Changed from retained QA image `sha256:9efd138db3beff09e316a34ad1154acae4411fc05d174e4ba2791f5595e7545f` to `sha256:8d6a6154e4607fdd17b5c4c722a1c3a7fcf91c39f7f26eb9a03eb68107fd1ee5` |
| Media | Changed from retained QA image `sha256:c0426f7d630f36e30d573ac03d3b5f3cb3df1738e661df750f14791dfd40511f` to `sha256:f51a0bfc746d96553339991e2d23d93da5746897e666d27108533ad74ffbf5b1` |
| Backup | Changed image reference and native identity |
| CMS | Built web assets changed; corresponding NGINX image identity matches |
| Data/Media health checks | Byte-identical between compared role folders |
| Data/Media startup scripts | Only difference is the added coordinated restart-policy validation |
| Backend role closure | Adds security-transfer guards and recovery/preflight dependencies; installation and other scripts also changed |

## Why the prior deployment had partial state

The replacement path intentionally quiesced application services, retained the
original database by renaming it, and created a new application database. See
`scripts/single-vm/reinitialize-application-database.sql`. Both databases existed
by design for typed recovery, not because TGZ extraction duplicated a database.

`scripts/single-vm/replacement_transaction.py` records effects and keeps failed
post-database activation in `RECOVERY_REQUIRED`. Partial service state and an
uncommitted release are therefore possible when activation fails. A retained
database and fence are safety mechanisms, not the underlying startup fault.

Earlier evidence established image-metadata inspector refusals, terminal-input
loss in a wrapper, and shortened Docker IDs passed to a strict full-ID inspector.
Later operator-returned reports describe a Data startup timeout and then a Media
`SFU_START_TIMEOUT`. This comparison does not establish the precise latter causes
or prove that a fresh installation eliminates those runtime defects.

## Source and next build requirements

The operator's Windows checkout reported `release-01@0363404c`, with uncommitted
changes in `deployment/media_continuation.py`, its test, and `WORKING_STATE.json`.
Both returned application-path comparisons against `efcacb5` were empty for
`darshan-server`, `darshan-cms`, `darshan-media` and `darshan-player`. Thus those
checks show no newer tracked application changes on Windows; they do not qualify
its unfinished recovery code or establish equality of all deployment tooling.

For a fresh build:

- Use the canonical builder with a new release/output identity; do not overwrite
  an old signed package or hand-edit archives.
- Prepare a fresh-install configuration. The retained 580acf7 builder input uses
  `VOLUME_PROVISIONING_MODE=require-existing` and must not be reused blindly on a
  machine reporting zero volumes. Do not simply toggle it without checking the
  rest of the replacement-specific policy and security-retention inputs.
- Reconcile completed reusable startup fixes separately from old-transaction
  continuation code. Do not claim unfinished Media recovery was tested.
- Verify that the selected build excludes SSO and removed site-time admission;
  this is an operator requirement, not a result established by this comparison.
- Verify current CPU/RAM and offline prerequisites against the selected package;
  do not disable its resource or activation guards to accommodate the host.
- Generate the six role packages and required recovery/support assets through
  the existing builder, then verify manifests, signatures, compatibility and
  actual fresh-start behavior before calling them deployable.

No source runtime fix, application build, package publication, service operation,
staging deployment, private-key distribution, push or ZIP was performed here.

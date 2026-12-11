# Linux execution source contract

11 December 2026. This describes source behavior and owned development fixtures.
Actual whole-site fresh/update/reset/legacy lifecycle qualification is NOT RUN.
No staging command, new signed package, supplement, deployment or production
activation was performed by this work.

`deployment/linux.py` supplies typed host effects to the existing versioned
replacement engine. Its package must already have passed independent manifest,
external trust-anchor and complete payload verification. It accepts no shell plan,
test-root option, implicit reset or arbitrary effect callback from package data.

## Signed execution input

`site/execution.json` must be manifested and have exactly these v2 fields:

- `schema_version: 2`, `runtime_profile:
  "STRICT_TLS_SINGLE_VM_PRODUCTION_ROLES"`, `site`, `environment`, `release`,
  `descriptor_sha256`.
- `archives` for the exact six roles, `installer`, `manager`: manifested package
  paths. Large archives are streamed against their exact manifest hashes.
- `model`: the same site, approval environment, release and six named volumes as
  the descriptor.
- `admin_password_file`, `acceptance_password_file`: protected absolute local
  inputs or null. Null requires a visible local TTY on the first attempt. Input
  is retained privately, validated before interruption, reused on retry, and
  never printed. Initial-password policy comes from the authenticated Backend
  archive; acceptance input is available before an update can quiesce roles.
- `backup_mode`: `APPLICATION_OFFHOST` or `EXTERNAL_SIDECAR`.
- `recovery_requests`: operation keys `update`, `reset`, `recover`, each containing
  exactly an absolute protected `path` and independently signed input `sha256`.
  Request bytes, context, backup mode and policy match authenticated role inputs.
  An application verifier's Backend root is the canonical original role root.
- `database_compatibility`: null for creation, or exactly `from_release`, integer
  `schema_version`, `schema_sha256`, `ledger_sha256`. The declared version is a
  signed release mapping; it is never guessed from arbitrary migration IDs.
  Read-only admission matches actual complete schema/ledger fingerprints.
- `cache_snapshot_bounds`: null when unused, or explicit positive `max_keys` and
  `max_payload_bytes` for reset snapshot/restore. No operational limits are
  invented by this adapter.
- `legacy`: null, or the exact canonical legacy scope described below.

The approval environment `qa`, `staging` or `production` remains distinct from
this server runtime profile. Every server environment uses strict-TLS canonical
`.env.production` roles, separately bound site/state/ports/volumes and policy.
Old plaintext QA exports are outside this adapter. Actual QA six-role acceptance
is NOT RUN.

## Admission and concrete effect boundaries

Read-only enrichment does not construct a mutable host, create state, log
commands, stage files, provision identities or query application row values. It
verifies original signed role bytes, complete configured service/image identity,
actual volume/storage mounts, protected model/marker, ordinary authority and
private input identities, effective unit/manager bindings, and a strict-TLS
read-only PostgreSQL catalog/ledger fingerprint. Missing coverage, host mismatch,
foreign resources and unrelated blockers remain refusals.

Preparation captures the original complete protected trees, including large
files through streamed hashes, file modes/owners and exact volume objects.
Additional files inside captured roots are drift. Each typed step also records
the complete owned container cohort and immutable authority inputs; both are
revalidated against the latest durable host receipt before progress, including a
receipt written before engine DONE. Existing witness-outbox leaves stay immutable;
new witness outputs, active.env and runtime outputs have explicit separate guards.
Media retirement binds the protected active and watchdog-pin bytes, raw proof/ACK
and actual strict-TLS Backend pending-run/admission death barrier before Live is
disabled, including an already-ended instance. Exact engine-owned guard/trust/creation-record
changes are separately recorded and cannot exempt other files.

Preparation invokes the unchanged canonical resource/OS/cgroup/pidfd guard with
the exact protected signed host model. Development fixtures do not lower its
requirements or qualify this host.

Staging authenticates all six roles and verifies Compose's effective
`restart: no` before any role host preparation or service creation. All declared
named volumes must be external objects in the descriptor's exact six-volume
scope. Incoming image reference collisions and original storage IDs are checked before
any image load, with complete classic Docker-save or bounded Docker29/containerd
OCI archive-reference/config/layer/attestation closure admission. Config digests
remain distinct from native index/manifest image IDs. Unknown/hidden references,
unqualified foreign/external blobs and zstd layers are refused before load. Fresh claims occur
before canonical `prepare-host.sh`; role preparation
therefore finds already claimed volumes. A partial pre-existing volume set is a
collision, not an empty host. Existing storage engine images cannot silently
change. Managed update/reset packages require current manifested Backend mode
preflight code and complete verifier closure before quiescing the old cohort. Final evidence is revalidated again at the
actual SQL adapter boundary; Backend upgrade keeps its own two-gate check.

Database names/owners come from authenticated original Data configuration.
Reset SQL binds original OID, owner and database, retains both database objects,
and records the verified split with the metadata publisher. Cache reset uses the
existing protected-file API, with independently configured TLS hostname, numeric
address, port, CA, exact index, actual engine image and explicit snapshot bounds.
The CMS address is never substituted for the Valkey address.

A V2 reset snapshots the original scoped cache after quiescing and before SQL.
Recovery retains a snapshot of failed candidate cache, performs typed inverse SQL,
checks the complete restored original catalog/ledger, persists its partial
receipt, clears only the approved index, restores the original snapshot with
logical-content and absolute-expiry readback, and persists the cache receipt.
The untouched original OID and scoped cache restore the original job storage.
The shared canonical old-role recovery helper then starts original signed roles
through restart=no overrides, creates a fresh managed Media UUID, verifies old
images/config/mounts/authority and the original database fingerprint, publishes
typed original metadata, and restores original restart policies. Actual job
execution and visible playback remain target acceptance work; no job rewriter or
revoked-admission reconstruction is invented.

Role dispatch exports only verified descriptor/recovery context and a minimal
child environment. `BASH_ENV`, `PYTHONPATH`, dynamic-loader overrides and remote
Docker selectors are excluded. Commands record intent before spawn and protected
process/terminal receipts. An already exited fast child can have a valid terminal
receipt without `/proc`; a missing live-process identity remains uncertain.
Unknown effect outcomes are never treated as permission to replay.

Final publication follows six-role health and an actual complete database
fingerprint. Restart policies are restored from canonical per-service defaults
with actual readback; main Media remains `no`. Completed reruns verify the exact
original transaction, final metadata/modes, cohort and previously admitted
catalog/ledger without reinitializing data.

## Canonical legacy scope

Only a canonical Docker-only installation of project `darshan-pxe-drdo-cms`
with CMS, node-exporter, nginx-exporter and/or
metrics-gateway services is supported. Exactly one CMS is required. The signed
`legacy` object has `project`, complete `containers`, exact protected `files`,
and `backend_binding`. All containers must match actual image, state, mounts,
working directory and canonical Compose-file identity. Other projects remain
preserved.

`backend_binding` contains exactly `endpoint`, `tls_server_name`, `env_file`,
`nginx_file`, `ca_file`, `ca_sha256`. The old role directory must be named `cms`;
its `.env.production`, `docker-compose.yml`, `nginx/default.conf` and
`tls/transport-ca.crt` are included in the signed exact file scope. Environment,
API and socket proxy targets, hostname verification, CA pin and actual read-only
proxy/CA mounts must agree. Unknown layouts are refused.

Complete local systemd unit-file observation must show no DARSHAN/Postgres
launchers, including timers. The same check repeats immediately before retirement.
Present launchers are refused because this legacy schema does not authorize
retiring systemd supervision or unrelated units.

This proves the configured remote TLS binding only. It does not perform a remote
health check, adopt a remote database or authorize changing that Backend.
Fresh/legacy recovery restores absent creation metadata, exact original legacy
container state/policies and original captured files; new volumes, storage data
and staged resources are retained. Only a newly owned unit may be disabled.

## Explicit remaining implementation boundaries

- Managed update recovery after SQL begins supports explicit, separately signed
  completion of the verified new release when the upgrade child has a known
  terminal outcome and the complete new migration/catalog proof passes. It
  never replays migrations or starts the old binary against migrated data.
  Partial migrations, uncertain SQL/starts and incompatible catalogs remain
  BLOCKED; a database/object rollback adapter is not supplied. See
  [the forward recovery source contract](recovery/FORWARD.md).
- Managed pre-SQL update/reset recovery reuses the same original-cohort helper
  with fresh Media and original metadata/policies, and performs no SQL inverse or
  cache clear/restore. Post-reset recovery restores original DB/cache storage and
  the fresh original cohort as described, with actual old schema/ledger, native
  scoped cache, canonical role health, fresh UUID and typed metadata readback. Existing R2 has no historical cache
  snapshot and cannot inherit this V2 backup.
- Recovery after an uncertain partial effect remains BLOCKED when no typed
  terminal receipt proves completion. A partial inverse is retained and never
  blindly replayed. Known terminal SQL/cache/cohort subreceipts support verified
  RESUMABLE recovery under the same engine locks. SQL, cache clear/restore,
  quiescence or old-start intent without its terminal proof remains AMBIGUOUS.
- Unknown legacy layouts or legacy systemd launchers, plaintext QA roles, implicit
  resource adoption, unsupported archive media/descriptor formats and storage
  engine upgrades are unsupported.

Fresh/legacy recovery completion has owned fixture coverage, not actual VM
qualification. Current owned fixtures cover full reset and pre-SQL recovery protocol continuation
without SQL/cache/old-Media replay, partial volume collisions, full-tree
and owned-guard drift, DB owner/name binding, cache API/bounds/engine identity,
request SHA/context and role environment propagation, password timing, obsolete
sidecar role refusal, and native short child/environment handling. They do not
qualify final-command deployment, actual job execution, visible playback,
paired Windows acceptance, off-host disaster recovery or production.

Forward recovery additionally has a bounded native PostgreSQL/MinIO integration
using the same read-only probe, complete catalog validator and preservation
comparisons as the host. Its post-SQL/pre-start fault is a real terminal child
exit, followed by canonical deployment-run transitions without another migration
apply. Six-role host effects and systemd finalization have injected-adapter
coverage; actual site qualification remains separate. An independently approved
mode-bound full-recovery request remains mandatory before forward effects.

`deployment/continuation.py` is a separate narrow adapter over the retained R2
engine, not another lifecycle engine. Its signed `site/continuation.json` v1
binds exact site/environment/release/transaction, original paths/hashes/manifest
and signer, plus manifested independently signed import-policy inputs. Resume
performs locked import if needed and selects the active child; recovery requires
that admitted child. The original failed parent and snapshot remain immutable.
See `docs/runbooks/legacy-r2-continuation.md` for original evidence scope.

# Unified deployment — implementation and acceptance status

11 December 2026. Authoritative branch: `release-01`; continuation baseline
`5382db7`. This is source implementation and bounded development evidence,
**not a complete handoff or permission to deploy**. The final source checkpoint
and commit references are recorded in
`outputs/unified-deployment-20261211/CURRENT_STATE.json`.

## Public commands and supported boundaries

The Ubuntu public entry point remains `deployment/deploy.sh`; the Windows entry
point is `Deploy-Player.exe` built from `deployment/windows/`. Operations are
explicit, with independently verified bootstrap/package trust and a signed site
configuration. Failure never implies reset. Source availability is distinct from
actual final-command, target and desktop acceptance.

| Operation | Implemented source | Acceptance / remaining boundary |
| --- | --- | --- |
| Fresh Ubuntu | Signed descriptor/execution admission; exact empty-site ownership; staged roles, volume claims, strict TLS storage, ordinary/Live authority, guarded activation and durable metadata publication | Fixed-order host fixtures and real journal/process-loss tests; whole six-role final-command VM execution **NOT RUN** |
| Keep-data update | Original release/schema/ledger mapping, complete preservation, mode-bound recovery preflight, quiescence, canonical migration/upgrade, health and publication | Actual isolated migration/dump/restore passed; whole-site update **NOT RUN**. Once Backend upgrade/SQL may have begun, database/object restore or forward-repair remains **BLOCKED**; no old-binary rollback is inferred |
| Explicit application-data reset | Exact approved database/cache scope; retained original/new database identities; scoped cache snapshot/reset/restore; typed inverse and fresh original-cohort Media recovery | Real PostgreSQL inverse and scoped Valkey primitives passed. Whole-site reset, actual restored jobs and desktop recovery **NOT RUN** |
| Legacy CMS | Exact signed Docker-only CMS cohort/configuration/TLS relationship, absent systemd launchers, retirement, cutover and old runtime restoration | Owned host fixtures only; actual legacy VM cutover/recovery **NOT RUN**. Remote Backend/database adoption is not implied |
| Same-version rerun / resume / recover | Exact original signed transaction binding, typed durable receipts, verified final readback, recovery-direction lock, no blind SQL/NSIS/Media replay | Actual filesystem/process-loss and controlled host tests passed; full target interruption/recovery **NOT RUN** |
| R2 FAILED_PRE_DATABASE | Locked independently signed import/readmission, immutable failed parent/snapshot, authority-bound child and current-controller bootstrap/status/apply wiring | RSA/lock/child/publisher fixtures passed; actual original R2 import/apply/recovery **BLOCKED**, raw original records and reachable staging unavailable |
| Windows fresh/update/recovery | Native scope collectors, receipt-v2 full-installer effects, signed-plan routing, effective config/path/CA closure and native registration readback | Actual limited-account fresh install/uninstall and distinct old/current/old full-installer recovery passed in bounded owned cohorts. Final public driver and ordinary paired-profile acceptance **NOT RUN** |
| Complete offline handoff | Exact runtime/build provenance closure, offline prerequisite/endpoint/CA mapping and source-owned capability gates | **BLOCKED** by incomplete source cases and missing actual source-bound qualification. No new real folder, supplement or ZIP emitted |

An unsupported or uncertain recovery branch refuses activation and preserves its
records. It is not converted into a fresh installation. The existing R2 staging
transaction and ended Media instance were not modified during this work.

## Concrete execution and preservation changes

- The existing `ReplacementTransaction` engine now has versioned descriptor-driven
  fixed step plans; there is no second lifecycle engine. All role effects use
  authenticated canonical components. Preparation, process starts/results,
  step results and metadata publication are durable and independently read back.
- Full declared preservation includes files/modes/owners, volume object identity,
  canonicalized mounts, configured cohorts, authority inputs and exact original
  outbox leaves. Latest owned step observations govern intentional changes.
  Reordered mounts are equivalent; new or changed undeclared inputs are drift.
- All incoming image references must be preflighted before image loading. Storage
  engine changes, tag collisions and unverified role image closure are refused.
  New role containers are created with restart disabled; default legacy behavior
  remains unchanged outside the transaction. Media retains its own managed guard.
- Actual Media retirement uses the pinned watchdog/container binding, raw death
  proof plus ACK and the strict-TLS database barrier: accepting=false, observed
  death and zero pending runs/admissions. An ended instance is never restarted.
- Resource, OS, cgroup/pidfd, disk and prerequisite checks remain. The signed host
  model is checked before role effects; this small laptop is not represented as
  a qualified six-role VM.
- Explicit reset retains both database objects and the failed candidate cache.
  Cache snapshot/restore binds TLS host, numerical address, engine and exact index,
  preserves absolute expiries and unrelated database contents, and verifies typed
  logical values including stream consumer-group state. No FLUSHALL or job-row
  rewriting is introduced.
- Recovery direction is durable. Partial inverse recovery cannot later execute
  forward installation steps. Known terminal progress may resume only with exact
  protected receipts; missing SQL/cache/Media results remain ambiguous and blocked.
- Metadata publication/retry compares exact SHA-256 and mode pairs before clearing
  a maintenance fence. Creation/recovery changes only owned metadata; data and
  volume objects are retained.
- Canonical Backend recovery dispatch supports APPLICATION_OFFHOST and approved
  EXTERNAL_SIDECAR evidence, revalidated immediately before migration. Old roles
  missing the new mode dispatch are refused before interruption; signatures or
  health cannot substitute for a restore contract.

## Windows implementation and evidence limits

Native collection covers declared profile/certificate/cache trees, file IDs,
all data streams, hardlink identities/names, owner/group/DACL, timestamps and
attributes; recursive typed registration/empty keys/security; shortcuts/arguments;
Run/task XML/security/enabled state; and process/user/machine selectors. Missing
or unstable observations refuse completeness. Fresh profile recovery retains an
atomically claimed/quarantined profile; it does not recursively delete by intent.

The actual receipt-v2 NSIS cohorts performed six successful native effects,
including distinct old 77-file to current 78-file full installation and retained
old full-installer restoration. The original 19,278-file / 1,090,107,953-byte
scope, task and runtime were restored. A static original default was visible;
that is not new candidate playback acceptance.

The current payload's actual Doctor exited zero with strict TLS, effective
paths/configuration, DNS and API HTTP 200 in a new **unpaired** owned QA profile.
Fresh classification is installed-awaiting-pairing. The existing Doctor's bare
Engine.IO reachability probe is not authenticated Player admission. An actual
paired/authenticated Socket.IO observation is still needed; candidate playback,
Live, offline behavior, login and reboot remain **NOT RUN**.

Native effect source snapshots precede the final public wiring and additional
review denials. Final build/fixture results do not retroactively qualify those
changed public paths. Source/build hashes and exact Windows/local helper paths
are in `outputs/unified-deployment-20261211/continuation-windows/`; the cumulative
report links the final additive record. The unchanged Player installer was reused;
no application or Player code was rebuilt for deployment-only changes.

## Actual tests and pending acceptance

Reusable actual native results include strict-TLS PostgreSQL migration 77→78,
dump/restore and typed reset/inverse; scoped Valkey reset/snapshot/restore with
unrelated-index sentinels; and strict-TLS MinIO object restore/readback. These ran
in exact owned cached-image, network-isolated/tmpfs fixtures and were cleaned up.
They are not original-site disaster recovery or final-command VM acceptance.

The focused logs/checkpoint classify each result PASS, FAIL, SIMULATED, NOT RUN or
BLOCKED. Injected service effects are SIMULATED even when their durable files,
locks and coordinator hard exits are real. Initial failed harness/Doctor results
remain saved beside corrected runs; no test claim is backdated to changed source.

The remaining source gaps are managed-update post-migration database/object restore
and the ordinary Windows paired workflow: supported installed/profile adoption,
enabled managed-task handling and authenticated paired-transport acceptance. The
unchanged Player Doctor does not emit authenticated Socket.IO proof. Custom or
unsupported registrations/tasks remain blocked, not silently modified. Public
paired acceptance must also close
before the complete generator can emit a real handoff. Afterwards staging needs
fresh read-only inventory, actual protected R2 records/import approval where
applicable, approved recovery policy/evidence, sufficient resources, offline
prerequisites and an isolated lifecycle test target. Use the same public commands
with explicit signed operation intent, never the older fresh installer as update.

Staging 192.168.128.74 remains unreachable; routes/networks were not changed and no
VM was created here. Fleet, soak, audio, wired, Windows 10 and production acceptance
remain **NOT RUN**. The historical intermittent Live reply-drop/fallback question
is separate and unresolved. Existing signed packages, application fixes, services,
data, trust, certificates, identities, caches/profiles and evidence remain intact.
No staging/production activation, push, new supplement or ZIP.

## Short staging acceptance plan (templates, not runnable release instructions)

No new unified handoff exists. Before using these templates: close the source gaps,
obtain independently pinned signed payload/bootstrap files and current site policy,
verify offline prerequisites/resources and current read-only inventory, and provide
approved restore evidence/local password inputs. The current R2 transaction also
needs its original raw protected records and exact independently signed import
policy. A copied folder is not an installed release. Do not use the current R2 site
as a disposable fresh/reset fixture.

One Ubuntu command is used for each explicit operation:

```bash
sudo ./deploy.sh --package /approved/offline-release \
  --expected-manifest-sha256 APPROVED_MANIFEST_SHA256 \
  --trust-anchor /etc/darshan/trust/release-signing.pem \
  --trust-anchor-sha256 APPROVED_KEY_DER_SHA256 --operation status
```

After verified discovery, repeat the same entry point with the operation approved
for that exact discovered state: fresh, update, reset or legacy-cms. Mutations add
`--authorization-ref APPROVED_REFERENCE --transaction-id EXACT_TRANSACTION`;
update/reset also add `--from-release EXACT_INSTALLED_RELEASE`. Reset additionally
requires `--reset-confirmation 'RESET SITE ENVIRONMENT'` and the signed
`--reset-scope-sha256`. Resume/recover keep the original transaction and do not
change the operation into reset. Test normal completion, rerun, known interruption,
uncertain-effect refusal and recovery separately on an approved isolated target.
Read final receipts, health, preserved identities/volumes and actual playback;
verify app/job recovery rather than interpreting a process as acceptance.

One normal-account Windows command is used after independently checking the
bootstrap EXE and full manifest pins:

```powershell
.\Deploy-Player.exe --operation update --package C:\ApprovedMedia\release --manifest-sha256 APPROVED_MANIFEST_SHA256 --site-descriptor site/descriptor.json --windows-descriptor windows/deployment.json --authorization-ref APPROVED_REFERENCE --from-release EXACT_INSTALLED_RELEASE --transaction-id EXACT_TRANSACTION --execute
```

Use fresh only for a genuinely absent authorized QA installation. An ordinary
paired update needs a supported protected adoption record and actual authenticated
transport acceptance; it is currently BLOCKED. Verify installed bytes, preservation,
actual paired default/Live output and close/reopen/login acceptance separately.
Exit 10 / installed-awaiting-pairing is not playback PASS. No target command above
was executed by this implementation continuation.

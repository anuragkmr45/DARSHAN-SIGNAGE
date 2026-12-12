# Unified deployment — implementation and acceptance status

<!-- GAP-CLOSURE-8E04FE5-BEGIN -->
## Current continuation — C7 recovery verified; complete handoff blocked

Reviewed deployment source: `c7b88cabbc4303b13c8619f8f1f1f1d427b13372`.
Player source `b0fe53b`; Linux recovery `f496a34`; generator `3683596`.
Sprint: 12 December 2026, **03:43–04:13 UTC (09:13–09:43 IST)**.
No complete qualified handoff has been generated. Historical evidence below is retained.

| Check | Status | Actual scope |
| --- | --- | --- |
| Ubuntu post-SQL recovery | **PASS** | Unchanged f496a34 bounded PG15/S3 verified forward recovery and 115 focused checks. Whole-site effects NOT RUN; injected host effects SIMULATED. |
| Actual fresh installation and recovery | **PASS** | Original scopes retained: 0f72ad8 full NSIS/Doctor awaiting pairing; 835fc8b canonical Fresh2 recovery. Not current candidate desktop qualification. |
| Measured Windows corrections | **PASS** | f89 EstimatedSize rounding (90 fixtures and actual seed readback); 5a compact checkpoint (90/27/20 scoped tests); C7 restored record rebind (90/16 native tests). Original failures retained. |
| Actual paired adoption/update/transport | **PASS** | F89 ordinary adoption; 5a full installer ce7105 + authenticated signed HELLO/PONG and effective configuration verification. Scope excludes desktop playback and final C7 whole update. |
| Actual current canonical paired recovery | **PASS** | C7 trusted helper continued the SAME immutable 9fd transaction: RECOVERED_VERIFIED, no NSIS/profile move replay. Original baseline and task restoration checked. |
| Original runtime before reboot | **PASS** | Recorded restoration and renderer observation at 03:51 UTC. Original task Enabled/Running, clone absent. This is historical after the unplanned reboot. |
| Unplanned Windows restart reconciliation | **PASS** | Read-only reconciliation PASS at 04:01:45 UTC after operator-reported power loss; boot 03:54:22 UTC. Original task Enabled/Ready, clone absent, no DARSHAN processes. Journal remains recovered with exact hash; original and retained candidate native trees/identities and payload bytes match. No recovery/installer replay. The recorded normal Original task start then completed exit 0: at 04:04:06 UTC original task Enabled/Running and approved renderer observed with exact original EXE/ASAR. This is manual restoration after an unplanned reboot, not candidate autostart or visible playback qualification. |
| Candidate visible playback, close/reopen and autostart | **NOT RUN** | No candidate UI sequence started. An enabled task or authenticated Doctor is not visible playback proof. |
| Global QA restoration | **BLOCKED** | Original portable runtime restored before reboot, but disposable old 5ee NSIS registration/runtime/shared cache remains; original 3f cached installer retained safely. Do not claim full global restoration. |
| Complete handoff generator | **BLOCKED** | Actual source gate: INCOMPLETE_SOURCE_LIFECYCLE_CASES (windows-paired-authenticated-transport-acceptance-adapter). No R2-only output mode; all twelve genuine signed qualification gates remain required. The authenticated transport implementation and scoped actual 5a path are verified. The source-owned incomplete-case declaration appears stale and needs reviewed reconciliation; it is not evidence of an absent Doctor adapter. Candidate desktop/autostart and signed target qualification remain separate unclosed gates. The declaration was not changed or bypassed. |
| Historical corrected R2 files | **PASS** | Independent release signature and all 150 payload hashes verified. Historical folder manifest 9900ff1c...; old Windows payload and old recovery closure. Not a latest complete handoff. |
| Current staging/R2 effects | **NOT RUN** | Target inaccessible; protected original R2 journal/snapshot raw bytes absent locally. Existing R2 transaction and ended Media unchanged. |
| Qualification signing and target prerequisites | **BLOCKED** | Independent qualification authority not supplied; current target inventories and prerequisite qualification absent. No fabricated receipts or substituted release signer. |

Current helper: `outputs/windows-public-acceptance-20261211/native-final-c7b88ca/Deploy-Player.exe`
SHA-256 `231b1bd57e67d1ce27ff527f57c15f6aa010a926eb7e1ea1f92ba452cc7d4133`.
Full Player installer: `outputs/windows-public-acceptance-20261211/player-native-build-1/DARSHAN-Player-b0fe53b-windows-x64.exe`
SHA-256 `ce7105e4415d4b0fe9b060ac044d9845d57eec92934a739d4a61b61196777e35`.
All twelve compiled helper sources match C7; the Player is unchanged and is not relabelled C7.

The canonical generator has no supported reduced R2 staging-candidate mode.
The old sidecar role closure cannot satisfy its complete current Backend recovery-runtime gate.
Do not modify signed old archives, bypass source/qualification gates, or call historical files a new verified handoff.
Next staging action is the signed read-only collector batch in
`outputs/unified-deployment-20261211/gap-closure-8e04fe5/STAGING_MINIMUM_RETURN.md`;
it collects evidence only, not deployment authorization. Original protected R2 records and independently
approved qualification signing are still required for their respective gates.

Unknown/partial SQL recovery, arbitrary after-use profile merge and custom/admin task adoption remain unsupported.
Historical Live reliability remains separate and unresolved. No SSO/site-time admission reintroduced.
No staging/production activation, push, ZIP, or R2 transaction modification.
<!-- GAP-CLOSURE-8E04FE5-END -->

## Retained historical baseline — superseded by the current continuation above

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

# Unified deployment — staged implementation status

11 December 2026. Branch: `release-01`. This is source implementation and scoped
development evidence, **not a qualified handoff or a deployment instruction**.
No new VM is required or created on the development laptop. Actual VM acceptance
belongs on staging; the existing R2 transaction is not a disposable test target.

## Public commands and actual support

The Ubuntu entry point is `deployment/deploy.sh`. The Windows entry point is
the native executable compiled from `deployment/windows/`. Both require an
explicit operation and independently established bootstrap/package trust.
Neither a valid package signature nor an admitted plan enables an unqualified
mutation. The current Ubuntu `status`/`verify` path runs verified read-only
discovery/admission. The Windows `verify` path checks authenticated installed
bytes; it does not qualify playback.

| Scenario | Implemented and tested source | Remaining runtime gate |
| --- | --- | --- |
| Fresh Ubuntu | Explicit empty-host admission; copied folders are not installed releases | Generic fresh adapter, owned resource receipts, actual final-command installation/recovery: **BLOCKED** |
| Keep-data update | Same-site/original-release/schema/ledger admission; complete captured-baseline comparison; mode-bound restore-evidence verifier | Qualified update adapter and canonical role recovery-mode dispatch; actual isolated restore and final consistent recovery point: **BLOCKED** |
| Explicit reset | Exact authorization and database/cache scope; existing replacement engine, retained database identities and typed inverse receipts | Generic descriptor-driven host adapter and actual final-command reset/recovery: **BLOCKED** |
| Legacy CMS | Independent discovery/classification; no implicit database adoption or reset | Exact legacy-cohort retirement adapter and actual preservation/port-cutover recovery: **BLOCKED** |
| Interrupted/R2 | Durable metadata preparation, reconciliation, immutable parent continuation, no replay of uncertain SQL/Media start; signed legacy import **planning** | Locked actual R2 import/readmission and qualified active-child wiring: **BLOCKED**. Original R2 bytes unchanged |
| Windows fresh | Native fixture lifecycle plus one actual full-NSIS install/uninstall in an owned QA directory; original QA state restored | Public execution/doctor acceptance, fresh-failure matrix and candidate desktop: **BLOCKED** |
| Windows paired update/reset | Explicit SID/site/schema/operation binding, durable process receipts and no blind installer replay | Complete original registration/profile/launch preservation, supported installer repair and actual paired acceptance: **BLOCKED** |
| Complete offline handoff | Canonical assets, exact prerequisite and runtime closure, endpoint/TLS mapping, signature/provenance and source-bound gate checks | All required actual qualification receipts: **BLOCKED**; no real new handoff emitted |

`resume` and `recover` bind the original transaction; they never turn an
interruption into reset. Unsupported scenarios are refused before effects.
All public mutation dispatches remain deliberately disabled until the missing
adapters and their acceptance gates are implemented and tested. This table does
not describe them as finished merely because their admission tests pass.

## Verified implementation changes

- The versioned contract settles explicit operation selection, independent
  initial trust, native Windows recovery and canonical source ownership.
- Ubuntu bootstrap verifies the independent manifest/key pins and full payload
  closure, seals bytes, then imports delivered Python. Both supplied and cached
  unsigned `__init__.py` files are refused. Read-only discovery reports incomplete
  access honestly instead of treating it as an empty host.
- Preservation compares every field in the captured versioned baseline and
  rejects duplicate identities. Mount mode/propagation/driver and full named-volume
  identity are retained. New schema/ledger observations cannot silently overwrite
  an older incomplete R2 snapshot. Generic lifecycle coverage remains unqualified.
- PG15 schema/ledger fingerprints use actual strict-TLS read-only catalog
  queries, include complete supported schema/ledger metadata, exclude application
  row values and fail closed for unsupported objects, including event triggers.
- Restricted SQL search paths exposed an actual regression in the Media death
  barrier. Its application relations now explicitly use `public.*`; native
  PostgreSQL checks reproduce the unqualified failure and verify pending-run and
  pending-admission rejection through the corrected query.
- Existing replacement engine owns the durable journal and all effects. Partial
  metadata snapshots have durable preparation intent. A failed pre-fence parent
  remains immutable and loses effect authority after its admitted child exists.
  Unknown database outcomes block rather than replay. Restoration can finish
  fence/policy obligations without repeating inverse SQL or restarting Media.
- Native Windows source compiles with warnings as errors and 57 isolated native
  fixtures pass under the limited desktop account. Generic declared-scope
  comparison uses unambiguous typed encoding; binary/map and integer-type
  collisions are rejected. Receipt v2 binds intent, process, terminal result,
  state, effect and SID. Install, rollback, uninstall and unknown-effect sidecars
  are checked together before another effect. These fixture changes do not
  collect complete real profiles or qualify paired installation/recovery.
- External-sidecar evidence verifies independently signed policy/authority and
  raw backup/restore observations. It never upgrades a local restore into
  off-host protection. Its unsigned producer does not sign or run a restore.
  Canonical role dispatch and actual observer/restore qualification are still open.
- Canonical assets are byte-identical copies with provenance and rendered checks.
  Their original `deploy/production` files remain. Only the migrated builder
  dependencies point at `deployment/assets`; no application feature was rewritten.
- The complete-folder generator refuses missing, failed, simulated, untargeted or
  stale source-bound gates. Test/build/signing/producer/incident harness sources
  stay out of the target runtime. A staging-only issuer exception never permits a
  transport-CA/release-signing private key or a production exception.
- Independent review exposed two packaging gaps and their focused regressions
  now pass: every qualified Linux/Windows host must have a prerequisite closure,
  even when other hosts cover every role; and authentic signed PASS claims cannot
  qualify nonexistent runtime adapters. The public controller and generator use
  the same immutable, source-bound capability registry. Its mutation map is
  currently empty, so real handoff creation is deterministically BLOCKED.

## Evidence scope and next stages

Development records are under
`outputs/unified-deployment-20261211/`; the existing cumulative report remains
`outputs/cms-issues-20261205-r2/DARSHAN-FIX-EVIDENCE.html`.
Native Windows details are in that development folder's `windows/REPORT.md`.
The bounded original-state comparison covered 19,278 files / 1,089,922,141 bytes,
file/directory sets, contents, lengths, Windows attributes and the reported launch
selectors. It did **not** establish a complete ACL/file-ID/alternate-stream
preservation schema or a paired installer update. That historical NSIS rehearsal
used the earlier receipt implementation. Actual NSIS execution/recovery under
the new receipt-v2 source is NOT RUN; its 57 native fixtures and build cannot
substitute for that affected acceptance. The initial coordinator EXE
was overwritten during an instrumentation correction; its original source/hash,
command and receipts remain, and the final corrective EXE is retained. This is
an explicit evidence limitation, not concealed by repeating the test.

Use the exact PASS/FAIL/SIMULATED/NOT RUN/BLOCKED classifications in the execution
records. Real filesystem/process-crash tests with injected host effects do not
qualify a real VM lifecycle. Native PostgreSQL catalog/reset fixtures do not
qualify a whole-site migration, object restore or disaster recovery. The restored
original Windows desktop displayed a complete static default image; candidate
desktop playback was NOT RUN. Source changes invalidate affected release gates.

Next implementation stages are: mode-aware canonical role preflight and qualified
Linux operation adapters; locked R2 import/continuation integration; complete
Windows paired update/recovery and public doctor/desktop acceptance; then actual
staging final-command interruption/recovery and offline prerequisite qualification.
Only afterwards may the generator create the complete new handoff. Staging SSH
is unavailable from this laptop; its route currently overlaps an active local QA
Docker network, which was left unchanged.

The historical intermittent Live reply-drop/fallback issue remains unresolved;
these deployment changes do not claim to repair it. Fleet/soak, audio, wired,
backup/restore, Windows 10 and production acceptance are not inferred. Existing
signed packages, R2 state, application fixes, certificates, identities and data
remain intact. No production activation, push or new ZIP.

# DARSHAN Human QA Planning Package

> **Take Down/CMS freshness planning, 2026-11-28:** the [implementation plan](../docs/implementation/take-down-reliability-plan-2026-11-28.md) and [75 planned regression cases](../docs/qa/take-down-reliability-test-plan-2026-11-28.md) belong to the single `codex/take-down-reliability` branch, based on `a706834e`. Implementation and developer validation are active. All75 cases are appended to the master CSV and traceability matrix; the catalog now has256 cases,254 traceability rows and58 risks (including the2026-11-29 addition below). Historical human execution fields remain unchanged. Scoped Windows11 checks passed; remaining acceptance work is recorded in [developer evidence](../docs/qa/take-down-developer-evidence-2026-11-28.json) and the [current completion audit](../docs/qa/take-down-completion-audit-2026-11-28.md).

> **Current QA planning baseline — 2026-11-13:** local `release-01` at
> `c89bd28`. The catalogue was incrementally reconciled with Screen/Group
> deletion, webpage retirement, hidden integration navigation, Data-VM backup,
> optional Media VM, platform/network and product-appearance decisions. No tests
> were executed and no human result was changed during this documentation pass.
>
> **Live runtime/authoring delta — 2026-11-03:** Backend run/admission/epoch/
> outbox authority, normal-player integration, CMS authoring/presenter/target
> reports and sixth-role packaging now have source implementations on
> `codex/live-screen-broadcast-planning-20261103`. Live runtime remains default
> **OFF**. Verification is partial; the actual native capture → current Backend/
> media → normal-player frame/audio journey and production host enforcement
> were later developer-observed locally through a decoded image on the ordinary
> packaged Linux player, including Stop/fallback/restart and schedule-end. Audio,
> cross-VM, Windows, physical, capacity, restore and independent acceptance are
> still open. See [the developer ledger](evidence/live-broadcast-developer-verification-2026-11-03.md).
> All `LIVE-01..20` remain **Not Tested**. No loop, beta or release approval is claimed.

Status: **PRE-QA DEVELOPMENT VERIFICATION IN PROGRESS; not release-approved.**
The document/video/boundary/security-recovery upgrade has passed focused and
component automated checks/builds plus two current Linux Electron runs. The earlier live
requirements 1-18 run passed 1-17 but found that
the no-Schedule/no-default path did not show the required standard company
image (BR-102/DEF-04/R-38). The current redesign branch adds packaged DARSHAN
standby artwork for that case, with rendered browser evidence in
`evidence/product-ui-player-playback-chrome-developer-verification-2026-11-04.md`;
physical-player acceptance is still open. Physical-player security recovery,
all-player deployment verification, capacity, soak and final release evidence
remain QA/release gates.

Historical observability/delivery candidate: branch
`codex/dashboard-observability-report-audit-20261102`, developer-evidence tip
`6a34b2f`, packaged as `2026-11-02-beta6`. That run passed focused suites, a
source-free local deployment, and a packaged Linux player publish/apply/render/
proof-of-play journey. It did not execute the five-VM site, real Prometheus
player targets, physical displays, Windows, representative load, or production
restore gates. Exact results and checksums are in
`evidence/dashboard-observability-report-developer-verification-2026-11-02.md`.
QA must use the eventual merged commit and rebuilt artifact hashes; local
developer evidence is not independent release approval.

Chat/notification developer evidence on branch `codex/chat-notifications-runtime-20261103`
at commits `8413dd5` and `ed2bd2b` covers three simultaneous local CMS
sessions, two departments, message/notification journeys and selected file
sharing. The deeper human QA cases `CHAT-01..08` remain Not Tested. The later
CMS member-removal control has focused developer evidence, but its real
multi-user stale-tab/socket journey is still QA-owned. See
`evidence/chat-notifications-developer-verification-2026-11-03.md`.

A disposable local API/CMS/dependency stack, browser flow, real Linux Electron player, freshly migrated test database, focused DB-backed suite and Linux packaging command were executed on 2026-10-15 for the document-page and video-loop scope. Results and screenshots are in `evidence/runtime-2026-10-15/runtime-validation.md`. This targeted run did not execute the full product checklist, Windows/physical-hardware matrix, long soak, security assessment, penetration test, backup/restore rehearsal or production deployment.

On 2026-10-16, an isolated API/worker/PostgreSQL/Valkey/S3-compatible/CMS developer run exercised ownership, tombstones, every supported document extension, selected-page persistence/publication and loop-flag publication. It used RustFS rather than the exact approved MinIO image and stopped before migration `0045`, deterministic race/socket coverage, a valid final CMS page/loop browser result or current Linux Electron playback. Later low-memory builds and automated suites passed. Subsequent static passes masked deleted-user email in legacy Request history; made late upload validation conditional; prevented a late document/video/webpage worker from changing deletion-stopped PROCESSING Media back to READY; and made stale produced-object/thumbnail cleanup retryable. The new database/object-store regressions are authored but unexecuted. See `evidence/runtime-2026-10-16/runtime-validation.md` and `evidence/deleted-user-ownership-review.md`. This remains partial developer evidence; QA execution fields stay independent.

A later resource-bounded closure cycle completed on 2026-10-17 and supersedes those
specific execution gaps: migration `0045` rehearsal, affected DB-backed routes,
CMS browser flows, all player automation and a built API smoke were executed.
It found and fixed a multipart authorization-revocation cleanup defect. See
`evidence/runtime-2026-10-16/authorization-end-to-end-devqa.md` for exact
results and the smaller remaining QA/release boundary. QA-owned result fields
remain independent.

On 2026-10-17, a fresh disposable API/database/Valkey/S3-compatible
storage/worker/Chromium run exercised the 18 requested access, ownership,
emergency, Requests, session, webpage and default behaviours. Requirements
1-17 passed the bounded scenarios. Requirement 18 failed in both the live API
response and current player renderer: it produced a text-only empty state, not
the required company fallback image. See
`evidence/runtime-2026-10-17/runtime-validation.md`.

Also on 2026-10-17, requirements 19-24 were implemented and exercised through
focused and component automation. A disposable built-API/worker stack ingested
real PDF/video fixtures and the current player CLI completed pairing, but the
Electron/CMS visual phase was stopped because free swap was below the agreed
launch gate. See
`evidence/playback-recovery-developer-verification-2026-10-21.md`. This record
must not be read as runtime completion or independent QA approval.

## Read First

1. [System understanding](00_SYSTEM_UNDERSTANDING.md): product boundaries, personas, use cases, state models, dependencies, and analysis limits.
2. [Business rule catalogue](01_BUSINESS_RULES.md): confirmed, implemented, inferred, and unresolved rules, with repository evidence.
3. [Business questions](02_BUSINESS_QUESTIONS.md): BQ-001..020 plus BQ-025..027, their decisions and remaining environment/site inputs.
4. [Static source inventory](evidence/repository-inventory.json): historical 2026-10-17 supporting inventory only; do not treat its counts as the current release baseline.
5. [Policies versus actual code](evidence/policy-behavior-review.md): requested source-level recheck of administrator access, emergency delegation, two-minute lock/purge, fixed roles and session revocation.
6. [Content and player behavior](evidence/content-runtime-review.md): current sharing/authorization, webpages, default selection and PoP behavior, kept separate from business approval.
7. [Operational behavior](evidence/operational-behavior-review.md): reports, retention, platform, capacity, recovery, network and delete findings from source.
8. [Code-derived expectations](12_CODE_BASELINE_EXPECTATIONS.md): source-behavior baseline for BQ-001 through BQ-020, including confirmed-rule conflicts.
9. [Document page selection review](evidence/document-page-selection-review.md): 2026-10-15 architecture, implementation flow, simulation matrix, static verification and runtime gaps.
10. [Video loop playback review](evidence/video-loop-playback-review.md): 2026-10-15 CMS/API/player flow, multi-pass corner-case simulation, static verification and runtime gates.
11. [Deleted-user ownership review](evidence/deleted-user-ownership-review.md): stable owner/tombstone architecture, source anchors, multi-pass corner cases, static verification and mandatory runtime gates.
12. [Targeted runtime validation](evidence/runtime-2026-10-15/runtime-validation.md): disposable CMS/API/Electron results, screenshots, test/build gates, defects found and remaining release gaps.
13. [2026-10-16 developer validation](evidence/runtime-2026-10-16/runtime-validation.md) and its [environment manifest](evidence/runtime-2026-10-16/environment-manifest.md): partial ownership, ingestion, page/loop publication and current low-memory automated evidence, source/lock/migration hashes, plus explicit invalid/incomplete runtime attempts.
14. [Pre-QA development completion plan](13_PRE_QA_DEVELOPMENT_PLAN.md): ordered implementation, automated-test, migration, disposable-runtime and handoff gates for ownership/tombstones, document page selection and video looping.
15. [Fast developer smoke handoff](evidence/runtime-2026-10-16/fast-developer-smoke.md): the final bounded 2026-10-16 checks, exact results, exclusions and QA execution order.
16. [Authorization/session/Requests review](evidence/authorization-session-requests-review.md): the final 12-area expected-behavior matrix, source anchors, multi-pass corner cases, bounded developer verification and runtime exclusions.
17. [Authorization and playback developer-QA closure](evidence/runtime-2026-10-16/authorization-end-to-end-devqa.md): final multi-loop server/database/API/browser/player results, defect corrections, catalogue integrity and explicit independent-QA gaps.
18. [Requirements 1-18 live runtime validation](evidence/runtime-2026-10-17/runtime-validation.md): exact built-API/worker/Chromium observations, machine-readable results, cleanup and the requirement 18 release blocker.
19. [Playback/recovery developer verification](evidence/playback-recovery-developer-verification-2026-10-21.md): requirements 19-24 implementation, automated results, two Linux Electron runs, selected screenshots and remaining independent-QA gates.
20. [Player delivery, availability and observability developer verification](evidence/dashboard-observability-report-developer-verification-2026-11-02.md): beta6 automated, source-free and packaged-player evidence plus the exact five-VM and physical-player gates still open.
21. [Chat and notification developer verification](evidence/chat-notifications-developer-verification-2026-11-03.md): local three-session behavior, corrected defects, automated checks and remaining independent QA gates. Execute `CHAT-01..08` for the human matrix.
22. [Live publication/authorization developer verification](evidence/live-publication-authorization-developer-verification-2026-11-03.md): capability-gated frozen request/direct publication, scoped reads, real-service immutable downloads and source UI observations; the normal-player broadcast workflow and independent `LIVE-01..20` execution remain open.
23. [Live recovery prerequisite developer verification](evidence/live-recovery-prerequisites-developer-verification-2026-11-03.md): historical `e546630` desired-state, publication, cache and fixture-SFU checkpoint; it predates the current runtime integration.
24. [runtime/authoring developer evidence](evidence/live-runtime-authoring-developer-verification-2026-11-03.md): current default-OFF runtime/authoring/media/deployment source packet, actual bounded CMS approval journey, source/build bindings and remaining integrated/release gates.
25. [QA master reconciliation](evidence/qa-master-reconciliation-2026-11-13.md): current `release-01` baseline, decisions reconciled, catalogue counts, source anchors, validation outcome and remaining independent QA.

The inventory is supporting evidence, not a completed authorization audit. Source references are repository-relative. Only results explicitly linked to the dated runtime report are current execution evidence; test-file presence and historical QA reports do not mean tests currently pass.

The 2026-10-15 requests supersede first-page-only documents and one-pass loop failure: authors choose one static page for each document occurrence, while missing legacy selections remain page 1; a loop-enabled video repeats complete native media cycles while its occurrence is active and stops at the schedule or higher-authority boundary. The latest authorization decisions protect the last active SUPER_ADMIN from delete/disable/demotion, scope non-global directories to active same-department people, enforce the explicit Media/Layout/Presentation/Schedule ownership matrix, classify ADMIN content as organization-shared and SUPER_ADMIN content as restricted, use effective permissions for custom roles, constrain emergency delegates to authorized direct screens, disable general Requests while retaining Schedule Requests, and withdraw obsolete REST/socket access immediately after commit.

The 2026-09-25 answer confirms administrator self-approval and direct publishing. The 2026-10-16 decisions resolve BQ-007 for the people directory and Media/Layout/Presentation/Schedule ownership. BQ-020 keeps account tombstones permanent while Media/chat deletion is recoverable by an authorized administrator and accepted objects are not automatically purged. These decisions remain runtime test targets; historical objects already deleted cannot be promised recoverable.

## Planning Deliverables

| File | Contents | Current status |
| --- | --- | --- |
| `00_SYSTEM_UNDERSTANDING.md` | System understanding and 32 use cases | Provisional |
| `01_BUSINESS_RULES.md` | Classified rules and business sources | BQ-014 availability/evidence semantics and BR-103..107 playback/recovery decisions are reconciled; all human QA gates remain explicit |
| `02_BUSINESS_QUESTIONS.md` | Questions, answers, affected expectations | Source answers complete; site and business inputs still TBD |
| `03_RISK_REGISTER.csv` | 58 scored risks and risk-to-test links | Includes R-54 withdrawal intent, R-55 player authority/recovery, R-56 CMS freshness, R-57 delivery/release evidence and R-58 Windows renderer lifecycle; human disposition remains open |
| `04_MASTER_TEST_CHECKLIST.md` | Product and cross-cutting testing checklist | Reconciled for the current release decisions; human execution remains open |
| `05_TEST_CASES.csv` | 256 detailed, human-executable cases | 218 Not Tested, 30 Partially Tested and 8 historical Superseded; includes planned `TD-01..60`, `CMS-FRESH-01..15`, `LIVE-ADD01..12` and `WIN-REOPEN-01..02` |
| `06_TRACEABILITY_MATRIX.csv` | 254 requirement/use-case-to-test/risk rows | Adds75 Take Down/CMS plus14 LIVE/Windows acceptance links; earlier mappings remain intact |
| `07_SECURITY_CHECKLIST.md` | Authorized security verification plan, no execution | Provisional |
| `08_PERFORMANCE_RELIABILITY_CHECKLIST.md` | Load, stress, spike, soak, resilience and recovery plans | Provisional |
| `09_TEST_DATA_AND_ENVIRONMENT.md` | Data recipes, isolation, topology, tools, cleanup rules | Provisional |
| `10_SMOKE_REGRESSION_UAT.md` | Distinct smoke, regression, and UAT selections | Provisional |
| `11_RELEASE_READINESS_CHECKLIST.md` | Deployment, migrations, rollback, restore and release gates | Provisional |
| `12_CODE_BASELINE_EXPECTATIONS.md` | Code-derived expectations for business topics | Static source baseline; not test results |
| `13_PRE_QA_DEVELOPMENT_PLAN.md` | Original deep plan, fast-smoke decision and later end-to-end developer closure | Developer closure complete; listed cross-node/platform/security/recovery/soak gates remain with QA/release validation |

This file grouping covers all requested deliverables without duplicating detailed cases. Suites reference stable master IDs rather than cloning cases. Every case retains its planning fields; QA-owned Actual Result, Execution Evidence and Defect ID remain blank for unexecuted work. Current distribution is205 P0 and37 P1;204 Not Tested,30 Partially Tested and8 historical Superseded. No independent Pass was added by this reconciliation. The2026-11-28 addition preserves every prior CSV row and human result. Developer evidence and unclosed native/fleet gates are recorded in [the implementation ledger](../docs/implementation/take-down-loop-ledger.md), separately from these acceptance statuses.

## Acceptance Controls

- Record each answer against its BQ ID and cite that answer in the affected rule.
- Do not silently turn current implementation into the business requirement.
- Keep unknown SLOs, retention periods, capacity, RPO and RTO as TBD until agreed.
- A contradictory implementation becomes a suspected defect/test target, not an instruction to change the requirement.
- Cases include every requested design field and every row has an Expected Result. Developer evidence does not change a human QA Status to Pass. Defect ID remains QA-owned until a defect is filed.
- Record code-only outcomes before scoring acceptance. A source-predicted authorization gap is not a security pass; a conflict with a confirmed rule is a suspected defect even when runtime matches source.
- Audit coverage by role/action/resource, state transition, API operation, integration failure, user journey, data lifecycle, risk, and release path.
- Preserve explicit untested/uncovered limitations. Do not claim 100% behavioral coverage from a static inventory.

## How QA Uses This Package

1. Open `05_TEST_CASES.csv` and filter `Status`. Start current deltas with `AUTHN-05..06`, `SCREEN-01..02`, `RET-01..03`, `FUN-12`, `UI-03/UI-08`, `BKP-01..02`, `DEP-02`, `COMP-01..02`, then execute every remaining Not Tested row and rerun Partially Tested rows on approved targets. Run `CHAT-01..08` with three independent CMS profiles, `LIVE-01..20` only on the required live environment, and finish with the cross-feature real-user journeys `UAT-01..09` on frozen artifacts.
2. For each row, prepare the stated preconditions/test data, perform `Steps`, and compare the observation with `Expected Result`.
3. Write what actually happened in `Actual Result`, set `Status`, link sanitized screenshots/logs/queries in `Execution Evidence`, and add a `Defect ID` when observed behavior differs.
4. Use `10_SMOKE_REGRESSION_UAT.md` to choose the smoke/regression/UAT order; use `06_TRACEABILITY_MATRIX.csv` to see which business rule and risk each case covers.
5. Do not approve release until the open items in `11_RELEASE_READINESS_CHECKLIST.md` have owners/evidence and the final Go/No-go decision is signed by the responsible humans.

## Inventory Method

The tracked-file index was obtained with Git. TypeScript syntax trees were read without executing application modules to enumerate explicit `fastify` route declarations, resolve their `apiEndpoints` strings, and enumerate CMS routes and Drizzle tables/enums. Existing tests were inventoried by tracked filename. Detailed analysis used targeted reads across handlers, policy helpers, repositories, services, schemas, migrations, renderer/main-process code, configuration loaders, release scripts, representative tests, and contracts.

The inventory excludes generated framework routes from its route count, and excludes SQL-only and pg-boss tables from its Drizzle-table count. The semantic QA documents were refreshed for the document/video, beta6 delivery/availability/observability and scoped live-publication deltas, but this is not a new audit of every unrelated route. The original repository-inventory JSON is a historical source snapshot; current live module/API details and evidence are in the live contract and dated publication report. Vendored dependencies, generated builds, binary installers, local output/log directories, private configuration and credentials were not audited.

## Live broadcast implementation delta — 2026-11-03

The numeric catalogue integrity statement for this historical live delta was
superseded by the 2026-11-13 reconciliation. Use the current CSV validation
summary in `evidence/qa-master-reconciliation-2026-11-13.md`.
New scope is `UC-030..032`, `BR-109..116`, `BQ-027`, `R-44..51`, `LIVE-01..20`.

The accepted final feature is a scheduled live event/media source in the same ordinary
installed DARSHAN desktop player and normal pairing/lifecycle/cache/emergency.
The temporary prototype is a technical gate. Current code additionally implements
source authoring, immutable fallback preparation and capability-gated frozen
request/direct publication. The actual running-service verifier passed 55
supporting checks and 15 SHA-verified image/PDF/video downloads. Root observed
source UI create/view/audio edits/retry and same-admin stale-tab recovery.
Checkpoint `e546630` additionally verifies current presenter publish permission,
nullable live-version preservation across writers and callers, strict injected
media fencing and exact-asset fallback repair. Its final source-bound publication
repeat passed 55 checks/15 SHA downloads; cache units passed 464 plus 5 integration/
21 fault checks, and media protocol evidence used an isolated fixture authority.
These are prerequisite/component results. At those historical publication/prerequisite checkpoints, production run authority
and normal-player/CMS integration were still pending. They now have source
implementations as described in the current checkpoint below; actual integrated
frame/audio, production host pidfd/AppArmor and independent acceptance remain open. See the dated prerequisite and
publication reports for exact sources, developer build hashes and remaining gates.

Use [contract](../docs/contracts/live-broadcast.md), [execution loops](../docs/plans/live-broadcast-implementation-loops.md) and
[developer ledger](evidence/live-broadcast-developer-verification-2026-11-03.md). The expected behavior is accepted; code and
runtime verification remain in progress. Add runtime results only with exact
source/artifact/environment identifiers. Keep QA-owned fields independent and
all existing release blockers visible. The repository-local
[qa-master-checklist skill](../.agents/skills/qa-master-checklist/SKILL.md) separates
developer evidence from independent human results and governs this refresh.

## Runtime and authoring developer checkpoint — 2026-11-03

The current packet is **implemented in source, default OFF, partially developer-verified**. It is not a closed implementation loop, beta acceptance or release approval. [runtime/authoring developer evidence](evidence/live-runtime-authoring-developer-verification-2026-11-03.md) owns the exact source/build bindings and final evolving check totals. Historical reports retain their original source scope; an older SFU/prototype result cannot validate the new authority/host-readiness/player source. All `LIVE-01..20` remain **Not Tested** and QA-owned execution/result/defect/sign-off fields remain unchanged.

Actual CMS developer observation: source creation → fallback READY → saved draft/reopen → revision1 review with rendered image → one submitted request → frozen request preview → Approve/Publish success for a future window and one synthetic screen. The existing paired baseline was untouched. This does not demonstrate native capture, a receiver connection/frame/audio or physical display/PoP.

Bounded automated results: Backend runtime 43/4 and neighbors 79/7; authoring 22/22 (after a21-pass/1-fail conditional-Schedule repro and fix); request preview 7/7; targets 6/6; media Node 108 pass/8 opt-in skipped. CMS 248/39 passed before the final create-only consent/page-gate corrections; later final full/build results must be read from the dated ledger. Normal-player source integration is present, with final gates recorded by its owner. Deployment fixtures passed 18 combined configuration/Compose checks (17 configuration + 1 Compose), 11 host-witness and 16 watchdog checks, including signed optional-role fixture validation with Docker deliberately skipped; they are not an installed production artifact.

Open gates include current native CMS capture/audio → configured Backend/media → newly built ordinary player, root-owned RO tmpfs host-readiness/death witness, native host pidfd/AppArmor, Windows/physical/cross-VM TLS/firewall, 10×25 capacity/soak, restore and independent human acceptance. No sudo authentication or safe native root-owned mount proof was available in this checkpoint.

### Current LIVE QA handoff — 2026-11-03

The later [developer ledger](evidence/live-broadcast-developer-verification-2026-11-03.md)
records a local current-source CMS capture through Media to a decoded frame on
the ordinary packaged Linux player, Stop/fallback/restart, schedule-end timing
and bounded regression. This supersedes the older partial checkpoint above.
The [master checklist](04_MASTER_TEST_CHECKLIST.md) now spells out independent
`LIVE-01..20` execution plus cross-VM TLS/media, actual Chrome/Edge and Windows,
physical display/audio, measured 10×25 and isolated restore gates. All 20 CSV
results remain `Not Tested`. The separate local Firefox retry was dropped;
Firefox was not verified or added to the BQ-027 release support matrix.

The [Screen detail permission developer record](evidence/product-ui-screen-detail-permissions-developer-verification-2026-11-04.md) covers record-scoped detail reads and writes, the view-only CMS inspector, a fixture screenshot, and focused local regression. Real role actors and a physical player remain QA work.

The [Screen aggregate scope developer record](evidence/product-ui-screen-aggregate-scope-developer-verification-2026-11-04.md) covers the Dashboard's accessible drill-down rows, Group membership filtering and no-ID socket sync. It keeps site-wide KPI semantics explicit and leaves matched-build role withdrawal and large-fleet QA open.

The [chat member management developer record](evidence/product-ui-chat-members-developer-verification-2026-11-04.md) covers the new scoped roster, named CMS removal, stale denial and focused database/browser checks. Concurrent real-user withdrawal remains open in the master checklist.


## Added LIVE / Windows lifecycle planning —2026-11-29

Appended14 stable planned cases: `LIVE-ADD01..12` map to the [issue ledger](../docs/implementation/live-added-issue-ledger-2026-11-29.md); `WIN-REOPEN-01..02` cover actual closed-window relaunch and late-first-window bindings. Totals: **256 cases /254 mappings /58 risks**. The only new risk `R-58` covers retained-process/late-window lifecycle; other rows reuse existing LIVE risks. All14 new human rows are **Not Tested**, with blank Execution Evidence, Defect ID and Actual Result.

All original57 risk rows,242 cases and240 mappings remain byte-for-byte file prefixes; every original field including human status/execution/defect/actual result is unchanged. Validation checked row equality, unique IDs, column widths, source/test paths and valid risk references. No product tests ran in this catalogue edit. The requested repository CSV format is retained without a workbook.

Earlier planning checkpoint, superseded by final scoped evidence below: lead-reported `19b52ac` unit **666 passing /9 pending**, build PASS. Pending tests are not passes. Final integration/fault/package/exact-installed native gates remain pending at this planning checkpoint; older source passes do not qualify newer changes. Windows10/six-role/25physical receivers, joined RTP/OBS/physical audio and soak/pilot remain external gates, with no new deployment authority.

Original byte-prefix preservation proof:

- `03_RISK_REGISTER.csv`: 57→58 rows; original 29075 bytes SHA256 `744dba50b04a5eed54a4ec80fb6e0d3cd738084b0a0d939eff911ac3887fc330`.
- `05_TEST_CASES.csv`: 242→256 rows; original 315600 bytes SHA256 `8df132f2b287f73758a7c915573a029158f1b30c766f61ae6f57deb142489038`.
- `06_TRACEABILITY_MATRIX.csv`: 240→254 rows; original 108697 bytes SHA256 `b11bd3afcc4b449cffb8363f5e771e01ae8c9536458fac02d103920530087456`.


### Current candidate / remaining handoff —2026-11-29

Current scoped developer evidence for corrected source **19b52ac**: build and canonical Windows gates passed **666 unit passing /9 pending**, **29 integration**, **22 fault +38 authority**, and **NSIS packaging**. Pending tests are not passes. Lead-reported exact-installed Windows11 checks passed fresh startup/default BLUE without administrator refresh, close/reopen BLUE, Take Down with RENDERER_APPLIED plus BLUE, and emergency clear to BLUE. Strict production LIVE capability signed REST enable→withdrawal passed. These checks do not prove joined LIVE RTP or physical microphone/shared audio. **Targeted reboot/autostart PASS:** user confirmed automatic BLUE; a new boot, Explorer-parented exact binary, no manual launch tasks and unchanged identity/configuration corroborated it. Confirmed task-owned cleanup completed on both hosts; installer/evidence/private identity and diagnostics retained. This does not close the full human/native/external matrix.

The goal counter remains **8/15 complete,7 partial/open planned work packages**: original loops0–6 plus added LIVE Loop1 are scoped complete; original loops7–9, added LIVE Loops2–4 and final acceptance/cleanup remain open. It is not a test or feature-completion percentage.

The catalogue remains256 cases/254 mappings/58 risks. All14 added human cases remain Not Tested, and no existing CSV execution/result/defect/status field changed. Use the current appendices in08/10/12 for the remaining authorized-environment handoff; no additional hardware or production/pilot authority is inferred.

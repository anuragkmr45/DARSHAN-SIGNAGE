# 10 December final acceptance sprint

Start: 2026-12-10 09:21:43 UTC. Shared deadline: 11:21:43 UTC. Isolated local/staging QA only. No push, production deployment, final ZIP, downloads, identity resets or weakened runtime guards.

Code commits on `release-01`:

- `dac968687bd609dc001df3fb260086851b68a672`: copied-audience authorization/freshness proof and active preset feedback.
- `62a553236cf606f130a08942f8a12ab9add1a728`: authenticated CMS/device snapshot URL audience with immutable frozen READY references retained.

The same local evidence report is `outputs/cms-issues-20261205-r2/DARSHAN-FIX-EVIDENCE.html`. Its `final-acceptance-20261210` section links `QUALIFICATION.json`, the complete 85-item `CHECKLIST.csv`, screenshots, native receiver samples, terminal/teardown receipts and build logs. Previous report bytes and failed attempts remain preserved.

| Scope | Result | Evidence limit |
|---|---|---|
| Actual CMS image/video/PDF uploads and deliberate corrupt-video rejection | PASS | Normal browser chooser, Preparing/Ready/Needs attention and automatic library updates; 390/820/1280px screenshots inspected. |
| Actual Reschedule submit and authorized approval | PASS | Screens-first copied draft, media edits, new timing, review/recheck and persisted new request; original business state unchanged. |
| Actual referenced-media rejection, normal reference removal, soft delete, deleted preview, Cancel and Restore | PASS | Final irreversible deletion remains BLOCKED pending action-time confirmation. |
| Actual CMS snapshot PDF thumbnail | PASS | Authenticated CMS uses configured CMS gateway; actual signed Windows GET still uses device endpoint. Strict TLS and protected device files retained. |
| Actual Windows R36c future-start PDF | PASS | Default before start, PDF canvas/pixels after start, normal CMS Take Down and default restoration. |
| Exact active Live CMS Take Down | PASS | Exact publication, all 13 teardown/capacity checks, native default restoration, old presenter denial, signed old-receiver renewal and ticket denial with positive authentication controls. |
| Longer sustained actual Windows Live | FAIL | Two receiver lease-expiry fallbacks; permanent cause remains unconfirmed. Observed Backend arrivals were fast; missing main-process dispatch/response/abort timing prevents a justified root-cause fix. |
| Normal share chooser, actual ADMIN, complete password reset | BLOCKED | Required browser/human access or credential-entry handoff unavailable. Generated source selection is SIMULATED. |
| Microphone/shared audible output, final-cohort emergency/fault cases, fleet/wired/soak/recovery | NOT RUN | Not inferred from prior different-build tests or process/API health. |
| Builds/tests | PASS | CMS build +488 unit tests; 46 controlled browser tests passed but fixture journeys remain SIMULATED. Backend normal/production builds, 15 frozen route cases, 2 default/empty route cases, 11 unit cases passed; controlled storage signing is not native playback. |
| Original QA restoration/preservation | PASS | All assigned authority accounted and terminal, normal Media death witness acknowledged; original Backend/gateway and Windows task/profile restored. Actual original renderer default captured. One optional IPC observer deadline failure is retained separately. |

R36c ASAR SHA-256: `397f409125676f9d5dde2d98570c93be40f2fdb36245a1f5f8475516e1b1f25e`. This was an actual interactive Windows QA runtime, not qualification of a full native installer. Renderer pixels and placement do not independently establish unobstructed physical-panel or audible-output acceptance.

## Component artifact and full handoff boundary

Offline CMS build input only:

`out/final-acceptance-20261210/2026-12-10-62a5532-cms-input`

It was exported by the canonical CMS builder from a clean owned worktree at `62a5532`, using existing dependencies and cached Nginx with downloads rejected. Existing pinned release trust verified its signatures, complete checksum/file inventory and source provenance. The production/release build environment differs from the loaded local QA build; installation of this generated artifact is NOT RUN.

- Candidate manifest SHA-256: `dd6bb5da1f689c0eea87f5b95b2da8ad09e007846a0e172bb9e2faa18364646f`
- Verifier SHA-256: `ff2d33614db24d6f7cd6c9eaaa116350776ceae4985a767bb40da7dcb0094eb9`

Decision for this component: CANDIDATE ONLY. Full deployment decision: NO-GO. The historical `3e8604b` plan cannot label current code; matching current-source native Windows installer/provenance and complete six-role assembly/qualification remain BLOCKED. No signed folder was overwritten or old binary relabelled.

The source single-VM runbook remains authoritative for the eventual fresh-install-only wrapper, protected local SUPER_ADMIN prompt and normal-account `Install-SingleVmPlayer.ps1` / `Test-SingleVmPlayer.ps1 -RequireNetwork` flow. The generic CMS component scripts are not that installer and must not be used as a shortcut onto production.

## Next measured work

1. Correlate main-process renewal due/start, TLS/signature completion, HTTPS dispatch/request ID, response/abort/error and accepted monotonic lease budget with the retained Backend timings. Use a fresh trace output file; the old `wx` trace correctly refused overwrite. Do not extend deadlines or disable authority/teardown guards.
2. After correcting a proven cause, rerun one bounded native moving/static Live session, exact active CMS Take Down, then affected emergency/restart/audio/chooser cases. Do not rerun unrelated passed source tests without a change or failure.
3. Complete required human browser password-reset and actual ADMIN journeys, physical fleet/wired/soak/recovery qualification, matching native installer and current-source canonical bundle sealing before an FDE release decision.

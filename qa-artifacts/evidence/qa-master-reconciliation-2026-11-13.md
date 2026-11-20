# QA Master Reconciliation — 2026-11-13

## Scope and authority

- Repository: `/home/hexmon/Desktop/DARSHAN-SIGNAGE`
- Branch/source reviewed: local `release-01`
- Commit: `c89bd28a7a323a224f0ce377cec744d4aff8d5a3`
- Method: incremental QA-catalogue reconciliation using the repository-local
  `.agents/skills/qa-master-checklist` skill.
- Boundary: source and documentation inspection only. No application service,
  Docker stack, build, automated test, migration, backup or destructive action
  was executed. No human QA result, defect ID or execution evidence was
  invented or promoted.

## Decisions reconciled

1. **Screen and Screen Group deletion — BR-117/118:** current/future/draft,
   default, active emergency and live references block atomically; historical
   ended/cleared references do not. A permitted connected Screen deletion must
   reach visible fresh pairing within five seconds after REST confirms the
   identity is invalid. Added `SCREEN-01..02` and R-52.
2. **Webpage retirement — BR-119:** BR-097..100 and `WEB-01..06` are historical.
   Current acceptance is `RET-01..03`: no creation/restore/refresh/reference,
   no capture/Chromium runtime, inert rows, no player URL request, controlled
   unavailable state, and readable LibreOffice PDF exports.
3. **Integration navigation — BR-039/054:** API Keys and Webhooks are hidden
   from sidebar navigation. Permission-protected direct routes/APIs remain for
   retained key list/revoke and explicit webhook Test. Key create/rotate, SSO
   login and automatic webhook delivery remain unavailable.
4. **Daily backup — BR-073:** `EXTERNAL_SIDECAR`, IST midnight/startup catch-up,
   one successful set/day, hourly retry, `flock`, capacity check, checksum and
   atomic publication, no prune on failure, and current plus 30-full-day
   retention. Same-Data-VM loss remains an unmet RPO risk.
5. **Deployment topology:** ordinary signage remains a five-role deployment;
   live broadcasting optionally adds one sixth Media VM. Players remain kiosk
   machines, not server roles.
6. **Platforms/network — BR-063/074:** Windows 10/11 x64 and Ubuntu 22.04/24.04
   x64 targets; documented 1080p and 4K hardware baselines, 1 Gbps wired path,
   NTP, autostart, no sleep/blanking and power recovery. Native and physical
   acceptance is still Not Tested.
7. **Product appearance — BR-120:** whole-CMS cream/forest design, Emerald
   default with five single-active accents, saved public appearance, fixed
   forest player-owned states, accessibility priority and no overlay on
   scheduled/live content. Added `UI-08` and R-53.
8. **Live status — BQ-027:** local current-source decoded-frame,
   Stop/fallback/restart and schedule-end observations are developer evidence.
   Audio, cross-VM, Windows, physical display, 10x25 capacity, restore and
   independent `LIVE-01..20` remain open.
9. **Previously stale TBD labels:** BQ-013 is resolved as bounded best-effort,
   BQ-017 thresholds are decided, BQ-018 same-Data-VM loss is an accepted v1
   limitation, and BQ-019 permits only approved internal webhook-Test egress.
   Their measurements remain QA work, not business questions.
10. **Real-user test design:** added missing administrator password-reset and
    manual invitation activation cases (`AUTHN-05..06`) plus `UAT-01..09`.
    These journeys require independent browser profiles and visible CMS/player
    outcomes, and deliberately cover cancellation, Back/refresh, stale tabs,
    duplicate clicks, lost responses, dependency outages, reboot/power,
    emergency interruption, deletion/restore and cross-feature hand-offs.
11. **Historical webpage cleanup:** `FUN-08`, `PLAYER-09` and `WEB-01..06` are
    now all `Superseded`; current source/trace/checklist wording points to
    `RET-01..03`. Historical migrations/evidence remain for provenance.

The only remaining product-policy answers are (a) retention/legal-hold or
erasure periods for data classes not already covered by Media/chat/backup
decisions, and (b) the supported CMS browser versions plus accessibility
standard. Actual kiosk/display/GPU/audio and firewall inventories are
environment inputs for QA rather than new business logic.

## Source anchors inspected

- `darshan-server/src/services/screen-deletion-guard.ts`
- `darshan-server/src/routes/screens.ts`
- `darshan-server/src/routes/screen-groups.ts`
- `darshan-server/src/routes/media.ts`
- `darshan-server/src/routes/presentations.ts`
- `darshan-server/src/routes/settings.ts`
- `darshan-server/src/routes/emergency.ts`
- `darshan-player/src/common/media-compat.ts`
- `darshan-cms/src/components/layout/AppSidebar.tsx`
- `darshan-cms/src/AuthenticatedAppShell.tsx`
- `darshan-cms/src/pages/Operators.tsx`
- `darshan-cms/src/components/users/InviteUserForm.tsx`
- `darshan-cms/src/pages/ActivateInvitation.tsx`
- `darshan-server/src/routes/users-invite.ts`
- `darshan-server/src/routes/users-activate.ts`
- `deploy/production/docker/backup/run-backup.sh`
- `docs/runbooks/simple-daily-backup.md`
- `deploy/production/bundle.env.example`
- `docs/runbooks/source-free-production-bundle-deployment.md`

## Catalogue integrity after reconciliation

- Risks: **53**, unique IDs, valid 11-column CSV.
- Test cases: **167**, unique IDs, valid 23-column CSV.
- Test status: **129 Not Tested**, **30 Partially Tested**, **8 Superseded**.
- Priority: **130 P0**, **37 P1**.
- Missing Expected Result fields: **0**.
- Traceability rows: **165**, valid 9-column CSV.
- Missing referenced BR IDs from test cases: **0**.
- Missing referenced test IDs from risk/traceability files: **0**.
- Independent QA Pass added by this reconciliation: **0**.

## Open defect/risk found during reconciliation

`deploy/production/README.md` still shows `BACKUP_RETENTION_DAYS=3` and
`SIMPLE_BACKUP_KEEP_SETS=3`, while current production policy and the sidecar
require 30. Current code would reject the three-day value. Treat that README
snippet as stale and do not use it for deployment until corrected. The
authoritative current anchors are the sidecar script, Compose defaults and
`docs/runbooks/simple-daily-backup.md`.

## Remaining independent QA

All rows still marked Not Tested or Partially Tested remain executable work.
In particular, do not infer release approval from developer evidence for
`SCREEN-01..02`, `RET-01..03`, `UI-08`, `BKP-01..02`, `DEP-02`,
`COMP-01..02`, `LIVE-01..20`, `UAT-01..09`, cross-VM TLS/firewall/ICE, physical
display/audio, capacity/soak or production-sized restore.

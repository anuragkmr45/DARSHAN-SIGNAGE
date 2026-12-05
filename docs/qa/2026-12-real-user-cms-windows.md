# CMS and Windows real-user review, 5 December 2026

This review follows the eighteen points in `Darshan_Test_sheet`, plus PDF grid
playback, the supplied flicker recording and configured/playback labels. The
shareable report is `outputs/cms-issues-20261205-r2/DARSHAN-FIX-EVIDENCE.html`.
Earlier receipts and observed failures remain preserved alongside later checks.
The report states each check's actual boundary; a controlled browser assertion
is SIMULATED even when its assertions pass.

## Changes by page

- **Schedule creation:** one media-picker close control, responsive layout badges
  and assignment controls, visible ratio options, automatic discovery of newly
  created layouts, and explicit server-derived scope for new narrow drafts.
- **Media Library:** distinguish committed upload/processing from failed writes;
  preserve read-only status recovery; preview retained deleted media; require
  exact-name confirmation for permanent deletion; keep reference and permission
  guards. Parent-presentation deletion removes its own children atomically;
  migration 0076 prevents new dangling references without erasing old history.
- **Video processing:** pad accepted odd dimensions by at most one pixel for
  H.264. Corrupt inputs still fail. The originally reported MP4 was unavailable;
  this correction does not establish that file's failure cause.
- **Users and Operators:** use the server's effective password requirements.
  Reset takes New password and Confirm; remove the misleading temporary label.
  Actual UI credential changes require the user's credential-entry handoff.
- **Notifications:** preserve transactional recipient notifications and update
  an already-mounted inbox after missed socket hints, including unchanged counts.
- **Conversations:** readable sender/mention identities, unread outside Chat,
  bounded typing lifecycle, reachable moderation controls, and a pointer-accessible
  Jump to latest above the composer without changing read-state semantics.
- **Screens:** accessible Details spacing, optional empty-group membership,
  stable health-query dependencies and truthful initial-pairing orphan counts.
  Configuration and a player report do not by themselves prove visible playback.
- **PDF playback:** bind validated ready PDF bytes to their immutable descriptor;
  report readiness after the current page renders and fence stale callbacks.
  Existing incomplete READY PDFs use the explicit per-item dry-run/repair tool
  followed by ordinary republishing; there is no bulk silent rewrite.
- **Windows QA startup:** keep Chromium session data separate from application
  media. On case-insensitive Windows, `Cache` and `cache` previously collided.
  The guarded normal QA profile preserves the original profile and autostart.
- **Playback continuity:** cached, hash/size-bound PDF/image/video comparison
  ignores recognized rotating storage signing credentials only. Request URLs,
  meaningful object queries, webpage URLs, content/layout identities, authority
  expiry, revocation and teardown remain significant.
- **API shutdown:** close the matching Socket.IO server through an awaited,
  idempotent shutdown owner before HTTP close, preserving rejection visibility.

## Actual environment and evidence

The new isolated QA database was created normally, migrated through 0076 and
bootstrapped through supported application commands. Its ordinary playback
authority was reconciled without fabricated migration history or authority.
The CMS and API use the normal application paths; the Windows QA player is paired
normally and uses verified TLS and its actual identity. No browser responses,
authentication or renderer acknowledgements were injected for these user checks.
Publication fixtures and earlier renderer-only tests retain their separate scope.

Normal owner and Operator UI sessions confirmed sender/mention, outside-chat
unread, approval notification, typing expiry, automatic mounted-inbox updates and
Jump/read clearing without manual refresh. Real layout/media assignment and
future publications use normal CMS/API authoring, approval and publishing.
API upload, real worker processing and immutable-object hashes are separately
verified; browser upload remains BLOCKED by the in-app browser's missing CA trust.
Certificate warnings were not bypassed.

Official Windows desktop capture confirms readable PDF, image and changing video
inside the fullscreen actual application. GDI capture produced stale/black GPU
surfaces and is not used as proof of a PDF rendering failure. The PDF's printed
report statistics and the photograph displayed in the image slot are fixture
content, not current fleet or physical-panel qualification.

The real 07:36:15.161 and 07:36:45.470 UTC media-change payloads differed only in
three storage signing dates/signatures. Their schedule, scene, publication,
snapshot, selection, content epoch, immutable bytes and cache paths matched.
The old fingerprint restarted playback; the corrected comparison treats these
exact payloads as equal. The earlier 07:08 single unready sample is preserved as
FAIL; its exact changed fields were not captured. The original phone recording's
installed build and trigger are still not established.

Actual API/worker shutdown with an upgraded Windows connection improved from the
old 30-second forced exit 137 to exit 0 in 0.286 seconds at the same deadline.
Strict readiness and automatic Windows default recovery passed after restart.
This does not qualify Live-enabled shutdown or the six-role target deployment.

## Qualification boundaries

The report contains the final gate counts, exact source/artifact hashes and
timestamped native acceptance receipts. Raw failures are not rewritten after a
later correction. A source commit is not a new signed deployment package.

The unavailable deployed target, Windows 10, fleet capacity, long soak, Live,
emergency, OS reboot, backup/restore, approved rollback and CA recovery remain
NOT RUN in this local QA scope. The original failed MP4 remains BLOCKED. New
credential changes and a new irreversible media purge are not claimed from form
inspection or retained earlier evidence. Existing data, certificates, trust,
identities, real profiles and autostart are preserved; the owned QA profile's
normal security guard can purge and reacquire its own ephemeral media on startup.

No production deployment, final ZIP or Git push is part of this review.

## Follow-up: the 1/309 native video-loop readiness failure

The 5 December focused Windows run identifies a faulty QA assumption: native
video looping briefly seeks to zero with `readyState=1`. The Player does not
seek/reload on each loop. On the unchanged `6015373…` ASAR and exact 3-second,
12-fps MP4, 28 native seek/wait/recovery sequences took 2.3–9.5 ms; including
property-before-event observations through playing, the maximum was 10.4 ms.
All 28 frame-wrap callback gaps were 66.4–83.6 ms, with 1,030 callbacks overall
and a maximum gap of 100.3 ms. Current-DOM and actual IPC observations separately
confirmed the same visible scene/video owner and publication.

The tracked `scripts/qa/native-video-loop-evidence.cjs` replaces the all-samples
readiness rule for this scoped check. It requires bounded native seek recovery,
correlated frame wraps and continuing frame callbacks; stalls, unexpected low
readiness, errors and owner changes fail. Sparse old polling logs remain BLOCKED
for this new analysis, and their original FAIL stays unchanged. Meaningful
positive/negative controls accompany the checker. Application playback code,
watchdogs, deadlines, authority, TLS and the built Player are unchanged, so the
previous component build gates retain their scope.

This is **not** a blanket pixel-continuity PASS. One initial handover compositor
ROI was near-black before the first loop; its cause remains unresolved. The
127 later ROIs did not sample the exact brief seek intervals. A separate Windows
desktop burst retained 26 nonblack frames at approximately 2.6 Hz and then ended
BLOCKED on a foreground-metadata read. Normal CMS Take Down, visible default
restoration and final identity/profile/autostart preservation passed again.
The new receipts are linked in the same HTML report. CANDIDATE ONLY remains the
decision; physical continuity, long soak and the earlier qualification gaps are
still explicit.

## Final source and native checks

- CMS build and bundle budget: PASS; 356 unit cases: PASS. The complete
  35-case Screens browser suite passes with controlled API fixtures (SIMULATED).
- Player build: PASS; 794 unit, 36 integration and 62 fault cases: PASS.
  The first final unit attempt remains FAIL in its original receipt. Twelve
  failures came from runner path overrides outranking fixture paths; the
  corrected isolated runner passed without an application change. One earlier
  hook timeout did not reproduce in the bounded or full rerun.
- Actual Windows candidate ASAR SHA-256:
  `6015373f66eccb3e0e0a0b9e3e1d0e1203e182c35bfd3fdda37dad3a14fa5ae8`.
  This is an owned QA artifact, not a newly qualified deployment installer.
- R2 normal publication committed at 10:29:17.138 UTC for 10:35–10:40 UTC,
  giving 342.862 seconds of actual prefetch lead. Real observer processes were
  armed before the window. Exactly one matching scene event arrived, followed
  by 80.094 seconds and 309 measured samples with one scene/media owner. PDF and
  image remained rendered in every sample; video frames advanced 25 to 994
  across 27 loops. Official Windows desktop captures show readable PDF, image
  and changing video inside the actual fullscreen application.
- Raw grid readiness remains **FAIL**: one sample at 10:36:11.479 UTC had video
  `readyState=1` and `currentTime=0` at a loop boundary, with the same element
  owner. This is not proof of a visible flash, and the run does not qualify
  uninterrupted video at every loop. The raw assertion was not weakened or
  relabelled. Same-scene remount prevention is a separate, scoped PASS.
- Normal CMS Take Down committed at 10:37:09.657 UTC, 170.343 seconds before
  expiry. Exact old publication denial, renderer-applied and replacement-ready
  receipts, canonical audit and reservation release matched. Native default
  readiness and separate official desktop captures confirmed restoration.
  The safety process observed the completed UI withdrawal and made no mutation.
- Final preservation checks passed for the same device, six QA identity files,
  all 46 original profile files and the original autostart entry.

The earlier missed observation window and late server closeout remain separate
failed/unrun evidence. The current result is **CANDIDATE ONLY**. Original-input,
browser-trust, credential-entry, target, fleet, soak and recovery gaps above stay
explicit; these results do not authorize production deployment.

# Scheduled PDF frame readiness

Scheduled PDFs previously reported an active slot and top-level media start as
soon as their container existed. An invalid page or failed protected read could
leave that PDF counted as active even while its own error card was visible.

The player now waits for the selected PDF controller to commit its first canvas
frame before reporting media start or slot readiness. Resize frames retain the
same playback instance and do not repeat the start receipt. A PDF error removes
only that PDF's readiness. The callback must still own the current element,
session/slot generation and content epoch. Disposal detaches the listeners and
cancels the PDF controller, including PDFs wrapped in an emergency presentation.
An error cannot be reversed by a late frame from the failed element.

This change does not relax snapshot hash/size verification, required scene
assets, publication identity, authority deadlines, Take Down or Live fencing.
A genuinely unready immutable asset can still block the complete signed scene;
renderer-only healthy sibling checks do not qualify an incomplete snapshot.

## Evidence and limits

- `scheduled-pdf-readiness.test.ts` exercises first-frame ordering, exact item,
  page and render-token receipt identity, once-only reporting, resize, errors,
  superseding selection, epoch change, emergency cleanup and sibling isolation.
- Focused PDF, authority-observation, Take Down and emergency renderer tests
  cover existing cancellation and immediate-disposal behavior.
- The owned Chromium probe in
  `outputs/cms-issues-20261205-r2/pdf/after-readiness-fix/` runs the real player
  renderer, PDF.js worker and actual PDF/PNG/H264 files. It covers PDF alone,
  mixed three-slot playback, delayed reads, invalid pages and denied reads.
  It does not replace installed Windows or the complete signed delivery path.

The user's original whole-grid "No content" report is separate from this
readiness defect. Native PDF delivery must supply the verified identity of the
actual served PDF object; valid renderer behavior does not prove those backend
descriptors or an existing installation are correct.

The physical flicker recording shows both zones blank around 2.299 seconds,
then lower-zone recovery by 2.449 and upper-zone recovery by 2.699. The recorded
Windows build/trigger is not established. Current publication-fingerprint tests
preserve stable content during equivalent renewals and keep meaningful identity
changes fenced. No speculative flicker workaround was applied.

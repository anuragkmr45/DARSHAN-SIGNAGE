# Renderer reliability slice — 2026-11-28

Worktree: `/home/hexmon/Desktop/DARSHAN-SIGNAGE-take-down-reliability`; branch: `codex/take-down-reliability`; baseline `a7ad077`.

Scope: TD-42/43/44 production renderer methods and their deterministic unit regressions. This does not close the full player authority protocol, renderer-receipt, native Windows or fleet gates.

## Reproduction and changes

- Added production-method regressions in `darshan-player/test/unit/renderer/take-down-lifecycle.test.ts`.
- Baseline run (only class exports and optional PDF-loader injection added) failed all four initial cases: obsolete image rejection escaped, newer default was ignored during the two-second guard, disposal during local read still called PDF `getDocument`, and a late acquired page was not cleaned.
- Player failures now check playback session and content epoch before propagating to fallback; resumed acquisition also checks its fence before creating media. A late image failure after scene B renders cannot remove B.
- Removed wall-clock fallback suppression because `applyPresentation` already rejects older revisions. A newly accepted default presentation takes effect immediately; `clear-active` re-evaluates the latest presentation.
- PDF loading is coalesced, checks disposal after local read and task acquisition, destroys a document acquired after disposal, and guards page acquisition by render generation. Every acquired page is cleaned in `finally`, including cancellation/error paths. Disposal advances generation and releases raster reservations once.
- `Player` and `PdfPlaybackController` are exported for production-method tests. The PDF loader remains the production default; tests inject acquisition barriers.

## Actual commands and results

Node: `/home/hexmon/.nvm/versions/node/v20.20.2/bin/node`.

1. `npm ci --ignore-scripts`: failed EUSAGE because this component uses `pnpm-lock.yaml`, not package-lock.
2. `corepack pnpm install --frozen-lockfile --ignore-scripts`: failed ERR_PNPM_OUTDATED_LOCKFILE; package.json adds `livekit-client@2.23.0`, absent from the checked-in lockfile. No dependency versions or lockfile were changed in this slice.
3. Focused run with `NODE_PATH=/home/hexmon/Desktop/DARSHAN-SIGNAGE/darshan-player/node_modules`, `node /home/hexmon/Desktop/DARSHAN-SIGNAGE/darshan-player/node_modules/mocha/bin/mocha.js --config .mocharc.json --spec test/unit/renderer/take-down-lifecycle.test.ts`: baseline 0 passed, 4 failed; corrected 5 passed (added late-document case).
4. Same runner `--spec test/unit/renderer/*.test.ts`: 46 passed before fifth regression; cumulative rerun after fifth regression and strengthened scene-B assertion: **47 passed**, exit 0 (2 seconds).
5. Renderer `tsc -p tsconfig.renderer.json --noEmit` using existing checkout compiler: failed TS2688 because no local type dependency installation exists. NODE_PATH is sufficient for the Mocha runtime but not TypeScript package resolution. Build remains an open dependency-environment gate.
6. Added an IPC callback regression for matching versus obsolete `clear-active` epochs; reran the same complete renderer glob: **48 passed**, exit 0 (909 ms).
7. Independent review found that advancing the PDF rendering generation for a same-size resize could discard the first in-flight frame without preparing a replacement. Acquisition sequencing is now separate from frame-commit generation; a deterministic held render plus same-size resize regression verifies the original frame commits. Cleanup exceptions are contained. Both immediate and deferred outer media error callbacks also capture session/epoch before fallback. Cumulative renderer run: **49 passed**, exit 0 (715 ms).

Dependency provenance for these test results is the existing main-checkout node_modules, read-only through NODE_PATH. These results must be rerun against the repaired frozen branch lockfile before developer completion. No native Windows, physical output, installed executable, browser or six-VM acceptance is claimed.

## Remaining / next action

- Lead to repair reproducible player dependency setup without unreviewed version changes, then run component build, full unit suite and affected browser coverage.
- Independent review of PDF concurrent resize/render cleanup and authoritative presentation ordering.
- Integrate protocol receipt fields only after loop-0 contract is frozen; no renderer receipt is fabricated by this slice.

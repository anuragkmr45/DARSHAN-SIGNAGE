# CMS implementation checkpoint

Date: 2026-11-28. Worktree: `/home/hexmon/Desktop/DARSHAN-SIGNAGE-take-down-reliability`; branch: `codex/take-down-reliability`; baseline `a7ad077`. No commit made by specialist; lead integrates.

## Completed source slice

- Confirmed `ApiClient.request` deduplicated GETs before checking a second caller's signal. A canceled query could be reused after save; canceled buffered responses were still accepted.
- Added two deterministic regressions: canceled pre-save GET versus post-save GET and independent signal owners. Ran on baseline: **2 failed, 18 passed** (`src/api/apiClient.test.ts`, assertions: expected three fetches got two; expected two signal owners got one).
- Signal-owned GETs now have independent transport ownership; React Query retains query-level deduplication. Existing same-session GET deduplication remains for callers without a signal. Timeout/session fencing and promise-identity cleanup are retained.
- Check controller cancellation after headers and body decode to fence buffered responses even when fetch ignores abort. Session fencing takes precedence, preserving account-change semantics.
- Screen detail/status/now-playing/availability/snapshot/delivery/cache-report/display queries forward their query signal through domain GET methods.
- Added composed React Query cancellation + PATCH + refetch + late old body regression. Canonical saved name remains in query cache.
- Added `cms-mutation-freshness-inventory.md`: 124 API write definitions with source/caller locations, domain dependency sets and reference/injected-call supplements. This is an inventory, not a claim that all existing callers implement the effects or pass browser gates.
- Updated CMS AGENTS guidance for cancellation, caller inventory, draft preservation and truthful operation outcomes.

## Actual developer checks

All commands below ran in `darshan-cms` with `PATH=/home/hexmon/.nvm/versions/node/v20.20.2/bin:$PATH` (Node 20.20.2); no backend/production service used.

| Command | Result |
| --- | --- |
| `npm ci --no-audit --no-fund` | 454 locked packages installed; existing transitive `machina@7.0.1` warns Node >=22.22 versus required project Node20. Lockfile unchanged. |
| `npm run test:unit -- src/api/apiClient.test.ts` before correction | 18 passed, 2 new regressions failed. |
| Same focused command after correction | 20 passed. |
| `npm run test:unit` | 46 files, 289 tests passed, 14.80 seconds. |
| `npm run build` | Passed including bundle-budget check; entry 218.5 KiB / 69.7 KiB gzip. |
| `npx playwright test tests/screens.e2e.spec.ts` | 22 Chromium tests passed, approximately 2 minutes; existing mocked operator suite. No native Windows/fleet evidence inferred. |
| Focused command after composed QueryClient regression | 21 passed, 1.34 seconds. |

Browserslist/baseline-browser-mapping age notices and Redux no-storage test notices are existing warnings. No dependency version changed to silence them.

## Remaining and next action

This closes the transport ownership counterexample and establishes a baseline; it does **not** close loop 0 or loop 6. Most baseline domain/query reads still omit signals, including Screen list and Queue/Settings. Signal-less deduplication can still reuse a pending read, so complete signal forwarding and explicit business mutation cancellation/effects are required. Do not label CMS-FRESH-01/02/03 broadly passed from these unit checks. Add the delayed-read/save race to stateful browser tests, audit all inventory callers (retry, canonical patch, permissions, draft retention and alias dependencies), implement shared mutation effects, null/key/order repairs, scoped socket-denied fallback and durable per-target repair UX after the backend operation contract lands. Broaden workflow browser checks then; existing 22 Screen tests do not cover all new acceptance criteria.

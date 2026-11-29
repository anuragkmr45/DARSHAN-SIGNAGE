# AGENTS.md

## Purpose
This repo is the CMS/operator frontend. Future agents must validate real operator workflows, not only helper utilities.

## Required workflow
1. Trace the feature end-to-end before editing.
2. Inspect the real surface in this order when relevant:
   - page/route
   - modal/component
   - API domain/endpoints/types
   - query keys/hooks/cache behavior
   - existing tests
   - docs/runbooks
3. Edit the smallest correct set of files.
4. If operator workflow changes, update tests and docs in the same change.
5. Do not declare a feature complete until required local validation passes.

## CMS-specific tracing rules
- Trace page -> modal/component -> API domain -> query keys/hooks -> tests.
- When a feature depends on backend realtime or lifecycle state, inspect the backend contract docs first.
- Utility tests are not enough for operator workflow changes.
- Prefer accessible selectors (`aria-label`, visible button text) when adding UI controls so browser tests stay stable.

## Testing policy
Every feature change must include one or more of:
- unit tests for touched hooks/components/utils
- Playwright browser tests for touched operator flows
- docs update if visible workflow or backend contract usage changes

Browser-level coverage is required for `/screens` operator workflow changes.

## Minimum validation before completion
- `npm run build`
- `npm run test:unit`
- `npx playwright test tests/screens.e2e.spec.ts` when screen operator flow changes

## File change guidance
- Maintain the platform `docs/implementation/cms-mutation-freshness-inventory.md` for hook and imperative business writes: caller, response patch, query/form/auth dependencies, cancellation ownership, permissions and browser case. Committed writes and failed refreshes are separate outcomes; never blindly replay the write.
- Validate freshness in one SPA session without reload, with old GETs/events released after writes, explicit nulls, denied sockets and dirty/post-submit drafts. Player operation progress must use backend evidence and preserve pending/offline/legacy/unknown outcomes.
- Keep API types aligned with backend payloads.
- Do not invent frontend-only lifecycle truth when backend already exposes it.
- Prefer cache patching through existing query-key utilities and hooks.
- Remove outdated UI assumptions when backend contracts change.
- Query functions must forward React Query's AbortSignal into domain GETs. Signal-owned reads must not share cancellation ownership in the HTTP client; test canceled/buffered responses arriving after a committed write.
- Keep the business-write caller inventory in `docs/implementation/cms-mutation-freshness-inventory.md` aligned with hook and imperative mutations. For each write record canonical response patches, affected list/detail/picker/auth dependencies, draft preservation, permissions and the single-SPA browser case.
- Use `useSessionMutation` (including through `useSafeMutation`) for mutation hooks so ownership is captured at invocation, before asynchronous MutationCache/onMutate callbacks. Direct async writers must capture the API session generation before awaited work and pass `expectedGeneration` to mutation effects; capturing it only when onSuccess/effects starts does not fence an already-fulfilled old-account response.
- A successful write followed by refresh failure is saved/refresh failed, not a failed write to replay. Take Down status must distinguish persisted authority from player/renderer confirmation; unknown and legacy outcomes cannot count as confirmed.

## Mounted mutation completion ownership
- A successful conversation deletion must close its originating Details sheet. Navigation alone can leave a modal open with no selected conversation and make the inbox inert.
- Fence post-await UI success/error effects by originating route and session, in addition to mutation-cache ownership. Tests for delayed deletion must observe route transitions, since desktop auto-selection can hide a stale `/chat` navigation behind the same final URL.
- Await lifecycle mutation refresh outcomes in operator drawers. A committed write with failed dependent reads needs a saved/refresh-failed state and read-only retry. Preserve omitted audit fields, clear explicit null, and never invent a server audit timestamp.

## LIVE authoring and presenter ownership
- Presenter reconnects blocked by a single-flight ticket/renewal request must retain an attempt-owned drain. Stop, session changes, disposal and lease/window/reconnect expiry must cancel it; a terminal renewal error must run before any queued ticket.
- Presentation listing uses the server's `pagination.total` envelope. Normalize it at the API boundary and test101/201 items plus later-page failure; never treat a partial successful first page as a complete fallback chooser.
- LIVE source/fallback read refresh must preserve the draft journal, frozen review fingerprint/preview and acknowledgment. Refreshing data does not re-prepare or rewrite an approval.
- Idle occurrence discovery may back off with bounded jitter. Active/preparing/stopping runs, eligible/near-start windows and pending administrative actions keep fast status checks. Discovery must not own or delay presenter authority renewal timers.

## Offline site-time pairing
- Treat HTTP503 `TIME_SYNC_REQUIRED` as a wait diagnostic, never invalid credentials. Render the schema1 backend reason/source/status and UTC accuracy without implying site-relative time is verified UTC.
- Preserve approval drafts and identity during waiting and same-screen query refresh. Use bounded relative retry timers, and never automatically replay pairing/recovery POSTs without the server's credential-bound idempotent protocol.
- Modal mutation completion, errors and delayed retry state must retain invocation-time session and originating open/identity ownership. A committed write still refreshes global dependencies even if its modal closed.

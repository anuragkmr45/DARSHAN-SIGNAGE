# CMS issue points 19, 23 and 24 — 2026-12-07

Source: operator's [Darshan Test Sheet](https://docs.google.com/document/d/1OHZPvvvIpF4wXy_0P9v-MXdFm4RrfcbaY9pmvX1G9pY/edit). The original screenshots were inspected, rather than interpreting the short issue descriptions alone.

## Point 19: sign-in password wording

The original screenshot's four-character input showed “at least 8 characters”. Both the CMS sign-in handler and Backend login schema hardcoded eight. That was a login requirement, distinct from the current new-password creation/reset policy of twelve characters and its configured character classes.

Sign-in now requires a nonempty existing credential, leaves its bytes unchanged, and sends it through the normal password verifier, lockout, rate limit and session-issuance transaction. It does not create or reset a password. Empty input is rejected. New-password write paths retain their existing configured policy; no password hash, account or credential is changed by this fix.

The UI explains that the user should enter their existing account password. It does not incorrectly advertise either eight or twelve as a rule for an existing login credential.

Checks:

- Before correction, the seven-character controlled browser input displayed the hardcoded-eight error and made no login request: **FAIL**.
- Focused Backend route/schema tests check four-, seven-, eight- and twelve-plus-character inputs reach normal credential verification, rejected credentials still record a failure, centralized throttle failures remain closed, empty input fails before lookup, and new-password strength still requires twelve characters: **PASS**, 10 assertions/test cases across two suites.
- An actual normal login with an owned, pre-existing seven-character hashed account created exactly one session in a separate migrated `_test` database: **PASS**. The test removes only its account/session afterward. This is not a change to any user's real credential.
- Controlled browser sign-in tests check request payload preservation, generic authentication errors and the absence of the misleading length message: **SIMULATED**, assertions passed.

## Point 23: Reports & Logs period field

The original screenshot identifies the **Player availability → Period** label/select, not an audit-ID overflow. The label and native select were inline siblings in a `space-y-1` wrapper. That utility only adds margins; it does not stack inline elements. The label/control touched at the same horizontal boundary. The page also switched to a side-by-side heading/control layout at the viewport's `sm` breakpoint while a desktop sidebar still consumed content width.

The Period field is now a vertical flex column with a real gap, a full-width select and an explicit minimum field width. Controls do not shrink into the explanatory text. The header stacks below the existing `lg` desktop breakpoint. Native selection and accessible label association remain intact.

Checks:

- Before correction, the geometry check showed the label bottom below the select top (420 versus 394 px): **FAIL**.
- After correction, the same browser checks at 390, 820, 1024 and 1440 px confirm the label sits above its select, the select does not intersect the heading, no page-level horizontal overflow appears, and changing the period to 30 days still works: **SIMULATED**, assertions passed.
- Screenshots for all four widths are saved in `outputs/cms-issues-20261205-r2/points19-24-regression-r2/`.

## Point 24: saved sidebar mode

`AuthenticatedAppShell` passed the appearance setting only as `SidebarProvider.defaultOpen`. The provider consumes that value only on its initial mount. A saved collapsed mode arriving asynchronously therefore left the sidebar expanded; later successful saves also had no effect. Auto was merely treated as expanded and had no desktop-width subscription.

`SiteSidebarProvider` now controls the existing Sidebar provider from the saved mode and a subscribed `matchMedia` query. Saved changes and delayed initial reads affect the current view without remounting the route or discarding a draft. Auto uses the application's existing `lg` 1024 px breakpoint: expanded on wider desktop layouts, icons from 768 to 1023 px, and the existing mobile navigation drawer below 768 px. The visible description explains this behavior. No earlier breakpoint contract was found, so this is the explicit responsive choice rather than a claim about an undocumented prior policy.

The header toggle remains available as a local view override. A changed saved mode or Auto breakpoint re-applies the preference; it does not write site settings. The setting's select now has a proper accessible name.

Checks:

- Before correction, a delayed saved collapsed response left `data-state="expanded"`: **FAIL**.
- Controlled browser save sequence, in one SPA session: expanded → collapsed → expanded → Auto; widths 1440 → 820 → 1440 → 820; manual toggle; mobile drawer; a dirty General draft retained through Appearance saves: **SIMULATED**, assertions passed.
- Delayed initial collapsed response applies after the shell mounted, retaining the route and already-loaded Settings data: **SIMULATED**, assertions passed.

## Scope

Controlled browser tests use mocked API/auth data and are labeled **SIMULATED**. Actual CMS user-flow evidence is collected separately by the main review. These changes do not rebuild or qualify the native Windows Player and do not establish production, fleet, soak or recovery readiness. No production deployment or push is performed here.

The complete affected `entry-auth`, `reports-ui` and `settings-ui` browser regression run passed **23/23** cases in 1.6 minutes using the existing cached Chromium and a dedicated local Vite server. That test server was stopped afterward. Initial attempts using a missing desktop Chrome path and a Vite optimization-time module-load failure were retained, not mislabeled as application acceptance. The new targeted before-fix geometry and delayed-setting checks were subsequently reproduced as actual assertion failures, then passed after correction.

## Actual final CMS acceptance

**PASS**, ordinary retained QA backend and final built client: the corrected login wording was visible and the existing Operator signed in normally. Reports Period controls at 1280, 820 and 390 pixels had a four-pixel vertical label gap, no page overflow, and working period selection without pressing Refresh. Saving collapsed produced the 48-pixel icon sidebar immediately; expanded and Auto saves, 1280→820→1280 resizing and the phone drawer worked without a business-data reload. An unsaved General draft survived the Appearance changes. Its original value and the previously saved expanded sidebar preference were restored without saving the scratch General draft.

The full final CMS unit run passed **488/488**, and both CMS production build/budget and Backend production compilation passed. Exact receipts, screenshots, scopes and retained qualification limits are in `docs/qa/2026-12-issues19-24-verification.json`. Actual standard ADMIN identity testing was not performed in this follow-up; SUPER_ADMIN/Operator observations and controlled permission tests are explicitly separate.

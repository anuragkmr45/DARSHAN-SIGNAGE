# Point 6: administrator-chosen operator password reset

## Scope

The operator selected New password plus confirmation, with the misleading temporary-password workflow removed. The existing action is **Operators → Actions → Reset Password**. The Users page has no reset entry and no new entry is added here. Deleted Media points 11/12 and the earlier CMS fixes are preserved.

## Changed behavior

- Administrators enter and confirm the password; no password is generated, displayed after save, or copied by this CMS flow.
- Effective requirements load for the exact target account. A missing, failed, malformed or in-flight policy read cannot validate a stale policy. Retry only reads policy.
- Empty, too-weak and mismatched passwords cannot submit. The adapter sends only an explicit `{new_password}` and rejects missing/empty input.
- Pre-submit Cancel and Close make no credential request. Inputs clear on close, submit and session changes. React Query retains only target ID as mutation variables, never the password.
- Closing an in-flight form is labelled Close form and warns that a submitted change cannot be canceled. Later completion cannot overwrite a new form or another session.
- A confirmed reset explains that previous sessions ended. Failed dependent reads remain a saved reset with GET-only recovery. Malformed success receipts, transport failures, timeouts and server errors stay unknown because the password may already have changed; none invites replay. Deterministic server validation/authorization rejections allow corrected input.
- Backend still enforces exact-target authorization, record hierarchy, configured password strength and session invalidation. Legacy API callers retain their existing server contract; the new CMS never requests that fallback.

## Validation record

Execution logs and blank-form screenshots are under `.local/cms-point6-20261205/`. Browser cases use current source with controlled API responses: **SIMULATED** environment. Synthetic credentials are used only for test fixtures; no real account/password browser action was performed. Actual deployed-site reset and physical-user login/session behavior remain **NOT RUN**.

- Focused Chromium: **16/16 PASS**, 50.5 seconds (nine reset cases plus seven existing Operators regressions), log `.local/cms-point6-20261205/browser-final.log`.
- API-contract units: **2/2 PASS**, log `.local/cms-point6-20261205/api-unit.log`.
- Blank 1280px and 390px forms were visually inspected; no clipping and no credentials in either image. Images are in `.local/cms-point6-20261205/browser-final/operator-password-reset.e2-2a8a4-ncel-clears-without-writing-chromium/`.
- Required CMS production build and entry bundle budget: **PASS**, exit0, `cms-build.log`.
- Full CMS unit suite: **352/352 PASS** across59 files, exit0, `cms-unit.log`.

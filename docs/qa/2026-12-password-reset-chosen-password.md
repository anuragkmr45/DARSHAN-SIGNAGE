# Administrator-chosen replacement password — 2026-12-05

Issue6 now means the administrator supplies **New password** and **Confirm password**, using the existing reset API. It does not mean temporary-password expiry or forced first-login changes.

`POST /api/v1/users/:id/reset-password` already accepts `{ "new_password": "..." }`, enforces the effective password policy and current record/role target permissions, hashes the replacement and revokes prior sessions in the existing user-update transaction. The supplied-password success response contains only `id`, `email` and `message`; it does not return a password. The reset route and repository are unchanged. Existing no-body API callers retain their legacy generated-password behavior; the revised CMS caller always supplies a nonempty replacement and does not use that branch.

`GET /api/v1/users/password-policy` retains its account-creator permission requirement. The optional `target_user_id` UUID selects the reset form's exact target instead: current identity/session checks, record-scoped `update User` and the existing reset hierarchy must all pass. A scoped update-only manager can read requirements for an eligible target without gaining account creation, directory reading, cross-department reset or protected-role reset authority. Only effective password requirements are exposed, with `Cache-Control: no-store`.

Validation uses the dedicated verified-TLS test database and freshly generated disposable accounts. No real user's credentials are changed or displayed.

- Policy route units: **PASS**,4 cases.
- Actual PostgreSQL/API reset regression: **PASS**,4 cases covering empty/weak/wrong-current rejection with retained hash/sessions, chosen password receipt without plaintext, old-session rejection, old-password login rejection, successful new-password login, scoped target policy/reset permission boundaries, read-only denial and retained legacy API compatibility.
- Existing login/password-change serialization case: **PASS**,1 selected;10 other cases **NOT RUN**. Its existing test helper reseeds the canonical dedicated-test fixture user/roles. The new reset regression does not use that helper.
- Backend build and CMS/browser evidence are recorded in the coordinating agent's final evidence receipt.

The local blank-form demonstration uses a separate newly created OPERATOR account labelled `DEMO Password Reset Target`, with no known login password. It does not require entering or displaying a password through browser automation.

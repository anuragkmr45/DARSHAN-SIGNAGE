# Pairing and recovery while site time is unavailable

The backend's HTTP503 `TIME_SYNC_REQUIRED` response carries `details.time_health` schema1 and `details.retry_after_ms`. The Pair Device / Recover Screen modal shows its actual reason, expected/actual source, status and UTC accuracy. Site-relative agreement is not verified UTC accuracy. This diagnostic never authorizes pairing or credential replacement.

The modal retains the entered code, screen name and location. A relative timer bounds the retry delay to1–30seconds (default5seconds for malformed delay); after it ends, the operator may retry explicitly. No approval or recovery-code POST is automatically replayed. Generating a fresh recovery code intentionally replaces the code field, while preserving edited screen details. A refreshed record for the same screen does not reset the draft.

Mutation ownership is captured before the write. Session changes, closing/reopening the modal, switching recovery identity and disposal fence local completion/error state; committed writes still refresh their permitted shared dependencies. Time waiting does not log out, delete identity, revoke a certificate or make an OTP reusable. The player owns credential-bound completion/resume; this operator UI does not simulate it.

Controlled mounted regressions are in `tests/screens.e2e.spec.ts` (`site-time` filter); parser validation is in `src/lib/siteTimeWait.test.ts`. The actual backend contract is implemented in `darshan-server/src/services/site-time-health.ts`; backend route atomic-consumption/resume verification is a separate gate. Controlled HTTP browser fixtures prove CMS behavior, not physical time synchronization or successful credential replacement.

import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, testAuthorization, type TestCapability } from "./helpers/selfAuthorization";

const actor = { id: ADMIN_TEST_USER_ID, email: "reset-reviewer@example.invalid", role_id: ADMIN_TEST_ROLE_ID, role: "CUSTOM", department_id: null };
const operator = { id: "00000000-0000-4000-8000-000000000010", email: "operator@example.invalid", first_name: "Site", last_name: "Operator", role_id: "operator-role", role: "OPERATOR", is_active: true, department_id: null };
const password = "ChosenResetPassword123!";
const grants: TestCapability[] = [{ action: "read", subject: "User" }, { action: "update", subject: "User" }];
async function setup(page: Page, options: { failPolicy?: boolean; invalidPolicy?: boolean; failReset?: boolean; failRefresh?: boolean; malformedReceipt?: boolean; delayed?: boolean; errorAfterCommit?: boolean } = {}) {
  const state = { ...options, policyQueries: [] as string[], resets: [] as unknown[], failReads: false, userReads: 0, completedResets: 0, simulatedCommit: false };
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/config/app-config.json", route => route.fulfill({ json: { cms: { environment: { name: "development", deploymentId: "qa", cmsId: "qa" }, api: { baseUrl: new URL(route.request().url()).origin }, realtime: { socketBaseUrl: new URL(route.request().url()).origin, socketTransports: ["websocket"] } } } }));
  await page.route("**/api/v1/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/auth/me") return json(actor);
    if (path === "/api/v1/auth/authorization") return json(testAuthorization(actor, grants));
    if (path === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (path === "/api/v1/roles") return json({ items: [{ id: "operator-role", name: "OPERATOR", is_system: true }], page: 1, limit: 100, total: 1 });
    if (path === "/api/v1/users/password-policy") {
      state.policyQueries.push(url.search);
      return state.failPolicy ? json({ error: { message: "Policy unavailable" } }, 503) : json(state.invalidPolicy ? {} : { min_length: 16, require_uppercase: true, require_lowercase: true, require_number: true, require_special: true });
    }
    if (path === `/api/v1/users/${operator.id}/reset-password` && req.method() === "POST") {
      state.resets.push(req.postDataJSON());
      if (state.delayed) await released;
      if (state.failReset) return json({ error: { code: "FORBIDDEN", message: "This account cannot be reset with your current access." } }, 403);
      if (state.failRefresh) state.failReads = true;
      if (state.errorAfterCommit) { state.simulatedCommit = true; return json({ error: { message: "Response failed after commit" } }, 500); }
      await json(state.malformedReceipt ? {} : { id: operator.id, email: operator.email, message: "Password updated successfully" });
      state.completedResets += 1; return;
    }
    if (path === "/api/v1/users") { state.userReads += 1; return state.failReads ? json({ error: { message: "Fixture read unavailable" } }, 503) : json({ items: [operator], pagination: { page: 1, limit: 9, total: 1 } }); }
    return json({ items: [] });
  });
  await page.goto("/operators");
  await expect(page.getByText("Site Operator", { exact: true })).toBeVisible();
  return { state, release };
}
async function open(page: Page) {
  await page.getByRole("button", { name: `Actions for ${operator.email}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Reset Password", exact: true }).click();
  return page.getByRole("dialog", { name: "Reset password", exact: true });
}
async function fill(page: Page) {
  const d = page.getByRole("dialog", { name: "Reset password", exact: true });
  await d.getByLabel("New password", { exact: true }).fill(password);
  await d.getByLabel("Confirm new password", { exact: true }).fill(password);
  return d;
}

test("blank reset form uses target policy, blocks invalid input, and cancel clears without writing", async ({ page }, info) => {
  const { state } = await setup(page); let d = await open(page);
  await expect(d.getByText(/Must include: at least 16 characters/)).toBeVisible();
  expect(state.policyQueries).toEqual([`?target_user_id=${operator.id}`]);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(d.getByLabel("New password", { exact: true })).toHaveValue("");
    const box = await d.boundingBox(); expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    await page.screenshot({ path: info.outputPath(`reset-password-blank-${width}.png`), animations: "disabled" });
  }
  const submit = d.getByRole("button", { name: "Reset password", exact: true });
  await expect(submit).toBeDisabled();
  await d.getByLabel("New password", { exact: true }).fill("Short1!");
  await d.getByLabel("Confirm new password", { exact: true }).fill("Short1!");
  await expect(d.getByRole("alert")).toContainText("at least 16 characters"); await expect(submit).toBeDisabled();
  await d.getByLabel("New password", { exact: true }).fill(password);
  await expect(d.getByText("Passwords must match.")).toBeVisible(); await expect(submit).toBeDisabled();
  await d.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(state.resets).toEqual([]);
  d = await open(page); await expect(d.getByLabel("New password", { exact: true })).toHaveValue(""); await expect(d.getByLabel("Confirm new password", { exact: true })).toHaveValue("");
  await d.getByRole("button", { name: "Close", exact: true }).click(); expect(state.resets).toEqual([]);
});

test("update-only manager explicitly chooses password once without generated credential UI", async ({ page }) => {
  const { state } = await setup(page); await open(page); const d = await fill(page);
  await expect(page.getByRole("button", { name: "New Operator", exact: true })).toHaveCount(0);
  await d.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(d.getByRole("status")).toContainText("Password updated for operator@example.invalid. Their previous sessions were ended.");
  expect(state.resets).toEqual([{ new_password: password }]);
  await expect(d.locator("input")).toHaveCount(0); await expect(page.getByText(/temporary password/i)).toHaveCount(0); await expect(page.getByRole("button", { name: /copy password/i })).toHaveCount(0);
  await expect(page.getByText(password, { exact: true })).toHaveCount(0);
  await d.getByRole("button", { name: "Done", exact: true }).click();
  await open(page); await expect(d.getByLabel("New password", { exact: true })).toHaveValue(""); expect(state.resets).toHaveLength(1);
});

test("failed or malformed policy blocks resetting until read-only retry succeeds", async ({ page }) => {
  const { state } = await setup(page, { failPolicy: true }); const d = await open(page); await fill(page);
  await expect(d.getByText(/Password requirements could not load/)).toBeVisible(); await expect(d.getByRole("button", { name: "Reset password", exact: true })).toBeDisabled();
  state.failPolicy = false; state.invalidPolicy = true;
  await d.getByRole("button", { name: "Retry password requirements", exact: true }).click(); await expect(d.getByRole("button", { name: "Retry password requirements", exact: true })).toBeEnabled();
  await expect(d.getByRole("button", { name: "Reset password", exact: true })).toBeDisabled(); expect(state.resets).toEqual([]);
  state.invalidPolicy = false;
  await d.getByRole("button", { name: "Retry password requirements", exact: true }).click(); await expect(d.getByRole("button", { name: "Reset password", exact: true })).toBeEnabled(); expect(state.resets).toEqual([]);
});

test("server denial clears both sensitive inputs without reset replay", async ({ page }) => {
  const { state } = await setup(page, { failReset: true }); await open(page); const d = await fill(page);
  await d.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(d.getByRole("alert")).toContainText("cannot be reset");
  await expect(d.getByLabel("New password", { exact: true })).toHaveValue(""); await expect(d.getByLabel("Confirm new password", { exact: true })).toHaveValue("");
  await expect(d.getByRole("button", { name: "Reset password", exact: true })).toBeDisabled(); expect(state.resets).toHaveLength(1);
});

test("saved reset with failed refresh offers GET retry instead of resetting again", async ({ page }) => {
  const { state } = await setup(page, { failRefresh: true }); await open(page); const d = await fill(page);
  await d.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(d.getByRole("status")).toContainText("Password updated"); await expect(d.getByRole("alert")).toContainText("account data could not refresh");
  await expect(d.getByRole("button", { name: "Reset password", exact: true })).toHaveCount(0);
  state.failReads = false;
  await d.getByRole("button", { name: "Retry loading account data", exact: true }).click(); await expect(d.getByRole("alert")).toHaveCount(0); expect(state.resets).toHaveLength(1);
});

test("late committed response cannot overwrite a canceled and reopened form", async ({ page }) => {
  const { state, release } = await setup(page, { delayed: true }); await open(page); let d = await fill(page);
  await d.getByRole("button", { name: "Reset password", exact: true }).click(); await expect.poll(() => state.resets.length).toBe(1);
  await expect(d.getByRole("status")).toContainText("cannot cancel an already submitted password change");
  await d.getByRole("button", { name: "Close form", exact: true }).click(); d = await open(page);
  await d.getByLabel("New password", { exact: true }).fill("UnsavedSecondPassword123!");
  const readsBeforeCompletion = state.userReads; release();
  await expect.poll(() => state.userReads).toBeGreaterThan(readsBeforeCompletion);
  await expect(d.getByLabel("New password", { exact: true })).toHaveValue("UnsavedSecondPassword123!");
  await expect(d.getByRole("status")).toHaveCount(0); expect(state.resets).toHaveLength(1);
});

test("same-account new session closes the old reset and clears its secret state", async ({ page }) => {
  const { state, release } = await setup(page, { delayed: true }); await open(page); const d = await fill(page);
  await d.getByRole("button", { name: "Reset password", exact: true }).click(); await expect.poll(() => state.resets.length).toBe(1);
  await page.evaluate(async next => {
    const path = "/src/store/store.ts"; const { store } = await import(path);
    store.dispatch({ type: "auth/setCredentials", payload: { user: next } });
  }, actor);
  await expect(d).toHaveCount(0); release(); await expect.poll(() => state.completedResets).toBe(1);
  await open(page); await expect(d.getByLabel("New password", { exact: true })).toHaveValue(""); await expect(d.getByRole("status")).toHaveCount(0); expect(state.resets).toHaveLength(1);
});

test("unverified success receipt stays neutral and never repeats credential write", async ({ page }) => {
  const { state } = await setup(page, { malformedReceipt: true }); await open(page); const d = await fill(page);
  await d.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(d.getByRole("status")).toContainText("reset outcome could not be verified"); await expect(d.getByRole("status")).not.toContainText("Password updated");
  await expect(d.locator("input")).toHaveCount(0); expect(state.resets).toHaveLength(1);
});

test("server error after simulated commit is unknown with GET-only recovery and no reset replay", async ({ page }) => {
  const { state } = await setup(page, { errorAfterCommit: true, failRefresh: true }); await open(page); const d = await fill(page);
  await d.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(d.getByRole("status")).toContainText("password may have changed");
  expect(state.simulatedCommit).toBe(true);
  await expect(d.getByRole("button", { name: "Reset password", exact: true })).toHaveCount(0); await expect(d.locator("input")).toHaveCount(0);
  await expect(d.getByRole("alert")).toContainText("account data could not refresh");
  state.failReads = false; await d.getByRole("button", { name: "Retry loading account data", exact: true }).click(); await expect(d.getByRole("alert")).toHaveCount(0);
  expect(state.resets).toHaveLength(1); await expect(d.getByRole("status")).not.toContainText("Password updated");
});

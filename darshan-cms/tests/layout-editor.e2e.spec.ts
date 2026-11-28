import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, adminAuthorization } from "./helpers/selfAuthorization";

const adminUser = {
  id: ADMIN_TEST_USER_ID,
  email: "admin@darshan.local",
  first_name: "Admin",
  last_name: "User",
  role_id: ADMIN_TEST_ROLE_ID,
  role: "ADMIN",
};

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#login-email").fill(adminUser.email);
  await page.locator("#login-password").fill("LocalDev@123");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/dashboard/);
}

async function installLayoutApi(page: Page, options: { holdSave?: boolean } = {}) {
  const saved: Array<Record<string, unknown>> = [];
  const methods: string[] = [];
  let releaseSave: (() => void) | undefined;
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    let body: unknown = {};
    if (path === "/api/v1/auth/login" && method === "POST") body = { token: "cms-token", csrf_token: "csrf-token", user: adminUser };
    else if (path === "/api/v1/auth/authorization") body = adminAuthorization(adminUser);
    else if (path === "/api/v1/roles") body = { items: [{ id: ADMIN_TEST_ROLE_ID, name: "ADMIN", permissions: { inherits: [], grants: [{ action: "manage", subject: "all" }] } }], page: 1, limit: 100, total: 1 };
    else if (path === "/api/v1/screens/aspect-ratios") body = { items: [{ id: "screen-1", name: "Test", aspect_ratio: "16:9" }], defaults: [] };
    else if (path === "/api/v1/layouts" && method === "POST") {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      saved.push(payload);
      methods.push(method);
      if (options.holdSave) await new Promise<void>(resolve => { releaseSave = resolve; });
      body = { id: "layout-created", ...payload };
    } else if (path === "/api/v1/layouts/layout-created") {
      if (method === "PATCH") { saved.push(route.request().postDataJSON() as Record<string, unknown>); methods.push(method); }
      body = { id: "layout-created", ...saved.at(-1) };
    }
    else if (path === "/api/v1/layouts") body = {
      items: saved.map((payload) => ({
        id: "layout-created",
        ...payload,
        created_at: "2026-11-04T00:00:00.000Z",
        updated_at: "2026-11-04T00:00:00.000Z",
      })),
      pagination: { page: 1, limit: 9, total: saved.length },
    };
    else if (path === "/api/v1/notifications/unread-count") body = { unread_total: 0 };
    await route.fulfill({ status: path === "/api/v1/layouts" && method === "POST" ? 201 : 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  return Object.assign(saved, { methods, releaseSave: () => releaseSave?.() });
}

test("layout save preserves edits typed after submit and keeps the editor open", async ({ page }) => {
  const saved = await installLayoutApi(page, { holdSave: true });
  await signIn(page);
  await page.goto("/layouts/new");
  await page.getByLabel("Name *").fill("Submitted layout");
  await page.getByRole("button", { name: "Add Slot" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved.length).toBe(1);
  await page.getByLabel("Name *").fill("Later unsaved layout");
  saved.releaseSave();
  await expect(page.getByText("Layout created", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/layouts\/new$/);
  await expect(page.getByLabel("Name *")).toHaveValue("Later unsaved layout");
  expect(saved[0].name).toBe("Submitted layout");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/layouts$/);
  expect(saved.methods).toEqual(["POST", "PATCH"]);
  expect(saved[1].name).toBe("Later unsaved layout");
});

test("layout editor fits a phone, supports numeric edits and undo, then saves the authored geometry", async ({ page }, testInfo) => {
  const saved = await installLayoutApi(page);
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/layouts/new");
  await page.getByLabel("Name *").fill("Phone editor test");
  const viewport = page.getByTestId("layout-canvas-viewport");
  const canvas = page.getByTestId("layout-canvas");
  await expect(canvas).toBeVisible();
  const viewportBox = await viewport.boundingBox();
  const canvasBox = await canvas.boundingBox();
  expect(viewportBox && canvasBox && canvasBox.width <= viewportBox.width).toBeTruthy();
  await page.getByRole("button", { name: "Add Slot" }).click();
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  await expect(page.getByLabel(/X \(/)).toHaveValue("0");
  await page.getByLabel(/X \(/).fill("0.15");
  await page.getByLabel(/X \(/).blur();
  await expect(page.getByLabel(/X \(/)).toHaveValue("0.2");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath("phone-layout.png"), fullPage: true });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel(/X \(/)).toHaveValue("0");
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(page.getByLabel(/X \(/)).toHaveValue("0.2");
  for (const width of [820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const resizedViewport = await viewport.boundingBox();
    const resizedCanvas = await canvas.boundingBox();
    expect(resizedViewport && resizedCanvas && resizedCanvas.width <= resizedViewport.width).toBeTruthy();
    if (width === 1440) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: testInfo.outputPath("desktop-layout.png"), fullPage: true });
    }
  }
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect((saved[0].spec as { slots: Array<{ x: number }> }).slots[0].x).toBe(0.2);
});

test("layout editor draws with touch, moves a layer by keyboard, and restores an accidental deletion", async ({ page }) => {
  await installLayoutApi(page);
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/layouts/new");
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  const canvas = page.getByTestId("layout-canvas");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Canvas is unavailable");
  const start = { x: box.x + box.width * 0.1, y: box.y + box.height * 0.1 };
  const end = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.5 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start.x, y: start.y, id: 9 }] });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: end.x, y: end.y, id: 9 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.getByLabel("Slot ID")).toHaveValue("slot-1");
  const before = await page.getByLabel(/X \(/).inputValue();
  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel(/X \(/)).not.toHaveValue(before);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Slots (0)")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Slots (1)")).toBeVisible();
  await page.getByRole("button", { name: /slot-1.*40%/ }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Add Slot" }).click();
  await expect(page.getByLabel("Slot ID")).toHaveValue("slot-1");
});

test("layout editor moves and resizes with a mouse gesture, with one undo step per gesture", async ({ page }) => {
  await installLayoutApi(page);
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/layouts/new");
  await page.getByRole("button", { name: "Add Slot" }).click();
  const canvas = page.getByTestId("layout-canvas");
  await canvas.scrollIntoViewIfNeeded();
  const canvasBox = await canvas.boundingBox();
  const slotBox = await page.getByTestId("layout-slot-slot-1").boundingBox();
  if (!canvasBox || !slotBox) throw new Error("Canvas and slot must be visible");
  const start = { x: slotBox.x + slotBox.width / 2, y: slotBox.y + slotBox.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + canvasBox.width * 0.2, start.y + canvasBox.height * 0.1, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByLabel(/X \(/)).toHaveValue("0.2");
  await expect(page.getByLabel(/Y \(/)).toHaveValue("0.1");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel(/X \(/)).toHaveValue("0");
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(page.getByLabel(/X \(/)).toHaveValue("0.2");

  const handle = await page.getByTestId("resize-slot-slot-1").boundingBox();
  if (!handle) throw new Error("Resize handle must be visible");
  const handleCenter = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await page.mouse.move(handleCenter.x, handleCenter.y);
  await page.mouse.down();
  await page.mouse.move(handleCenter.x + canvasBox.width * 0.1, handleCenter.y + canvasBox.height * 0.1, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByLabel(/Width \(/)).toHaveValue("0.4");
  await expect(page.getByLabel(/Height \(/)).toHaveValue("0.4");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel(/Width \(/)).toHaveValue("0.3");
});

test("layout editor keeps unsaved work across sidebar navigation and leaves only after confirmation", async ({ page }) => {
  const saved = await installLayoutApi(page);
  await signIn(page);
  await page.goto("/layouts/new");
  await page.getByLabel("Name *").fill("Navigation guard test");
  await page.getByRole("button", { name: "Add Slot" }).click();

  await page.getByRole("link", { name: "Screens" }).click();
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(page).toHaveURL(/\/layouts\/new$/);
  await expect(page.getByLabel("Name *")).toHaveValue("Navigation guard test");
  await expect(page.getByText("Slots (1)")).toBeVisible();

  await page.getByRole("link", { name: "Screens" }).click();
  await page.getByRole("button", { name: "Leave" }).click();
  await expect(page).toHaveURL(/\/screens$/);
  expect(saved).toHaveLength(0);
});

test("layout editor protects browser Back and permits navigation after a successful save", async ({ page }) => {
  const saved = await installLayoutApi(page);
  await signIn(page);
  await page.getByRole("link", { name: "Layouts" }).click();
  await page.getByRole("button", { name: "New Layout" }).click();
  await page.getByLabel("Name *").fill("Browser Back test");
  await page.getByRole("button", { name: "Add Slot" }).click();

  await page.goBack();
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(page).toHaveURL(/\/layouts\/new$/);
  await expect(page.getByLabel("Name *")).toHaveValue("Browser Back test");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/layouts$/);
  expect(saved).toHaveLength(1);
  await expect(page.getByRole("row").filter({ hasText: "Browser Back test" })).toBeVisible();
});

test("layout editor does not expose an empty edit form when loading fails, and can retry", async ({ page }) => {
  await installLayoutApi(page);
  let failLoad = true;
  await page.route("**/api/v1/layouts/layout-retry", async (route) => {
    await route.fulfill({
      status: failLoad ? 503 : 200,
      contentType: "application/json",
      body: JSON.stringify(failLoad
        ? { error: "Layout temporarily unavailable" }
        : { id: "layout-retry", name: "Recovered layout", aspect_ratio: "16:9", spec: { slots: [{ id: "slot-1", x: 0, y: 0, w: 0.3, h: 0.3 }] } }),
    });
  });
  await signIn(page);
  await page.goto("/layouts/layout-retry");
  await expect(page.getByRole("heading", { name: "Layout unavailable" })).toBeVisible();
  await expect(page.getByLabel("Name *")).toHaveCount(0);
  failLoad = false;
  await page.getByRole("button", { name: "Retry loading" }).click();
  await expect(page.getByLabel("Name *")).toHaveValue("Recovered layout");
  await expect(page.getByText("Slots (1)")).toBeVisible();
});

test("logging out from a dirty layout still ends the authenticated session", async ({ page }) => {
  await installLayoutApi(page);
  await signIn(page);
  await page.goto("/layouts/new");
  await page.getByLabel("Name *").fill("Unsigned layout");
  await page.getByRole("button", { name: /Admin User admin@darshan.local/ }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

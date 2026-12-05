import { createHash } from "node:crypto";
import { installChatBusinessFixture } from "./helpers/chatBusinessFixture";
import { installControlledMediaUpload } from "./helpers/controlledMediaUpload";
import { installDarkSiteAppearance } from "./helpers/siteAppearance";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, testAuthorization } from "./helpers/selfAuthorization";

const origin = "http://127.0.0.1:5173";
const user = {
  id: ADMIN_TEST_USER_ID, email: "media-qa@example.invalid", first_name: "Media", last_name: "Operator",
  role_id: ADMIN_TEST_ROLE_ID, role: "ADMIN", department_id: null,
};
const poster = (color: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="${color}"/><circle cx="400" cy="225" r="85" fill="white" opacity=".6"/></svg>`)}`;
const assets = [
  { id: "image-1", name: "Atrium welcome", filename: "atrium.png", type: "IMAGE", content_type: "image/png", status: "READY", media_url: poster("#a6c5bd"), size: 1_048_576 },
  { id: "document-1", name: "Safety briefing", filename: "safety.pdf", type: "DOCUMENT", content_type: "application/pdf", status: "PROCESSING", media_url: null, page_count: 4 },
  { id: "video-1", name: "Launch reel", filename: "launch.mp4", type: "VIDEO", content_type: "video/mp4", status: "FAILED", status_reason: "VIDEO_TRANSCODE_FAILED", media_url: null },
  ...Array.from({ length: 12 }, (_value, index) => ({
    id: `image-${index + 2}`, name: `Gallery image ${index + 2}`, filename: `gallery-${index + 2}.png`,
    type: "IMAGE", content_type: "image/png", status: "READY", media_url: poster(index % 2 ? "#c8b4c0" : "#bac9dd"), size: 512_000,
  })),
];

async function setup(page: Page, items: typeof assets = assets, canCreate = true, chatPicker = false) {
  const deleted: typeof assets = [];
  const writes: string[] = [];
  await page.context().addCookies([
    { name: "access_token", value: "media-qa-session", url: origin, httpOnly: true, sameSite: "Lax" },
    { name: "csrf_token", value: "media-qa-csrf", url: origin, sameSite: "Lax" },
  ]);
  await page.route("**/config/app-config.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ cms: {
      environment: { name: "development", deploymentId: "qa", cmsId: "qa" },
      api: { baseUrl: new URL(route.request().url()).origin },
      realtime: { socketBaseUrl: new URL(route.request().url()).origin, socketTransports: ["websocket"] },
    } }),
  }));
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    if (chatPicker && url.pathname.startsWith("/api/v1/chat/")) return route.fallback();
    if (url.pathname === "/api/v1/auth/me") return json(user);
    if (url.pathname === "/api/v1/auth/authorization") return json(testAuthorization(user, [
      { action: "read", subject: "Media" },
      ...(chatPicker ? [{ action: "read", subject: "Conversation" }, { action: "create", subject: "Conversation" }] : []),
      ...(canCreate ? [{ action: "create", subject: "Media" }, { action: "manage", subject: "Media" }] : []),
    ], { roleId: ADMIN_TEST_ROLE_ID }));
    if (url.pathname === "/api/v1/roles") return json({ items: [{ id: ADMIN_TEST_ROLE_ID, name: "ADMIN", permissions: { inherits: [], grants: [] } }], page: 1, limit: 100, total: 1 });
    if (url.pathname === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (url.pathname === "/api/v1/media/deleted") return json({ items: deleted });
    if (route.request().method() === "DELETE" && url.pathname.startsWith("/api/v1/media/")) {
      const id = url.pathname.split("/").at(-1);
      const index = items.findIndex(item => item.id === id);
      deleted.push(...items.splice(index, 1)); writes.push("delete");
      return json({ success: true });
    }
    if (route.request().method() === "POST" && url.pathname.endsWith("/restore")) {
      items.push(...deleted.splice(0)); writes.push("restore");
      return json({ id: items[0].id, already_restored: false });
    }
    if (url.pathname === "/api/v1/media" && route.request().method() === "GET") {
      const type = url.searchParams.get("type");
      const selected = type ? items.filter((item) => item.type === type) : items;
      const pageNumber = Number(url.searchParams.get("page") || 1);
      const limit = Number(url.searchParams.get("limit") || 6);
      return json({ items: selected.slice((pageNumber - 1) * limit, pageNumber * limit), page: pageNumber, limit, total: selected.length });
    }
    if (url.pathname.startsWith("/api/v1/media/") && route.request().method() === "GET") {
      return json(items.find((item) => `/api/v1/media/${item.id}` === url.pathname) ?? {});
    }
    return json({});
  });
  return { writes };
}

test("empty and failed lists explain the state and offer recovery", async ({ page }) => {
  await setup(page, []);
  let unavailable = true;
  await page.route("**/api/v1/media?**", (route) => unavailable
    ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) })
    : route.fallback());
  await page.goto("/media");
  await expect(page.getByText("Could not load Media Library")).toBeVisible();
  await expect(page.getByText("No media yet")).toHaveCount(0);
  unavailable = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("No media yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload Media" })).toHaveCount(2);
  await expect(page.getByText("Page 1 of 1")).toHaveCount(0);
});

test("file type filters preserve their own page and a keyboard user can preview", async ({ page }) => {
  await setup(page);
  await page.goto("/media");
  await page.getByRole("tab", { name: "Images" }).click();
  await expect(page.getByText("13 files")).toBeVisible();
  await page.getByRole("button", { name: "Go to next page" }).click();
  await page.getByRole("button", { name: "Go to next page" }).click();
  await expect(page.getByRole("group", { name: "Gallery image 13" })).toBeVisible();
  await page.getByRole("tab", { name: "Documents" }).click();
  await expect(page.getByRole("group", { name: "Safety briefing" })).toBeVisible();
  await page.getByRole("tab", { name: "Images" }).click();
  await expect(page.getByRole("group", { name: "Gallery image 13" })).toBeVisible();
  const preview = page.getByRole("group", { name: "Gallery image 13" }).getByRole("button", { name: "Preview" });
  await preview.focus();
  await preview.press("Enter");
  await expect(page.getByRole("dialog", { name: /Gallery image 13/ })).toBeVisible();
});

test("read-only Media role does not see upload or deleted-media actions", async ({ page }) => {
  await setup(page, assets, false);
  await page.goto("/media");
  await expect(page.getByRole("group", { name: "Atrium welcome" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload Media" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Deleted Media" })).toHaveCount(0);
});

test("failed media explains the problem and keeps its code in technical details", async ({ page }) => {
  await setup(page);
  await page.goto("/media");
  const item = page.getByRole("group", { name: "Launch reel" });
  await expect(item.getByText("The video could not be prepared for screen playback.")).toBeVisible();
  await expect(item.getByText("VIDEO_TRANSCODE_FAILED")).not.toBeVisible();
  await item.getByText("Technical details").click();
  await expect(item.getByText("VIDEO_TRANSCODE_FAILED")).toBeVisible();
});

test("upload sheet rejects unsupported files and keeps a valid selection editable", async ({ page }) => {
  await setup(page, []);
  await page.goto("/media");
  await page.getByRole("button", { name: "Upload Media" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Upload Media" });
  await dialog.locator('input[type="file"]').setInputFiles({ name: "program.exe", mimeType: "application/octet-stream", buffer: Buffer.from("not-media") });
  await expect(page.getByText("Unsupported file type", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Upload", exact: true })).toBeDisabled();
  await dialog.locator('input[type="file"]').setInputFiles({ name: "Welcome poster.png", mimeType: "image/png", buffer: Buffer.from("test-image") });
  await expect(dialog.getByLabel("Display name")).toHaveValue("Welcome poster");
  await expect(dialog.getByRole("button", { name: "Upload", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
});

test("deleted-media sheet distinguishes load failure from an empty list", async ({ page }) => {
  await setup(page, []);
  let unavailable = true;
  await page.route("**/api/v1/media/deleted?**", (route) => unavailable
    ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) })
    : route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: [] }) }));
  await page.goto("/media");
  await page.getByRole("button", { name: "Deleted Media" }).click();
  const dialog = page.getByRole("dialog", { name: "Deleted Media" });
  await expect(dialog.getByText("Unable to load deleted media.")).toBeVisible();
  await expect(dialog.getByText("No deleted media.")).toHaveCount(0);
  unavailable = false;
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog.getByText("No deleted media.")).toBeVisible();
});

test("populated library stays readable at three widths and in dark mode", async ({ page }, testInfo) => {
  await setup(page);
  await page.goto("/media");
  await expect(page.getByRole("group", { name: "Atrium welcome" })).toBeVisible();
  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`media-${width}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await installDarkSiteAppearance(page);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("group", { name: "Atrium welcome" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("media-dark-390.png") });
});


test("processing media becomes ready and delete restore reconciles active and deleted lists in one SPA", async ({ page }) => {
  const items = [{ ...assets[0], status: "PROCESSING", media_url: null, permissions: { can_delete: true } }];
  const state = await setup(page, items);
  await page.clock.install();
  await page.goto("/media");
  const card = page.getByRole("group", { name: "Atrium welcome" });
  await expect(card.getByText("Preparing", { exact: true })).toBeVisible();
  items[0] = { ...assets[0], permissions: { can_delete: true } };
  await page.clock.fastForward(45 * 60 * 1000 + 1);
  await expect(card.getByText("Ready", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Atrium welcome" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).first().click();
  await card.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete Media" }).getByRole("button", { name: "Delete Media", exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: "Deleted Media", exact: true }).click();
  const deleted = page.getByRole("dialog", { name: "Deleted Media" });
  await expect(deleted.getByText("Atrium welcome", { exact: true })).toBeVisible();
  await deleted.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(deleted.getByText("No deleted media.")).toBeVisible();
  await deleted.getByRole("button", { name: "Close", exact: true }).click();
  await expect(card.getByText("Ready", { exact: true })).toBeVisible();
  expect(state.writes).toEqual(["delete", "restore"]);
});


test("CMS-FRESH15 caller MediaLibrary upload refreshes warmed library and Chat media picker", async ({ page }) => {
  await installChatBusinessFixture(page);
  const items = [{ ...assets[0] }];
  await setup(page, items, true, true);
  const upload = await installControlledMediaUpload(page, media => items.push(media));
  const bytes = Buffer.from('%PDF-1.4\nOwned upload fixture\n');
  await page.goto('/media');
  await page.evaluate(() => { (window as any).__callerUploadSpa = 'retained'; });
  const documentMarker = await page.evaluate(() => { const token = crypto.randomUUID(); (window as any).__callerUploadDocument = token; return token; });
  await expect(page.getByRole('group', { name: 'Atrium welcome', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Conversations', exact: true }).click();
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Add Attachments', exact: true });
  await expect(picker.getByText('Atrium welcome', { exact: true })).toBeVisible();
  await expect(picker.getByText('Fresh library upload', { exact: true })).toHaveCount(0);
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('link', { name: 'Media Library', exact: true }).click();
  await page.getByRole('button', { name: 'Upload Media', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload Media', exact: true });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'Fresh library upload.pdf', mimeType: 'application/pdf', buffer: bytes });
  await dialog.getByLabel('Display name', { exact: true }).fill('Fresh library upload');
  await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Fresh library upload', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Conversations', exact: true }).click();
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  await expect(picker.locator('div.rounded-md.border.p-3').filter({ has: page.locator('span.truncate').filter({ hasText: /^Fresh library upload$/ }) }).getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__callerUploadDocument)).toBe(documentMarker);
  expect(upload.writes).toEqual(['create', 'storage', 'complete']);
  expect(upload.requests).toEqual([
    { method: 'POST', path: '/api/v1/media/uploads', body: expect.objectContaining({ filename: 'Fresh library upload.pdf', display_name: 'Fresh library upload', content_type: 'application/pdf', size: bytes.length, checksum_sha256: createHash('sha256').update(bytes).digest('hex') }) },
    { method: 'PUT', path: '/controlled-upload-storage', bytes: bytes.toString('base64') },
    { method: 'POST', path: `/api/v1/media/uploads/${upload.sessionId}/complete`, body: {} },
  ]);
  expect(await page.evaluate(() => (window as any).__callerUploadSpa)).toBe('retained');
});


test("a saved processing upload survives temporary status failures and becomes ready without another upload", async ({ page }) => {
  const items: typeof assets = [];
  await setup(page, items);
  const upload = await installControlledMediaUpload(page, media => { media.status = "PROCESSING"; items.push(media); });
  let reads = 0;
  await page.route(`**/api/v1/media/${upload.id}`, route => {
    reads += 1;
    if (reads === 1) return route.fulfill({ status: 503, json: { error: { message: "Status temporarily unavailable" } } });
    items[0].status = "READY";
    return route.fulfill({ json: items[0] });
  });
  await page.goto("/media");
  await page.getByRole("button", { name: "Upload Media", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Upload Media", exact: true });
  await dialog.locator('input[type="file"]').setInputFiles({ name: "Saved processing.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nprocessing fixture\n") });
  await dialog.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Media ready", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Saved processing", exact: true }).getByText("Ready", { exact: true })).toBeVisible();
  await expect(page.getByText("Verification delayed", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Upload failed", { exact: true })).toHaveCount(0);
  expect(reads).toBe(2);
  expect(upload.writes).toEqual(["create", "storage", "complete"]);
});

test("a slow committed upload stays pending and refreshes only reads", async ({ page }, testInfo) => {
  const items: typeof assets = [];
  await setup(page, items);
  const upload = await installControlledMediaUpload(page, media => { media.status = "PROCESSING"; items.push(media); });
  let reads = 0;
  await page.route(`**/api/v1/media/${upload.id}`, route => { reads++; return route.fulfill({ json: items[0] }); });
  await page.clock.install();
  await page.goto("/media");
  await page.getByRole("button", { name: "Upload Media", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Upload Media", exact: true });
  await dialog.locator('input[type="file"]').setInputFiles({ name: "Slow processing.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nslow fixture\n") });
  await dialog.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => reads).toBeGreaterThan(0);
  // Advance the bounded observer without running a two-minute wall-clock test.
  await page.clock.fastForward(121_000);
  await page.clock.runFor(2_100);
  await expect(page.getByText("Media still preparing", { exact: true })).toBeVisible();
  await expect(page.getByText("The upload is saved.", { exact: false })).toBeVisible();
  await expect(page.getByText("Verification delayed", { exact: true })).toHaveCount(0);
  const notice = page.locator("li[data-state=open]").filter({ hasText: "Media still preparing" });
  await expect(notice).not.toHaveClass(/destructive/);
  await page.screenshot({ path: testInfo.outputPath("saved-upload-pending.png") });
  items[0].status = "READY";
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await expect(page.getByRole("group", { name: "Slow processing", exact: true }).getByText("Ready", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("saved-upload-ready-after-read-refresh.png") });
  expect(upload.writes).toEqual(["create", "storage", "complete"]);
});

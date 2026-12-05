import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, testAuthorization } from "./helpers/selfAuthorization";
const origin = process.env.E2E_BASE_URL || "http://127.0.0.1:5173";
const actor = { id: ADMIN_TEST_USER_ID, email: "deleted-media@example.invalid", role_id: ADMIN_TEST_ROLE_ID, role: "ADMIN", first_name: "Media", last_name: "Reviewer" };
const poster = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="#749f91"/><circle cx="400" cy="225" r="130" fill="#f2cc6b"/></svg>')}`;
const image = { id: "deleted-image", name: "Atrium welcome", type: "IMAGE", status: "READY", deleted_at: "2026-12-04T08:00:00Z", preview_url: poster, thumbnail_url: poster, content_type: "image/png", permanent_delete_state: "none" };
const document = { ...image, id: "deleted-document", name: "Safety handbook", type: "DOCUMENT", preview_url: `${origin}/deleted-fixture.pdf`, thumbnail_url: null, content_type: "application/pdf", page_count: 2 };
const unavailable = { ...image, id: "missing", name: "Missing retained file", preview_url: null, thumbnail_url: null, preview_unavailable_reason: "OBJECT_UNAVAILABLE" };
type State = { items: Array<typeof image | typeof document | typeof unavailable>; failDelete: boolean; pending: boolean; refreshFailure: boolean; malformedReceipt?: boolean; failReads: boolean; deleteRequests: Array<{ url: string; body: unknown }>; restores: string[] };
async function fixture(page: Page, config: Partial<Pick<State, "failDelete" | "pending" | "refreshFailure" | "malformedReceipt">> = {}, manage = true) {
  const state: State = { items: [image, document, unavailable], failDelete: false, pending: false, refreshFailure: false, failReads: false, deleteRequests: [], restores: [], ...config };
  await page.context().addCookies([{ name: "access_token", value: "deleted-qa-token", url: origin, httpOnly: true, sameSite: "Lax" }, { name: "csrf_token", value: "deleted-qa-csrf", url: origin, sameSite: "Lax" }]);
  await page.route("**/config/app-config.json", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ cms: { environment: { name: "development", deploymentId: "qa-deleted", cmsId: "qa-deleted" }, api: { baseUrl: origin }, realtime: { socketBaseUrl: origin, socketTransports: ["websocket"] } } }) }));
  await page.route("**/deleted-fixture.pdf", route => route.fulfill({ contentType: "application/pdf", body: readFileSync(resolve("tests/fixtures/preview-two-pages.pdf")) }));
  await page.route("**/api/v1/**", route => {
    const req = route.request(), url = new URL(req.url());
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (url.pathname === "/api/v1/auth/me") return json(actor);
    if (url.pathname === "/api/v1/auth/authorization") return json(testAuthorization(actor, [{ action: "read", subject: "Media" }, ...(manage ? [{ action: "manage", subject: "Media" }] : [])]));
    if (url.pathname === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (url.pathname === "/api/v1/media") return json({ items: [], page: 1, limit: 6, total: 0 });
    if (url.pathname === "/api/v1/media/deleted") return state.failReads ? json({ error: { message: "Fixture read unavailable" } }, 503) : json({ items: state.items });
    if (req.method() === "DELETE" && url.pathname.endsWith("/permanent")) {
      state.deleteRequests.push({ url: url.pathname, body: req.postDataJSON() });
      if (state.failDelete) return json({ error: { code: "MEDIA_IN_USE", message: "Media is still used by a presentation." } }, 409);
      const id = url.pathname.split("/").at(-2)!;
      if (state.pending) { state.items = state.items.map(item => item.id === id ? { ...item, permanent_delete_state: "pending", preview_url: null, thumbnail_url: null } : item); return json({ id, permanently_deleted: false, cleanup_status: "pending" }, 202); }
      state.items = state.items.filter(item => item.id !== id); if (state.refreshFailure) state.failReads = true;
      return state.malformedReceipt ? json({}) : json({ id, permanently_deleted: true, cleanup_status: "complete" });
    }
    if (req.method() === "POST" && url.pathname.endsWith("/restore")) { const id = url.pathname.split("/").at(-2)!; state.restores.push(id); state.items = state.items.filter(item => item.id !== id); return json({ id, already_restored: false }); }
    return json({ items: [] });
  });
  await page.goto("/media"); return state;
}
const openDeleted = async (page: Page) => { await page.getByRole("button", { name: "Deleted Media", exact: true }).click(); return page.getByRole("dialog", { name: "Deleted Media", exact: true }); };
const confirm = async (page: Page, name = image.name) => { const d = page.getByRole("dialog", { name: "Permanently delete media?", exact: true }); await d.getByLabel("Type the exact media name to confirm").fill(name); return d; };
test("deleted image and document previews identify files without restoring or autoplay", async ({ page }, info) => {
  const state = await fixture(page), list = await openDeleted(page);
  await expect(list.getByRole("img", { name: `Preview of ${image.name}`, exact: true })).toBeVisible();
  await expect(list.getByRole("img", { name: `Preview unavailable for ${unavailable.name}`, exact: true })).toBeVisible();
  await list.getByRole("article", { name: `Deleted media ${document.name}`, exact: true }).getByRole("button", { name: "Preview", exact: true }).click();
  const preview = page.getByRole("dialog", { name: `Preview deleted media: ${document.name}`, exact: true });
  await expect(preview.locator("canvas")).toHaveCSS("opacity", "1", { timeout: 15_000 });
  await preview.getByRole("button", { name: "Close", exact: true }).click();
  await expect(list.getByRole("article", { name: `Deleted media ${document.name}`, exact: true }).getByRole("button", { name: "Preview", exact: true })).toBeFocused();
  for (const width of [1280, 390]) { await page.setViewportSize({ width, height: 900 }); const rect = await list.boundingBox(); expect(rect!.x).toBeGreaterThanOrEqual(0); expect(rect!.x + rect!.width).toBeLessThanOrEqual(width + 1); await page.screenshot({ path: info.outputPath(`deleted-media-previews-${width}.png`) }); }
  expect(state.deleteRequests).toEqual([]); expect(state.restores).toEqual([]);
});
test("permanent delete requires exact confirmation and cancel never writes", async ({ page }, info) => {
  const state = await fixture(page), list = await openDeleted(page), row = list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true });
  await row.getByRole("button", { name: "Permanently delete", exact: true }).click();
  let d = page.getByRole("dialog", { name: "Permanently delete media?", exact: true });
  await expect(d.getByRole("button", { name: "Permanently delete", exact: true })).toBeDisabled(); await d.getByLabel("Type the exact media name to confirm").fill("incorrect"); await expect(d.getByRole("button", { name: "Permanently delete", exact: true })).toBeDisabled();
  await d.getByRole("button", { name: "Cancel", exact: true }).click(); expect(state.deleteRequests).toEqual([]);
  await expect(row.getByRole("button", { name: "Permanently delete", exact: true })).toBeFocused();
  await row.getByRole("button", { name: "Permanently delete", exact: true }).click(); d = await confirm(page); await expect(d.getByRole("button", { name: "Permanently delete", exact: true })).toBeEnabled(); await page.screenshot({ animations: "disabled", path: info.outputPath("permanent-delete-confirmation.png") });
  await d.getByRole("button", { name: "Permanently delete", exact: true }).click(); await expect(d).not.toBeVisible(); await expect(row).toHaveCount(0);
  await list.getByRole("button", { name: "Refresh previews", exact: true }).click(); await expect(row).toHaveCount(0);
  expect(state.deleteRequests).toEqual([{ url: "/api/v1/media/deleted-image/permanent", body: { confirm_name: image.name } }]);
  await list.getByRole("article", { name: `Deleted media ${document.name}`, exact: true }).getByRole("button", { name: "Restore", exact: true }).click();
  await expect(list.getByRole("article", { name: `Deleted media ${document.name}`, exact: true })).toHaveCount(0); expect(state.restores).toEqual([document.id]);
});
test("server in-use conflict preserves the item and confirmation for correction", async ({ page }) => {
  const state = await fixture(page, { failDelete: true }), list = await openDeleted(page);
  await list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true }).getByRole("button", { name: "Permanently delete", exact: true }).click(); const d = await confirm(page);
  await d.getByRole("button", { name: "Permanently delete", exact: true }).click(); await expect(d.getByRole("alert")).toContainText("still used by a presentation"); await expect(d.getByLabel("Type the exact media name to confirm")).toHaveValue(image.name); expect(state.deleteRequests).toHaveLength(1);
  await d.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(list.getByText(image.name, { exact: true })).toBeVisible();
});
test("cleanup pending disables restore and only retries after another confirmation", async ({ page }) => {
  const state = await fixture(page, { pending: true }), list = await openDeleted(page), row = list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true });
  await row.getByRole("button", { name: "Permanently delete", exact: true }).click(); let d = await confirm(page); await d.getByRole("button", { name: "Permanently delete", exact: true }).click(); await expect(d).not.toBeVisible();
  await expect(row.getByRole("button", { name: "Restore", exact: true })).toBeDisabled(); await expect(row.getByRole("button", { name: "Preview", exact: true })).toBeDisabled(); await expect(row.getByRole("status")).toContainText("Permanent deletion pending"); expect(state.deleteRequests).toHaveLength(1);
  state.pending = false; await row.getByRole("button", { name: "Retry permanent deletion", exact: true }).click(); d = await confirm(page); await d.getByRole("button", { name: "Permanently delete", exact: true }).click(); await expect(row).toHaveCount(0); expect(state.deleteRequests).toHaveLength(2);
});
test("committed permanent deletion with refresh failure offers reads without replay", async ({ page }) => {
  const state = await fixture(page, { refreshFailure: true }), list = await openDeleted(page);
  await list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true }).getByRole("button", { name: "Permanently delete", exact: true }).click(); const d = await confirm(page); await d.getByRole("button", { name: "Permanently delete", exact: true }).click();
  await expect(d).not.toBeVisible(); await expect(list.getByText("The change was saved, but the list could not refresh.")).toBeVisible(); await expect(list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true })).toHaveCount(0);
  state.failReads = false; await list.getByRole("button", { name: "Retry loading list", exact: true }).click(); await expect(list.getByText("The change was saved, but the list could not refresh.")).toHaveCount(0); expect(state.deleteRequests).toHaveLength(1);
});
test("read-only Media permission has no deleted-content mutations", async ({ page }) => { const state = await fixture(page, {}, false); await expect(page.getByRole("button", { name: "Deleted Media", exact: true })).toHaveCount(0); expect(state.deleteRequests).toEqual([]); });


test("a canceled older deleted-list read cannot resurrect a permanently deleted item", async ({ page }) => {
  const state = await fixture(page), list = await openDeleted(page);
  await expect(list.getByText(image.name, { exact: true })).toBeVisible();
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let hold = true;
  await page.route("**/api/v1/media/deleted?**", async route => {
    if (!hold) return route.fallback();
    hold = false; const old = JSON.parse(JSON.stringify(state.items)); start(); await gate;
    try { await route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: old }) }); } catch { /* request was canceled by the committed mutation */ }
  });
  await list.getByRole("button", { name: "Refresh previews", exact: true }).click(); await started;
  await list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true }).getByRole("button", { name: "Permanently delete", exact: true }).click();
  const d = await confirm(page); await d.getByRole("button", { name: "Permanently delete", exact: true }).click();
  await expect(d).not.toBeVisible(); release();
  await expect(list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true })).toHaveCount(0);
  expect(state.deleteRequests).toHaveLength(1);
});

test("deleted video opens a real decodable preview without autoplay", async ({ page }) => {
  const state = await fixture(page);
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas"); canvas.width = 160; canvas.height = 90;
    const stream = canvas.captureStream(10);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
    const chunks: BlobPart[] = [];
    const ready = new Promise<Blob>(resolve => { recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); }; recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" })); });
    recorder.start();
    for (let frame = 0; frame < 5; frame++) { const context = canvas.getContext("2d")!; context.fillStyle = frame % 2 ? "#558c72" : "#e5c660"; context.fillRect(0, 0, 160, 90); await new Promise(resolve => setTimeout(resolve, 100)); }
    recorder.stop(); const blob = await ready; stream.getTracks().forEach(track => track.stop()); return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.route("**/deleted-video.webm", route => route.fulfill({ contentType: "video/webm", body: Buffer.from(bytes) }));
  const video = { ...image, id: "deleted-video", name: "Launch reel", type: "VIDEO", content_type: "video/webm", preview_url: `${origin}/deleted-video.webm` };
  state.items.push(video);
  const list = await openDeleted(page), row = list.getByRole("article", { name: `Deleted media ${video.name}`, exact: true });
  await expect(row.getByRole("img", { name: `Preview of ${video.name}`, exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Preview", exact: true }).click();
  const player = page.getByRole("dialog", { name: `Preview deleted media: ${video.name}`, exact: true }).locator("video");
  await expect.poll(() => player.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(1);
  expect(await player.evaluate((node: HTMLVideoElement) => ({ autoplay: node.autoplay, paused: node.paused, controls: node.controls }))).toEqual({ autoplay: false, paused: true, controls: true });
  expect(state.deleteRequests).toEqual([]); expect(state.restores).toEqual([]);
});


test("an empty scoped deleted page still reaches later authorized items", async ({ page }) => {
  await fixture(page);
  await page.route("**/api/v1/media/deleted?**", route => {
    const current = new URL(route.request().url()).searchParams.get("page");
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: current === "1" ? [] : [image], has_more: current === "1" }) });
  });
  const list = await openDeleted(page);
  await expect(list.getByText("No deleted media on this page.")).toBeVisible();
  await expect(list.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
  await list.getByRole("button", { name: "Next", exact: true }).click();
  await expect(list.getByText(image.name, { exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
});

test("an unverified deletion receipt never claims success or replays the write", async ({ page }) => {
  const state = await fixture(page, { malformedReceipt: true, refreshFailure: true });
  const list = await openDeleted(page), row = list.getByRole("article", { name: `Deleted media ${image.name}`, exact: true });
  await row.getByRole("button", { name: "Permanently delete", exact: true }).click();
  const d = await confirm(page); await d.getByRole("button", { name: "Permanently delete", exact: true }).click();
  await expect(d).not.toBeVisible();
  await expect(list.getByText(/deletion response could not be verified/)).toBeVisible();
  await expect(page.getByText("Media permanently deleted", { exact: true })).toHaveCount(0);
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "Permanently delete", exact: true })).toBeDisabled();
  state.failReads = false; await list.getByRole("button", { name: "Retry loading list", exact: true }).click();
  await expect(row).toHaveCount(0); expect(state.deleteRequests).toHaveLength(1);
});

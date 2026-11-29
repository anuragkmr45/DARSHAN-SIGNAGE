import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, testAuthorization, type TestCapability } from "./helpers/selfAuthorization";

const origin = "http://127.0.0.1:5173";
const actor = { id: ADMIN_TEST_USER_ID, email: "live@example.invalid", role_id: ADMIN_TEST_ROLE_ID, role: "CUSTOM", department_id: null };
const sourceId = "00000000-0000-4000-8000-000000000701";
const presentationId = "00000000-0000-4000-8000-000000000708";
const preparationId = "00000000-0000-4000-8000-000000000709";
const screenId = "00000000-0000-4000-8000-000000000710";
const assetId = "00000000-0000-4000-8000-000000000711";
const assetHash = "a".repeat(64);
const fallbackManifest = {
  version: 1, presentation: { id: presentationId, layout: null,
    items: [{ id: "00000000-0000-4000-8000-000000000712", order: 0, asset_id: assetId, duration_seconds: 10 }] },
  assets: [{ id: assetId, media_id: "00000000-0000-4000-8000-000000000713", storage_object_id: "00000000-0000-4000-8000-000000000714",
    bucket: "qa", object_key: "fallback.png", sha256: assetHash, size: 16, content_type: "image/png", render_type: "image",
    representation: "original", cache_key: `live_${assetHash}_image` }],
};
const source = {
  id: sourceId, name: "Morning assembly", description: "Presenter shares the approved event window.",
  presenter_user_id: actor.id, microphone: false, screen_share_audio: false, is_active: true, revision: 1,
  policy_revision: 1, created_by: actor.id, owner_scope: "ORGANIZATION", owner_department_id: null,
  ownership: { scope: "ORGANIZATION", department_id: null, department_name: null,
    creator: { id: actor.id, display_name: "Live operator", status: "ACTIVE" } },
  permissions: { can_update: true, can_delete: true },
  created_at: "2026-11-04T08:00:00.000Z", updated_at: "2026-11-04T08:00:00.000Z",
};
const read: TestCapability[] = [{ action: "read", subject: "LiveBroadcast" }];
const author: TestCapability[] = [
  ...read, { action: "create", subject: "LiveBroadcast" },
  { action: "read", subject: "Schedule" }, { action: "read", subject: "Presentation" },
  { action: "read", subject: "Media" }, { action: "read", subject: "Screen" },
  { action: "create", subject: "Schedule" }, { action: "create", subject: "ScheduleItem" },
  { action: "create", subject: "ScheduleRequest" },
];

async function setup(page: Page, grants: TestCapability[], options: { failList?: boolean; occurrenceTotal?: number; emptySources?: boolean; sourceWriteFails?: boolean; reviewJourney?: boolean } = {}) {
  let failList = Boolean(options.failList);
  const sources = options.emptySources ? [] : [source];
  const requests: string[] = [];
  const reviewBodies: Record<string, unknown>[] = [];
  await page.context().addCookies([
    { name: "access_token", value: "live-ui-qa-session", url: origin, httpOnly: true, sameSite: "Lax" },
    { name: "csrf_token", value: "live-ui-qa-csrf", url: origin, sameSite: "Lax" },
  ]);
  await page.route("**/config/app-config.json", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ cms: {
    environment: { name: "development", deploymentId: "qa", cmsId: "qa" },
    api: { baseUrl: new URL(route.request().url()).origin },
    realtime: { socketBaseUrl: new URL(route.request().url()).origin, socketTransports: ["websocket"] },
  } }) }));
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url()), path = url.pathname, method = route.request().method();
    requests.push(`${method} ${path}`);
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/auth/me") return json(actor);
    if (path === "/api/v1/auth/authorization") return json(testAuthorization(actor, grants));
    if (path === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (path === "/api/v1/settings/branding") return json({ app_name: "DARSHAN CMS" });
    if (path === "/api/v1/live-authority-epoch" && method === "POST") return json({ version: 1,
      nonce: JSON.parse(route.request().postData() ?? "{}").nonce, epoch_id: "00000000-0000-4000-8000-000000000702", server_now: "2026-11-04T09:00:00.000Z" });
    if (path === "/api/v1/live-occurrences") return json({ items: options.occurrenceTotal ? [{
      id: "00000000-0000-4000-8000-000000000703", publish_id: "00000000-0000-4000-8000-000000000704",
      schedule_item_id: "00000000-0000-4000-8000-000000000705", live_session_id: sourceId,
      start_at: "2026-11-04T08:00:00.000Z", end_at: "2026-11-04T10:00:00.000Z",
      control_revision: 1, enabled: true, item_fingerprint: "a".repeat(64), presenter_user_id: actor.id,
      microphone: false, screen_share_audio: false, screen_ids: ["00000000-0000-4000-8000-000000000706"],
      run: null, can_start: false, can_stop: false, can_manage: false,
    }] : [], total: options.occurrenceTotal ?? 0, page: 1, page_size: 25,
      from: url.searchParams.get("from"), until: url.searchParams.get("until") });
    if (path === "/api/v1/live-sessions" && method === "GET") return failList
      ? json({ error: { message: "Unavailable" } }, 503)
      : json({ items: sources, pagination: { page: 1, limit: Number(url.searchParams.get("limit") ?? 9), total: sources.length, pages: 1 } });
    if (path === "/api/v1/live-sessions" && method === "POST") {
      if (options.sourceWriteFails) return json({ error: { message: "Response unavailable" } }, 503);
      const input = JSON.parse(route.request().postData() ?? "{}");
      const created = { ...source, ...input, id: "00000000-0000-4000-8000-000000000707", revision: 1 };
      sources.push(created);
      return json(created, 201);
    }
    if (path.startsWith("/api/v1/live-sessions/") && method === "GET") return json(sources.find(item => path.endsWith(item.id)) ?? source);
    if (options.reviewJourney && path === "/api/v1/presentations") return json({ items: [{ id: presentationId, name: "Emergency slate" }], total: 1, page: 1, limit: 100 });
    if (options.reviewJourney && path === "/api/v1/screens") return json({ items: [{ id: screenId, name: "Lobby screen" }], pagination: { page: 1, limit: 25, total: 1, pages: 1 } });
    if (options.reviewJourney && path === "/api/v1/live-fallback-preparations" && method === "POST") return json({ id: preparationId,
      presentation_id: presentationId, source_fingerprint: "b".repeat(64), state: "READY", failure_code: null, manifest: fallbackManifest,
      dispatch_pending: false, created_at: "2026-11-04T09:00:00.000Z", updated_at: "2026-11-04T09:00:00.000Z" });
    if (options.reviewJourney && path === `/api/v1/live-fallback-preparations/${preparationId}`) return json({ id: preparationId,
      presentation_id: presentationId, source_fingerprint: "b".repeat(64), state: "READY", failure_code: null, manifest: fallbackManifest,
      dispatch_pending: false, created_at: "2026-11-04T09:00:00.000Z", updated_at: "2026-11-04T09:00:00.000Z" });
    if (options.reviewJourney && path === `/api/v1/live-fallback-preparations/${preparationId}/preview`) return json({
      preparation_id: preparationId, presentation_id: presentationId, source_fingerprint: "b".repeat(64),
      checked_at: "2026-11-04T09:00:00.000Z", manifest: fallbackManifest,
      downloads: [{ asset_id: assetId, cache_key: `live_${assetHash}_image`, sha256: assetHash, size: 16,
        content_type: "image/png", url: `${origin}/test-live-image.png`, expires_at: "2026-11-04T09:10:00.000Z" }],
    });
    if (options.reviewJourney && path.endsWith("/review") && path.startsWith("/api/v1/live-schedule-drafts/") && method === "POST") {
      const input = JSON.parse(route.request().postData() ?? "{}"); reviewBodies.push(input);
      return json({ draft_id: path.split("/")[4], draft_revision: 1, can_edit: true,
        schedule_id: "00000000-0000-4000-8000-000000000715", schedule_revision: 1, approval_fingerprint: "c".repeat(64),
        items: [{ version: 1, source_kind: "LIVE", schedule_id: "00000000-0000-4000-8000-000000000715",
          schedule_item_id: "00000000-0000-4000-8000-000000000716", schedule_revision: 1, live_session_id: sourceId,
          presenter_user_id: actor.id, policy_revision: 1, microphone: false, screen_share_audio: false,
          start_at: input.start_at, end_at: input.end_at, priority: input.priority, screen_ids: [screenId], screen_group_ids: [],
          fallback: { preparation_id: preparationId, source_fingerprint: "b".repeat(64), manifest: fallbackManifest } }],
      });
    }
    if (options.reviewJourney && path.endsWith("/submit") && path.startsWith("/api/v1/live-schedule-drafts/") && method === "POST")
      return json({ id: "00000000-0000-4000-8000-000000000717", status: "PENDING" });
    if (path === "/api/v1/presentations") return json({ items: [], total: 0, page: 1, limit: 100 });
    return json({});
  });
  return { requests, reviewBodies, restoreList: () => { failList = false; } };
}

test.describe("live final review", () => {
  test.use({ timezoneId: "Asia/Kolkata" });

  test("shows source, audience and explicit timezone before a single approval submission", async ({ page }) => {
    const state = await setup(page, author, { reviewJourney: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/live-broadcasts");
    await page.getByRole("button", { name: "Schedule live event" }).click();
    const dialog = page.getByRole("dialog", { name: "Schedule live event" });
    await dialog.getByLabel("Live source", { exact: true }).selectOption(sourceId);
    await dialog.getByLabel("Required fallback presentation").selectOption(presentationId);
    await dialog.getByRole("button", { name: "Prepare immutable fallback" }).click();
    await expect(dialog.getByText("READY", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Next", exact: true }).click();
    await dialog.getByRole("checkbox", { name: "Select Lobby screen" }).check();
    await dialog.getByRole("button", { name: "Next", exact: true }).click();
    await dialog.locator("#schedule-name").fill("Assembly rehearsal");
    await dialog.locator("#start-at").fill("2026-11-10T14:00");
    await dialog.locator("#end-at").fill("2026-11-10T14:30");
    await dialog.getByRole("button", { name: "Review live event" }).click();
    await expect(dialog.getByText("Time zone: Asia/Kolkata")).toBeVisible();
    await expect(dialog.getByText("Morning assembly", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Emergency slate", { exact: true })).toBeVisible();
    await expect(dialog.getByText("1 distinct approved screen")).toBeVisible();
    await expect(dialog.getByText("Starts Nov 10, 2026, 2:00 PM")).toBeVisible();
    await expect(dialog.getByText("Ends Nov 10, 2026, 2:30 PM")).toBeVisible();
    const summary = dialog.getByRole("region", { name: "Live event review summary" });
    expect(await summary.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await summary.screenshot({ path: "../qa-artifacts/evidence/product-ui-live-page/live-review-summary-390.png" });
    expect(state.reviewBodies).toHaveLength(1);
    expect(state.reviewBodies[0].timezone).toBe("Asia/Kolkata");
    await dialog.getByRole("checkbox", { name: "Acknowledge frozen live review" }).check();
    await dialog.getByRole("button", { name: "Submit live event for approval" }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.requests.filter(request => request.endsWith("/submit") && request.startsWith("POST "))).toHaveLength(1);
  });
});

test("author sees schedule as the primary task and source creation as secondary", async ({ page }) => {
  const state = await setup(page, author);
  await page.goto("/live-broadcasts");
  await expect(page.getByRole("heading", { name: "Live broadcasts" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Live source library" }).getByRole("article", { name: "Live source Morning assembly" })).toBeVisible();
  await page.getByRole("button", { name: "Schedule live event" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Schedule live event" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New live source" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Create live source" })).toBeVisible();
  expect(state.requests.filter(request => request.startsWith("POST ")).every(request => request === "POST /api/v1/live-authority-epoch")).toBe(true);
});

test("source-list failure offers Retry and never claims an empty library", async ({ page }) => {
  const state = await setup(page, read, { failList: true });
  await page.goto("/live-broadcasts");
  await expect(page.getByRole("button", { name: "Retry live sources" })).toBeVisible();
  await expect(page.getByText("No live sources found")).toHaveCount(0);
  state.restoreList();
  await page.getByRole("button", { name: "Retry live sources" }).click();
  await expect(page.getByRole("article", { name: "Live source Morning assembly" })).toBeVisible();
  await page.getByRole("button", { name: "View Morning assembly" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Live source details" })).toBeVisible();
  expect(state.requests.some(request => request.startsWith("PATCH ") || request.startsWith("DELETE "))).toBe(false);
});

test("source rows and tasks fit phone, tablet, and desktop widths", async ({ page }) => {
  await setup(page, author);
  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/live-broadcasts");
    await expect(page.getByRole("article", { name: "Live source Morning assembly" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `../qa-artifacts/evidence/product-ui-live-page/live-${width}.png`, fullPage: true });
  }
});

test("multi-page runtime navigation wraps within a phone viewport", async ({ page }) => {
  await setup(page, read, { occurrenceTotal: 26 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/live-broadcasts");
  await expect(page.getByRole("button", { name: "Next live page" })).toBeVisible();
  const controls = await page.getByRole("button", { name: "Next live page" }).boundingBox();
  expect(controls).not.toBeNull();
  expect(controls!.x + controls!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "../qa-artifacts/evidence/product-ui-live-page/live-runtime-pagination-390.png", fullPage: true });
});

test("an empty source step creates a source and returns to the same event draft", async ({ page }) => {
  const state = await setup(page, author, { emptySources: true });
  await page.goto("/live-broadcasts");
  await page.getByRole("button", { name: "Schedule live event" }).click();
  await expect(page.getByText("No enabled live sources are available.")).toBeVisible();
  await expect(page.getByText("Webpages use their frozen preview image.")).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: "Create live source" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Create live source" })).toBeVisible();
  await page.getByRole("dialog").getByLabel("Source name").fill("QA assembly source");
  await page.getByRole("dialog").getByRole("button", { name: "Create live source" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Schedule live event" })).toBeVisible();
  await expect(page.getByLabel("Live source", { exact: true }).locator("option", { hasText: "QA assembly source" })).toHaveCount(1);
  expect(state.requests.filter(request => request === "POST /api/v1/live-sessions")).toHaveLength(1);
});

test("cancelling source creation returns to the draft with its existing choice", async ({ page }) => {
  const state = await setup(page, author);
  await page.goto("/live-broadcasts");
  await page.getByRole("button", { name: "Schedule live event" }).click();
  await page.getByLabel("Live source", { exact: true }).selectOption(sourceId);
  await page.getByRole("dialog").getByRole("button", { name: "Create live source" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Schedule live event" })).toBeVisible();
  await expect(page.getByLabel("Live source", { exact: true })).toHaveValue(sourceId);
  expect(state.requests.filter(request => request === "POST /api/v1/live-sessions")).toHaveLength(0);
});

test("an uncertain source write returns to the library for verification", async ({ page }) => {
  const state = await setup(page, author, { emptySources: true, sourceWriteFails: true });
  await page.goto("/live-broadcasts");
  await page.getByRole("button", { name: "Schedule live event" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Create live source" }).click();
  await page.getByRole("dialog").getByLabel("Source name").fill("Uncertain QA source");
  await page.getByRole("dialog").getByRole("button", { name: "Create live source" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Close and refresh list" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close and refresh list" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Live source library" })).toBeVisible();
  expect(state.requests.filter(request => request === "POST /api/v1/live-sessions")).toHaveLength(1);
});

test("live wizard keeps Back and Next visible while step content scrolls on compact screens", async ({ page }) => {
  await setup(page, author);
  for (const viewport of [{ width: 390, height: 844 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/live-broadcasts");
    await page.getByRole("button", { name: "Schedule live event" }).click();
    const dialog = page.getByRole("dialog");
    const next = dialog.getByRole("button", { name: "Next", exact: true });
    const close = dialog.getByRole("button", { name: "Save draft and close" });
    await dialog.getByText("Choose an image, document or video presentation.", { exact: false }).scrollIntoViewIfNeeded();
    for (const action of [next, close]) {
      const box = await action.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    }
    await page.screenshot({ path: `../qa-artifacts/evidence/product-ui-live-page/live-wizard-${viewport.width}x${viewport.height}.png`, fullPage: true });
  }
});

test("saved live source revision refreshes its card and deletion removes it without reload", async ({ page }) => {
  await setup(page, [...author, { action: "update", subject: "LiveBroadcast" }, { action: "delete", subject: "LiveBroadcast" }]);
  let current = { ...source };
  let deleted = false;
  const writes: Array<{ method: string; revision: number }> = [];
  await page.route("**/api/v1/live-sessions**", route => {
    const path = new URL(route.request().url()).pathname, method = route.request().method();
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    if (method === "PATCH") { const body = route.request().postDataJSON(); writes.push({ method, revision: body.expected_revision }); current = { ...current, ...body, revision: 2 }; return json(current); }
    if (method === "DELETE") { writes.push({ method, revision: route.request().postDataJSON().expected_revision }); deleted = true; return json({ id: sourceId, revision: 3, deleted: true }); }
    if (path === "/api/v1/live-sessions") return json({ items: deleted ? [] : [current], pagination: { page: 1, limit: 20, total: deleted ? 0 : 1 } });
    return json(current);
  });
  await page.goto("/live-broadcasts");
  await page.getByRole("button", { name: "Edit Morning assembly", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit live source", exact: true });
  await editor.getByLabel("Source name", { exact: true }).fill("Updated assembly");
  await editor.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit Updated assembly", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Delete Updated assembly", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete live source", exact: true }).getByRole("button", { name: "Delete live source", exact: true }).click();
  await expect(page.getByText("No live sources found", { exact: true })).toBeVisible();
  expect(writes).toEqual([{ method: "PATCH", revision: 1 }, { method: "DELETE", revision: 2 }]);
});

test('CMS-FRESH15 caller LIVE administrative stop and enable retain current revision in one SPA', async ({ page }) => {
  await setup(page, [...read, { action: 'manage', subject: 'LiveBroadcast' }]);
  const occurrenceId = '00000000-0000-4000-8000-000000000703';
  const runId = '00000000-0000-4000-8000-000000000720';
  let current = {
    id: occurrenceId, publish_id: '00000000-0000-4000-8000-000000000704',
    schedule_item_id: '00000000-0000-4000-8000-000000000705', live_session_id: sourceId,
    start_at: '2026-11-04T08:00:00.000Z', end_at: '2026-11-04T10:00:00.000Z',
    control_revision: 1, enabled: true, item_fingerprint: 'a'.repeat(64), presenter_user_id: actor.id,
    microphone: false, screen_share_audio: false, screen_ids: [screenId],
    run: { id: runId, generation: 1, state: 'RUNNING', node_instance_id: '00000000-0000-4000-8000-000000000721',
      presenter_participant_id: `presenter_${runId}`, created_at: '2026-11-04T08:00:00.000Z', stopped_at: null, owns_current_attempt: false },
    can_start: false, can_stop: true, can_manage: true,
  };
  const writes: { action: string; body: Record<string, unknown> }[] = [];
  let lists = 0;
  await page.route('**/api/v1/live-occurrences**', route => {
    const url = new URL(route.request().url()), method = route.request().method();
    const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/v1/live-occurrences' && method === 'GET') {
      lists++;
      return json({ items: [current], total: 1, page: 1, page_size: 25, from: url.searchParams.get('from'), until: url.searchParams.get('until') });
    }
    const action = url.pathname.split('/').at(-1);
    if (method === 'POST' && ['stop', 'enable'].includes(action ?? '')) {
      const body = route.request().postDataJSON();
      writes.push({ action: action!, body });
      current = { ...current, control_revision: current.control_revision + 1, enabled: action === 'enable',
        run: { ...current.run, state: 'STOPPING' } };
      return json({ ...current, idempotent: false });
    }
    if (url.pathname === `/api/v1/live-occurrences/${occurrenceId}`) return json(current);
    return route.fallback();
  });
  await page.goto('/live-broadcasts');
  await page.evaluate(() => { (window as any).__callerLiveSpa = 'retained'; });
  const card = page.getByRole('article', { name: `Live occurrence ${occurrenceId}`, exact: true });
  await expect(card.getByText('RUNNING', { exact: true })).toBeVisible();
  await expect(card.getByText(/Control revision 1\./)).toBeVisible();
  const beforeStopReads = lists;
  await card.getByRole('button', { name: 'Disable and stop', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Administrative reason').fill('Stop the approved live window');
  await dialog.getByRole('button', { name: 'Confirm administrative action', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card.getByText('Disabled', { exact: true })).toBeVisible();
  await expect(card.getByText('STOPPING', { exact: true })).toBeVisible();
  await expect(card.getByText(/Control revision 2\./)).toBeVisible();
  await expect.poll(() => lists).toBeGreaterThan(beforeStopReads);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ action: 'stop', body: { mode: 'ADMIN', expected_control_revision: 1,
    expected_authority_epoch: '00000000-0000-4000-8000-000000000702', run_id: runId, generation: 1, reason: 'Stop the approved live window' } });
  const beforeEnableReads = lists;
  await card.getByRole('button', { name: 'Re-enable occurrence', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Administrative reason').fill('Allow a new explicit presenter start');
  await dialog.getByRole('button', { name: 'Confirm administrative action', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card.getByText('Enabled', { exact: true })).toBeVisible();
  await expect(card.getByText('STOPPING', { exact: true })).toBeVisible();
  await expect(card.getByText(/Control revision 3\./)).toBeVisible();
  await expect(card.getByText(/Occurrence enabled\. A presenter must explicitly start/)).toBeVisible();
  await expect.poll(() => lists).toBeGreaterThan(beforeEnableReads);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ action: 'enable', body: { expected_control_revision: 2, run_id: runId, generation: 1 } });
  expect(writes[1].body.request_id).not.toBe(writes[0].body.request_id);
  expect(await page.evaluate(() => (window as any).__callerLiveSpa)).toBe('retained');
});

for (const total of [101, 201]) test(`LIVE-ADDED6 fallback chooser selects presentation ${total} from production pagination envelope`, async ({ page }) => {
  await setup(page, author);
  const pages: number[] = [];
  await page.route('**/api/v1/presentations?*', route => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get('page')); pages.push(pageNumber);
    const items = Array.from({ length: Math.min(100, total - (pageNumber - 1) * 100) }, (_, i) => {
      const n = (pageNumber - 1) * 100 + i + 1;
      return { id: `00000000-0000-4000-8000-${String(n + 2000).padStart(12, '0')}`, name: `Fallback page asset ${n}` };
    });
    return route.fulfill({ json: { items, pagination: { page: pageNumber, limit: 100, total } } });
  });
  await page.goto('/live-broadcasts');
  await page.getByRole('button', { name: 'Schedule live event', exact: true }).click();
  const select = page.getByRole('dialog', { name: 'Schedule live event', exact: true }).getByLabel('Required fallback presentation');
  await expect(select.locator('option')).toHaveCount(total + 1);
  const selected = `00000000-0000-4000-8000-${String(total + 2000).padStart(12, '0')}`;
  await select.selectOption(selected); await expect(select).toHaveValue(selected);
  expect(pages).toEqual(total === 101 ? [1, 2] : [1, 2, 3]);
});

test('LIVE-ADDED6 later fallback page failure remains visible and retries without partial selection or lost draft', async ({ page }) => {
  await setup(page, author);
  let fail = true;
  await page.route('**/api/v1/presentations?*', route => {
    const n = Number(new URL(route.request().url()).searchParams.get('page'));
    if (n === 2 && fail) return route.fulfill({ status: 503, json: { error: { message: 'Owned later page unavailable' } } });
    return route.fulfill({ json: { items: n === 1 ? Array.from({ length: 100 }, (_, i) => ({ id: `p-${i}`, name: `First page ${i}` })) : [{ id: presentationId, name: 'Recovered later fallback' }], pagination: { page: n, limit: 100, total: 101 } } });
  });
  await page.goto('/live-broadcasts'); await page.getByRole('button', { name: 'Schedule live event', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Schedule live event', exact: true });
  await dialog.getByLabel('Live source', { exact: true }).selectOption(sourceId);
  await expect(dialog.getByRole('button', { name: 'Retry loading fallback presentations', exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Required fallback presentation').locator('option')).toHaveCount(1);
  fail = false; await dialog.getByRole('button', { name: 'Retry loading fallback presentations', exact: true }).click();
  await dialog.getByLabel('Required fallback presentation').selectOption(presentationId);
  await expect(dialog.getByLabel('Live source', { exact: true })).toHaveValue(sourceId);
});

test('LIVE-ADDED12 refresh source fallback and preparation reads preserves draft and frozen review without reload', async ({ page }) => {
  const state = await setup(page, author, { reviewJourney: true });
  let refreshed = false;
  await page.route('**/api/v1/live-sessions?*', route => route.fulfill({ json: { items: [{ ...source, name: refreshed ? 'Fresh remote source' : source.name, revision: refreshed ? 2 : 1 }], pagination: { page: 1, limit: 100, total: 1, pages: 1 } } }));
  await page.route(`**/api/v1/live-sessions/${sourceId}`, route => route.fulfill({ json: { ...source, name: refreshed ? 'Fresh remote source' : source.name, revision: refreshed ? 2 : 1 } }));
  await page.route('**/api/v1/presentations?*', route => route.fulfill({ json: { items: [{ id: presentationId, name: refreshed ? 'Fresh fallback label' : 'Emergency slate' }], pagination: { page: 1, limit: 100, total: 1 } } }));
  await page.route(`**/api/v1/live-fallback-preparations/${preparationId}`, route => route.fulfill({ json: {
    id: preparationId, presentation_id: presentationId, source_fingerprint: 'b'.repeat(64), state: refreshed ? 'FAILED' : 'READY', failure_code: refreshed ? 'OWNED_REFRESH_FAILURE' : null,
    manifest: fallbackManifest, dispatch_pending: false, created_at: '2026-11-04T09:00:00Z', updated_at: '2026-11-04T09:00:00Z',
  } }));
  await page.goto('/live-broadcasts');
  const marker = await page.evaluate(() => { (window as any).__liveAddedDocument = crypto.randomUUID(); return (window as any).__liveAddedDocument; });
  await page.getByRole('button', { name: 'Schedule live event', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Schedule live event', exact: true });
  await dialog.getByLabel('Live source', { exact: true }).selectOption(sourceId);
  await dialog.getByLabel('Required fallback presentation').selectOption(presentationId);
  await dialog.getByRole('button', { name: 'Prepare immutable fallback', exact: true }).click();
  await expect(dialog.getByText('READY', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click(); await dialog.getByRole('checkbox', { name: 'Select Lobby screen' }).check();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.locator('#schedule-name').fill('Keep unsent event draft');
  await dialog.locator('#start-at').fill('2026-12-10T14:00'); await dialog.locator('#end-at').fill('2026-12-10T14:30');
  await dialog.getByRole('button', { name: 'Review live event', exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Acknowledge frozen live review' }).check();
  const stored = await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage).filter(([key]) => key.includes('live'))));
  refreshed = true;
  await dialog.getByRole('button', { name: 'Refresh source and fallback data', exact: true }).click();
  await expect(dialog.getByText('Fresh remote source', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Fresh fallback label', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Keep unsent event draft', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Acknowledge frozen live review' })).toBeChecked();
  expect(await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage).filter(([key]) => key.includes('live'))))).toEqual(stored);
  expect(state.reviewBodies).toHaveLength(1);
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog.locator('#schedule-name')).toHaveValue('Keep unsent event draft');
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: 'Select Lobby screen' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog.getByText('Preparation failed (OWNED_REFRESH_FAILURE). Retry after resolving the media problem.', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Live source', { exact: true }).locator('option:checked')).toHaveText('Fresh remote source');
  await expect(dialog.getByLabel('Required fallback presentation')).toHaveValue(presentationId);
  expect(await page.evaluate(() => (window as any).__liveAddedDocument)).toBe(marker);
});

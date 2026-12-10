import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, testAuthorization, type TestCapability } from "./helpers/selfAuthorization";

test.use({ timezoneId: "UTC" });
const NOW = Date.parse("2026-12-05T10:15:40.123Z");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actor = { id: ADMIN_TEST_USER_ID, email: "authoring@example.invalid", role_id: ADMIN_TEST_ROLE_ID, role: "CUSTOM", department_id: null };
const grants: TestCapability[] = [
  { action: "read", subject: "ScheduleRequest" }, { action: "read", subject: "Layout" },
  { action: "read", subject: "Media" }, { action: "read", subject: "Screen" }, { action: "read", subject: "ScreenGroup" },
  { action: "create", subject: "Presentation" }, { action: "update", subject: "Presentation" },
  { action: "create", subject: "Schedule" }, { action: "create", subject: "ScheduleItem" }, { action: "create", subject: "ScheduleRequest" },
];
const layout = { id: id(10), name: "Fresh current layout", description: "Current geometry", aspect_ratio: "16:9", spec: { slots: [{ id: "main", x: 0, y: 0, w: 1, h: 1 }] }, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-12-05T00:00:00.000Z" };
const image = { id: id(20), name: "Fresh current image", filename: "current.png", type: "IMAGE", status: "READY", content_type: "image/png", media_url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='36'%3E%3Crect width='64' height='36' fill='%23344D3F'/%3E%3C/svg%3E" };
const presentation = { id: id(30), name: "Current presentation", layout_id: layout.id, slots: [{ id: id(31), slot_id: "main", media_id: image.id, order: 0, duration_seconds: 30, fit_mode: "contain", audio_enabled: false, loop_enabled: false }] };
const screen = { id: id(40), name: "Current target", status: "ACTIVE", location: "Controlled fixture" };
const sourceRequest = { id: id(50), status: "TAKEN_DOWN", notes: "Old approval is not reusable", schedule: { id: id(51), name: "Original source", description: "Preserve editable description", timezone: "UTC", start_at: "2026-03-18T10:00:00Z", end_at: "2026-03-18T10:30:00Z" }, schedule_items: [{ id: id(52), schedule_id: id(51), presentation_id: presentation.id, source_kind: "PRESENTATION", start_at: "2026-03-18T10:00:00Z", end_at: "2026-03-18T10:30:00Z", priority: 0, screen_ids: [screen.id], screen_group_ids: [] }], screens: [screen], media: [{ ...image, name: "Expired cached name", media_url: "/expired-should-not-load.png" }] };

type FixtureOptions = { sourceFails?: boolean; restoreStep4?: boolean; previewFails?: boolean; holdFirstPreview?: boolean; tickingClock?: boolean; missingTargets?: boolean; denyScreenRead?: boolean; screenListFails?: boolean; holdPresentation?: boolean };
async function setup(page: Page, baseURL: string | undefined, options: FixtureOptions = {}) {
  const origin = new URL(baseURL || "http://127.0.0.1:5173").origin;
  if (options.tickingClock) await page.clock.install({ time: new Date(NOW) });
  else await page.clock.setFixedTime(new Date(NOW));
  let sourceFails = Boolean(options.sourceFails), previewFails = Boolean(options.previewFails), busy = false;
  let screenListFails = Boolean(options.screenListFails);
  let serverNow = NOW, holdNext = Boolean(options.holdFirstPreview), releaseHeld: (() => void) | undefined;
  let holdSource = false, releaseSource: (() => void) | undefined;
  let releasePresentation: (() => void) | undefined;
  const calls: Array<{ method: string; path: string; include?: string; body?: Record<string, unknown> }> = [], previews: Array<Record<string, unknown>> = [];
  await page.context().addCookies([{ name: "access_token", value: "controlled-authoring-session", url: origin, httpOnly: true, sameSite: "Lax" }, { name: "csrf_token", value: "controlled-authoring-csrf", url: origin, sameSite: "Lax" }]);
  await page.addInitScript(({ actorId, restore, layout, image, screen }) => {
    sessionStorage.setItem("scheduleCreatorDraft:another-actor", JSON.stringify({ state: { scheduleName: "Another actor's private draft" }, step: 4 }));
    if (!restore || location.pathname !== "/schedule/new") return;
    sessionStorage.setItem(`scheduleCreatorDraft:${actorId}`, JSON.stringify({ state: {
      selectedLayout: layout, selectedScreenIds: [screen.id], selectedGroupIds: [], scheduleName: "Preserved operator draft", scheduleDescription: "Keep every word", timezone: "UTC", startAt: "2026-12-05T11:00", endAt: "2026-12-05T12:00",
      slotMedia: [{ clientItemId: "existing-client-occurrence", slotId: "main", mediaId: image.id, mediaName: image.name, mediaType: "IMAGE", mediaUrl: image.media_url, order: 0, durationSeconds: 30, fitMode: "contain", audioEnabled: false, loopEnabled: false }],
    }, step: 4 }));
    history.replaceState({ ...history.state, usr: { restoreDraft: true, step: 4 } }, "");
  }, { actorId: actor.id, restore: Boolean(options.restoreStep4), layout, image, screen });
  await page.route("**/config/app-config.json", route => route.fulfill({ json: { cms: { environment: { name: "development", deploymentId: "controlled-authoring", cmsId: "controlled-authoring" }, api: { baseUrl: origin }, realtime: { socketBaseUrl: origin, socketTransports: ["websocket"] } } } }));
  await page.route("**/expired-should-not-load.png", route => route.abort("failed"));
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url()), path = url.pathname, method = route.request().method();
    const body = method === "GET" ? undefined : route.request().postDataJSON() as Record<string, unknown>;
    calls.push({ path, method, include: url.searchParams.get("include") ?? undefined, body }); const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    if (path === "/api/v1/auth/me") return json(actor);
    if (path === "/api/v1/auth/authorization") return json(testAuthorization(actor, options.denyScreenRead ? grants.filter(grant => !(grant.subject === "Screen" && grant.action === "read")) : grants));
    if (path === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (path === "/api/v1/settings/branding") return json({ app_name: "DARSHAN CMS" });
    if (path === "/api/v1/schedule-requests/status-summary") return json({ counts: { pending: 0, approved: 0, rejected: 0, cancelled: 0, published: 0, taken_down: 1, expired: 0 } });
    if (path === `/api/v1/schedule-requests/${sourceRequest.id}` && method === "GET") {
      if (holdSource) await new Promise<void>(resolve => { releaseSource = resolve; });
      if (sourceFails) return json({ error: { message: "Current source unavailable" } }, 503);
      // Match the actual GET contract: no include means no expanded references.
      // The backend also filters schedule_items to presentations it has loaded
      // and found readable, so items alone are insufficient for reuse.
      const include = new Set((url.searchParams.get("include") ?? "").split(",").map(value => value.trim()).filter(Boolean));
      const readablePresentationsLoaded = ["presentations", "presentation_slots", "media", "layouts"].some(value => include.has(value));
      return json({
        id: sourceRequest.id, schedule_id: sourceRequest.schedule.id,
        status: sourceRequest.status, notes: sourceRequest.notes, payload: {},
        ...(include.has("schedule") ? { schedule: sourceRequest.schedule } : {}),
        ...(include.has("schedule_items") ? { schedule_items: readablePresentationsLoaded ? sourceRequest.schedule_items.map(item => options.missingTargets ? { ...item, screen_group_ids: [id(41)] } : item) : [] } : {}),
        ...(include.has("presentations") ? { presentations: [presentation] } : {}),
        ...(include.has("screens") ? { screens: sourceRequest.screens } : {}),
        ...(include.has("media") ? { media: sourceRequest.media } : {}),
      });
    }
    if (path === `/api/v1/presentations/${presentation.id}` && method === "GET") return json(presentation);
    if (path === `/api/v1/layouts/${layout.id}` && method === "GET") return json(layout);
    if (path === `/api/v1/media/${image.id}` && method === "GET") return json(image);
    if (path === "/api/v1/layouts") return json({ items: [layout], pagination: { page: 1, limit: 100, total: 1 } });
    if (path === "/api/v1/media") return json({ items: [image], page: 1, limit: 100, total: 1 });
    if (path === "/api/v1/screens/aspect-ratios") return json({ items: [{ id: screen.id, name: screen.name, aspect_ratio: "16:9" }], defaults: [] });
    if (path === "/api/v1/screens") {
      if (screenListFails) return json({ error: { message: "Target read temporarily unavailable" } }, 503);
      return json({ items: [options.missingTargets ? { ...screen, id: id(42), name: "Replacement target" } : screen], pagination: { page: 1, limit: 100, total: 1 } });
    }
    if (path === "/api/v1/screen-groups") return json({ items: [], pagination: { page: 1, limit: 100, total: 0 } });
    if (path.endsWith("/snapshot")) return json({ server_time: new Date(serverNow).toISOString(), snapshot: { schedule: { items: [{ id: id(99), start_at: "2026-12-05T10:30:00Z", end_at: "2026-12-05T11:00:00Z" }] } }, media_urls: {}, media_assets: {} });
    if (path === "/api/v1/presentations" && method === "POST") {
      if (options.holdPresentation) await new Promise<void>(resolve => { releasePresentation = resolve; });
      return json({ id: id(130), ...body, layout_id: layout.id }, 201);
    }
    if (path === `/api/v1/presentations/${id(130)}/slots` && method === "PUT") return json({ items: body?.items ?? [] });
    if (path === "/api/v1/schedules" && method === "POST") return json({ id: id(151), ...body }, 201);
    if (path === `/api/v1/schedules/${id(151)}/items` && method === "POST") return json({ id: id(152), schedule_id: id(151), ...body }, 201);
    if (path === "/api/v1/schedule-requests" && method === "POST") return json({ id: id(150), status: "PENDING", ...body }, 201);
    if (path === "/api/v1/schedule-reservations/preview") {
      previews.push(body!); const held = holdNext; holdNext = false;
      if (held) await new Promise<void>(resolve => { releaseHeld = resolve; });
      if (previewFails) return json({ error: { message: "Availability temporarily unavailable" } }, 503);
      const conflicts = busy || held ? [{ screen_id: screen.id, screen_name: screen.name, state: "HELD", owned_by_current_user: false, conflict_start_at: body!.start_at, conflict_end_at: body!.end_at, hold_expires_at: "2026-12-05T10:45:00Z" }] : [];
      try { return await json({ server_time: new Date(serverNow).toISOString(), resolved_screen_ids: [screen.id], reservation_conflicts: conflicts }); } catch { return; }
    }
    return json({ items: [], pagination: { page: 1, limit: 100, total: 0 } });
  });
  return { calls, previews, setBusy: (value: boolean) => { busy = value; }, recoverSource: () => { sourceFails = false; }, recoverPreview: () => { previewFails = false; }, recoverTargets: () => { screenListFails = false; }, failTargets: () => { screenListFails = true; }, releasePresentation: () => releasePresentation?.(), advanceServer: (ms: number) => { serverNow += ms; }, releaseHeld: () => releaseHeld?.(), failAndHoldSource: () => { sourceFails = true; holdSource = true; }, releaseSource: () => releaseSource?.() };
}

const continueButton = (page: Page) => page.getByRole("button", { name: "Continue", exact: true });
async function reuseToTiming(page: Page) {
  await expect(page.getByRole("heading", { name: "Select Target Screens", exact: true })).toBeVisible();
  await continueButton(page).click();
  await expect(page.getByRole("heading", { name: "Schedule Details", exact: true })).toBeVisible();
}
async function savedDraft(page: Page) {
  return page.evaluate(actorId => JSON.parse(sessionStorage.getItem(`scheduleCreatorDraft:${actorId}`) || "null"), actor.id);
}

// Controlled route fixtures exercise the ordinary UI; they do not qualify real playback or production APIs.
test("Legacy Replay links open Reschedule at Screens with copied content and blank times", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL);
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=replay`);
  await expect(page.getByText("The screens from your previous schedule are already selected.", { exact: false })).toBeVisible();
  await expect.poll(async () => (await savedDraft(page))?.state?.startAt).toBe("");
  const draft = (await savedDraft(page)).state;
  expect(draft.endAt).toBe("");
  expect(draft.scheduleName).toBe("Original source");
  expect((await savedDraft(page)).step).toBe(3);
  await expect(page.getByRole("heading", { name: "Select Target Screens" })).toBeVisible();
  expect(draft.slotMedia[0]).toMatchObject({ mediaId: image.id, mediaName: image.name });
  expect(draft.slotMedia[0].clientItemId).not.toBe(presentation.slots[0].id);
  for (const key of ["presentationId", "scheduleId", "scheduleSyncKey", "scheduleItemSyncKey"]) expect(draft[key]).toBeNull();
  expect(state.calls.filter(call => call.method !== "GET")).toHaveLength(0);
  expect(state.calls.filter(call => call.path === `/api/v1/media/${image.id}`)).toHaveLength(1);
  expect(state.calls.filter(call => call.path === `/api/v1/schedule-requests/${sourceRequest.id}` && call.method === "GET").map(call => call.include)).toEqual(["schedule,schedule_items,presentations"]);
  expect(await page.evaluate(() => sessionStorage.getItem("scheduleCreatorDraft:another-actor"))).toContain("Another actor's private draft");
  await expect(page.getByText("Another actor's private draft")).toHaveCount(0);
  // Explicit fixture controls guard against the former always-expanded stub.
  const controls = await page.evaluate(async requestId => {
    const read = (suffix: string) => fetch(`/api/v1/schedule-requests/${requestId}${suffix}`).then(response => response.json());
    return { raw: await read(""), itemsWithoutPresentations: await read("?include=schedule,schedule_items") };
  }, sourceRequest.id);
  expect(controls.raw).not.toHaveProperty("schedule");
  expect(controls.raw).not.toHaveProperty("schedule_items");
  expect(controls.itemsWithoutPresentations.schedule_items).toEqual([]);
});

test("Reschedule allows audience and media edits without changing the original presentation", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL);
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=reschedule`);
  const target = page.getByRole("checkbox", { name: "Select screen Current target", exact: true });
  await expect(target).toBeChecked();
  await target.uncheck();
  await expect(continueButton(page)).toBeDisabled();
  await target.check();
  await reuseToTiming(page);
  await page.getByRole("button", { name: "Change layout or media", exact: true }).click();
  await page.getByRole("spinbutton").fill("45");
  await continueButton(page).click();
  await expect(target).toBeChecked();
  await continueButton(page).click();
  await expect(page.locator("#schedule-name")).toHaveValue("Original source");
  await expect(page.locator("#schedule-desc")).toHaveValue("Preserve editable description");
  const slotWrites = state.calls.filter(call => call.method === "PUT" && call.path.endsWith("/slots"));
  expect(slotWrites).toHaveLength(2);
  expect(slotWrites[1].path).toBe(`/api/v1/presentations/${id(130)}/slots`);
  expect(slotWrites[1].body?.items).toEqual([expect.objectContaining({ duration_seconds: 45 })]);
  expect(state.calls.filter(call => call.method !== "GET" && call.path.includes(presentation.id))).toHaveLength(0);
  expect(presentation.slots[0].duration_seconds).toBe(30);
});

test("missing previous screens and groups must be explicitly removed before choosing a current target", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL, { missingTargets: true });
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=reschedule`);
  await expect(page.getByRole("alert")).toContainText("1 screen(s), 1 group(s)");
  await expect(continueButton(page)).toBeDisabled();
  expect(state.calls.filter(call => call.method !== "GET")).toHaveLength(0);
  await page.getByRole("button", { name: "Remove unavailable targets" }).click();
  await expect(continueButton(page)).toBeDisabled();
  await expect.poll(async () => (await savedDraft(page)).state.selectedGroupIds).toEqual([]);
  await page.getByRole("checkbox", { name: "Select screen Replacement target" }).check();
  await reuseToTiming(page);
  await expect(page.locator("#schedule-name")).toHaveValue("Original source");
  expect((await savedDraft(page)).state.selectedScreenIds).toEqual([id(42)]);
});

test("revoked screen read permission cannot authorize a copied target", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL, { denyScreenRead: true });
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=reschedule`);
  await expect(page.getByRole("alert")).toContainText("no longer have access");
  await expect(continueButton(page)).toBeDisabled();
  await page.getByRole("button", { name: "Remove unavailable targets" }).click();
  await expect(continueButton(page)).toBeDisabled();
  expect(state.calls.filter(call => call.method !== "GET")).toHaveLength(0);
});

test("failed current target reads preserve selection but block Continue until read-only retry succeeds", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL, { screenListFails: true });
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=reschedule`);
  await expect(page.getByRole("alert")).toContainText("Selection has been preserved");
  await expect(continueButton(page)).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remove unavailable targets" })).toHaveCount(0);
  expect((await savedDraft(page)).state.selectedScreenIds).toEqual([screen.id]);
  state.recoverTargets();
  await page.getByRole("button", { name: "Retry screens" }).click();
  await reuseToTiming(page);
});

test("target proof invalidated during presentation creation cannot advance or synchronize slots", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL, { holdPresentation: true, tickingClock: true });
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=reschedule`);
  await expect(continueButton(page)).toBeEnabled();
  await continueButton(page).click();
  await expect.poll(() => state.calls.filter(call => call.method === "POST" && call.path === "/api/v1/presentations").length).toBe(1);
  try {
    state.failTargets();
    await page.context().setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.clock.fastForward(61_000);
    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByRole("alert")).toContainText("Selection has been preserved");
    state.releasePresentation();
    await expect(continueButton(page)).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Select Target Screens", exact: true })).toBeVisible();
    expect(state.calls.filter(call => call.method === "PUT" && call.path.endsWith("/slots"))).toHaveLength(0);
  } finally { state.releasePresentation(); }
});

test("all four preset buttons reflect their current fields and clear selection after manual timing edits", async ({ page, baseURL }) => {
  await setup(page, baseURL);
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=reschedule`);
  await reuseToTiming(page);
  for (const [name, start, end] of [
    ["Today", "2026-12-05T10:18", "2026-12-06T00:00"],
    ["Tomorrow", "2026-12-06T00:00", "2026-12-07T00:00"],
    ["Rest of This Week", "2026-12-05T10:18", "2026-12-07T00:00"],
    ["Rest of This Month", "2026-12-05T10:18", "2027-01-01T00:00"],
  ]) {
    const button = page.getByRole("button", { name, exact: true });
    await expect(button).toBeEnabled();
    await button.click();
    await expect(page.locator("#start-at")).toHaveValue(start);
    await expect(page.locator("#end-at")).toHaveValue(end);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { pressed: true })).toHaveCount(1);
  }
  await page.locator("#start-at").fill("2026-12-05T11:10");
  await expect(page.getByRole("button", { pressed: true })).toHaveCount(0);
  await page.clock.setFixedTime(new Date(NOW + 120_000));
  const today = page.getByRole("button", { name: "Today", exact: true });
  await expect(today).toBeEnabled();
  await today.click();
  await expect(page.locator("#start-at")).toHaveValue("2026-12-05T10:20");
  await expect(today).toHaveAttribute("aria-pressed", "true");
});

test("cached reuse data cannot seed a returning route before its failed fresh read completes", async ({ page, baseURL }, testInfo) => {
  const state = await setup(page, baseURL);
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=replay`);
  await expect(page.getByRole("heading", { name: "Select Target Screens", exact: true })).toBeVisible();
  await expect.poll(async () => (await savedDraft(page))?.state?.startAt).toBe("");
  const previousReads = state.calls.filter(call => call.path === `/api/v1/schedule-requests/${sourceRequest.id}` && call.method === "GET").length;
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(/\/schedule$/);
  // The lazy queue must actually mount; a URL change alone can still retain
  // the suspended Creator, and an immediate Back simply cancels that transition.
  await expect(page.getByRole("heading", { name: "Schedule Queue", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create Schedule", exact: true })).toHaveCount(0);
  state.failAndHoldSource();
  try {
    await page.goBack(); // Ordinary same-SPA history return retains the existing React Query cache.
    await expect(page).toHaveURL(new RegExp(`/schedule/new\\?from=${sourceRequest.id}&action=replay$`));
    await expect.poll(() => state.calls.filter(call => call.path === `/api/v1/schedule-requests/${sourceRequest.id}` && call.method === "GET").length).toBeGreaterThan(previousReads);
    await testInfo.attach("pending-reuse-read.json", { contentType: "application/json", body: Buffer.from(JSON.stringify({ url: page.url(), headings: await page.getByRole("heading").allTextContents(), body: await page.locator("body").innerText(), savedDraft: await savedDraft(page), requests: state.calls }, null, 2)) });
    await expect(page.getByRole("heading", { name: "Create Schedule", exact: true })).toHaveCount(0);
    await expect(page.getByText("Loading current layout, media and audience", { exact: false })).toBeVisible();
    state.releaseSource();
    await expect(page.getByRole("alert")).toContainText("Current source unavailable");
    await expect(page.getByRole("alert")).toContainText("The original schedule has not been changed");
    await expect(page.getByRole("heading", { name: "Create Schedule", exact: true })).toHaveCount(0);
    expect(state.calls.filter(call => call.method !== "GET")).toHaveLength(0);
  } finally { state.releaseSource(); }
});

test("Reschedule keeps blank times, preserves whole presets through conflicts, and submits only new IDs", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL);
  await page.goto(`/schedule/new?from=${sourceRequest.id}&action=reschedule`);
  await expect.poll(async () => (await savedDraft(page))?.state?.scheduleName).toBe("Original source");
  expect((await savedDraft(page)).state).toMatchObject({ startAt: "", endAt: "" });
  await reuseToTiming(page);
  await expect(page.locator("#schedule-name")).toHaveValue("Original source");
  await expect(page.locator("#schedule-desc")).toHaveValue("Preserve editable description");
  await expect(page.getByRole("region", { name: "Copied layout and media" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Change layout or media" })).toBeVisible();
  await page.getByRole("button", { name: "Tomorrow", exact: true }).click();
  await expect(page.locator("#start-at")).toHaveValue("2026-12-06T00:00");
  await expect(page.locator("#end-at")).toHaveValue("2026-12-07T00:00");
  await expect(continueButton(page)).toBeEnabled();
  state.setBusy(true);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.locator("#start-at")).toHaveValue("2026-12-05T10:18");
  await expect(page.locator("#end-at")).toHaveValue("2026-12-06T00:00");
  await expect(page.getByText("already has a held reservation", { exact: false })).toBeVisible();
  await expect(continueButton(page)).toBeDisabled();
  state.setBusy(false);
  await page.getByRole("button", { name: "Tomorrow", exact: true }).click();
  await expect(continueButton(page)).toBeEnabled();
  await continueButton(page).click();
  await expect(page.getByRole("heading", { name: "Review schedule", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Submit for Approval", exact: true }).click();
  await expect(page).toHaveURL(/\/schedule(?:\?.*)?$/);
  const writes = state.calls.filter(call => call.method !== "GET" && call.path !== "/api/v1/schedule-reservations/preview");
  expect(writes.map(call => call.path)).toEqual(["/api/v1/presentations", `/api/v1/presentations/${id(130)}/slots`, "/api/v1/schedules", `/api/v1/schedules/${id(151)}/items`, "/api/v1/schedule-requests"]);
  expect(writes.find(call => call.path === "/api/v1/schedules")!.body).toMatchObject({ start_at: "2026-12-06T00:00:00.000Z", end_at: "2026-12-07T00:00:00.000Z" });
  expect(writes.at(-1)!.body).toMatchObject({ schedule_id: id(151) });
  expect(sourceRequest.status).toBe("TAKEN_DOWN");
});

test("an obsolete delayed conflict cannot replace the edited window's current availability", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL, { restoreStep4: true, holdFirstPreview: true });
  await page.goto("/schedule/new");
  await expect.poll(() => state.previews.length).toBe(1);
  await page.locator("#start-at").fill("2026-12-05T11:10");
  await expect(continueButton(page)).toBeEnabled();
  state.releaseHeld();
  await expect(page.locator("#start-at")).toHaveValue("2026-12-05T11:10");
  await expect(page.locator("#schedule-name")).toHaveValue("Preserved operator draft");
  await expect(page.getByText("already has a held reservation", { exact: false })).toHaveCount(0);
  await expect(continueButton(page)).toBeEnabled();
  expect(state.previews.at(-1)).toMatchObject({ start_at: "2026-12-05T11:10:00.000Z", end_at: "2026-12-05T12:00:00.000Z", screen_ids: [screen.id] });
  expect(state.calls.filter(call => call.method !== "GET" && call.path !== "/api/v1/schedule-reservations/preview")).toHaveLength(0);
});

test("availability recovers automatically while the operator's dirty draft remains intact", async ({ page, baseURL }) => {
  const state = await setup(page, baseURL, { restoreStep4: true, previewFails: true, tickingClock: true });
  await page.goto("/schedule/new");
  await expect.poll(() => state.previews.length).toBeGreaterThan(0);
  await page.locator("#schedule-desc").fill("Keep these unsaved operator edits");
  await expect(continueButton(page)).toBeDisabled();
  state.recoverPreview(); state.advanceServer(31_000);
  await page.clock.fastForward(31_000);
  await expect(continueButton(page)).toBeEnabled();
  await expect(page.locator("#schedule-desc")).toHaveValue("Keep these unsaved operator edits");
  await expect(page.locator("#start-at")).toHaveValue("2026-12-05T11:00");
  await expect(page.locator("#end-at")).toHaveValue("2026-12-05T12:00");
  expect(state.previews.length).toBeGreaterThan(1);
  expect(state.calls.filter(call => call.method !== "GET" && call.path !== "/api/v1/schedule-reservations/preview")).toHaveLength(0);
});

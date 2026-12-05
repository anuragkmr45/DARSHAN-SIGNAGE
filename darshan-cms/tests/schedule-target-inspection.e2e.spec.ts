import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, testAuthorization, type TestCapability } from "./helpers/selfAuthorization";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const origin = "http://127.0.0.1:5173";
const actor = { id: ADMIN_TEST_USER_ID, email: "target-inspection@example.invalid", role_id: ADMIN_TEST_ROLE_ID, role: "CUSTOM", department_id: null };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const grants: TestCapability[] = [
  { action: "read", subject: "ScheduleRequest" },
  { action: "read", subject: "Layout" }, { action: "read", subject: "Media" }, { action: "read", subject: "Screen" },
  { action: "create", subject: "Presentation" }, { action: "update", subject: "Presentation" },
  { action: "create", subject: "Schedule" }, { action: "create", subject: "ScheduleItem" },
  { action: "create", subject: "ScheduleRequest" },
];

async function setup(page: Page, options: { total?: number; groupAccess?: boolean; screenAccess?: boolean; failPageTwo?: boolean; step?: 3 | 5; failPreview?: boolean } = {}) {
  page.on("pageerror", error => console.error("Controlled schedule route error:", error.stack ?? error.message));
  const total = options.total ?? 2;
  let failPageTwo = options.failPageTwo ?? false;
  let failPreview = options.failPreview ?? false;
  const requests: string[] = [];
  const expiredPreviewRequests: string[] = [];
  const held = new Map<string, Promise<void>>();
  const denied = new Set<string>();
  const releases = new Map<string, () => void>();
  const screens = Array.from({ length: total }, (_, n) => ({ id: id(n + 1), name: `Screen ${n + 1}`, status: n === 1 ? "OFFLINE" : "ACTIVE" }));
  const groups = [{ id: id(501), name: "Shared group", screen_ids: [id(1), id(2)] }, { id: id(502), name: "Empty group", screen_ids: [] }];
  await page.context().addCookies([{ name: "access_token", value: "controlled-target-session", url: origin, httpOnly: true, sameSite: "Lax" }]);
  await page.addInitScript(({ step, target, media, actorId }) => {
    if (location.pathname !== "/schedule/new") return;
    const state = step === 5 ? {
      selectedScreenIds: [target], selectedGroupIds: [], scheduleName: "Controlled review", startAt: "2026-12-07T10:00", endAt: "2026-12-07T11:00", timezone: "UTC",
      selectedLayout: { id: "review-layout", name: "Two document slots", aspect_ratio: "16:9", spec: { slots: [{ id: "one", x: 0, y: 0, w: 0.5, h: 1 }, { id: "two", x: 0.5, y: 0, w: 0.5, h: 1 }] } },
      slotMedia: [1, 2].map(page => ({ clientItemId: `occurrence-${page}`, slotId: page === 1 ? "one" : "two", mediaId: media, mediaName: "Current document", mediaType: "DOCUMENT", mediaContentType: "application/pdf", mediaUrl: "/expired-do-not-use.pdf", durationSeconds: 30, order: 0, fitMode: "contain", pageNumber: page, pageCount: 2, audioEnabled: false, loopEnabled: false })),
    } : { selectedScreenIds: [], selectedGroupIds: [], slotMedia: [] };
    sessionStorage.setItem(`scheduleCreatorDraft:${actorId}`, JSON.stringify({ state, step }));
    history.replaceState({ ...history.state, usr: { restoreDraft: true, step } }, "");
  }, { step: options.step ?? 3, target: id(1), media: id(801), actorId: actor.id });
  await page.route("**/current-review.pdf", route => route.fulfill({ contentType: "application/pdf", body: readFileSync(resolve("tests/fixtures/preview-two-pages.pdf")) }));
  await page.route("**/expired-do-not-use.pdf", route => { expiredPreviewRequests.push(route.request().url()); return route.fulfill({ status: 403, body: "Expired controlled fixture" }); });
  await page.route("**/config/app-config.json", route => route.fulfill({ json: { cms: {
    environment: { name: "development", deploymentId: "controlled-qa", cmsId: "controlled-qa" },
    api: { baseUrl: new URL(route.request().url()).origin }, realtime: { socketBaseUrl: new URL(route.request().url()).origin, socketTransports: ["websocket"] },
  } } }));
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    requests.push(`${route.request().method()} ${url.pathname}${url.search}`);
    const json = (body: unknown, status = 200) => route.fulfill({ json: body, status });
    if (url.pathname === "/api/v1/auth/me") return json(actor);
    if (url.pathname === "/api/v1/auth/authorization") {
      const allowed = options.screenAccess === false ? grants.filter(grant => grant.subject !== "Screen") : grants;
      return json(testAuthorization(actor, options.groupAccess === false ? allowed : [...allowed, { action: "read", subject: "ScreenGroup" }]));
    }
    if (url.pathname === "/api/v1/settings/branding") return json({ app_name: "DARSHAN CMS" });
    if (url.pathname === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (url.pathname === "/api/v1/schedule-reservations/preview") return json({ server_time: "2026-12-05T12:00:00Z", resolved_screen_ids: [id(1)], reservation_conflicts: [] });
    if (url.pathname === `/api/v1/media/${id(801)}`) return failPreview ? json({ error: { message: "Current preview read failed" } }, 503)
      : json({ id: id(801), name: "Current document", type: "DOCUMENT", status: "READY", content_type: "application/pdf", media_url: `${origin}/current-review.pdf`, page_count: 2 });
    if (url.pathname === "/api/v1/screens") {
      const pageNumber = Number(url.searchParams.get("page") ?? 1);
      if (failPageTwo && pageNumber === 2) return json({ error: { message: "Later screen page unavailable" } }, 503);
      return json({ items: screens.slice((pageNumber - 1) * 100, pageNumber * 100), pagination: { page: pageNumber, limit: 100, total } });
    }
    if (url.pathname === "/api/v1/screen-groups") return json({ items: groups, pagination: { page: 1, limit: 100, total: groups.length } });
    if (url.pathname.endsWith("/snapshot")) {
      const targetId = url.pathname.split("/").at(-2)!;
      if (denied.has(targetId)) return json({ error: { message: "Access denied" } }, 403);
      const group = url.pathname.includes("screen-groups");
      if (held.has(targetId)) await held.get(targetId);
      const body = { [group ? "group_id" : "screen_id"]: targetId,
        ...(group ? {} : { server_time: "2026-12-07T10:05:00Z" }),
        snapshot: { schedule: { items: targetId === id(502) ? [] : [{ id: `item-${targetId}`, start_at: "2026-12-07T10:00:00Z", end_at: "2026-12-07T10:10:00Z", presentation: { name: `Schedule ${targetId}` } }] } },
      };
      try { return await json(body); } catch { return; } // An intentionally canceled held GET has no consumer.
    }
    return json({ items: [], pagination: { page: 1, limit: 100, total: 0 } });
  });
  return { requests, expiredPreviewRequests, denyTarget: (targetId: string) => denied.add(targetId), recoverPreview: () => { failPreview = false; }, recoverPages: () => { failPageTwo = false; }, hold: (targetId: string) => held.set(targetId, new Promise(resolve => releases.set(targetId, resolve))), release: (targetId: string) => releases.get(targetId)?.() };
}

test("target picker loads later pages and keeps failure distinct from an empty list", async ({ page }) => {
  const state = await setup(page, { total: 101, failPageTwo: true });
  await page.goto("/schedule/new");
  await expect(page.getByText("Could not load the complete screen list. Selection has been preserved.")).toBeVisible();
  await expect(page.getByText("No screens found")).toHaveCount(0);
  state.recoverPages();
  await page.getByRole("button", { name: "Retry screens" }).click();
  await page.getByPlaceholder("Search screens or groups...").fill("Screen 101");
  await page.getByRole("checkbox", { name: "Select screen Screen 101" }).check();
  await expect(page.getByText("Screens: Screen 101")).toBeVisible();
  expect(state.requests.some(request => request.includes("page=2"))).toBe(true);
  expect(state.requests.some(request => request.startsWith("POST "))).toBe(false);
});

test("closing and switching timelines fences a delayed older target", async ({ page }) => {
  const state = await setup(page); state.hold(id(1));
  await page.goto("/schedule/new");
  await page.getByRole("button", { name: "View schedule timeline for screen Screen 1", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Loading timeline...")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close schedule timeline", exact: true }).click();
  await page.getByRole("button", { name: "View schedule timeline for screen Screen 2", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Schedule timeline for Screen 2" })).toBeVisible();
  await expect(page.getByTestId("schedule-timeline-graph")).toBeVisible();
  state.release(id(1));
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Schedule timeline for Screen 2" })).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("not a full reservation check or proof of visible playback");
  expect(state.requests.filter(request => request.includes("/snapshot")).every(request => request.includes("include_urls=false"))).toBe(true);
});

test("inspection completion belongs to the latest target, including offline screens", async ({ page }) => {
  const state = await setup(page); state.hold(id(1)); state.hold(id(2));
  await page.goto("/schedule/new");
  await page.getByRole("button", { name: "Inspect current state for screen Screen 1", exact: true }).click();
  const latest = page.getByRole("button", { name: "Inspect current state for screen Screen 2", exact: true });
  await latest.click(); state.release(id(1));
  await expect(latest).toBeDisabled();
  state.release(id(2));
  await expect(latest).toBeEnabled();
  await expect(page.getByText("not confirmation of visible playback", { exact: false }).first()).toBeVisible();
  await page.getByRole("checkbox", { name: "Select screen Screen 2" }).check();
  await expect(page.getByText("Screens: Screen 2")).toBeVisible();
  state.denyTarget(id(1));
  await page.getByRole("button", { name: "View schedule timeline for screen Screen 1", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Access denied", { exact: true })).toBeVisible();
  await expect(page.getByText("Screens: Screen 2")).toBeVisible();
});

test("overlapping/empty groups retain explicit selection and unknown group time stays unknown", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/schedule/new");
  await page.getByRole("checkbox", { name: "Select screen Screen 1" }).check();
  await page.getByRole("checkbox", { name: "Select screen Screen 2" }).check();
  await page.getByRole("tab", { name: /Screen Groups/ }).click();
  await page.getByRole("checkbox", { name: "Select group Shared group" }).check();
  await page.getByRole("checkbox", { name: "Select group Empty group" }).check();
  await expect(page.getByText("2 screen(s)")).toBeVisible();
  await expect(page.getByText("2 group(s)")).toBeVisible();
  await page.getByRole("button", { name: "Inspect current state for group Shared group", exact: true }).click();
  await expect(page.getByText("Operational time unavailable", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "View schedule timeline for group Empty group", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("No timeline data is available");
  expect(state.requests.some(request => request.startsWith("POST "))).toBe(false);
});

test("creators without group-read permission can use screens without a denied group request", async ({ page }) => {
  const state = await setup(page, { groupAccess: false });
  await page.goto("/schedule/new");
  await expect(page.getByRole("checkbox", { name: "Select screen Screen 1" })).toBeVisible();
  await page.getByRole("tab", { name: /Screen Groups/ }).click();
  await expect(page.getByText("Screen Group read access is needed", { exact: false })).toBeVisible();
  expect(state.requests.some(request => request.includes("/screen-groups"))).toBe(false);
});

test("group-only creators do not read forbidden individual screens or invent member state", async ({ page }) => {
  const state = await setup(page, { screenAccess: false });
  await page.goto("/schedule/new");
  await expect(page.getByText("Screen read access is needed", { exact: false })).toBeVisible();
  await page.getByRole("tab", { name: /Screen Groups/ }).click();
  await page.getByRole("checkbox", { name: "Select group Shared group" }).check();
  await expect(page.getByText("1 group(s)")).toBeVisible();
  await expect(page.getByText("Member status unknown").first()).toBeVisible();
  expect(state.requests.filter(request => request.includes("/api/v1/screens"))).toEqual([]);
});

test("review resolves current document previews on demand and preserves both occurrence pages", async ({ page }) => {
  const state = await setup(page, { step: 5, failPreview: true });
  await page.goto("/schedule/new");
  await expect(page.getByRole("heading", { name: "Review schedule" })).toBeVisible();
  expect(state.requests.some(request => request.includes(`/media/${id(801)}`))).toBe(false);
  await page.getByText("Preview layout and item settings", { exact: true }).click();
  await expect(page.getByText("Current preview unavailable. The assignment has been preserved.").first()).toBeVisible();
  state.recoverPreview();
  await page.getByRole("button", { name: "Retry preview for Current document" }).first().click();
  await expect(page.getByRole("group", { name: "Preview Current document page 1", exact: true }).first().locator("canvas")).toHaveClass(/opacity-100/);
  await expect(page.getByRole("group", { name: "Preview Current document page 2", exact: true }).first().locator("canvas")).toHaveClass(/opacity-100/);
  await expect(page.getByText("The grid previews the first item in each slot.", { exact: false })).toBeVisible();
  expect(state.expiredPreviewRequests).toHaveLength(0);
  expect(state.requests.filter(request => request.startsWith("POST ")).every(request => request.includes("/schedule-reservations/preview"))).toBe(true);
});

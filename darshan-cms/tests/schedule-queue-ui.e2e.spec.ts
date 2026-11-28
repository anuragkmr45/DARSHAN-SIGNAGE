import { expect, test, type Page } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, testAuthorization, type TestCapability } from "./helpers/selfAuthorization";

const origin = "http://127.0.0.1:5173";
const actor = { id: ADMIN_TEST_USER_ID, email: "queue@example.invalid", role_id: ADMIN_TEST_ROLE_ID, role: "CUSTOM", department_id: null };
const reader: TestCapability[] = [{ action: "read", subject: "ScheduleRequest" }];
const creator: TestCapability[] = [
  ...reader,
  { action: "read", subject: "Layout" }, { action: "read", subject: "Media" }, { action: "read", subject: "Screen" },
  { action: "create", subject: "Presentation" }, { action: "update", subject: "Presentation" },
  { action: "create", subject: "Schedule" }, { action: "create", subject: "ScheduleItem" },
  { action: "create", subject: "ScheduleRequest" },
];
const requestItem = {
  id: "00000000-0000-4000-8000-000000000501", status: "PENDING", created_at: "2026-11-04T08:00:00Z",
  schedule: { id: "00000000-0000-4000-8000-000000000502", name: "Morning briefing", start_at: "2026-11-04T09:00:00Z", end_at: "2026-11-04T10:00:00Z" },
  screens: [{ id: "00000000-0000-4000-8000-000000000503", name: "Lobby screen" }],
};
const previewMedia = {
  id: "00000000-0000-4000-8000-000000000509",
  filename: "queue-preview.png",
  name: "Queue preview image",
  type: "IMAGE",
  status: "READY",
  source_content_type: "image/png",
};

async function setup(page: Page, grants: TestCapability[], options: { failReadsAfterTakeDown?: boolean; nullableTakeDownAudit?: boolean; listFails?: boolean; summaryFailsAfterSearch?: boolean; snapshotFails?: boolean; published?: boolean; initialStatus?: "APPROVED"; secondRequest?: boolean; holdPreflight?: boolean; targetMode?: "group" | "mixed"; groupFails?: boolean; approveFails?: boolean; approveCommitsBeforeFailure?: boolean; publishFails?: boolean; takeDownFails?: boolean; withdrawalOperation?: boolean; withdrawalEvidence?: boolean; mixedOutcomes?: boolean; repairLostResponse?: boolean; repairAllowed?: boolean; cancelFails?: boolean; cancelCommitsBeforeFailure?: boolean; mediaPreview?: boolean; mediaPreviewFails?: boolean } = {}) {
  let listFails = Boolean(options.listFails);
  let snapshotFails = Boolean(options.snapshotFails);
  let groupFails = Boolean(options.groupFails);
  let approveFails = Boolean(options.approveFails);
  let publishFails = Boolean(options.publishFails);
  let takeDownFails = Boolean(options.takeDownFails);
  let cancelFails = Boolean(options.cancelFails);
  let mediaPreviewFails = Boolean(options.mediaPreviewFails);
  let currentStatus = options.initialStatus ?? (options.published ? "PUBLISHED" : "PENDING");
  let releasePreflight: (() => void) | undefined;
  const requests: string[] = [];
  const repairKeys: string[] = [];
  const operationId = "00000000-0000-4000-8000-000000000510";
  let repairGeneration = 0;
  let operationReadDenied = false;
  await page.context().addCookies([
    { name: "access_token", value: "queue-qa-session", url: origin, httpOnly: true, sameSite: "Lax" },
    { name: "csrf_token", value: "queue-qa-csrf", url: origin, sameSite: "Lax" },
  ]);
  await page.route("**/config/app-config.json", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ cms: {
    environment: { name: "development", deploymentId: "qa", cmsId: "qa" },
    api: { baseUrl: new URL(route.request().url()).origin },
    realtime: { socketBaseUrl: new URL(route.request().url()).origin, socketTransports: ["websocket"] },
  } }) }));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    requests.push(`${method} ${path}${url.search}`);
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const operationBase = `/api/v1/schedule-requests/${requestItem.id}/playback-transitions`;
    if (operationReadDenied && method === "GET" && path.startsWith(operationBase)) return json({ error: { message: "Access revoked" } }, 403);
    const operation = { operation_id: operationId, authority_status: "WITHDRAWN", delivery_generation: repairGeneration,
      committed_at: "2026-11-28T09:00:00Z", actor_id: actor.id, reason: "Event canceled",
      allowed_actions: { reconcile: options.repairAllowed === false ? null : `${operationBase}/${operationId}/reconcile` } };
    if (path === operationBase && method === "GET") return json({ items: options.withdrawalEvidence ? [operation] : [], next_cursor: null });
    if (path === `${operationBase}/${operationId}` && method === "GET") return json({ ...operation,
      target_counts: { total: 2, confirmed: options.mixedOutcomes ? 1 : 0, missing: 0, pending: options.mixedOutcomes ? 1 : 2 }, restricted_in_page: options.mixedOutcomes ? 0 : 1, next_cursor: null,
      targets: [{ screen_id: requestItem.screens[0].id, name: "Lobby screen", status: options.mixedOutcomes ? "RENDERER_APPLIED" : "PENDING", required_revision: "9007199254740993" },
        options.mixedOutcomes ? { screen_id: "screen-offline", name: "Offline screen", status: "PENDING", required_revision: "9007199254740993" } : { screen_id: null, status: "RESTRICTED_OR_UNKNOWN", confirmed: false }] });
    if (path === `${operationBase}/${operationId}/reconcile` && method === "POST") {
      const key = route.request().headers()["idempotency-key"];
      const repeated = repairKeys.includes(key);
      repairKeys.push(key);
      if (!repeated) repairGeneration++;
      if (options.repairLostResponse && repairKeys.length === 1) return json({ error: { message: "Response lost after repair commit" } }, 503);
      return json({ operation_id: operationId, delivery_generation: repairGeneration, repeated });
    }
    if (path === "/api/v1/auth/me") return json(actor);
    if (path === "/api/v1/auth/authorization") return json(testAuthorization(actor, grants));
    if (path === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (path === "/api/v1/settings/branding") return json({ app_name: "DARSHAN CMS" });
    if (path === "/api/v1/schedule-requests/status-summary") {
      if (options.summaryFailsAfterSearch && url.searchParams.get("q")) return json({ error: { message: "Unavailable" } }, 503);
      const first = (status: string) => Number(currentStatus === status);
      const second = (status: string) => Number(Boolean(options.secondRequest && status === "APPROVED"));
      return json({ counts: { pending: first("PENDING"), approved: first("APPROVED") + second("APPROVED"), rejected: first("REJECTED"), cancelled: first("CANCELLED"), published: first("PUBLISHED"), taken_down: first("TAKEN_DOWN"), expired: 0 } });
    }
    if (path === "/api/v1/schedule-requests" && method === "GET") {
      if (listFails) return json({ error: { message: "Unavailable" } }, 503);
      const status = url.searchParams.get("status");
      const q = url.searchParams.get("q");
      const group = { id: "00000000-0000-4000-8000-000000000504", name: "East wing" };
      const items: Record<string, unknown>[] = status === currentStatus && !q
        ? [{ ...requestItem, status: currentStatus,
          ...(options.nullableTakeDownAudit ? { taken_down_at: "2026-11-01T01:00:00Z", takedown_reason: "Obsolete audit reason" } : {}),
          ...(options.mediaPreview ? { media: [previewMedia] } : {}),
          screens: options.targetMode === "group" ? [] : options.targetMode === "mixed"
            ? [...requestItem.screens, { id: "00000000-0000-4000-8000-000000000505", name: "Reception screen" }] : requestItem.screens,
          screen_groups: options.targetMode ? [group] : [],
        }] : [];
      if (options.secondRequest && status === "APPROVED" && !q) items.push({ ...requestItem, id: "00000000-0000-4000-8000-000000000508", status: "APPROVED", schedule: { ...requestItem.schedule, name: "Evening briefing" } });
      return json({ items, pagination: { page: 1, limit: 10, total: items.length } });
    }
    if (path === `/api/v1/schedule-requests/${requestItem.id}` && method === "GET") return json({
      ...requestItem,
      status: currentStatus,
      ...(options.mediaPreview ? { media: [previewMedia] } : {}),
    });
    if (path === `/api/v1/media/${previewMedia.id}` && method === "GET") return mediaPreviewFails
      ? json({ error: { message: "Preview service unavailable" } }, 503)
      : json({
        ...previewMedia,
        media_url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='18'%3E%3Crect width='32' height='18' fill='%23344D3F'/%3E%3C/svg%3E",
      });
    if (path === "/api/v1/schedules/display-preflight" && method === "POST") {
      if (options.holdPreflight) await new Promise<void>((resolve) => { releasePreflight = resolve; });
      return json({ compatible: true, issues: [] });
    }
    if (path === `/api/v1/schedule-requests/${requestItem.id}/reject` && method === "POST") {
      const payload = route.request().postDataJSON() as { comment?: string } | null;
      currentStatus = "REJECTED";
      return json({ id: requestItem.id, status: currentStatus, review_notes: payload?.comment ?? null });
    }
    if (path === `/api/v1/schedule-requests/${requestItem.id}/approve` && method === "POST") {
      if (approveFails) {
        if (options.approveCommitsBeforeFailure) currentStatus = "APPROVED";
        return json({ error: { message: "Service unavailable" } }, 503);
      }
      currentStatus = "APPROVED";
      return json({ id: requestItem.id, status: currentStatus });
    }
    if (path === `/api/v1/schedule-requests/${requestItem.id}/publish` && method === "POST") {
      if (publishFails) return json({ error: { message: "Service unavailable" } }, 503);
      currentStatus = "PUBLISHED";
      return json({ id: requestItem.id, status: currentStatus });
    }
    if (path === `/api/v1/schedule-requests/${requestItem.id}/cancel` && method === "POST") {
      if (cancelFails) {
        if (options.cancelCommitsBeforeFailure) currentStatus = "CANCELLED";
        return json({ error: { message: "Service unavailable" } }, 503);
      }
      currentStatus = "CANCELLED";
      return json({ id: requestItem.id, status: currentStatus, reservation_summary: { state: "CANCELLED" } });
    }
    if (path === `/api/v1/schedule-requests/${requestItem.id}/take-down` && method === "POST") {
      if (takeDownFails) return json({ error: { message: "Service unavailable" } }, 503);
      currentStatus = "TAKEN_DOWN";
      if (options.failReadsAfterTakeDown) listFails = true;
      return json({ ...(options.nullableTakeDownAudit ? { taken_down_at: null, taken_down_by: null, takedown_reason: null, reservation_summary: null } : {}), id: requestItem.id, status: currentStatus,
        message: "Published schedule removed from targeted screens.",
        ...(options.withdrawalOperation ? { operation_id: "00000000-0000-4000-8000-000000000510", authority_status: "WITHDRAWN" } : {}) });
    }
    if (path === "/api/v1/screen-groups/00000000-0000-4000-8000-000000000504" && method === "GET") return groupFails
      ? json({ error: { message: "Unavailable" } }, 503)
      : json({ id: "00000000-0000-4000-8000-000000000504", name: "East wing", screen_ids: [
        "00000000-0000-4000-8000-000000000506", "00000000-0000-4000-8000-000000000507",
      ] });
    if (path.includes("/snapshot") && method === "GET") return snapshotFails
      ? json({ error: { message: "Unavailable" } }, 503)
      : json({ snapshot: { schedule: { id: requestItem.schedule.id, items: [] } }, publish: null, media_urls: {}, media_assets: {} });
    return json({});
  });
  return { requests, repairKeys, denyOperationRead: () => { operationReadDenied = true; }, restoreList: () => { listFails = false; }, restoreSnapshot: () => { snapshotFails = false; }, restoreGroup: () => { groupFails = false; }, restoreApproval: () => { approveFails = false; }, restorePublish: () => { publishFails = false; }, restoreTakeDown: () => { takeDownFails = false; }, restoreCancel: () => { cancelFails = false; }, restoreMediaPreview: () => { mediaPreviewFails = false; }, releasePreflight: () => releasePreflight?.() };
}

test("request media Preview resolves the authorized media URL on demand", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "read", subject: "Media" }], { mediaPreview: true });
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("tab", { name: "Media" }).click();
  await page.getByRole("button", { name: "Preview" }).click();

  const dialog = page.getByRole("dialog", { name: "Queue preview image" });
  await expect(dialog.getByRole("img", { name: "Queue preview image" })).toBeVisible();
  expect(state.requests).toContain(`GET /api/v1/media/${previewMedia.id}`);
});

test("failed request media Preview explains the error and can be retried", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "read", subject: "Media" }], {
    mediaPreview: true,
    mediaPreviewFails: true,
  });
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("tab", { name: "Media" }).click();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByText("Preview unavailable", { exact: true })).toBeVisible();

  state.restoreMediaPreview();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("dialog", { name: "Queue preview image" }).getByRole("img", { name: "Queue preview image" })).toBeVisible();
  expect(state.requests.filter((request) => request === `GET /api/v1/media/${previewMedia.id}`)).toHaveLength(2);
});

test("pending request can be withdrawn only with update permission and a confirmation", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "update", subject: "ScheduleRequest" }]);
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Cancel Request" }).click();
  const dialog = page.getByRole("dialog", { name: "Cancel request" });
  await expect(dialog.getByText("held screen time", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "Keep request" }).click();
  expect(state.requests.filter(request => request.endsWith("/cancel") && request.startsWith("POST "))).toHaveLength(0);
  await page.getByRole("button", { name: "Cancel Request" }).click();
  await dialog.getByRole("button", { name: "Cancel request" }).click();
  await expect(page.getByRole("tab", { name: "Pending 0" })).toBeVisible();
  await page.getByRole("tab", { name: "Cancelled 1" }).click();
  await expect(page.getByRole("button", { name: "Open Morning briefing request details" })).toBeVisible();
  expect(state.requests.filter(request => request.endsWith("/cancel") && request.startsWith("POST "))).toHaveLength(1);
});

test("approved request remains available in Cancelled history after withdrawal", async ({ page }) => {
  await setup(page, [...reader, { action: "update", subject: "ScheduleRequest" }], { initialStatus: "APPROVED" });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Approved 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel Request" }).click();
  await page.getByRole("dialog", { name: "Cancel request" }).getByRole("button", { name: "Cancel request" }).click();
  await page.getByRole("tab", { name: "Cancelled 1" }).click();
  await expect(page.getByRole("button", { name: "Open Morning briefing request details" })).toBeVisible();
});

test("cancel uncertainty requires a reload and does not automatically send a second write", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "update", subject: "ScheduleRequest" }], { cancelFails: true, cancelCommitsBeforeFailure: true });
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Cancel Request" }).click();
  await page.getByRole("dialog", { name: "Cancel request" }).getByRole("button", { name: "Cancel request" }).click();
  await expect(page.getByText("The server may have completed the action.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Reload request" }).last().click();
  await expect(page.getByRole("button", { name: "Cancel Request" })).toHaveCount(0);
  expect(state.requests.filter(request => request.endsWith("/cancel") && request.startsWith("POST "))).toHaveLength(1);
});

test("a changed search hides old rows before the debounced result arrives", async ({ page }) => {
  await setup(page, [...reader, { action: "update", subject: "ScheduleRequest" }]);
  await page.goto("/schedule");
  const row = page.getByRole("button", { name: "Open Morning briefing request details" });
  await row.waitFor();
  await page.getByLabel("Search schedule requests").fill("missing");
  await expect(page.getByRole("status").getByText("Updating requests…")).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByText("No requests found")).toBeVisible();
});

test("read-only queue hides the incomplete creator action and direct URL explains access", async ({ page }) => {
  const state = await setup(page, reader);
  await page.goto("/schedule");
  await expect(page.getByRole("heading", { name: "Schedule Queue" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create Schedule" })).toHaveCount(0);
  await page.goto("/schedule/new");
  await expect(page.getByRole("heading", { name: "Schedule creation unavailable" })).toBeVisible();
  expect(state.requests.some((request) => request.startsWith("POST ") || request.startsWith("PUT "))).toBe(false);
});

test("list failure stays an error until Retry and a row opens from the keyboard", async ({ page }) => {
  const state = await setup(page, creator, { listFails: true });
  await page.goto("/schedule");
  await expect(page.getByText("Could not load schedule requests")).toBeVisible();
  await expect(page.getByText("No requests found")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create Schedule" })).toBeVisible();
  state.restoreList();
  await page.getByRole("button", { name: "Retry" }).click();
  const row = page.getByRole("button", { name: "Open Morning briefing request details" });
  await expect(row).toBeVisible();
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Close request details" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel Request" })).toHaveCount(0);
});

test("failed counts after a search do not reuse the previous filter totals", async ({ page }) => {
  await setup(page, reader, { summaryFailsAfterSearch: true });
  await page.goto("/schedule");
  await expect(page.getByRole("tab", { name: "Pending 1" })).toBeVisible();
  await page.getByLabel("Search schedule requests").fill("missing");
  await expect(page.getByText("Could not update status counts.", { exact: false })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Pending 0" })).toBeVisible();
  await expect(page.getByText("No requests found")).toBeVisible();
});

test("published snapshot wording does not claim player receipt", async ({ page }) => {
  const state = await setup(page, reader, { published: true, snapshotFails: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByText("This does not confirm the player received or displayed it.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry snapshot" })).toBeVisible();
  state.restoreSnapshot();
  await page.getByRole("button", { name: "Retry snapshot" }).click();
  await expect(page.getByText("No schedule items were returned for this device.")).toBeVisible();
});

test("group-only publish chooses a current member and recovers from a failed membership request", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "read", subject: "ScreenGroup" }], { published: true, targetMode: "group", groupFails: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByText("Could not load the group's current members.")).toBeVisible();
  expect(state.requests.some((request) => request.includes("/device/") && request.includes("/snapshot"))).toBe(false);
  state.restoreGroup();
  await page.getByRole("button", { name: "Retry group members" }).click();
  await expect(page.getByText("Group membership is current", { exact: false })).toBeVisible();
  expect(state.requests.some((request) => request.includes("/device/") && request.includes("/snapshot"))).toBe(false);
  await page.getByRole("combobox", { name: "Choose group Screen" }).click();
  await page.getByRole("option", { name: "Screen ···00000507" }).click();
  await expect.poll(() => state.requests.some((request) => request.includes("/device/00000000-0000-4000-8000-000000000507/snapshot"))).toBe(true);
});

test("multi-target publish requires a target and never silently chooses the first Screen", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "read", subject: "ScreenGroup" }], { published: true, targetMode: "mixed" });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByText("Choose a Screen above to inspect its current backend snapshot.")).toBeVisible();
  expect(state.requests.some((request) => request.includes("/device/") && request.includes("/snapshot"))).toBe(false);
  await page.getByRole("combobox", { name: "Choose snapshot target" }).click();
  await page.getByRole("option", { name: "Screen: Reception screen" }).click();
  await expect.poll(() => state.requests.some((request) => request.includes("/device/00000000-0000-4000-8000-000000000505/snapshot"))).toBe(true);
  await page.getByRole("combobox", { name: "Choose snapshot target" }).click();
  await page.getByRole("option", { name: "Group: East wing" }).click();
  await expect(page.getByText("Group membership is current", { exact: false })).toBeVisible();
  await expect(page.getByText("Choose a Screen above to inspect its current backend snapshot.")).toBeVisible();
  await page.getByRole("combobox", { name: "Choose group Screen" }).click();
  await page.getByRole("option", { name: "Screen ···00000506" }).click();
  await expect.poll(() => state.requests.some((request) => request.includes("/device/00000000-0000-4000-8000-000000000506/snapshot"))).toBe(true);
});

test("a request reader without Screen Group access sees no group membership", async ({ page }) => {
  const state = await setup(page, reader, { published: true, targetMode: "group" });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByText("Screen Group access is needed to inspect its current members.")).toBeVisible();
  expect(state.requests.some((request) => request.includes("/screen-groups/") || request.includes("/device/"))).toBe(false);
});

test("failed approval is sent once and keeps its note until the operator reloads", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "approve", subject: "ScheduleRequest" }], { approveFails: true });
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByPlaceholder("Add a note for this action").fill("Reviewed with facilities");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("The server may have completed the action.", { exact: false })).toBeVisible();
  await expect(page.getByPlaceholder("Add a note for this action")).toHaveValue("Reviewed with facilities");
  await expect(page.getByRole("button", { name: "Confirm" })).toBeDisabled();
  await page.waitForTimeout(1300);
  expect(state.requests.filter((request) => request.endsWith("/approve") && request.startsWith("POST "))).toHaveLength(1);
  state.restoreApproval();
  await page.getByRole("button", { name: "Reload request" }).last().click();
  await expect(page.getByRole("dialog", { name: "Approve request" })).toHaveCount(0);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => state.requests.filter((request) => request.endsWith("/approve") && request.startsWith("POST ")).length).toBe(2);
});

test("lost approval response after commit resolves to Approved without repeating the write", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "approve", subject: "ScheduleRequest" }], { approveFails: true, approveCommitsBeforeFailure: true });
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("The server may have completed the action.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Reload request" }).last().click();
  await page.getByRole("tab", { name: "Approved 1" }).click();
  await expect(page.getByRole("button", { name: "Open Morning briefing request details" })).toBeVisible();
  expect(state.requests.filter((request) => request.endsWith("/approve") && request.startsWith("POST "))).toHaveLength(1);
});

test("approve then publish failure does not repeat approval and can publish from Approved", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "approve", subject: "ScheduleRequest" }, { action: "publish", subject: "ScheduleRequest" }], { publishFails: true });
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Approve & Publish" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByLabel("Notifications (F8)").getByText("Approval was saved, but publishing failed.", { exact: false })).toBeVisible();
  await page.waitForTimeout(1300);
  expect(state.requests.filter((request) => request.endsWith("/approve") && request.startsWith("POST "))).toHaveLength(1);
  expect(state.requests.filter((request) => request.endsWith("/publish") && request.startsWith("POST "))).toHaveLength(1);
  state.restorePublish();
  await page.getByRole("tab", { name: "Approved 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect.poll(() => state.requests.filter((request) => request.endsWith("/publish") && request.startsWith("POST ")).length).toBe(2);
  expect(state.requests.filter((request) => request.endsWith("/approve") && request.startsWith("POST "))).toHaveLength(1);
});

for (const withdrawalOperation of [true, false]) test(`take-down reports saved authority without claiming player application (${withdrawalOperation ? "operation" : "legacy"} response)`, async ({ page }) => {
  const state = await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, withdrawalOperation });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  const notifications = page.getByLabel("Notifications (F8)");
  await expect(notifications.getByText("Withdrawal saved", { exact: true })).toBeVisible();
  await expect(notifications.getByText("Player confirmation has not been verified.", { exact: false })).toBeVisible();
  await expect(notifications.getByText("Published schedule removed from targeted screens.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Taken Down 1" })).toBeVisible();
  expect(state.requests.filter(request => request.startsWith("POST ") && request.endsWith("/take-down"))).toHaveLength(1);
});

test("withdrawal evidence keeps restricted targets unconfirmed and reuses a lost repair identity after navigation", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, withdrawalEvidence: true, repairLostResponse: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await page.getByRole("tab", { name: "Taken Down 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  const progress = page.getByRole("region", { name: "Withdrawal delivery progress" });
  await expect(progress.getByText("Lobby screen: Player confirmation pending")).toBeVisible();
  await expect(progress.getByText(/Restricted target: Restricted or unknown target/)).toBeVisible();
  await expect(progress.getByText(/renderer reports: 0/)).toBeVisible();
  await progress.getByRole("button", { name: "Reconcile delivery" }).click();
  await expect(progress.getByText(/Response lost after repair commit/)).toBeVisible();
  expect(state.repairKeys).toHaveLength(1);
  await page.getByRole("button", { name: "Close request details" }).click();
  await page.getByRole("tab", { name: "Taken Down 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await progress.getByRole("button", { name: "Reconcile delivery" }).click();
  await expect(progress.getByText(/Delivery repair accepted/)).toBeVisible();
  expect(state.repairKeys).toHaveLength(2);
  expect(state.repairKeys[1]).toBe(state.repairKeys[0]);
  await expect(progress.getByText(/delivery generation 1/)).toBeVisible();
  await expect(progress.getByText(/renderer reports: 0/)).toBeVisible();
  expect(state.requests.filter(request => request.startsWith("POST ") && request.endsWith("/take-down"))).toHaveLength(1);
});

test("withdrawal evidence respects backend repair permission independently of publish capability", async ({ page }) => {
  await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, withdrawalEvidence: true, repairAllowed: false });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await page.getByRole("tab", { name: "Taken Down 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  const progress = page.getByRole("region", { name: "Withdrawal delivery progress" });
  await expect(progress.getByText(/Targets: 2/)).toBeVisible();
  await expect(progress.getByRole("button", { name: "Reconcile delivery" })).toHaveCount(0);
});

test("a revoked evidence read hides cached targets and stale repair actions", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, withdrawalEvidence: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await page.getByRole("tab", { name: "Taken Down 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  const progress = page.getByRole("region", { name: "Withdrawal delivery progress" });
  await expect(progress.getByRole("button", { name: "Reconcile delivery" })).toBeVisible();
  state.denyOperationRead();
  await progress.getByRole("button", { name: "Refresh delivery evidence" }).click();
  await expect(progress.getByText("Delivery evidence unavailable. The saved withdrawal is unchanged.")).toBeVisible();
  await expect(progress.getByRole("button", { name: "Reconcile delivery" })).toHaveCount(0);
  await expect(progress.getByText("Lobby screen: Player confirmation pending")).toHaveCount(0);
  expect(state.repairKeys).toHaveLength(0);
});

test("take-down failure is sent once and requires reload before retry", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, takeDownFails: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByPlaceholder("Add an optional takedown note").fill("Window cancelled");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("The server may have completed the action.", { exact: false })).toBeVisible();
  await expect(page.getByPlaceholder("Add an optional takedown note")).toHaveValue("Window cancelled");
  await page.waitForTimeout(1300);
  expect(state.requests.filter((request) => request.endsWith("/take-down") && request.startsWith("POST "))).toHaveLength(1);
  state.restoreTakeDown();
  await page.getByRole("button", { name: "Reload request" }).last().click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => state.requests.filter((request) => request.endsWith("/take-down") && request.startsWith("POST ")).length).toBe(2);
});

test("a late display preflight cannot publish a request after the operator selects another", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { initialStatus: "APPROVED", secondRequest: true, holdPreflight: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Approved 2" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect.poll(() => state.requests.some((request) => request === "POST /api/v1/schedules/display-preflight")).toBe(true);
  await page.getByRole("button", { name: "Open Evening briefing request details" }).click();
  await expect(page.getByRole("heading", { name: "Evening briefing", level: 2 })).toBeVisible();
  state.releasePreflight();
  await page.waitForTimeout(300);
  expect(state.requests.some((request) => request.endsWith("/publish") && request.startsWith("POST "))).toBe(false);
  await expect(page.getByRole("dialog", { name: "Confirm letterboxing" })).toHaveCount(0);
});

test("queue controls and detail remain within phone, tablet and desktop widths", async ({ page }) => {
  await setup(page, creator);
  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/schedule");
    await expect(page.getByRole("button", { name: "Open Morning briefing request details" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (width !== 820) await page.screenshot({ path: `../qa-artifacts/evidence/product-ui-schedule-queue/${width}-list.png`, fullPage: true });
    if (width === 390) {
      await page.getByRole("button", { name: "Filters" }).click();
      await expect(page.getByLabel("From")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: "../qa-artifacts/evidence/product-ui-schedule-queue/390-filters.png", fullPage: true });
    }
  }
});

test("date filters use the displayed local day and reject reversed ranges", async ({ page }) => {
  const state = await setup(page, reader);
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByLabel("From").fill("2026-11-05");
  await page.getByLabel("To", { exact: true }).fill("2026-11-04");
  await expect(page.getByText("The From date must be on or before the To date.")).toBeVisible();
  await expect(page.getByText("Correct the date range to load requests.")).toBeVisible();
  await page.getByLabel("To", { exact: true }).fill("2026-11-06");
  const expectedStart = await page.evaluate(() => new Date("2026-11-05T00:00:00.000").toISOString());
  await expect.poll(() => state.requests.find((request) => request.startsWith("GET /api/v1/schedule-requests?") && new URL(request, origin).searchParams.get("date_from") === expectedStart)).toBeTruthy();
});


test("mixed renderer and pending evidence survives SPA navigation without claiming physical output", async ({ page }) => {
  await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, withdrawalEvidence: true, mixedOutcomes: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByRole("tab", { name: "Taken Down 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  const progress = page.getByRole("region", { name: "Withdrawal delivery progress" });
  await expect(progress.getByText("Lobby screen: Renderer application reported")).toBeVisible();
  await expect(progress.getByText("Offline screen: Player confirmation pending")).toBeVisible();
  await expect(progress.getByText(/renderer reports: 1 · pending: 1/)).toBeVisible();
  await expect(progress.getByText(/do not confirm physical display output/)).toBeVisible();
  await page.getByRole("button", { name: "Close request details" }).click();
  await page.getByRole("tab", { name: "Pending 0" }).click();
  await page.getByRole("tab", { name: "Taken Down 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(progress.getByText("Lobby screen: Renderer application reported")).toBeVisible();
  await expect(progress.getByText("Offline screen: Player confirmation pending")).toBeVisible();
  await expect(progress.getByText("Replacement readiness: not verified")).toHaveCount(2);
});

test("manage Schedule alone cannot enable request Publish or Take Down actions", async ({ page }) => {
  await setup(page, [...reader, { action: "manage", subject: "Schedule" }], { published: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByRole("button", { name: "Take Down Schedule" })).toBeDisabled();
});

test("a forbidden nested media preview preserves authorized request data and approval controls", async ({ page }) => {
  await setup(page, [...reader, { action: "approve", subject: "ScheduleRequest" }, { action: "read", subject: "Media" }], { mediaPreview: true });
  await page.route(`**/api/v1/media/${previewMedia.id}`, route => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { message: "Protected preview" } }) }));
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Media", exact: true }).click();
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByText("Preview unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Morning briefing", level: 2 })).toBeVisible();
  await expect(page.locator('img[src*="protected"]')).toHaveCount(0);
});

test("revocation after opening Take Down is denied once without fake success or automatic retry", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true });
  let attempts = 0;
  await page.route(`**/api/v1/schedule-requests/${requestItem.id}/take-down`, route => {
    attempts++;
    return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { message: "Permission revoked while dialog open" } }) });
  });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1" }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("Permission revoked while dialog open", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Withdrawal saved", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload request", exact: true })).toBeVisible();
  expect(attempts).toBe(1);
  expect(state.requests.filter(value => value.endsWith("/take-down"))).toHaveLength(0); // intercepted denial never reaches the success fixture
});


test("CMS-FRESH15 request Reject moves the row and server counts without reload", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "approve", subject: "ScheduleRequest" }]);
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  const summaryReads = state.requests.filter(value => value.startsWith("GET /api/v1/schedule-requests/status-summary")).length;
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Pending 0", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Rejected 1", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Morning briefing request details" })).toBeVisible();
  expect(state.requests.filter(value => value.endsWith("/reject") && value.startsWith("POST "))).toHaveLength(1);
  expect(state.requests.filter(value => value.startsWith("GET /api/v1/schedule-requests/status-summary")).length).toBeGreaterThan(summaryReads);
  expect(state.requests.some(value => value.startsWith("GET /api/v1/schedule-requests?") && value.includes("status=REJECTED"))).toBe(true);
});


test("committed Take Down separates failed refresh and retries reads without replaying write", async ({ page }) => {
  const state = await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, failReadsAfterTakeDown: true });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1", exact: true }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("Changes saved, but some views could not refresh.", { exact: true })).toBeVisible();
  expect(state.requests.filter(value => value === `POST /api/v1/schedule-requests/${requestItem.id}/take-down`)).toHaveLength(1);
  state.restoreList();
  await page.getByRole("button", { name: "Retry refresh", exact: true }).click();
  await expect(page.getByText("Changes saved, but some views could not refresh.", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "Taken Down 1", exact: true }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  await expect(page.getByText("Operation evidence is unavailable for this legacy withdrawal. Player confirmation is unknown.")).toBeVisible();
  expect(state.requests.filter(value => value === `POST /api/v1/schedule-requests/${requestItem.id}/take-down`)).toHaveLength(1);
});

for (const nullableTakeDownAudit of [false, true]) test(`Take Down respects ${nullableTakeDownAudit ? "explicit null" : "omitted legacy"} audit response without inventing evidence`, async ({ page }) => {
  await setup(page, [...reader, { action: "publish", subject: "ScheduleRequest" }], { published: true, failReadsAfterTakeDown: true, nullableTakeDownAudit });
  await page.goto("/schedule");
  await page.getByRole("tab", { name: "Published 1", exact: true }).click();
  await page.getByRole("button", { name: "Open Morning briefing request details" }).click();
  if (nullableTakeDownAudit) await expect(page.getByText("Reason: Obsolete audit reason", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Take Down Schedule" }).click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByLabel("Notifications (F8)").getByText("Withdrawal saved", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Taken down at:/)).toHaveCount(0);
  await expect(page.getByText("Reason: Obsolete audit reason", { exact: true })).toHaveCount(0);
});

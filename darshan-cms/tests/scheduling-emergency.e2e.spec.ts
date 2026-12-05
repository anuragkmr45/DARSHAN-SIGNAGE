import { expect, test, type Page, type Route } from "@playwright/test";
import { ADMIN_TEST_ROLE_ID, ADMIN_TEST_USER_ID, adminAuthorization } from "./helpers/selfAuthorization";

const adminUser = {
  id: ADMIN_TEST_USER_ID,
  email: "admin@darshan.local",
  first_name: "Admin",
  last_name: "User",
  role_id: ADMIN_TEST_ROLE_ID,
  role: "ADMIN",
};

const rolesPayload = {
  items: [
    {
      id: ADMIN_TEST_ROLE_ID,
      name: "ADMIN",
      description: "Administrator",
      permissions: {
        inherits: [],
        grants: [{ action: "manage", subject: "all" }],
      },
      is_system: true,
      created_at: "2026-03-14T00:00:00.000Z",
      updated_at: "2026-03-14T00:00:00.000Z",
    },
  ],
  page: 1,
  limit: 100,
  total: 1,
};

const layoutPayload = {
  items: [
    {
      id: "layout-1",
      name: "Lobby Layout",
      description: "Primary lobby layout",
      ownership: { scope: "DEPARTMENT", department_id: "ops", department_name: "Operations", creator: { id: "creator", display_name: "Long Department Administrator", status: "ACTIVE" } },
      aspect_ratio: "16:9",
      spec: {
        slots: [{ id: "main", x: 0, y: 0, w: 1, h: 1 }],
      },
      created_at: "2026-03-14T00:00:00.000Z",
      updated_at: "2026-03-14T00:00:00.000Z",
    },
  ],
  pagination: {
    page: 1,
    limit: 100,
    total: 1,
  },
};

const aspectRatioPayload = {
  items: [{ id: "screen-1", name: "Lobby Screen", aspect_ratio: "16:9", aspect_ratio_name: "Widescreen" }],
  defaults: [{ id: null, name: "Widescreen", aspect_ratio: "16:9", aspect_ratio_name: "Widescreen", is_fallback: true }],
};

const mediaPayload = {
  items: [
    {
      id: "media-1",
      name: "Hero Loop — WhatsApp Video 2026-12-02 at 08.48.11 with a very long original filename",
      filename: "hero-loop.mp4",
      type: "VIDEO",
      status: "READY",
      media_url: "https://cdn.example.com/hero-loop.mp4",
      duration_seconds: 15,
      ownership: {
        scope: "ORGANIZATION",
        department_id: null,
        department_name: null,
        creator: { id: "admin-user-id", display_name: "Admin User", status: "ACTIVE" },
      },
    },
    {
      id: "document-1",
      name: "Operations Handbook",
      filename: "operations-handbook.pdf",
      type: "DOCUMENT",
      status: "READY",
      content_type: "application/pdf",
      source_content_type: "application/pdf",
      media_url: "https://cdn.example.com/operations-handbook.pdf",
      page_count: 5,
      ownership: {
        scope: "DEPARTMENT",
        department_id: "operations-department",
        department_name: "Operations",
        creator: { id: "former-user", display_name: "Former User", status: "DELETED" },
      },
    },
  ],
  page: 1,
  limit: 100,
  total: 1,
};

const screensPayload = {
  items: [
    {
      id: "screen-1",
      name: "Lobby Screen",
      location: "Reception",
      status: "ACTIVE",
    },
  ],
  page: 1,
  limit: 100,
  total: 1,
};

const emptyScheduleRequestList = {
  items: [],
  pagination: {
    page: 1,
    limit: 10,
    total: 0,
  },
};

const login = async (page: Page) => {
  await page.goto("/login");
  await page.fill("#login-email", adminUser.email);
  await page.fill("#login-password", "LocalDev@123");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/dashboard/);
};

test.describe("Scheduling and emergency operator flow", () => {
  test("schedule creator reviews named targets, content and timing across viewports", async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    let capturedSchedulePayload: Record<string, unknown> | null = null;
    let capturedPresentationPayload: Record<string, unknown> | null = null;
    let capturedSlotPayload: { items?: Array<Record<string, unknown>> } | null = null;
    let reservationConflictOnReview = false;
    let malformedReservationPreview = false;
    let previewRequestCount = 0;
    let requestCreated = false;
    let queueReadBeforeCreate = false;

    await page.route("**/api/v1/**", async (route: Route) => {
      const url = new URL(route.request().url());
      const { pathname } = url;
      const method = route.request().method();

      if (pathname === "/api/v1/auth/login" && method === "POST") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            token: "cms-token",
            csrf_token: "csrf-token",
            user: adminUser,
          }),
        });
      }

      if (pathname === "/api/v1/auth/logout" && method === "POST") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
      }

      if (pathname === "/api/v1/auth/authorization" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(adminAuthorization(adminUser)) });
      }

      if (pathname === "/api/v1/roles" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rolesPayload) });
      }

      if (pathname === "/api/v1/notifications/unread-count" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_total: 0 }) });
      }

      if (pathname === "/api/v1/layouts" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(layoutPayload) });
      }

      if (pathname === "/api/v1/screens/aspect-ratios" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(aspectRatioPayload) });
      }

      if (pathname === "/api/v1/presentations" && method === "POST") {
        capturedPresentationPayload = route.request().postDataJSON() as Record<string, unknown>;
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            id: "presentation-1",
            name: "Lobby Layout",
            layout_id: "layout-1",
          }),
        });
      }

      if (pathname === "/api/v1/presentations/presentation-1/slots" && method === "PUT") {
        capturedSlotPayload = route.request().postDataJSON() as { items?: Array<Record<string, unknown>> };
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: capturedSlotPayload.items ?? [] }),
        });
      }

      if (pathname === "/api/v1/media" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mediaPayload) });
      }

      if (pathname === "/api/v1/screens" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(screensPayload) });
      }

      if (pathname === "/api/v1/screen-groups" && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: [], page: 1, limit: 100, total: 0 }),
        });
      }

      if (pathname === "/api/v1/screens/screen-1/snapshot" && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ snapshot: { schedule: { items: [] } }, emergency: null }),
        });
      }

      if (pathname === "/api/v1/schedule-reservations/preview" && method === "POST") {
        previewRequestCount += 1;
        if (malformedReservationPreview) {
          return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        }
        const conflictStart = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
        const conflictEnd = new Date(Date.now() + 49 * 60 * 60 * 1000).toISOString();
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            server_time: new Date().toISOString(),
            resolved_screen_ids: ["screen-1"],
            reservation_conflicts: reservationConflictOnReview ? [{
              screen_id: "screen-1", screen_name: "Lobby Screen", state: "HELD", owned_by_current_user: false,
              conflict_start_at: conflictStart, conflict_end_at: conflictEnd,
            }] : [],
          }),
        });
      }

      if (pathname === "/api/v1/schedule-requests/status-summary") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ pending: requestCreated ? 1 : 0, approved: 0, published: 0, taken_down: 0, rejected: 0, cancelled: 0 }) });
      if (pathname === "/api/v1/schedule-requests" && method === "POST") {
        requestCreated = true;
        return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ id: "request-1", schedule_id: "schedule-1", status: "PENDING" }) });
      }
      if (pathname === "/api/v1/schedule-requests" && method === "GET") {
        if (!requestCreated) queueReadBeforeCreate = true;
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: requestCreated ? [{ id: "request-1", status: "PENDING", created_at: new Date().toISOString(), schedule: { id: "schedule-1", ...capturedSchedulePayload }, screens: screensPayload.items }] : [], pagination: { page: 1, limit: 10, total: requestCreated ? 1 : 0 } }) });
      }

      if (pathname === "/api/v1/schedules" && method === "POST") {
        capturedSchedulePayload = route.request().postDataJSON() as Record<string, unknown>;
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            id: "schedule-1",
            name: capturedSchedulePayload.name,
            description: capturedSchedulePayload.description,
            timezone: capturedSchedulePayload.timezone,
            start_at: capturedSchedulePayload.start_at,
            end_at: capturedSchedulePayload.end_at,
          }),
        });
      }

      if (pathname === "/api/v1/schedules/schedule-1/items" && method === "POST") {
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            id: "schedule-item-1",
            schedule_id: "schedule-1",
            presentation_id: "presentation-1",
          }),
        });
      }

      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
    });

    await login(page);
    await page.getByRole("link", { name: "Schedule Queue", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Pending 0", exact: true })).toBeVisible();
    await expect.poll(() => queueReadBeforeCreate).toBe(true);
    await page.evaluate(() => { (window as any).__creatorSpa = "same-document"; });
    await page.getByRole("button", { name: "Create Schedule", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Create Schedule", exact: true })).toBeVisible({ timeout: 15_000 });

    const layoutCard = page.getByText("Lobby Layout", { exact: true }).locator("xpath=ancestor::div[contains(@class,'cursor-pointer')][1]");
    // Ownership/creator badges belong inside the card at narrow card widths.
    await expect(layoutCard.getByText("Operations owned", { exact: true })).toBeVisible();
    expect(await layoutCard.evaluate((card) => {
      const bounds = card.getBoundingClientRect();
      return Array.from(card.querySelectorAll("[class*='rounded-full']")).every((badge) => {
        const b = badge.getBoundingClientRect();
        return b.left >= bounds.left && b.right <= bounds.right;
      });
    })).toBe(true);
    await layoutCard.screenshot({ path: testInfo.outputPath("layout-card-badges.png") });
    await page.getByText("Lobby Layout", { exact: true }).click();
    await page.getByRole("button", { name: "Continue" }).click();

    await page.getByRole("button", { name: "Add Media", exact: true }).click();
    const picker = page.getByRole("dialog");
    await expect(picker.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    const pickerClose = await picker.getByRole("button", { name: "Close", exact: true }).boundingBox();
    const pickerUpload = await picker.getByRole("button", { name: "Upload Media", exact: true }).boundingBox();
    expect(pickerUpload!.x + pickerUpload!.width).toBeLessThanOrEqual(pickerClose!.x);
    await picker.screenshot({ path: testInfo.outputPath("media-picker-single-close.png") });
    await page.keyboard.press("Escape");
    await expect(picker).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Add Media", exact: true })).toBeFocused();
    await page.getByRole("button", { name: "Add Media", exact: true }).click();
    await expect(page.getByText("Organization owned", { exact: true })).toBeVisible();
    await expect(page.getByText("Operations owned", { exact: true })).toBeVisible();
    await expect(page.getByText("Created by Former User (Deleted)", { exact: true })).toBeVisible();
    await expect(page.getByText(/former-user@/i)).toHaveCount(0);
    await page.getByRole("dialog").getByText("Hero Loop — WhatsApp Video 2026-12-02 at 08.48.11 with a very long original filename", { exact: true }).click();
    await page.getByText("Loop video Off", { exact: true }).click();
    await expect(page.getByText("Loop video On", { exact: true })).toBeVisible();
    for (const width of [1280, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const assigned = page.getByLabel("Assigned slot media");
      expect(await assigned.evaluate((panel) => {
        const bounds = panel.getBoundingClientRect();
        return Array.from(panel.querySelectorAll("input,button,[role='combobox']")).every((control) => {
          const b = control.getBoundingClientRect();
          return b.left >= bounds.left - 1 && b.right <= bounds.right + 1;
        });
      })).toBe(true);
      await assigned.screenshot({ path: testInfo.outputPath(`assigned-media-${width}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.getByRole("button", { name: "Add Media", exact: true }).click();
    await page.getByRole("dialog").getByText("Operations Handbook", { exact: true }).click();
    const firstDocumentPage = page.getByLabel("Page for Operations Handbook");
    await firstDocumentPage.fill("6");
    await expect(firstDocumentPage).toHaveValue("6");
    await expect(firstDocumentPage).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Enter a whole page number from 1 to 5.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
    await firstDocumentPage.fill("2");
    await expect(firstDocumentPage).toHaveAttribute("aria-invalid", "false");
    await page.getByRole("button", { name: "Add Media", exact: true }).click();
    await page.getByRole("dialog").getByText("Operations Handbook", { exact: true }).click();
    await page.getByLabel("Page for Operations Handbook").nth(1).fill("5");
    await expect(page.getByText("Page 2 of 5", { exact: true })).toBeVisible();
    await expect(page.getByText("Page 5 of 5", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => capturedSlotPayload?.items?.length).toBe(3);
    expect(capturedSlotPayload?.items?.find((item) => item.media_id === "media-1")?.loop_enabled).toBe(true);
    expect(
      capturedSlotPayload?.items
        ?.filter((item) => item.media_id === "document-1")
        .map((item) => item.page_number),
    ).toEqual([2, 5]);

    await page.getByText("Lobby Screen", { exact: true }).click();
    await page.getByRole("button", { name: "Continue" }).click();

    await page.fill("#schedule-name", "Lobby Morning");
    await page.getByLabel("Schedule timezone").click();
    await page.getByRole("option", { name: "Asia/Kolkata" }).click();
    const futureStart = new Date(Date.now() + 48 * 60 * 60 * 1000);
    futureStart.setHours(9, 0, 0, 0);
    const futureEnd = new Date(futureStart.getTime() + 9 * 60 * 60 * 1000);
    const localDateTime = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    await page.fill("#start-at", localDateTime(futureStart));
    await page.fill("#end-at", localDateTime(futureEnd));
    await page.getByRole("button", { name: "Continue" }).click();

    const summary = page.getByRole("region", { name: "Schedule summary" });
    await expect(summary.getByText("Lobby Morning", { exact: true })).toBeVisible();
    await expect(summary.getByText("Lobby Screen", { exact: true })).toBeVisible();
    await expect(summary.getByText(/Recorded audit timezone: Asia\/Kolkata/)).toBeVisible();
    reservationConflictOnReview = true;
    const previewRequestsBeforeRecheck = previewRequestCount;
    await page.getByRole("button", { name: "Check availability again" }).click();
    await expect.poll(() => previewRequestCount).toBeGreaterThan(previewRequestsBeforeRecheck);
    await expect(page.getByRole("alert").getByText(/Lobby Screen already has a held reservation/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit for Approval" })).toBeDisabled();
    reservationConflictOnReview = false;
    await page.getByRole("button", { name: "Check availability again" }).click();
    await expect(page.getByRole("button", { name: "Submit for Approval" })).toBeEnabled();
    malformedReservationPreview = true;
    await page.getByRole("button", { name: "Check availability again" }).click();
    await expect(page.getByRole("alert").getByText("Unable to verify reservation conflicts. Please try again.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit for Approval" })).toBeDisabled();
    malformedReservationPreview = false;
    await page.getByRole("button", { name: "Check availability again" }).click();
    await expect(page.getByRole("button", { name: "Submit for Approval" })).toBeEnabled();
    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator("main").evaluate((main) => { main.scrollTop = 0; });
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(summary).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`schedule-review-${width}.png`), fullPage: true });
    }
    await page.getByText("Preview layout and item settings").click();
    await expect(page.getByText("Page 2 of 5", { exact: true })).toBeVisible();
    await expect(page.getByText("Page 5 of 5", { exact: true })).toBeVisible();
    await expect(page.getByText("Loop On", { exact: true }).first()).toBeVisible();
    expect(capturedSchedulePayload).not.toBeNull();
    expect(capturedPresentationPayload?.scope_to_layout).toBe(true);
    expect(capturedSchedulePayload?.scope_to_presentation_id).toBe("presentation-1");
    expect(capturedSchedulePayload?.timezone).toBe("Asia/Kolkata");
    await page.getByRole("button", { name: "Submit for Approval", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Pending 1", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open Lobby Morning request details" })).toBeVisible();
    expect(requestCreated).toBe(true);
    expect(await page.evaluate(() => (window as any).__creatorSpa)).toBe("same-document");
  });

  test("emergency modal triggers and clears audited emergencies without native randomUUID", async ({ page }) => {
    await page.addInitScript(() => {
      // Exercise the browser UUID implementation as on an HTTP LAN origin.
      Object.defineProperty(window.crypto, "randomUUID", { value: undefined, configurable: true });
    });

    const state = {
      activeEmergencies: [
        {
          id: "emergency-1",
          message: "Lift outage advisory",
          severity: "HIGH",
          created_at: "2026-03-14T10:00:00.000Z",
          triggered_at: "2026-03-14T10:00:00.000Z",
          cleared_at: null,
          target_all: false,
          scope: "GROUP",
          screen_group_ids: ["group-1"],
          screen_ids: [],
          audit_note: "Ops escalation",
          is_active: true,
        },
      ],
    };

    let capturedTriggerPayload: Record<string, unknown> | null = null;
    let capturedIdempotencyKey: string | undefined;
    let capturedClearPayload: Record<string, unknown> | null = null;

    await page.route("**/api/v1/**", async (route: Route) => {
      const url = new URL(route.request().url());
      const { pathname } = url;
      const method = route.request().method();

      if (pathname === "/api/v1/auth/login" && method === "POST") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            token: "cms-token",
            csrf_token: "csrf-token",
            user: adminUser,
          }),
        });
      }

      if (pathname === "/api/v1/auth/logout" && method === "POST") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
      }

      if (pathname === "/api/v1/auth/authorization" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(adminAuthorization(adminUser)) });
      }

      if (pathname === "/api/v1/roles" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rolesPayload) });
      }

      if (pathname === "/api/v1/notifications/unread-count" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_total: 0 }) });
      }

      if (pathname === "/api/v1/schedule-requests/status-summary" && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ counts: { pending: 0, approved: 0, rejected: 0, published: 0, expired: 0 } }),
        });
      }

      if (pathname === "/api/v1/schedule-requests" && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(emptyScheduleRequestList),
        });
      }

      if (pathname === "/api/v1/emergency/status" && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            active: state.activeEmergencies.length > 0,
            active_count: state.activeEmergencies.length,
            emergency: state.activeEmergencies[0] ?? null,
            active_emergencies: state.activeEmergencies,
          }),
        });
      }

      if (pathname === "/api/v1/media" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mediaPayload) });
      }

      if (pathname === "/api/v1/screens" && method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(screensPayload) });
      }

      if (pathname === "/api/v1/screen-groups" && method === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [
              {
                id: "group-1",
                name: "Reception Group",
                description: "Lobby and reception screens",
                screen_ids: ["screen-1"],
              },
            ],
            page: 1,
            limit: 100,
            total: 1,
          }),
        });
      }

      if (pathname === "/api/v1/emergency/trigger" && method === "POST") {
        capturedTriggerPayload = route.request().postDataJSON() as Record<string, unknown>;
        capturedIdempotencyKey = route.request().headers()["idempotency-key"];
        const created = {
          id: "emergency-2",
          message: String(capturedTriggerPayload.message ?? ""),
          severity: capturedTriggerPayload.severity ?? "CRITICAL",
          created_at: "2026-03-14T11:00:00.000Z",
          triggered_at: "2026-03-14T11:00:00.000Z",
          cleared_at: null,
          target_all: Boolean(capturedTriggerPayload.target_all),
          scope: "GLOBAL",
          screen_group_ids: [],
          screen_ids: [],
          audit_note: capturedTriggerPayload.audit_note ?? null,
          expires_at: capturedTriggerPayload.expires_at ?? null,
          is_active: true,
        };
        state.activeEmergencies = [created, ...state.activeEmergencies];
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            active: true,
            active_count: state.activeEmergencies.length,
            emergency: state.activeEmergencies[0],
            active_emergencies: state.activeEmergencies,
          }),
        });
      }

      if (pathname === "/api/v1/emergency/emergency-1/clear" && method === "POST") {
        capturedClearPayload = route.request().postDataJSON() as Record<string, unknown>;
        state.activeEmergencies = state.activeEmergencies.filter((entry) => entry.id !== "emergency-1");
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "emergency-1",
            cleared_at: "2026-03-14T11:05:00.000Z",
            clear_reason: capturedClearPayload.clear_reason,
          }),
        });
      }

      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
    });

    await login(page);
    await page.goto("/schedule");

    await page.getByRole("button", { name: /emergency takeover/i }).click();

    const dialog = page.getByRole("dialog", { name: /emergency takeover/i });
    await expect(dialog.getByText("Lift outage advisory")).toBeVisible();

    await dialog.getByRole("button", { name: /^clear$/i }).click();
    await dialog.locator("#clear-reason-emergency-1").fill("Incident resolved");
    await dialog.getByRole("button", { name: /confirm clear/i }).click();
    await expect.poll(() => capturedClearPayload?.clear_reason).toBe("Incident resolved");

    await dialog.locator("#emergency-message").fill("Evacuate immediately");
    await dialog.getByLabel("Emergency severity").click();
    await page.getByRole("option", { name: "CRITICAL" }).click();
    await dialog.locator("#emergency-audit-note").fill("Fire drill initiated by facilities");
    await dialog.locator("#emergency-expires-at").fill("2026-03-14T18:00");
    await dialog.getByLabel("Emergency scope").click();
    await page.getByRole("option", { name: "All screens" }).click();
    await expect(dialog.getByText("System-wide override")).toBeVisible();
    await dialog.getByLabel("Emergency scope").click();
    await page.getByRole("option", { name: "Screen groups" }).click();
    await dialog.getByText("Reception Group", { exact: true }).click();
    await dialog.getByRole("button", { name: /activate emergency/i }).click();

    await expect.poll(() => capturedTriggerPayload).not.toBeNull();
    expect(await page.evaluate(() => typeof window.crypto.randomUUID)).toBe("undefined");
    expect(capturedIdempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(capturedTriggerPayload?.screen_group_ids).toEqual(["group-1"]);
    expect(capturedTriggerPayload?.severity).toBe("CRITICAL");
    expect(capturedTriggerPayload?.audit_note).toBe("Fire drill initiated by facilities");
    expect(typeof capturedTriggerPayload?.expires_at).toBe("string");
    await expect(dialog.getByText("Evacuate immediately")).toBeVisible();
  });
});

import { expect, test, type Page, type Route } from "@playwright/test";

type ScreenRecord = {
  id: string;
  can_update?: boolean;
  aspect_ratio?: string;
  name: string;
  location?: string | null;
  status: string;
  health_state?: string;
  health_reason?: string | null;
  auth_diagnostics?: {
    state?: string;
    reason?: string;
  } | null;
  active_pairing?: {
    id?: string;
    mode?: string | null;
    confirmed?: boolean;
    expires_at?: string | null;
  } | null;
  last_heartbeat_at?: string | null;
  active_items?: unknown[];
  upcoming_items?: unknown[];
  publish?: { schedule_name?: string };
  playback?: {
    source?: string;
    current_media_id?: string | null;
    current_media?: { id: string; name: string } | null;
    heartbeat_received_at?: string | null;
  };
};

type MockState = {
  screens: ScreenRecord[];
  groups: Array<{ id: string; name: string; screen_ids?: string[] }>;
  pairings: Array<Record<string, unknown>>;
  recoveryByDeviceId: Record<string, unknown>;
  confirmModeByCode: Record<string, "PAIRING" | "RECOVERY">;
  screenDeleteBlocked?: boolean;
  groupDeleteBlocked?: boolean;
  groupReadUnavailable?: boolean;
  availableReadUnavailable?: boolean;
  groupCreateBodies?: Array<{ name: string; screen_ids?: string[] }>;
  groupUpdateBodies?: Array<{ screen_ids?: string[] }>;
  observabilityScrapeStatus?: "up" | "unconfigured" | "unavailable";
  observabilityMetricsSource?: "prometheus" | "backend_heartbeat";
  grafanaEmbed?: boolean;
  grafanaAuthenticated?: boolean;
  pairingHealthUnavailable?: boolean;
  fleetSummaryUnavailable?: boolean;
  orphanPairingDeviceId?: string;
  capabilities?: Array<{ action: string; subject: string }>;
  displayProfile?: boolean;
  nowPlayingOverride?: Record<string, unknown>;
  availabilityOverride?: Record<string, unknown>;
  holdScreenSave?: boolean;
  releaseScreenSave?: () => void;
  screenSaveBodies?: Array<{ name: string; location?: string }>;
};

const adminUser = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@darshan.local",
  first_name: "Admin",
  last_name: "User",
  role_id: "00000000-0000-4000-8000-000000000002",
  role: "ADMIN",
};

const rolesPayload = {
  items: [
    {
      id: "00000000-0000-4000-8000-000000000002",
      name: "ADMIN",
      description: "Administrator",
      permissions: {
        inherits: [],
        grants: [{ action: "manage", subject: "all" }],
      },
      is_system: true,
      created_at: "2026-03-12T00:00:00.000Z",
      updated_at: "2026-03-12T00:00:00.000Z",
    },
  ],
  page: 1,
  limit: 100,
  total: 1,
};

const permissionActions = ["create", "read", "update", "delete", "manage", "approve", "publish"];
const permissionSubjects = [
  "User", "Department", "Media", "Layout", "Presentation", "Schedule", "ScheduleItem",
  "ScheduleRequest", "LiveBroadcast", "Screen", "ScreenGroup", "Notification", "AuditLog",
  "DevicePairing", "Emergency", "EmergencyType", "ApiKey", "Webhook",
  "OrgSettings", "Conversation", "ProofOfPlay", "Dashboard", "Report", "Role", "all",
];
const authorizationPayload = {
  version: 1,
  user_id: adminUser.id,
  role: { id: adminUser.role_id, name: adminUser.role },
  department_id: null,
  department_ids: [],
  capabilities: permissionActions.flatMap((action) => permissionSubjects.map((subject) => ({ action, subject }))),
};

const login = async (page: Page) => {
  await page.addInitScript((user) => {
    window.sessionStorage.setItem(
      "persist:darshan",
      JSON.stringify({
        auth: JSON.stringify({
          token: "cms-token",
          user,
          csrfToken: "csrf-token",
        }),
        _persist: JSON.stringify({
          version: 1,
          rehydrated: true,
        }),
      }),
    );
    document.cookie = "csrf_token=csrf-token; path=/";
  }, adminUser);
  await page.goto("/dashboard");
  await page.waitForURL(/\/dashboard/);
};

const openScreensPage = async (page: Page) => {
  await page.goto("/screens");
  // Screens is a route-level lazy chunk. A direct navigation must wait for its
  // actual UI, not merely for the document navigation to finish.
  await expect(page.locator("main").getByRole("heading", { name: "Screens", exact: true })).toBeVisible({ timeout: 15_000 });
};

const installApiMocks = async (page: Page, state: MockState) => {
  await page.route("**/grafana/api/health", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ database: "ok" }),
  }));
  await page.route("**/grafana/login", (route) => route.fulfill({ status: 200, body: "Grafana login" }));
  await page.route("**/grafana/api/user", (route) => route.fulfill({ status: state.grafanaAuthenticated === false ? 401 : 200, contentType: "application/json", body: state.grafanaAuthenticated === false ? "{}" : '{"id":1}' }));
  await page.route("**/grafana/d/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>Grafana trends</body></html>" }));
  await page.route("**/api/v1/**", async (route: Route) => {
    const url = new URL(route.request().url());
    const { pathname, searchParams } = url;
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
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...authorizationPayload,
          capabilities: state.capabilities ?? authorizationPayload.capabilities,
        }),
      });
    }

    if (pathname === "/api/v1/roles" && method === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(rolesPayload) });
    }

    if (pathname === "/api/v1/notifications/unread-count" && method === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unread_total: 0 }) });
    }

    if (pathname === "/api/v1/settings/branding" && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          app_name: "DARSHAN CMS",
          logo_media_id: null,
          icon_media_id: null,
          favicon_media_id: null,
          logo_url: null,
          icon_url: null,
          favicon_url: null,
        }),
      });
    }

    if (pathname === "/api/v1/settings/appearance" && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          theme_mode: "light",
          accent_preset: "amber",
          sidebar_mode: "expanded",
        }),
      });
    }

    // The screens workspace uses paginated summary endpoints. Keep these
    // fixtures aligned with the production client.
    if (pathname === "/api/v1/screens/summary" && method === "GET") {
      if (state.fleetSummaryUnavailable) {
        return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          server_time: "2026-03-12T12:00:00.000Z",
          total: state.screens.length,
          online: state.screens.filter((screen) => screen.health_state === "ONLINE").length,
          recovery: state.screens.filter((screen) => screen.health_state === "RECOVERY_REQUIRED").length,
          stale: state.screens.filter((screen) => screen.health_state === "STALE").length,
          offline: state.screens.filter((screen) => screen.health_state === "OFFLINE").length,
          error: state.screens.filter((screen) => screen.health_state === "ERROR").length,
        }),
      });
    }

    if (pathname === "/api/v1/screens" && method === "GET") {
      const pageNum = Number(searchParams.get("page") || 1);
      const limit = Number(searchParams.get("limit") || 100);
      const search = (searchParams.get("q") || "").toLowerCase();
      const health = searchParams.get("health");
      const matchingScreens = state.screens.filter((screen) =>
        (!search || screen.name.toLowerCase().includes(search)) && (!health || screen.health_state === health)
      );
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          server_time: "2026-03-12T12:00:00.000Z",
          items: matchingScreens.slice((pageNum - 1) * limit, pageNum * limit),
          pagination: { page: pageNum, limit, total: matchingScreens.length },
        }),
      });
    }

    if (pathname === "/api/v1/screen-groups/available-screens" && method === "GET") {
      if (state.availableReadUnavailable) {
        return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) });
      }
      const pageNum = Number(searchParams.get("page") || 1);
      const limit = Number(searchParams.get("limit") || 20);
      const groupId = searchParams.get("group_id");
      const search = (searchParams.get("q") || "").toLowerCase();
      const matchingScreens = state.screens.filter((screen) => {
        const memberships = state.groups.filter((group) => group.screen_ids?.includes(screen.id));
        return (memberships.length === 0 || memberships.some((group) => group.id === groupId))
          && (!search || [screen.name, screen.location, screen.id].some((part) => part?.toLowerCase().includes(search)));
      });
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({
          items: matchingScreens.slice((pageNum - 1) * limit, pageNum * limit),
          pagination: { page: pageNum, limit, total: matchingScreens.length },
        }),
      });
    }

    if (pathname === "/api/v1/screen-groups" && method === "POST") {
      const body = route.request().postDataJSON() as { name: string; screen_ids?: string[] };
      state.groupCreateBodies?.push(body);
      const group = { id: `group-${state.groups.length + 1}`, name: body.name, screen_ids: body.screen_ids ?? [] };
      state.groups.push(group);
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(group) });
    }

    if (pathname === "/api/v1/screen-groups" && method === "GET") {
      const pageNum = Number(searchParams.get("page") || 1);
      const limit = Number(searchParams.get("limit") || 100);
      const search = (searchParams.get("q") || "").toLowerCase();
      const matchingGroups = state.groups.filter((group) => !search || group.name.toLowerCase().includes(search));
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          server_time: "2026-03-12T12:00:00.000Z",
          items: matchingGroups.slice((pageNum - 1) * limit, pageNum * limit),
          pagination: { page: pageNum, limit, total: matchingGroups.length },
        }),
      });
    }

    if (/^\/api\/v1\/screen-groups\/[^/]+$/.test(pathname) && method === "GET") {
      if (state.groupReadUnavailable) {
        return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) });
      }
      const group = state.groups.find((entry) => entry.id === pathname.split("/").pop());
      return route.fulfill({ status: group ? 200 : 404, contentType: "application/json", body: JSON.stringify(group ?? { error: { code: "NOT_FOUND", message: "Group not found" } }) });
    }

    if (/^\/api\/v1\/screen-groups\/[^/]+$/.test(pathname) && method === "PATCH") {
      const body = route.request().postDataJSON() as { name?: string; screen_ids?: string[] };
      state.groupUpdateBodies?.push(body);
      const group = state.groups.find((entry) => entry.id === pathname.split("/").pop());
      if (group) {
        group.name = body.name ?? group.name;
        if (body.screen_ids) group.screen_ids = body.screen_ids;
      }
      return route.fulfill({ status: group ? 200 : 404, contentType: "application/json", body: JSON.stringify(group ?? {}) });
    }

    if (/^\/api\/v1\/screens\/[^/]+$/.test(pathname) && method === "PATCH") {
      const screen = state.screens.find(entry => entry.id === pathname.split("/").pop());
      const payload = route.request().postDataJSON() as { name: string; location?: string };
      (state.screenSaveBodies ??= []).push(payload);
      if (state.holdScreenSave) await new Promise<void>(resolve => { state.releaseScreenSave = resolve; });
      if (screen) Object.assign(screen, { ...payload, name: payload.name.trim().toUpperCase(), location: "Server Hall" });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(screen) });
    }

    if (/^\/api\/v1\/screens\/[^/]+$/.test(pathname) && method === "GET") {
      const screenId = pathname.split("/").pop()!;
      const screen = state.screens.find((entry) => entry.id === screenId);
      return route.fulfill({
        status: screen ? 200 : 404,
        contentType: "application/json",
        body: JSON.stringify(
          screen ? { ...screen, can_update: screen.can_update ?? true } : {
            error: { message: "Screen not found" },
          },
        ),
      });
    }

    if (/^\/api\/v1\/screens\/[^/]+\/status$/.test(pathname) && method === "GET") {
      const screenId = pathname.split("/")[4]!;
      const screen = state.screens.find((entry) => entry.id === screenId);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: screenId,
          name: screen?.name ?? "Unknown Screen",
          status: screen?.status ?? "ACTIVE",
          health_state: screen?.health_state ?? "ONLINE",
          health_reason: screen?.health_reason ?? null,
          last_heartbeat_at: screen?.last_heartbeat_at ?? "2026-03-12T11:59:00.000Z",
          latest_heartbeat: {
            id: `heartbeat-${screenId}`,
            status: "ONLINE",
            created_at: "2026-03-12T11:59:00.000Z",
            payload: {
              cpu_usage: 14.2,
              memory_total_mb: 4096,
              memory_used_mb: 1024,
            },
          },
        }),
      });
    }

    if (/^\/api\/v1\/screens\/[^/]+\/display-state$/.test(pathname) && method === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        screen_id: pathname.split("/")[4], desired_selection: { mode: "PRIMARY", preferred_key: null },
        selection_version: 0, active_display_key: null, placement: "UNVERIFIED", profile_revision: 1,
        observed_at: null, profile: state.displayProfile ? {
          selection: { mode: "PRIMARY", fallback_used: false, fallback_reason: null },
          output: null, inventory: [], viewport: null,
        } : null,
      }) });
    }

    if (/^\/api\/v1\/screens\/[^/]+\/now-playing$/.test(pathname) && method === "GET") {
      const screenId = pathname.split("/")[4]!;
      const screen = state.screens.find((entry) => entry.id === screenId);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          server_time: "2026-03-12T12:00:00.000Z",
          screen_id: screenId,
          status: screen?.status ?? "ACTIVE",
          health_state: screen?.health_state ?? "ONLINE",
          health_reason: screen?.health_reason ?? null,
          auth_diagnostics: screen?.auth_diagnostics ?? null,
          active_pairing: screen?.active_pairing ?? null,
          last_heartbeat_at: screen?.last_heartbeat_at ?? "2026-03-12T11:59:00.000Z",
          active_item_summaries: [],
          upcoming_item_summaries: [],
          playback: {
            source: "HEARTBEAT",
            current_media_id: null,
          },
          preview: null,
          ...state.nowPlayingOverride,
        }),
      });
    }

    if (/^\/api\/v1\/screens\/[^/]+\/availability$/.test(pathname) && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          is_available_now: true,
          booked_until: null,
          current_item_summaries: [],
          current_items: [],
          next_item_summary: null,
          publish: null,
          ...state.availabilityOverride,
        }),
      });
    }

    if (/^\/api\/v1\/screens\/[^/]+\/snapshot$/.test(pathname) && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preview: null,
        }),
      });
    }

    if (/^\/api\/v1\/observability\/screens\/[^/]+$/.test(pathname) && method === "GET") {
      const screenId = pathname.split("/").pop()!;
      const screen = state.screens.find((entry) => entry.id === screenId);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          generated_at: "2026-03-12T12:00:00.000Z",
          screen: {
            id: screenId,
            name: screen?.name ?? "Unknown Screen",
            status: screen?.status ?? "ACTIVE",
            health_state: screen?.health_state ?? "ONLINE",
            health_reason: screen?.health_reason ?? null,
            last_backend_heartbeat_at: screen?.last_heartbeat_at ?? "2026-03-12T11:59:00.000Z",
          },
          player_scrape: {
            configured: state.observabilityScrapeStatus === undefined || state.observabilityScrapeStatus === "up",
            status: state.observabilityScrapeStatus ?? "up",
            last_successful_player_heartbeat_at: "2026-03-12T11:59:30.000Z",
          },
          latest_player_metrics_source: state.observabilityMetricsSource ?? "prometheus",
          latest_player_metrics_observed_at: "2026-03-12T11:59:30.000Z",
          latest_player_metrics: {
            cpu_percent: 12.5,
            memory_used_bytes: 1073741824,
            memory_total_bytes: 4294967296,
            disk_used_bytes: 21474836480,
            disk_total_bytes: 68719476736,
            temperature_celsius: 41.2,
            battery_percent: null,
            power_connected: true,
            request_queue_items: 2,
            request_queue_oldest_age_seconds: 18,
            cache_used_bytes: 1073741824,
            cache_total_bytes: 2147483648,
            last_schedule_sync_at: "2026-03-12T11:58:00.000Z",
            display_count: 1,
          },
          latest_backend_telemetry: {
            cpu_usage: 14.2,
            memory_used_mb: 1024,
            hostname: "lobby-player",
            player_version: "1.0.0",
          },
          grafana: {
            enabled: true,
            embed_enabled: state.grafanaEmbed ?? false,
            embed_url: state.grafanaEmbed ? "/grafana/d/darshan-players-fleet?var-screen_id=" + screenId : null,
            links: [
              {
                label: "Open player fleet dashboard",
                url: "/grafana/d/darshan-players-fleet?var-screen_id=" + screenId,
              },
            ],
          },
        }),
      });
    }

    if (pathname === "/api/v1/device-pairing/orphans" && method === "GET") {
      if (state.pairingHealthUnavailable) {
        return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Unavailable" }) });
      }
      const orphanDeviceId = state.orphanPairingDeviceId;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          generated_at: "2026-03-12T12:00:00.000Z", limit: 50,
          counts: { device_certificates: 0, device_pairings: orphanDeviceId ? 1 : 0, heartbeats: 0, device_commands: 0, duplicate_identity_conflicts: 0 },
          orphans: { device_certificates: [], device_pairings: orphanDeviceId ? [{
            id: "orphan-pairing-1", device_id: orphanDeviceId, reason: "SCREEN_MISSING", used: false,
            created_at: "2026-03-12T11:00:00.000Z",
          }] : [], heartbeats: [], device_commands: [] },
          duplicate_identity: { conflicts: [] },
        }),
      });
    }

    if (pathname === "/api/v1/device-pairing" && method === "GET") {
      const pageNum = Number(searchParams.get("page") || 1);
      const limit = Number(searchParams.get("limit") || 10);
      const status = searchParams.get("status") || "all";
      const now = Date.now();
      const filtered = state.pairings.filter((pair) => {
        const active = pair.used !== true &&
          typeof pair.expires_at === "string" && Date.parse(pair.expires_at) > now;
        return status === "active" ? active : status === "history" ? !active : true;
      });
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: filtered.slice((pageNum - 1) * limit, pageNum * limit),
          pagination: { page: pageNum, limit, total: filtered.length },
        }),
      });
    }

    if (pathname === "/api/v1/device-pairing/confirm" && method === "POST") {
      const payload = route.request().postDataJSON() as { pairing_code?: string; name?: string; location?: string };
      const mode = payload.pairing_code ? state.confirmModeByCode[payload.pairing_code] ?? "PAIRING" : "PAIRING";
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          message: mode === "RECOVERY" ? "Recovery confirmed. Awaiting device completion." : "Pairing confirmed. Awaiting device completion.",
          pairing: {
            id: `pairing-${payload.pairing_code}`,
            device_id: mode === "RECOVERY" ? state.screens[0]?.id ?? "screen-1" : "device-new",
            pairing_code: payload.pairing_code,
            expires_at: "2026-03-12T13:00:00.000Z",
            confirmed_at: "2026-03-12T12:05:00.000Z",
          },
          recovery: {
            mode,
            recommended_action:
              mode === "RECOVERY" ? "WAIT_FOR_DEVICE_RECOVERY_COMPLETE" : "WAIT_FOR_DEVICE_COMPLETE",
          },
        }),
      });
    }

    if (pathname.startsWith("/api/v1/device-pairing/recovery/") && method === "GET") {
      const deviceId = pathname.split("/").pop()!;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(state.recoveryByDeviceId[deviceId] ?? {}),
      });
    }

    if (pathname.startsWith("/api/v1/device-pairing/recovery/") && method === "POST") {
      const deviceId = pathname.split("/").pop()!;
      const pairingCode = `REC-${deviceId.slice(0, 4).toUpperCase()}`;
      state.confirmModeByCode[pairingCode] = "RECOVERY";
      state.pairings = [
        {
          id: `pairing-${pairingCode}`,
          device_id: deviceId,
          pairing_code: pairingCode,
          used: false,
          used_at: null,
          expires_at: "2026-03-12T13:00:00.000Z",
          created_at: "2026-03-12T12:00:00.000Z",
          recovery: {
            mode: "RECOVERY",
            recommended_action: "WAIT_FOR_DEVICE_RECOVERY_COMPLETE",
          },
          specs: null,
        },
      ];
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          id: `pairing-${pairingCode}`,
          pairing_code: pairingCode,
          expires_at: "2026-03-12T13:00:00.000Z",
          expires_in: 900,
          recovery: {
            mode: "RECOVERY",
            recommended_action: "CONFIRM_RECOVERY",
            device_id: deviceId,
            screen: state.screens.find((screen) => screen.id === deviceId) ?? null,
          },
          diagnostics: {
            auth_state: "EXPIRED_CERTIFICATE",
            reason: "The latest device certificate has expired.",
            recommended_action: "RECOVER_IN_PLACE",
          },
        }),
      });
    }

    if (pathname.startsWith("/api/v1/screens/") && method === "DELETE") {
      const screenId = pathname.split("/").pop()!;
      if (state.screenDeleteBlocked) {
        return route.fulfill({
          status: 409, contentType: "application/json",
          body: JSON.stringify({ success: false, error: { code: "SCREEN_IN_USE", message: "Remove references before deleting.", details: { blockers: { schedule_items: 1, defaults: 1 } } } }),
        });
      }
      state.screens = state.screens.filter((screen) => screen.id !== screenId);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: screenId,
          message: "Screen deleted with related data cleaned up",
          cleanup: {},
          storage_cleanup: { deleted: [], failed: [] },
        }),
      });
    }

    if (/^\/api\/v1\/screen-groups\/[^/]+$/.test(pathname) && method === "DELETE") {
      if (state.groupDeleteBlocked) {
        return route.fulfill({
          status: 409, contentType: "application/json",
          body: JSON.stringify({ success: false, error: { code: "SCREEN_GROUP_IN_USE", message: "Remove references before deleting.", details: { blockers: { active_emergencies: 1 } } } }),
        });
      }
      state.groups = state.groups.filter((group) => group.id !== pathname.split("/").pop());
      return route.fulfill({ status: 204 });
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({}),
    });
  });
};

test.describe("Screens operator flow", () => {
  test("keeps health filters usable when fleet counts fail and retries counts", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "retry-screen", name: "Retry Screen", status: "OFFLINE", health_state: "OFFLINE" }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      fleetSummaryUnavailable: true,
    };
    // This case exercises the manual fallback. Keep the socket healthy and
    // quiet so a legitimate reconnect refresh cannot win its Retry click.
    await page.routeWebSocket("**/socket.io/**", socket => {
      socket.send('0{"sid":"manual-count-retry","upgrades":[],"pingInterval":25000,"pingTimeout":20000}');
      socket.onMessage(message => {
        const packet = String(message);
        if (packet.startsWith("40/screens")) socket.send('40/screens,{"sid":"manual-count-screens"}');
        const match = packet.match(/^42\/screens,(\d+)\[/);
        if (match && packet.includes('"screens:subscribe"')) socket.send(`43/screens,${match[1]}[{"accepted":[],"rejected":[]}]`);
      });
    });
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await expect(page.getByText("Fleet counts unavailable; filters still work.")).toBeVisible();
    const filters = page.getByRole("group", { name: "Filter Screens by health" });
    await filters.getByRole("button", { name: "Offline", exact: true }).click();
    await expect(page.getByText("Retry Screen", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry fleet counts" })).toBeEnabled();
    state.fleetSummaryUnavailable = false;
    await page.getByRole("button", { name: "Retry fleet counts" }).click();
    await expect(filters.getByRole("button", { name: "Offline 1" })).toHaveAttribute("aria-pressed", "true");
  });

  test("filters the full Screen fleet before paging and keeps group results independent", async ({ page }) => {
    const state: MockState = {
      screens: Array.from({ length: 11 }, (_, index) => ({
        id: `screen-health-${index + 1}`,
        name: `Health Screen ${String(index + 1).padStart(2, "0")}`,
        status: index === 10 ? "OFFLINE" : "ACTIVE",
        health_state: index === 10 ? "OFFLINE" : "ONLINE",
        active_items: [], upcoming_items: [],
      })),
      groups: [{ id: "health-group", name: "Lobby Group", screen_ids: [] }],
      pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    const filters = page.getByRole("group", { name: "Filter Screens by health" });
    await expect(filters.getByRole("button", { name: "All 11" })).toHaveAttribute("aria-pressed", "true");
    await filters.getByRole("button", { name: "Offline 1" }).click();
    await expect(filters.getByRole("button", { name: "Offline 1" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("list", { name: "Screens" }).getByRole("listitem")).toHaveCount(1);
    await expect(page.getByText("Health Screen 11", { exact: true })).toBeVisible();
    await expect(page.getByText("Health Screen 01", { exact: true })).toHaveCount(0);
    await expect(page.getByText("1 Screen, 1 Group")).toBeVisible();
    const offlineRow = page.getByRole("list", { name: "Screens" }).getByRole("listitem");
    await expect(offlineRow.getByText("Idle", { exact: true })).toHaveCount(0);
    await expect(offlineRow.getByText("Offline", { exact: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /Screen Groups/ })).toContainText("1 group");
    await expect(page.getByText("Page 2 of 2")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
    await page.screenshot({ path: "../qa-artifacts/evidence/product-ui-core-prototypes/screens-health-offline-390.png", fullPage: true });
    await filters.getByRole("button", { name: "Needs recovery 0" }).click();
    await expect(page.getByText("No Screens currently match this health filter.")).toBeVisible();
  });

  test("shows unavailable pairing health instead of a false healthy state", async ({ page }) => {
    const state: MockState = {
      screens: [], groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      pairingHealthUnavailable: true,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await expect(page.getByRole("button", { name: "Pair Device" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /Screen Groups/ })).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: /Pairing codes/ })).toHaveAttribute("aria-expanded", "false");
    const pairingHealth = page.getByRole("region", { name: "Pairing health" });
    await expect(pairingHealth.getByText("unavailable", { exact: true })).toBeVisible();
    await expect(pairingHealth.getByText("Pairing health is unavailable. Refresh to try again.")).toBeVisible();
    await expect(pairingHealth.getByText("No orphan device state was reported by the backend.")).toHaveCount(0);
  });

  test("keeps permitted REST inspection usable when its socket subscription is rejected", async ({ page }) => {
    const state: MockState = { screens: [{ id: "screen-1", name: "Lobby Screen", location: "Reception", status: "ACTIVE", health_state: "ONLINE" }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {} };
    await page.routeWebSocket("**/socket.io/**", socket => {
      socket.send('0{"sid":"freshness-test","upgrades":[],"pingInterval":25000,"pingTimeout":20000}');
      socket.onMessage(message => {
        const packet = String(message);
        if (packet.startsWith("40/screens")) socket.send('40/screens,{"sid":"screens-test"}');
        const match = packet.match(/^42\/screens,(\d+)\[/);
        if (match && packet.includes('"screens:subscribe"')) {
          socket.send(`43/screens,${match[1]}[{"accepted":[],"rejected":["screen-1"]}]`);
        }
      });
    });
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: "Details" }).click();
    const inspector = page.getByRole("dialog", { name: /Lobby Screen/i });
    await expect(inspector.getByText(/Live updates unavailable/)).toBeVisible();
    await expect(inspector.getByRole("tab", { name: "Now Playing" })).toBeVisible();
    await expect(inspector.getByText("Reception", { exact: true })).toBeVisible();
    await inspector.getByRole("tab", { name: "Now Playing" }).click();
    await expect(inspector.getByText("Live updates unavailable", { exact: true })).toHaveCount(0);
  });

  test("a paired player hint refreshes fleet totals and pairing diagnostics with its card without a reload", async ({ page }) => {
    const state: MockState = { screens: [], groups: [], pairings: [], recoveryByDeviceId: {},
      confirmModeByCode: {}, orphanPairingDeviceId: "fresh-player" };
    let sendStateHint: (() => void) | undefined;
    await page.routeWebSocket("**/socket.io/**", socket => {
      socket.send('0{"sid":"pairing-freshness","upgrades":[],"pingInterval":25000,"pingTimeout":20000}');
      socket.onMessage(message => {
        const packet = String(message);
        if (packet.startsWith("40/screens")) socket.send('40/screens,{"sid":"paired-screens"}');
        const match = packet.match(/^42\/screens,(\d+)\[/);
        if (match && packet.includes('"screens:subscribe"')) {
          socket.send(`43/screens,${match[1]}[{"accepted":[],"rejected":[]}]`);
        }
      });
      sendStateHint = () => socket.send('42/screens,["screens:state:update",{"screen":{"id":"fresh-player"}}]');
    });
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    const filters = page.getByRole("group", { name: "Filter Screens by health" });
    const health = page.getByRole("region", { name: "Pairing health" });
    await expect(filters.getByRole("button", { name: "All 0", exact: true })).toBeVisible();
    await expect(filters.getByRole("button", { name: "Online 0", exact: true })).toBeVisible();
    await expect(health.getByText("Open pairing references a missing screen", { exact: true })).toBeVisible();
    await expect.poll(() => Boolean(sendStateHint)).toBe(true);
    let mainNavigations = 0;
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) mainNavigations += 1; });
    state.screens.push({ id: "fresh-player", name: "Fresh paired player", status: "ACTIVE", health_state: "ONLINE" });
    state.orphanPairingDeviceId = undefined;
    sendStateHint!();
    await expect(page.getByRole("list", { name: "Screens" }).getByText("Fresh paired player", { exact: true })).toBeVisible();
    await expect(filters.getByRole("button", { name: "All 1", exact: true })).toBeVisible();
    await expect(filters.getByRole("button", { name: "Online 1", exact: true })).toBeVisible();
    await expect(health.getByText("No pairing findings", { exact: true })).toBeVisible();
    await expect(health.getByText("Open pairing references a missing screen", { exact: true })).toHaveCount(0);
    await expect(health.getByText("Orphan certificates", { exact: true })).toBeVisible();
    expect(mainNavigations).toBe(0);
  });

  for (const laterTyping of [false, true]) test(`screen save ${laterTyping ? "preserves later typing" : "adopts canonical clean fields and exits editing"}`, async ({ page }) => {
    const state: MockState = { screens: [{ id: "screen-1", name: "Lobby Screen", location: "Reception", status: "ACTIVE", health_state: "ONLINE" }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, holdScreenSave: true };
    await installApiMocks(page, state); await login(page); await openScreensPage(page);
    await page.getByRole("button", { name: "Details" }).click();
    const inspector = page.getByRole("dialog");
    await inspector.getByRole("button", { name: "Edit", exact: true }).click();
    await inspector.getByRole("textbox", { name: "Screen name" }).fill("  updated screen  ");
    await inspector.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => state.screenSaveBodies?.length).toBe(1);
    if (laterTyping) await inspector.getByRole("textbox", { name: "Screen name" }).fill("Later unsaved name");
    state.releaseScreenSave?.();
    if (laterTyping) {
      await expect(inspector.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
      await expect(inspector.getByRole("textbox", { name: "Screen name" })).toHaveValue("Later unsaved name");
      await expect(inspector.getByRole("textbox", { name: "Location" })).toHaveValue("Server Hall");
    } else {
      await expect(inspector.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
      await expect(inspector.getByText("UPDATED SCREEN", { exact: true })).toBeVisible();
      await expect(inspector.getByText("Server Hall", { exact: true })).toBeVisible();
    }
    expect(state.screenSaveBodies).toHaveLength(1);
  });

  test("keeps the screen list and detail inspector usable across viewport sizes", async ({ page }, testInfo) => {
    const state: MockState = {
      screens: [{
        id: "screen-1", name: "Lobby Screen", location: "Reception", status: "ACTIVE",
        health_state: "ONLINE", last_heartbeat_at: "2026-03-12T11:59:00.000Z",
        active_items: [], upcoming_items: [],
        playback: {
          source: "HEARTBEAT", current_media_id: "grid-media",
          current_media: { id: "grid-media", name: "Scheduled PDF grid" },
        },
      }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    const reportedScreen = page.getByRole("list", { name: "Screens" }).getByRole("listitem");
    await expect(reportedScreen.getByText("Player report", { exact: true })).toBeVisible();
    await expect(reportedScreen.getByText("Scheduled PDF grid", { exact: true })).toBeVisible();
    await expect(reportedScreen.getByText("Live", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show pairing diagnostics" })).toBeVisible();
    await expect(page.getByText("Orphan certificates", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Show pairing diagnostics" }).click();
    await expect(page.getByText("Orphan certificates", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Hide pairing diagnostics" }).click();

    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator("main").evaluate((main) => { main.scrollTop = 0; });
      await expect(page.getByRole("region", { name: "Screen status summary" })).toBeVisible();
      await expect(page.getByRole("list", { name: "Screens" }).getByRole("listitem")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`screens-${width}.png`), fullPage: true });
      await page.getByRole("button", { name: "Details" }).click();
      const inspector = page.getByRole("dialog", { name: /Lobby Screen/i });
      await expect(inspector).toBeVisible();
      const closeBounds = await inspector.getByRole("button", { name: "Close", exact: true }).boundingBox();
      const editBounds = await inspector.getByRole("button", { name: "Edit", exact: true }).boundingBox();
      expect(closeBounds).not.toBeNull();
      expect(editBounds).not.toBeNull();
      // Header actions must reserve the sheet's absolute close-button area.
      expect(editBounds!.x + editBounds!.width <= closeBounds!.x || editBounds!.y >= closeBounds!.y + closeBounds!.height).toBe(true);
      await expect(inspector.getByRole("tab", { name: "Now Playing" })).toBeVisible();
      await inspector.getByRole("tab", { name: "Status", exact: true }).click();
      await expect(inspector.getByText("Player report", { exact: true })).toBeVisible();
      await expect(inspector.getByText("Live", { exact: true })).toHaveCount(0);
      await expect.poll(async () => {
        const bounds = await inspector.boundingBox();
        return bounds ? Math.abs(bounds.x + bounds.width - width) : Infinity;
      }).toBeLessThan(3);
      await inspector.screenshot({ path: testInfo.outputPath(`screen-details-${width}.png`) });
      await inspector.getByRole("button", { name: "Close" }).click();
    }
  });

  test("labels a never-seen configured default without claiming player playback", async ({ page }, testInfo) => {
    const configuredPlayback = {
      source: "DEFAULT",
      current_media_id: "configured-default-media",
      current_media: { id: "configured-default-media", name: "Configured lobby fallback" },
      heartbeat_received_at: null,
    };
    const state: MockState = {
      screens: [{
        id: "screen-never-seen", name: "Never-seen display", status: "OFFLINE",
        health_state: "RECOVERY_REQUIRED", last_heartbeat_at: null,
        auth_diagnostics: { state: "MISSING_CERTIFICATE" },
        playback: configuredPlayback, active_items: [], upcoming_items: [],
      }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      nowPlayingOverride: {
        status: "OFFLINE", health_state: "RECOVERY_REQUIRED", last_heartbeat_at: null,
        playback: configuredPlayback,
      },
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    const row = page.getByRole("list", { name: "Screens" }).getByRole("listitem");
    await expect(row.getByText("Configured lobby fallback", { exact: true })).toBeVisible();
    await expect(row.getByText("Screen offline; default media configured", { exact: true })).toBeVisible();
    await expect(row.getByText("Default fallback is active", { exact: true })).toHaveCount(0);
    await row.getByRole("button", { name: "Details", exact: true }).click();
    const inspector = page.getByRole("dialog", { name: /Never-seen display/i });
    await inspector.getByRole("tab", { name: "Now Playing", exact: true }).click();
    await expect(inspector.getByRole("heading", { name: "Configured playback", exact: true })).toBeVisible();
    await expect(inspector.getByText("Resolved media", { exact: true })).toBeVisible();
    await expect(inspector.getByText("Expected content from the server configuration. This does not confirm player playback.", { exact: true })).toBeVisible();
    await expect(inspector.getByText("Configured lobby fallback", { exact: true })).toBeVisible();
    await expect(inspector.getByText("No active scene reported", { exact: true })).toBeVisible();
    await inspector.screenshot({ path: testInfo.outputPath("configured-default-not-renderer-proof.png") });
  });

  test("does not present an ended publish as current playback or a booking", async ({ page }) => {
    const state: MockState = {
      screens: [{
        id: "screen-ended", name: "Ended display", status: "ACTIVE", health_state: "ONLINE",
        publish: { schedule_name: "Yesterday's event" }, playback: { source: "UNKNOWN" },
        active_items: [], upcoming_items: [],
      }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      nowPlayingOverride: {
        current_schedule: { id: "schedule-ended", name: "Yesterday's event" },
        booked_until: "2026-03-11T12:00:00.000Z",
      },
      availabilityOverride: {
        booked_until: "2026-03-11T12:00:00.000Z",
        publish: { publish_id: "publish-ended", schedule_name: "Yesterday's event" },
      },
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    const row = page.getByRole("list", { name: "Screens" }).getByRole("listitem");
    await expect(row.getByText("No active playback", { exact: true })).toBeVisible();
    await expect(row.getByText("No current or upcoming schedule")).toBeVisible();
    await expect(row.getByText("Awaiting scheduled playback")).toHaveCount(0);
    await page.getByRole("button", { name: "Details" }).click();
    const inspector = page.getByRole("dialog", { name: /Ended display/i });
    await expect(inspector.getByText("Latest published schedule")).toBeVisible();
    await expect(inspector.getByText("No current or upcoming booking")).toBeVisible();
    await expect(inspector.getByText("3/11/2026", { exact: false })).toHaveCount(0);
    await inspector.getByRole("tab", { name: "Now Playing" }).click();
    await expect(inspector.getByRole("heading", { name: "Player playback report" })).toBeVisible();
    await expect(inspector.getByText("No active playback window")).toBeVisible();
    await expect(inspector.getByText("Latest published schedule")).toBeVisible();
    await expect(inspector.getByText("Yesterday's event")).toBeVisible();
    await inspector.getByRole("tab", { name: "Status" }).click();
    await expect(inspector.getByText("No current or upcoming booking")).toBeVisible();
  });

  test("shows an upcoming-only publish as future rather than current playback", async ({ page }) => {
    const state: MockState = {
      screens: [{
        id: "screen-upcoming", name: "Upcoming display", status: "ACTIVE", health_state: "ONLINE",
        publish: { schedule_name: "Tomorrow's event" }, playback: { source: "UNKNOWN" },
        active_items: [], upcoming_items: [{ id: "item-next" }],
      }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      nowPlayingOverride: {
        current_schedule: { id: "schedule-next", name: "Tomorrow's event" },
        upcoming_item_summaries: [{ item_id: "item-next", start_at: "2026-03-13T11:00:00.000Z", end_at: "2026-03-13T12:00:00.000Z", media: [] }],
        booked_until: "2026-03-13T12:00:00.000Z",
      },
      availabilityOverride: {
        booked_until: "2026-03-13T12:00:00.000Z",
        next_item_summary: { item_id: "item-next", start_at: "2026-03-13T11:00:00.000Z", end_at: "2026-03-13T12:00:00.000Z", media: [] },
        publish: { publish_id: "publish-next", schedule_name: "Tomorrow's event" },
      },
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    const row = page.getByRole("list", { name: "Screens" }).getByRole("listitem");
    await expect(row.getByText("Upcoming: Tomorrow's event")).toBeVisible();
    await expect(row.getByText("Next schedule window is upcoming")).toBeVisible();
    await page.getByRole("button", { name: "Details" }).click();
    const inspector = page.getByRole("dialog", { name: /Upcoming display/i });
    await expect(inspector.getByText("Scheduled through")).toBeVisible();
    await expect(inspector.getByText("No current or upcoming booking")).toHaveCount(0);
    await inspector.getByRole("tab", { name: "Now Playing" }).click();
    await expect(inspector.getByText("No active playback window")).toBeVisible();
    await expect(inspector.getByText("Latest published schedule")).toBeVisible();
  });

  test("keeps Screen details readable while hiding writes for a read-only record", async ({ page }, testInfo) => {
    const state: MockState = {
      screens: [{ id: "screen-read-only", name: "Read only display", status: "ACTIVE", can_update: false }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, displayProfile: true,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: "Details" }).click();
    const inspector = page.getByRole("dialog", { name: /Read only display/i });
    await expect(inspector).toBeVisible();
    await expect(inspector.getByText("View only")).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await inspector.getByRole("tab", { name: "Overview" }).click();
    await expect(inspector.getByText("Display authority")).toBeVisible();
    await expect(inspector.getByLabel("Preferred display output")).toHaveCount(0);
    await inspector.getByRole("tab", { name: "Snapshot" }).click();
    await expect(inspector.getByRole("button", { name: "Take Snapshot" })).toHaveCount(0);
    await expect(inspector.getByText("Latest preview")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("screen-detail-view-only.png") });
  });

  test("keeps secondary management compact and pages through every Screen Group", async ({ page }) => {
    const state: MockState = {
      screens: [],
      groups: Array.from({ length: 11 }, (_, index) => ({
        id: "group-" + String(index + 1),
        name: "Group " + String(index + 1).padStart(2, "0"),
        screen_ids: [],
      })),
      pairings: [{
        id: "pairing-1", device_id: "device-1", pairing_code: "654321",
        status: "PENDING", used: false, expires_at: "2099-01-01T00:00:00.000Z",
      }],
      recoveryByDeviceId: {},
      confirmModeByCode: {},
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);

    await expect(page.getByRole("button", { name: "Pair Device" })).toHaveCount(1);
    const groupsToggle = page.getByRole("button", { name: /Screen Groups/ });
    const pairingsToggle = page.getByRole("button", { name: /Pairing codes/ });
    await expect(groupsToggle).toContainText("11 groups");
    await expect(pairingsToggle).toContainText("1 active");
    await expect(groupsToggle).toHaveAttribute("aria-expanded", "false");
    await expect(pairingsToggle).toHaveAttribute("aria-expanded", "false");

    await groupsToggle.click();
    await expect(page.getByText("Group 01")).toBeVisible();
    await expect(page.getByText("Group 10")).toHaveCount(0);
    await page.getByRole("button", { name: "Go to next page" }).last().click();
    await expect(page.getByText("Group 10")).toBeVisible();
    await expect(page.getByText("Group 01")).toHaveCount(0);
    await expect(page.getByText("Page 2 of 2")).toBeVisible();

    await pairingsToggle.click();
    await expect(page.getByText("654321")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  });

  test("keeps Screen paging stable while the next server page loads", async ({ page }) => {
    const state: MockState = {
      screens: Array.from({ length: 11 }, (_, index) => ({
        id: "screen-" + String(index + 1),
        name: "Screen " + String(index + 1).padStart(2, "0"),
        status: "ACTIVE",
        health_state: "ONLINE",
        active_items: [],
        upcoming_items: [],
      })),
      groups: [],
      pairings: [],
      recoveryByDeviceId: {},
      confirmModeByCode: {},
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await expect(page.getByText("Screen 01", { exact: true })).toBeVisible();
    await expect(page.getByText("Screen 10", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Go to next page" }).click();
    await expect(page.getByText("Screen 10", { exact: true })).toBeVisible();
    await expect(page.getByText("Screen 01", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
  });

  test("shows only actions granted to a restricted Screen Group operator", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", active_items: [], upcoming_items: [] }],
      groups: [{ id: "group-1", name: "Lobby Group", screen_ids: ["screen-1"] }],
      pairings: [],
      recoveryByDeviceId: {},
      confirmModeByCode: {},
      orphanPairingDeviceId: "missing-device-1",
      capabilities: [
        { action: "read", subject: "Screen" },
        { action: "read", subject: "ScreenGroup" },
        { action: "update", subject: "ScreenGroup" },
        { action: "read", subject: "DevicePairing" },
      ],
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await expect(page.getByRole("button", { name: "Pair Device" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More actions for Lobby Screen" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Pairing health" })).toBeVisible();
    await expect(page.getByText("SCREEN_MISSING")).toBeVisible();
    await expect(page.getByRole("button", { name: "Revoke", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: /Screen Groups/ }).click();
    await expect(page.getByRole("button", { name: "Create Group" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit Group Lobby Group" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete Group Lobby Group" })).toHaveCount(0);
    await page.getByRole("button", { name: "Edit Group Lobby Group" }).click();
    await expect(page.getByLabel("Group Name")).toHaveValue("Lobby Group");
    await expect(page.getByRole("button", { name: "Delete Group", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save Changes" })).toBeVisible();
  });

  test("removes the final Screen Group member and guards a failed detail load", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE" }],
      groups: [{ id: "group-1", name: "Lobby Group", screen_ids: ["screen-1"] }],
      pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, groupUpdateBodies: [],
      groupReadUnavailable: true,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: /Screen Groups/ }).click();
    await page.getByRole("button", { name: "Edit Group Lobby Group" }).click();
    await expect(page.getByRole("alert").getByText("Screen Group details are unavailable.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save Changes" })).toBeDisabled();
    state.groupReadUnavailable = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByLabel("Group Name")).toHaveValue("Lobby Group");
    await page.getByRole("checkbox").click();
    await expect(page.getByText("0 selected across pages")).toBeVisible();
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect.poll(() => state.groupUpdateBodies?.length).toBe(1);
    expect(state.groupUpdateBodies?.[0]?.screen_ids).toEqual([]);
    await expect(page.getByRole("button", { name: "Edit Group Lobby Group" })).toBeVisible();
    expect(state.groups[0]?.screen_ids).toEqual([]);
  });

  test("creates a group with selections across pages and search beyond the first 100 screens", async ({ page }) => {
    const state: MockState = {
      screens: Array.from({ length: 125 }, (_, index) => ({
        id: `screen-${index + 1}`, name: `Picker Screen ${String(index + 1).padStart(3, "0")}`,
        status: "ACTIVE", location: index === 124 ? "Remote Annex" : null,
      })),
      groups: [{ id: "existing", name: "Existing", screen_ids: ["screen-1"] }],
      pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, groupCreateBodies: [],
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: /Screen Groups/ }).click();
    await page.getByRole("button", { name: "Create Group" }).click();
    const dialog = page.getByRole("dialog", { name: "Create Screen Group" });
    await expect(dialog.getByText("Picker Screen 001")).toHaveCount(0);
    await dialog.getByRole("checkbox", { name: "Select Picker Screen 002" }).click();
    await dialog.getByRole("button", { name: "Go to next page" }).click();
    await dialog.getByRole("checkbox", { name: "Select Picker Screen 022" }).click();
    await dialog.getByLabel("Search available screens").fill("Remote Annex");
    await dialog.getByRole("button", { name: "Search" }).click();
    await dialog.getByRole("checkbox", { name: "Select Picker Screen 125" }).click();
    await expect(dialog.getByText("3 selected across pages")).toBeVisible();
    await dialog.getByLabel("Group Name").fill("Annex Screens");
    await dialog.getByRole("button", { name: "Create Group", exact: true }).click();
    await expect.poll(() => state.groupCreateBodies?.length).toBe(1);
    expect(state.groupCreateBodies?.[0]?.screen_ids).toEqual(["screen-2", "screen-22", "screen-125"]);
  });

  test("allows a create-only operator to make an empty group without requesting the member list", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "screen-1", name: "Lobby", status: "ACTIVE" }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, groupCreateBodies: [],
      capabilities: [
        { action: "read", subject: "Screen" },
        { action: "create", subject: "ScreenGroup" },
      ],
    };
    let availableRequests = 0;
    await installApiMocks(page, state);
    await page.route("**/api/v1/screen-groups/available-screens**", (route) => {
      availableRequests += 1;
      return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "Forbidden" }) });
    });
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: /Screen Groups/ }).click();
    await page.getByRole("button", { name: "Create Group" }).click();
    const dialog = page.getByRole("dialog", { name: "Create Screen Group" });
    await expect(dialog.getByText("You can create an empty group.", { exact: false })).toBeVisible();
    await dialog.getByLabel("Group Name").fill("Empty Group");
    await dialog.getByRole("button", { name: "Create Group", exact: true }).click();
    await expect.poll(() => state.groupCreateBodies?.length).toBe(1);
    expect(state.groupCreateBodies?.[0]?.screen_ids).toBeUndefined();
    expect(availableRequests).toBe(0);
  });

  test("keeps member edits safe when available-screen loading fails and retries", async ({ page }) => {
    const state: MockState = {
      screens: Array.from({ length: 105 }, (_, index) => ({
        id: `screen-${index + 1}`, name: `Edit Screen ${String(index + 1).padStart(3, "0")}`,
        status: "ACTIVE",
      })),
      groups: [
        { id: "current", name: "Current Group", screen_ids: ["screen-1", "screen-105"] },
        { id: "other", name: "Other Group", screen_ids: ["screen-105"] },
      ],
      pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, groupUpdateBodies: [],
      availableReadUnavailable: true,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: /Screen Groups/ }).click();
    await page.getByRole("button", { name: "Edit Group Current Group" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Screen Group" });
    await expect(dialog.getByText("Available screens could not be loaded.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save Changes" })).toBeDisabled();
    state.availableReadUnavailable = false;
    await dialog.getByRole("button", { name: "Retry" }).click();
    await dialog.getByLabel("Search available screens").fill("Edit Screen 105");
    await dialog.getByRole("button", { name: "Search" }).click();
    await expect(dialog.getByRole("checkbox", { name: "Select Edit Screen 105" })).toBeChecked();
    await dialog.getByRole("checkbox", { name: "Select Edit Screen 105" }).click();
    await expect(dialog.getByText("1 selected across pages")).toBeVisible();
    await dialog.getByRole("button", { name: "Save Changes" }).click();
    await expect.poll(() => state.groupUpdateBodies?.length).toBe(1);
    expect(state.groupUpdateBodies?.[0]?.screen_ids).toEqual(["screen-1"]);
  });

  test("renders screen health and recovery info and handles delete refresh", async ({ page }) => {
    const state: MockState = {
      screens: [
        {
          id: "screen-1",
          name: "Lobby Screen",
          location: "Reception",
          status: "ACTIVE",
          health_state: "RECOVERY_REQUIRED",
          health_reason: "Recovery pairing is in progress for this screen.",
          auth_diagnostics: {
            state: "EXPIRED_CERTIFICATE",
            reason: "The latest device certificate has expired.",
          },
          active_pairing: {
            id: "pairing-1",
            mode: "RECOVERY",
            confirmed: true,
            expires_at: "2026-03-12T13:00:00.000Z",
          },
          last_heartbeat_at: "2026-03-12T11:59:00.000Z",
          active_items: [],
          upcoming_items: [],
        },
      ],
      groups: [],
      pairings: [],
      recoveryByDeviceId: {},
      confirmModeByCode: {},
    };

    await installApiMocks(page, state);
    await login(page);

    await openScreensPage(page);
    await expect(page.getByRole("button", { name: "Pair Device" }).first()).toBeVisible();
    await expect(page.getByText("Lobby Screen")).toBeVisible();
    await expect(page.getByText("Recovery Required")).toBeVisible();
    const recoveryBadge = page.locator(".status-tone-error").filter({ hasText: "Recovery Required" }).first();
    await expect(recoveryBadge).toBeVisible();
    expect(await recoveryBadge.evaluate((element) => {
      const reference = document.createElement("span");
      reference.style.backgroundColor = "hsl(var(--status-error-bg))";
      document.body.append(reference);
      const expected = getComputedStyle(reference).backgroundColor;
      reference.remove();
      return getComputedStyle(element).backgroundColor === expected;
    })).toBe(true);
    await expect(page.getByText("Certificate expired")).toBeVisible();
    await expect(page.getByText(/Recovery pending/)).toBeVisible();

    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByRole("tab", { name: "Observability" })).toBeVisible();
    await page.getByRole("tab", { name: "Observability" }).click();
    await expect(page.getByText("Direct scrape reachable")).toBeVisible();
    await expect(page.getByRole("link", { name: /Open player fleet dashboard/i })).toBeVisible();
    await page.getByRole("button", { name: /Close/i }).click();

    await page.getByRole("button", { name: "More actions for Lobby Screen" }).click();
    await page.getByRole("menuitem", { name: "Delete screen" }).click();
    await page.getByRole("button", { name: "Delete Screen" }).click();
    await expect(page.getByRole("button", { name: "More actions for Lobby Screen" })).toHaveCount(0);
  });

  test("explains heartbeat fallback and shows readable details and Grafana trends", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", active_items: [], upcoming_items: [] }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      observabilityScrapeStatus: "unconfigured",
      observabilityMetricsSource: "backend_heartbeat",
      grafanaEmbed: true,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("tab", { name: "Observability" }).click();
    await expect(page.getByText("Direct scrape not configured")).toBeVisible();
    await expect(page.getByText(/Recent player heartbeat received by backend/)).toBeVisible();
    await expect(page.getByText("Last reported device details")).toBeVisible();
    await expect(page.getByText("lobby-player")).toBeVisible();
    await expect(page.getByText("Backend telemetry payload")).toHaveCount(0);
    await expect(page.getByText("Grafana trend view")).toBeVisible();
    await expect(page.getByTitle("Observability trends for Lobby Screen")).toBeVisible();
  });

  test("asks for Grafana sign-in instead of showing an empty trend frame", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", active_items: [], upcoming_items: [] }],
      groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      grafanaEmbed: true,
      grafanaAuthenticated: false,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("tab", { name: "Observability" }).click();
    await expect(page.getByText(/Sign in to Grafana using Open in Grafana/)).toBeVisible();
    await expect(page.getByTitle("Observability trends for Lobby Screen")).toHaveCount(0);
  });

  test("keeps stale delete dialogs open and shows server blockers for screens and groups", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", active_items: [], upcoming_items: [] }],
      groups: [{ id: "group-1", name: "Lobby Group", screen_ids: ["screen-1"] }],
      pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      screenDeleteBlocked: true, groupDeleteBlocked: true,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);

    await page.getByRole("button", { name: "More actions for Lobby Screen" }).click();
    await page.getByRole("menuitem", { name: "Delete screen" }).click();
    await page.getByRole("button", { name: "Delete Screen", exact: true }).click();
    await expect(page.getByRole("alert").getByText("Schedule items: 1")).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete Screen", exact: true })).toBeVisible();
    state.screenDeleteBlocked = false;
    await page.getByRole("button", { name: "Delete Screen", exact: true }).click();
    await expect(page.getByRole("button", { name: "More actions for Lobby Screen" })).toHaveCount(0);

    await page.getByRole("button", { name: /Screen Groups/ }).click();
    await page.getByRole("button", { name: "Delete Group Lobby Group" }).click();
    await page.getByRole("button", { name: "Delete Group", exact: true }).click();
    await expect(page.getByRole("alert").getByText("Active emergencies: 1")).toBeVisible();
    state.groupDeleteBlocked = false;
    await page.getByRole("button", { name: "Delete Group", exact: true }).click();
    await expect(page.getByRole("button", { name: "Delete Group Lobby Group" })).toHaveCount(0);
  });

  test("shows blockers and allows retry from the edit-group delete control", async ({ page }) => {
    const state: MockState = {
      screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", active_items: [], upcoming_items: [] }],
      groups: [{ id: "group-1", name: "Lobby Group", screen_ids: ["screen-1"] }],
      pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, groupDeleteBlocked: true,
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);

    await page.getByRole("button", { name: /Screen Groups/ }).click();
    await page.getByRole("button", { name: "Edit Group Lobby Group" }).click();
    await page.getByRole("button", { name: "Delete Group", exact: true }).click();
    await page.getByRole("button", { name: "Delete Group", exact: true }).last().click();
    await expect(page.getByRole("alert").getByText("Active emergencies: 1")).toBeVisible();
    state.groupDeleteBlocked = false;
    await page.getByRole("button", { name: "Delete Group", exact: true }).last().click();
    await expect(page.getByRole("button", { name: "Delete Group Lobby Group" })).toHaveCount(0);
  });

  test("supports first-time pairing confirmation from the Pair Device modal", async ({ page }) => {
    const state: MockState = {
      screens: [],
      groups: [],
      pairings: [],
      recoveryByDeviceId: {},
      confirmModeByCode: {
        PAIR123: "PAIRING",
      },
    };

    await installApiMocks(page, state);
    await login(page);

    await openScreensPage(page);
    await page.getByRole("button", { name: "Pair Device" }).first().click();
    await expect(page.getByRole("dialog", { name: /Pair Device/i })).toBeVisible();

    await page.getByLabel("Pairing Code *").fill("PAIR123");
    await page.getByLabel("Screen Name *").fill("Lobby Display");
    await page.getByLabel("Location (Optional)").fill("Reception");
    await page.getByRole("button", { name: /Confirm Pairing \/ Recovery/i }).click();

    await expect(page.getByRole("dialog", { name: /Pair Device/i })).toBeHidden();
  });

  test("site-time wait preserves pairing approval draft and never automatically replays OTP", async ({ page }) => {
    const state: MockState = { screens: [], groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {} };
    await installApiMocks(page, state);
    const writes: unknown[] = [];
    await page.route("**/api/v1/device-pairing/confirm", async (route) => {
      writes.push(route.request().postDataJSON());
      if (writes.length > 1) return route.fallback();
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({
        error: { code: "TIME_SYNC_REQUIRED", message: "Site time is not ready", details: {
          time_health: { schema_version: 1, status: "waiting", reason: "Awaiting configured site time source", expected_source: "site-ntp", actual_source: null, offset_ms: null, error_bound_ms: null, sample_age_ms: null, utc_accuracy: "unknown" },
          retry_after_ms: 1000,
        } },
      }) });
    });
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: "Pair Device", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Pair Device", exact: true });
    await dialog.getByLabel("Pairing Code *").fill("PAIR123");
    await dialog.getByLabel("Screen Name *").fill("Draft Lobby");
    await dialog.getByLabel("Location (Optional)").fill("Draft Reception");
    const confirm = dialog.getByRole("button", { name: "Confirm Pairing / Recovery", exact: true });
    await confirm.click();
    await expect(dialog.getByRole("status")).toContainText("Awaiting configured site time source");
    await expect(dialog.getByRole("status")).toContainText("Expected source: site-ntp");
    await expect(dialog.getByRole("status")).toContainText("UTC accuracy: unknown");
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByLabel("Pairing Code *")).toHaveValue("PAIR123");
    await expect(dialog.getByLabel("Screen Name *")).toHaveValue("Draft Lobby");
    await expect(dialog.getByLabel("Location (Optional)")).toHaveValue("Draft Reception");
    await expect(confirm).toBeEnabled();
    expect(writes).toHaveLength(1);
    await confirm.click();
    await expect(dialog).toBeHidden();
    expect(writes).toEqual([
      { pairing_code: "PAIR123", name: "Draft Lobby", location: "Draft Reception" },
      { pairing_code: "PAIR123", name: "Draft Lobby", location: "Draft Reception" },
    ]);
  });

  test("site-time response from closed approval cannot poison a reopened modal", async ({ page }) => {
    const state: MockState = { screens: [], groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {} };
    await installApiMocks(page, state);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const requestEntered = new Promise<void>(resolve => { entered = resolve; });
    await page.route("**/api/v1/device-pairing/confirm", async route => {
      entered();
      await held;
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({
        error: { code: "TIME_SYNC_REQUIRED", message: "Old approval time wait", details: {
          time_health: { schema_version: 1, status: "waiting", reason: "Old modal diagnostic", utc_accuracy: "unknown" }, retry_after_ms: 30000,
        } },
      }) });
    });
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: "Pair Device", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Pair Device", exact: true });
    await dialog.getByLabel("Pairing Code *").fill("OLD123");
    await dialog.getByLabel("Screen Name *").fill("Old draft");
    await dialog.getByRole("button", { name: "Confirm Pairing / Recovery", exact: true }).click();
    await requestEntered;
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Pair Device", exact: true }).click();
    await dialog.getByLabel("Pairing Code *").fill("NEW123");
    await dialog.getByLabel("Screen Name *").fill("New draft");
    release();
    // Enabled requires the original mutation to finish its awaited error callback.
    await expect(dialog.getByRole("button", { name: "Confirm Pairing / Recovery", exact: true })).toBeEnabled();
    await expect(dialog.getByRole("status")).toHaveCount(0);
    await expect(dialog.getByLabel("Pairing Code *")).toHaveValue("NEW123");
    await expect(dialog.getByLabel("Screen Name *")).toHaveValue("New draft");
    await expect(page.getByText("Old approval time wait", { exact: true })).toHaveCount(0);
  });

  test("shows only current OTPs by default and keeps superseded codes in history", async ({ page }) => {
    const state: MockState = {
      screens: [], groups: [], recoveryByDeviceId: {}, confirmModeByCode: {},
      pairings: [
        {
          id: "pairing-current", device_id: "device-a", pairing_code: "654321",
          status: "PENDING", used: false, expires_at: "2099-01-01T00:00:00.000Z",
          created_at: "2026-11-02T00:02:00.000Z",
        },
        {
          id: "pairing-old", device_id: "device-a", pairing_code: "123456",
          status: "SUPERSEDED", used: true, retired_reason: "SUPERSEDED",
          expires_at: "2099-01-01T00:00:00.000Z", created_at: "2026-11-02T00:01:00.000Z",
        },
      ],
    };
    await installApiMocks(page, state);
    await login(page);
    await openScreensPage(page);
    await page.getByRole("button", { name: /Pairing codes/ }).click();
    await expect(page.getByText("654321")).toBeVisible();
    await expect(page.getByText("123456")).toHaveCount(0);
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.getByText("123456")).toBeVisible();
    await expect(page.getByText("654321")).toHaveCount(0);
  });

  test("supports same-device recovery flow from the screens page", async ({ page }) => {
    const deviceId = "screen-recovery-1";
    const state: MockState = {
      screens: [
        {
          id: deviceId,
          name: "Atrium Screen",
          location: "Atrium",
          status: "ACTIVE",
          health_state: "RECOVERY_REQUIRED",
          health_reason: "The screen requires credential recovery before it can authenticate again.",
          auth_diagnostics: {
            state: "EXPIRED_CERTIFICATE",
            reason: "The latest device certificate has expired.",
          },
          active_pairing: null,
          last_heartbeat_at: "2026-03-12T11:59:00.000Z",
          active_items: [],
          upcoming_items: [],
        },
      ],
      groups: [],
      pairings: [],
      recoveryByDeviceId: {
        [deviceId]: {
          device_id: deviceId,
          screen: {
            id: deviceId,
            name: "Atrium Screen",
            status: "ACTIVE",
          },
          active_pairing: null,
          certificate: {
            serial: "expired-serial",
            expires_at: "2026-03-12T10:00:00.000Z",
            revoked_at: null,
            is_revoked: false,
          },
          recovery: {
            auth_state: "EXPIRED_CERTIFICATE",
            reason: "The latest device certificate has expired.",
            recommended_action: "RECOVER_IN_PLACE",
          },
        },
      },
      confirmModeByCode: {},
    };

    await installApiMocks(page, state);
    await login(page);

    await openScreensPage(page);
    await page.getByRole("button", { name: "Recover Screen Atrium Screen" }).click();

    await expect(page.getByRole("dialog", { name: /Recover Screen/i })).toBeVisible();
    await expect(page.getByText(/EXPIRED_CERTIFICATE/)).toBeVisible();
    await page.getByRole("tab", { name: "Recover" }).click();
    await page.getByRole("button", { name: /Generate Recovery Code/i }).click();

    await expect(page.locator('input[value*="REC-"]')).toBeVisible();
    await page.getByRole("button", { name: /Use this code in Confirm/i }).click();
    await page.getByRole("button", { name: /Confirm Pairing \/ Recovery/i }).click();

    await expect(page.getByText(/screen can now complete credential recovery/i)).toBeVisible();
  });

  test("site-time recovery retry keeps dirty screen details across canonical refresh", async ({ page }) => {
    const deviceId = "screen-recovery-1";
    const state: MockState = {
      screens: [
        {
          id: deviceId,
          name: "Atrium Screen",
          location: "Atrium",
          status: "ACTIVE",
          health_state: "RECOVERY_REQUIRED",
          health_reason: "The screen requires credential recovery before it can authenticate again.",
          auth_diagnostics: {
            state: "EXPIRED_CERTIFICATE",
            reason: "The latest device certificate has expired.",
          },
          active_pairing: null,
          last_heartbeat_at: "2026-03-12T11:59:00.000Z",
          active_items: [],
          upcoming_items: [],
        },
      ],
      groups: [],
      pairings: [],
      recoveryByDeviceId: {
        [deviceId]: {
          device_id: deviceId,
          screen: {
            id: deviceId,
            name: "Atrium Screen",
            status: "ACTIVE",
          },
          active_pairing: null,
          certificate: {
            serial: "expired-serial",
            expires_at: "2026-03-12T10:00:00.000Z",
            revoked_at: null,
            is_revoked: false,
          },
          recovery: {
            auth_state: "EXPIRED_CERTIFICATE",
            reason: "The latest device certificate has expired.",
            recommended_action: "RECOVER_IN_PLACE",
          },
        },
      },
      confirmModeByCode: {},
    };

    await installApiMocks(page, state);
    let recoveryWrites = 0;
    await page.route("**/api/v1/device-pairing/recovery/*", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      recoveryWrites++;
      if (recoveryWrites === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({
        error: { code: "TIME_SYNC_REQUIRED", message: "Site time is not ready", details: {
          time_health: { schema_version: 1, status: "unavailable", reason: "Configured site source unavailable", utc_accuracy: "unknown" }, retry_after_ms: 1000,
        } },
      }) });
      state.screens[0].health_reason = "Fresh diagnostics, same screen identity";
      return route.fallback();
    });
    await login(page);

    await openScreensPage(page);
    await page.getByRole("button", { name: "Recover Screen Atrium Screen" }).click();

    await expect(page.getByRole("dialog", { name: /Recover Screen/i })).toBeVisible();
    await expect(page.getByText(/EXPIRED_CERTIFICATE/)).toBeVisible();
    await page.getByRole("tab", { name: "Confirm", exact: true }).click();
    await page.getByLabel("Screen Name *").fill("My recovery draft");
    await page.getByLabel("Location (Optional)").fill("My location draft");
    await page.getByRole("tab", { name: "Recover" }).click();
    await page.getByRole("button", { name: /Generate Recovery Code/i }).click();

    const dialog = page.getByRole("dialog", { name: "Recover Screen", exact: true });
    await expect(dialog.getByRole("status")).toContainText("Configured site source unavailable");
    const generate = dialog.getByRole("button", { name: "Generate Recovery Code", exact: true });
    await expect(generate).toBeDisabled();
    await expect(generate).toBeEnabled();
    expect(recoveryWrites).toBe(1);
    await generate.click();
    await expect(page.locator('input[value*="REC-"]')).toBeVisible();
    await page.getByRole("button", { name: /Use this code in Confirm/i }).click();
    await expect(page.getByLabel("Screen Name *")).toHaveValue("My recovery draft");
    await expect(page.getByLabel("Location (Optional)")).toHaveValue("My location draft");
    expect(recoveryWrites).toBe(2);
    await page.getByRole("button", { name: /Confirm Pairing \/ Recovery/i }).click();

    await expect(page.getByText(/screen can now complete credential recovery/i)).toBeVisible();
  });
});

test("Screen and Group saves refresh cached Default Media target labels across SPA routes", async ({ page }) => {
  const state: MockState = { screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", aspect_ratio: "16:9" }],
    groups: [{ id: "group-1", name: "Lobby Group", screen_ids: ["screen-1"] }], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, groupUpdateBodies: [] };
  await installApiMocks(page, state);
  await page.route("**/api/v1/settings/**", route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    if (path.endsWith("/default-media/targets")) return json({ revision: "owned", assignments: [
      { target_type: "SCREEN", target_id: "screen-1", media_id: "media-1", aspect_ratio: "16:9", priority: 0 },
      { target_type: "GROUP", target_id: "group-1", media_id: "media-1", aspect_ratio: "16:9", priority: 40 }] });
    if (path.endsWith("/default-media/variants")) return json({ variants: [] });
    if (path.endsWith("/default-media")) return json({ media_id: null });
    if (path.endsWith("/general")) return json({ company_name: "DARSHAN", language: "en", timezone: "Asia/Kolkata" });
    if (path.endsWith("/branding")) return json({ app_name: "DARSHAN", logo_media_id: null, icon_media_id: null, favicon_media_id: null, logo_url: null, icon_url: null, favicon_url: null });
    if (path.endsWith("/security")) return json({ idle_timeout_minutes: 30, password_policy: { min_length: 12, require_uppercase: true, require_lowercase: true, require_number: true, require_special: true } });
    if (path.endsWith("/appearance")) return json({ theme_mode: "light", accent_preset: "crimson", sidebar_mode: "expanded" });
    if (path.endsWith("/backups")) return json({ automatic_enabled: true, interval_hours: 24, log_level: "info", external_sidecar: false, manual_run_supported: true });
    return json({ items: [] });
  });
  await login(page);
  await page.getByRole("link", { name: "Site Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Default Media", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Lobby Screen/ })).toBeVisible();
  await page.getByRole("tab", { name: "Screen Group", exact: true }).click();
  await page.getByRole("combobox", { name: "Screen group", exact: true }).click();
  await expect(page.getByRole("option", { name: "Lobby Group", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "Lobby Group", exact: true }).click();
  await page.getByRole("link", { name: "Screens", exact: true }).click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  const inspector = page.getByRole("dialog");
  await inspector.getByRole("button", { name: "Edit", exact: true }).click();
  await inspector.getByRole("textbox", { name: "Screen name" }).fill("renamed lobby");
  await inspector.getByRole("button", { name: "Save", exact: true }).click();
  await expect(inspector.getByText("RENAMED LOBBY", { exact: true })).toBeVisible();
  await inspector.getByRole("button", { name: "Close", exact: true }).first().click();
  await page.getByRole("button", { name: /Screen Groups/ }).click();
  await page.getByRole("button", { name: "Edit Group Lobby Group" }).click();
  await page.getByLabel("Group Name").fill("Renamed Group");
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Group Renamed Group" })).toBeVisible();
  await page.getByRole("link", { name: "Site Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Default Media", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /RENAMED LOBBY/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Lobby Screen/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Screen Group", exact: true }).click();
  await page.getByRole("combobox", { name: "Screen group", exact: true }).click();
  await expect(page.getByRole("option", { name: "Renamed Group", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "Lobby Group", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "Renamed Group", exact: true }).click();
  await expect(page.getByText("1 screens in this group", { exact: true })).toBeVisible();
  expect(state.groups[0].screen_ids).toEqual(["screen-1"]);
});


test("CMS-FRESH15 Screen pairing revoke refreshes authenticated state after one confirmed write", async ({ page }) => {
  const state: MockState = { screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", health_state: "ONLINE" }], groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {} };
  await installApiMocks(page, state);
  let writes = 0;
  await page.route("**/api/v1/device-pairing/screen-1/revoke", route => {
    writes++;
    state.screens[0] = { ...state.screens[0], health_state: "RECOVERY_REQUIRED", auth_diagnostics: { state: "REVOKED", reason: "Pairing revoked" } };
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ device_id: "screen-1", revoked: true }) });
  });
  await login(page); await openScreensPage(page);
  await page.getByRole("button", { name: "More actions for Lobby Screen", exact: true }).click();
  await page.getByRole("menuitem", { name: "Revoke pairing", exact: true }).click();
  await page.getByRole("dialog", { name: "Revoke pairing for Lobby Screen?", exact: true }).getByRole("button", { name: "Revoke Pairing", exact: true }).click();
  await expect(page.getByText("Pairing revoked. The player must pair again.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Recover Screen Lobby Screen", exact: true })).toBeVisible();
  expect(writes).toBe(1);
});

test("CMS-FRESH15 Screen display choice and screenshot refresh preserve desired versus observed evidence", async ({ page }) => {
  const state: MockState = { screens: [{ id: "screen-1", name: "Lobby Screen", status: "ACTIVE", health_state: "ONLINE" }], groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {} };
  await installApiMocks(page, state);
  const output = { key: "stable-monitor", label: "Lobby HDMI", electron_id: "1", primary: false, detected: true, identity_confidence: "PLATFORM", work_area_dip: { x: 0, y: 0, width: 1920, height: 1080 }, estimated_backing_px: { width: 1920, height: 1080 }, bounds_dip: { x: 0, y: 0, width: 1920, height: 1080 }, aspect: { exact_key: "16:9", match_key: "16:9", numeric_value: 16 / 9, relative_error: 0 }, orientation: "LANDSCAPE", scale_factor: 1, rotation_degrees: 0 };
  let desired: Record<string, unknown> = { mode: "PRIMARY", preferred_key: null };
  let version = 0, snapshotWrites = 0;
  const display = () => ({ screen_id: "screen-1", desired_selection: desired, selection_version: version, active_display_key: null, placement: "UNVERIFIED", profile_revision: 1, observed_at: null,
    profile: { schema_version: 1, runtime_session_id: "00000000-0000-4000-8000-000000000099", observation_seq: 1, observed_at: "2026-11-28T12:00:00Z", placement: "UNVERIFIED", selection: { mode: "PRIMARY", fallback_used: false, fallback_reason: null }, output: null, inventory: [output], viewport: null } });
  await page.route("**/api/v1/screens/screen-1/display-*", route => {
    if (route.request().method() === "PUT") { const body = route.request().postDataJSON(); desired = { mode: body.mode, preferred_key: body.display_key }; version++; }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(display()) });
  });
  await page.route("**/api/v1/screens/screen-1/screenshot", route => { snapshotWrites++; return route.fulfill({ contentType: "application/json", body: JSON.stringify({ command_id: "capture-command", accepted: true }) }); });
  await page.route("**/api/v1/screens/screen-1/snapshot**", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ preview: snapshotWrites ? { captured_at: "2026-11-28T12:00:01Z", screenshot_url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2' height='2'/%3E" } : null }) }));
  await login(page); await openScreensPage(page);
  await page.getByRole("button", { name: "Details", exact: true }).click();
  const inspector = page.getByRole("dialog");
  await inspector.getByLabel("Preferred display output").selectOption("stable-monitor");
  await expect(inspector.getByLabel("Preferred display output")).toHaveValue("stable-monitor");
  await expect(inspector.getByText(/Placement is not verified/)).toBeVisible();
  await inspector.getByRole("tab", { name: "Snapshot", exact: true }).click();
  await inspector.getByRole("button", { name: "Take Snapshot", exact: true }).click();
  await expect(inspector.getByRole("img", { name: "Latest captured screen preview", exact: true })).toBeVisible();
  expect(version).toBe(1); expect(snapshotWrites).toBe(1);
});

test("CMS-FRESH15 Pairing health revoke reconciles the orphan diagnostic list", async ({ page }) => {
  const state: MockState = { screens: [], groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, orphanPairingDeviceId: "orphan-screen" };
  await installApiMocks(page, state);
  let writes = 0;
  await page.route("**/api/v1/device-pairing/orphan-screen/revoke", route => {
    writes++; state.orphanPairingDeviceId = undefined;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ device_id: "orphan-screen", revoked: true }) });
  });
  await login(page); await openScreensPage(page);
  await expect(page.getByText("Open pairing references a missing screen", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Revoke", exact: true }).click();
  await page.getByRole("dialog", { name: "Revoke pairing?", exact: true }).getByRole("button", { name: "Revoke Pairing", exact: true }).click();
  await expect(page.getByText("No orphan device state was reported by the backend.", { exact: true })).toBeVisible();
  expect(writes).toBe(1);
});

test("create and edit consistently explain and allow an empty Screen Group", async ({ page }) => {
  const state: MockState = { screens: [], groups: [], pairings: [], recoveryByDeviceId: {}, confirmModeByCode: {}, groupCreateBodies: [], groupUpdateBodies: [] };
  await installApiMocks(page, state);
  await login(page);
  await openScreensPage(page);
  await page.getByRole("button", { name: /Screen Groups/ }).click();
  await page.getByRole("button", { name: "Create Group", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Create Screen Group", exact: true });
  await expect(dialog.getByText("Screen selection is optional. Empty groups can be saved; add screens before assigning playback.", { exact: true })).toBeVisible();
  await dialog.getByLabel("Group Name", { exact: true }).fill("Empty staged group");
  await expect(dialog.getByRole("button", { name: "Create Group", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Create Group", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Group Empty staged group", exact: true })).toBeVisible();
  expect(state.groups[0].screen_ids).toEqual([]);
  await page.getByRole("button", { name: "Edit Group Empty staged group", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Edit Screen Group", exact: true });
  await expect(dialog.getByText("Screen selection is optional. Empty groups can be saved; add screens before assigning playback.", { exact: true })).toBeVisible();
  await dialog.getByLabel("Group Name", { exact: true }).fill("Empty staged group updated");
  await expect(dialog.getByRole("button", { name: "Save Changes", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Group Empty staged group updated", exact: true })).toBeVisible();
  expect(state.groupUpdateBodies?.[0].screen_ids).toEqual([]);
});

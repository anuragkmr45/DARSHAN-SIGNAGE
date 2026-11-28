import { apiClient } from "../apiClient";
import { endpoints } from "../endpoints";
import type {
  PaginatedResponse,
  PaginatedApiResponse,
  PaginationParams,
  Screen,
  ScreenGroup,
  ScreenStatus,
  NowPlaying,
  ScreenNowPlayingResponse,
  ScreenScheduleTimelineResponse,
  ScreenAvailability,
  ScreenSnapshot,
  ScreenGroupAvailability,
  ScreenGroupNowPlaying,
  ScreensOverview,
  ScreenAspectRatioListResponse,
  ScreenFleetSummary,
  ScreenGroupListSummaryResponse,
  ScreenListSummaryResponse,
  ScreenDeliveryStatus,
  ScreenMediaCacheReportsResponse,
  ScreenDisplayState,
} from "../types";

export const screensApi = {
  // Screens
  list: (params?: PaginationParams & { status?: string }, signal?: AbortSignal) =>
    apiClient.request<PaginatedResponse<Screen>>({
      path: endpoints.screens.base,
      method: "GET",
      signal,
      query: params,
    }),

  listSummaries: (
    params?: PaginationParams & {
      status?: string;
      health?: "ONLINE" | "OFFLINE" | "STALE" | "ERROR" | "RECOVERY_REQUIRED";
      q?: string;
      include_media?: boolean;
      include_preview?: boolean;
    },
    signal?: AbortSignal,
  ) =>
    apiClient.request<ScreenListSummaryResponse>({
      path: endpoints.screens.base,
      method: "GET",
      signal,
      query: {
        ...params,
        include_summary: true,
      },
    }),

  getSummary: (signal?: AbortSignal) =>
    apiClient.request<ScreenFleetSummary>({
      path: endpoints.screens.summary,
      method: "GET",
      signal,
    }),

  getById: (screenId: string, signal?: AbortSignal) =>
    apiClient.request<Screen>({
      path: endpoints.screens.byId(screenId),
      method: "GET",
      signal,
    }),

  create: (payload: { name: string; location?: string }) =>
    apiClient.request<Screen>({
      path: endpoints.screens.base,
      method: "POST",
      body: payload,
    }),

  update: (id: string, payload: Partial<{ name: string; location?: string; is_active?: boolean }>) =>
    apiClient.request<Screen>({
      path: endpoints.screens.byId(id),
      method: "PATCH",
      body: payload,
    }),

  remove: (id: string) =>
    apiClient.request<void>({
      path: endpoints.screens.byId(id),
      method: "DELETE",
    }),

  getOverview: (
    query?: { include_media?: boolean; include_preview?: boolean; online_only?: boolean },
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ) =>
    apiClient.request<ScreensOverview>({
      path: endpoints.screens.overview,
      method: "GET",
      signal: options?.signal,
      query,
      timeoutMs: options?.timeoutMs,
    }),

  getScheduleTimeline: (
    query: {
      window_start: string;
      window_hours?: number;
      only_active_now?: boolean;
    },
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ) =>
    apiClient.request<ScreenScheduleTimelineResponse>({
      path: endpoints.screens.scheduleTimeline,
      method: "GET",
      signal: options?.signal,
      query,
      timeoutMs: options?.timeoutMs,
    }),

  getStatus: (screenId: string, signal?: AbortSignal) =>
    apiClient.request<ScreenStatus>({
      path: endpoints.screens.status(screenId),
      method: "GET",
      signal,
    }),

  getNowPlaying: (
    screenId: string,
    query?: { include_media?: boolean; include_urls?: boolean; include_preview?: boolean },
    signal?: AbortSignal,
  ) =>
    apiClient.request<ScreenNowPlayingResponse>({
      path: endpoints.screens.nowPlaying(screenId),
      method: "GET",
      signal,
      query,
    }),

  getAvailability: (screenId: string, signal?: AbortSignal) =>
    apiClient.request<ScreenAvailability>({
      path: endpoints.screens.availability(screenId),
      method: "GET",
      signal,
    }),

  getSnapshot: (screenId: string, includeUrls = true, signal?: AbortSignal) =>
    apiClient.request<ScreenSnapshot>({
      path: endpoints.screens.snapshot(screenId),
      method: "GET",
      signal,
      query: { include_urls: includeUrls },
    }),

  getDeliveryStatus: (screenId: string, limit = 10, signal?: AbortSignal) =>
    apiClient.request<ScreenDeliveryStatus>({
      path: endpoints.screens.deliveryStatus(screenId),
      method: "GET",
      signal,
      query: { limit },
    }),

  getMediaCacheReports: (screenId: string, limit = 10, signal?: AbortSignal) =>
    apiClient.request<ScreenMediaCacheReportsResponse>({
      path: endpoints.screens.mediaCacheReports(screenId),
      method: "GET",
      signal,
      query: { limit },
    }),

  triggerScreenshot: (screenId: string, payload?: { reason?: string }) =>
    apiClient.request<{ screen_id: string; command_id?: string | null }>({
      path: endpoints.screens.screenshot(screenId),
      method: "POST",
      body: payload ?? {},
    }),

  getDisplayState: (screenId: string, signal?: AbortSignal) =>
    apiClient.request<ScreenDisplayState>({
      path: endpoints.screens.displayState(screenId),
      method: "GET",
      signal,
    }),

  setDisplaySelection: (
    screenId: string,
    payload: { mode: "PRIMARY" } | { mode: "PINNED"; display_key: string; expected_profile_revision: number },
  ) =>
    apiClient.request<ScreenDisplayState>({
      path: endpoints.screens.displaySelection(screenId),
      method: "PUT",
      body: payload,
    }),

  getGroupSnapshot: (groupId: string, includeUrls = true, signal?: AbortSignal) =>
    apiClient.request<ScreenSnapshot>({
      path: endpoints.screenGroups.snapshot(groupId),
      method: "GET",
      signal,
      query: { include_urls: includeUrls },
    }),

  // Screen Groups
  createGroup: (payload: { name: string; description?: string; screen_ids?: string[] }) =>
    apiClient.request<ScreenGroup>({
      path: endpoints.screens.groups,
      method: "POST",
      body: payload,
    }),

  listGroups: (params?: PaginationParams, signal?: AbortSignal) =>
    apiClient.request<PaginatedResponse<ScreenGroup>>({
      path: endpoints.screens.groups,
      method: "GET",
      signal,
      query: params,
    }),

  listAvailableGroupScreens: (params: PaginationParams & { group_id?: string; q?: string }, signal?: AbortSignal) =>
    apiClient.request<PaginatedApiResponse<Screen>>({
      path: endpoints.screens.availableGroupScreens,
      method: "GET",
      signal,
      query: params,
    }),

  listGroupSummaries: (
    params?: PaginationParams & {
      q?: string;
    },
    signal?: AbortSignal,
  ) =>
    apiClient.request<ScreenGroupListSummaryResponse>({
      path: endpoints.screens.groups,
      method: "GET",
      signal,
      query: {
        ...params,
        include_summary: true,
      },
    }),

  getGroupById: (groupId: string, signal?: AbortSignal) =>
    apiClient.request<ScreenGroup>({
      path: endpoints.screens.groupById(groupId),
      method: "GET",
      signal,
    }),

  updateGroup: (groupId: string, payload: Partial<{ name?: string; description?: string; screen_ids?: string[] }>) =>
    apiClient.request<ScreenGroup>({
      path: endpoints.screens.groupById(groupId),
      method: "PATCH",
      body: payload,
    }),

  removeGroup: (groupId: string) =>
    apiClient.request<void>({
      path: endpoints.screens.groupById(groupId),
      method: "DELETE",
    }),

  getGroupAvailability: (groupId: string, signal?: AbortSignal) =>
    apiClient.request<ScreenGroupAvailability>({
      path: `/screen-groups/${groupId}/availability`,
      method: "GET",
      signal,
    }),

  getGroupNowPlaying: (groupId: string, signal?: AbortSignal) =>
    apiClient.request<ScreenGroupNowPlaying>({
      path: `/screen-groups/${groupId}/now-playing`,
      method: "GET",
      signal,
    }),

  listAspectRatios: (params?: { search?: string; configured_only?: boolean }, signal?: AbortSignal) =>
    apiClient.request<ScreenAspectRatioListResponse>({
      path: endpoints.screens.aspectRatios,
      method: "GET",
      signal,
      query: params,
    }),

  listAvailableScreens: (params?: PaginationParams, signal?: AbortSignal) =>
    apiClient.request<PaginatedResponse<Screen>>({
      path: "/screens",
      method: "GET",
      signal,
      query: params,
    }),
};

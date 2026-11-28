import { apiClient, ApiError } from "../apiClient";
import type { DeviceScheduleItem, DeviceScheduleSnapshot } from "../types";

type RawDeviceSnapshotResponse = {
  publish?: {
    snapshot_id?: string;
    published_at?: string;
  } | null;
  snapshot?: {
    schedule?: {
      id?: string;
      items?: Array<{
        id?: string;
        start_at?: string;
        end_at?: string;
        presentation?: {
          id?: string;
          items?: Array<{
            id?: string;
            media_id?: string;
            duration_seconds?: number;
            fit_mode?: string;
            audio_enabled?: boolean;
            page_number?: number | null;
            media?: {
              id?: string;
              type?: string;
              media_url?: string | null;
            } | null;
          }>;
          slots?: Array<{
            id?: string;
            media_id?: string;
            duration_seconds?: number;
            fit_mode?: string;
            audio_enabled?: boolean;
            page_number?: number | null;
            media?: {
              id?: string;
              type?: string;
              media_url?: string | null;
            } | null;
          }>;
        } | null;
      }>;
    };
  } | null;
  media_urls?: Record<string, string>;
  media_assets?: Record<string, {
    id: string;
    name: string;
    type: string;
    playback_url?: string | null;
    preview_url?: string | null;
    content_type?: string | null;
    source_content_type?: string | null;
    status?: string | null;
    source_url?: string | null;
    page_count?: number | null;
  }>;
  emergency?: unknown;
  default_media?: unknown;
};

export const normalizeDeviceItems = (payload: RawDeviceSnapshotResponse): DeviceScheduleItem[] => {
  const mediaUrls = payload.media_urls ?? {};
  const mediaAssets = payload.media_assets ?? {};
  const scheduleItems = payload.snapshot?.schedule?.items ?? [];

  return scheduleItems.flatMap((scheduleItem) => {
    const presentationEntries = [
      ...(scheduleItem.presentation?.items ?? []),
      ...(scheduleItem.presentation?.slots ?? []),
    ];

    return presentationEntries
      .filter((entry) => entry.media_id || entry.media?.id)
      .map((entry, index) => {
        const mediaId = entry.media_id ?? entry.media?.id ?? "";
        const mediaType = (entry.media?.type ?? "unknown").toLowerCase();
        const asset = mediaAssets[mediaId];
        const resolvedType = (asset?.type ?? mediaType).toLowerCase();
        const retiredWebpage = resolvedType === "webpage" || resolvedType === "url";

        return {
          id: entry.id ?? `${scheduleItem.id ?? "schedule-item"}-${mediaId}-${index}`,
          media_id: mediaId,
          type: resolvedType,
          name: asset?.name,
          display_ms: entry.duration_seconds ? entry.duration_seconds * 1000 : undefined,
          fit: entry.fit_mode ?? undefined,
          media_url: retiredWebpage ? undefined : asset?.playback_url ?? mediaUrls[mediaId] ?? entry.media?.media_url ?? undefined,
          preview_url: retiredWebpage ? undefined : asset?.preview_url ?? undefined,
          muted: typeof entry.audio_enabled === "boolean" ? !entry.audio_enabled : undefined,
          page_number: typeof entry.page_number === "number" ? entry.page_number : undefined,
        } satisfies DeviceScheduleItem;
      });
  });
};

export const deviceScheduleApi = {
  getSchedule: async (deviceId: string, signal?: AbortSignal) => {
    try {
      const normalizedDeviceId = typeof deviceId === "string" ? deviceId.trim() : "";
      if (!normalizedDeviceId) {
        throw new ApiError({
          status: 400,
          message: "Device id is required to load the published device snapshot.",
        });
      }

      const payload = await apiClient.request<RawDeviceSnapshotResponse>({
        path: `/device/${encodeURIComponent(normalizedDeviceId)}/snapshot`,
        method: "GET",
      signal,
        query: { include_urls: true },
      });

      return {
        id: payload.publish?.snapshot_id ?? normalizedDeviceId,
        generated_at: payload.publish?.published_at,
        fetched_at: new Date().toISOString(),
        media_urls: payload.media_urls ?? {},
        media_assets: payload.media_assets ?? {},
        schedule: {
          id: payload.snapshot?.schedule?.id,
          items: normalizeDeviceItems(payload),
        },
        emergency: payload.emergency,
        default_media: payload.default_media,
      } satisfies DeviceScheduleSnapshot;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      throw new ApiError({
        status: 500,
        message: error instanceof Error ? error.message : "Unable to fetch schedule",
      });
    }
  },
};

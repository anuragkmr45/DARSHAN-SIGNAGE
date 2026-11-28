import { apiClient } from "../apiClient";
import { endpoints } from "../endpoints";
import type {
  AppearanceSettings,
  BackupRun,
  BackupSettings,
  BrandingSettings,
  DefaultMediaSetting,
  DefaultMediaTargetsSetting,
  DefaultMediaVariantsSetting,
  GeneralSettings,
  OrgSetting,
  RecentAppLog,
  SecuritySettings,
} from "../types";

export const settingsApi = {
  list: (signal?: AbortSignal) =>
    apiClient.request<{ items: OrgSetting[] }>({
      path: endpoints.settings.base,
      method: "GET",
      signal,
    }),

  upsert: (payload: OrgSetting) =>
    apiClient.request<OrgSetting>({
      path: endpoints.settings.base,
      method: "POST",
      body: payload,
    }),

  getGeneral: (signal?: AbortSignal) =>
    apiClient.request<GeneralSettings>({
      path: endpoints.settings.general,
      method: "GET",
      signal,
    }),

  updateGeneral: (payload: GeneralSettings) =>
    apiClient.request<GeneralSettings>({
      path: endpoints.settings.general,
      method: "PUT",
      body: payload,
    }),

  getBranding: (signal?: AbortSignal) =>
    apiClient.request<BrandingSettings>({
      path: endpoints.settings.branding,
      method: "GET",
      signal,
    }),

  updateBranding: (payload: Omit<BrandingSettings, "logo_url" | "icon_url" | "favicon_url">) =>
    apiClient.request<BrandingSettings>({
      path: endpoints.settings.branding,
      method: "PUT",
      body: payload,
    }),

  getSecurity: (signal?: AbortSignal) =>
    apiClient.request<SecuritySettings>({
      path: endpoints.settings.security,
      method: "GET",
      signal,
    }),

  updateSecurity: (payload: SecuritySettings) =>
    apiClient.request<SecuritySettings>({
      path: endpoints.settings.security,
      method: "PUT",
      body: payload,
    }),

  getAppearance: (signal?: AbortSignal) =>
    apiClient.request<AppearanceSettings>({
      path: endpoints.settings.appearance,
      method: "GET",
      signal,
    }),

  updateAppearance: (payload: AppearanceSettings) =>
    apiClient.request<AppearanceSettings>({
      path: endpoints.settings.appearance,
      method: "PUT",
      body: payload,
    }),

  getBackups: (signal?: AbortSignal) =>
    apiClient.request<BackupSettings>({
      path: endpoints.settings.backups,
      method: "GET",
      signal,
    }),

  updateBackups: (payload: BackupSettings) =>
    apiClient.request<BackupSettings>({
      path: endpoints.settings.backups,
      method: "PUT",
      body: payload,
    }),

  runBackup: () =>
    apiClient.request<{ id: string; status: string; trigger_type: string }>({
      path: endpoints.settings.backupRun,
      method: "POST",
      body: {},
    }),

  deleteBackupRun: (backupId: string) =>
    apiClient.request<{ id: string; deleted: true }>({
      path: endpoints.settings.backupById(backupId),
      method: "DELETE",
    }),

  listBackupRuns: (signal?: AbortSignal) =>
    apiClient.request<{ items: BackupRun[] }>({
      path: endpoints.settings.backupHistory,
      method: "GET",
      signal,
    }),

  listLogs: (params?: { level?: string; limit?: number }, signal?: AbortSignal) =>
    apiClient.request<{ items: RecentAppLog[] }>({
      path: endpoints.settings.logs,
      method: "GET",
      signal,
      query: params,
    }),

  getDefaultMedia: (signal?: AbortSignal) =>
    apiClient.request<DefaultMediaSetting>({
      path: endpoints.settings.defaultMedia,
      method: "GET",
      signal,
    }),

  updateDefaultMedia: (mediaId: string | null) =>
    apiClient.request<DefaultMediaSetting>({
      path: endpoints.settings.defaultMedia,
      method: "PUT",
      body: { media_id: mediaId },
    }),

  getDefaultMediaVariants: (signal?: AbortSignal) =>
    apiClient.request<DefaultMediaVariantsSetting>({
      path: endpoints.settings.defaultMediaVariants,
      method: "GET",
      signal,
    }),

  updateDefaultMediaVariants: (variants: Record<string, string | null>) =>
    apiClient.request<DefaultMediaVariantsSetting>({
      path: endpoints.settings.defaultMediaVariants,
      method: "PUT",
      body: { variants },
    }),

  getDefaultMediaTargets: (signal?: AbortSignal) =>
    apiClient.request<DefaultMediaTargetsSetting>({
      path: endpoints.settings.defaultMediaTargets,
      method: "GET",
      signal,
    }),

  updateDefaultMediaTargets: (assignments: DefaultMediaTargetsSetting["assignments"], expectedRevision?: string) =>
    apiClient.request<DefaultMediaTargetsSetting>({
      path: endpoints.settings.defaultMediaTargets,
      method: "PUT",
      body: { assignments, expected_revision: expectedRevision },
    }),
};

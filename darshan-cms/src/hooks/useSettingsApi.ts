import { useSessionMutation as useMutation } from "@/hooks/useSessionMutation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsApi } from "@/api/domains/settings";
import { queryKeys } from "@/api/queryKeys";
import { applyMutationEffects, refreshQueryDependencies } from "@/api/mutationEffects";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/api/apiClient";
import { useAppSelector } from "@/store/hooks";
import type {
  AppearanceSettings,
  BackupSettings,
  BrandingSettings,
  DefaultMediaSetting,
  DefaultMediaTargetsSetting,
  DefaultMediaVariantsSetting,
  GeneralSettings,
  SecuritySettings,
} from "@/api/types";

const useSettingsQueriesEnabled = () =>
  useAppSelector((state) => Boolean(state.auth.token || state.auth.user));

function useSettingsMutation<TPayload, TData>(
  mutationFn: (payload: TPayload) => Promise<TData>,
  queryKey: readonly unknown[],
  title: string,
  description: string,
) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: false,
    onSuccess: async (data) => {
      const result = await applyMutationEffects(queryClient, { domain: "settings", canonical: { key: queryKey, data } });
      toast({ title, description: result.refreshed ? description : "Saved, but active data could not refresh. Retry loading data." });
    },
    onError: (error) => {
      toast({
        title: "Update failed",
        description: error instanceof ApiError ? error.message : "Unable to save settings.",
        variant: "destructive",
      });
    },
  });
}

export const useGeneralSettings = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.settingsGeneral,
      queryFn: ({ signal }) => settingsApi.getGeneral(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useUpdateGeneralSettings = () =>
  useSettingsMutation<GeneralSettings, GeneralSettings>(
    settingsApi.updateGeneral,
    queryKeys.settingsGeneral,
    "General settings updated",
    "General settings have been saved."
  );

export const useBrandingSettings = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.settingsBranding,
      queryFn: ({ signal }) => settingsApi.getBranding(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useUpdateBrandingSettings = () =>
  useSettingsMutation<
    Omit<BrandingSettings, "logo_url" | "icon_url" | "favicon_url">,
    BrandingSettings
  >(
    settingsApi.updateBranding,
    queryKeys.settingsBranding,
    "Branding updated",
    "Brand assets and app name have been saved."
  );

export const useSecuritySettings = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.settingsSecurity,
      queryFn: ({ signal }) => settingsApi.getSecurity(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useUpdateSecuritySettings = () =>
  useSettingsMutation<SecuritySettings, SecuritySettings>(
    settingsApi.updateSecurity,
    queryKeys.settingsSecurity,
    "Security settings updated",
    "Session timeout and password requirements have been saved."
  );

export const useAppearanceSettings = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.settingsAppearance,
      queryFn: ({ signal }) => settingsApi.getAppearance(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useUpdateAppearanceSettings = () =>
  useSettingsMutation<AppearanceSettings, AppearanceSettings>(
    settingsApi.updateAppearance,
    queryKeys.settingsAppearance,
    "Appearance updated",
    "Theme and sidebar preferences have been saved."
  );

export const useBackupSettings = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.settingsBackups,
      queryFn: ({ signal }) => settingsApi.getBackups(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useUpdateBackupSettings = () =>
  useSettingsMutation<BackupSettings, BackupSettings>(
    settingsApi.updateBackups,
    queryKeys.settingsBackups,
    "Advanced settings updated",
    "Backup and log settings have been saved."
  );

export const useBackupRuns = (authorized = true) =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.settingsBackupRuns,
      queryFn: ({ signal }) => settingsApi.listBackupRuns(signal),
      refetchInterval: 30_000,
      enabled: enabled && authorized,
    });
  };

export const useRunBackupNow = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: settingsApi.runBackup,
    retry: false,
    onSuccess: async () => {
      const result = await applyMutationEffects(queryClient, { domain: "backup" });
      toast({
        title: "Backup queued",
        description: result.refreshed ? "A full backup job has been queued." : "Backup queued. Active history could not refresh; reload the data.",
      });
    },
    onError: (error) => {
      toast({
        title: "Backup failed",
        description: error instanceof ApiError ? error.message : "Unable to queue backup.",
        variant: "destructive",
      });
    },
  });
};

export const useDeleteBackupRun = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (backupId: string) => settingsApi.deleteBackupRun(backupId),
    retry: false,
    onSuccess: async () => {
      const result = await applyMutationEffects(queryClient, { domain: "backup" });
      toast({
        title: "Backup deleted",
        description: result.refreshed ? "Backup archives and history were removed." : "Backup deleted. Active history could not refresh; reload the data.",
      });
    },
    onError: (error) => {
      toast({
        title: "Delete failed",
        description: error instanceof ApiError ? error.message : "Unable to delete backup.",
        variant: "destructive",
      });
    },
  });
};

export const useRecentLogs = (filters?: { level?: string; limit?: number }) =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.settingsLogs(filters),
      queryFn: ({ signal }) => settingsApi.listLogs(filters, signal),
      refetchInterval: 15_000,
      enabled,
    });
  };

export const useDefaultMedia = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.defaultMedia,
      queryFn: ({ signal }) => settingsApi.getDefaultMedia(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useDefaultMediaVariants = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.defaultMediaVariants,
      queryFn: ({ signal }) => settingsApi.getDefaultMediaVariants(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useUpdateDefaultMedia = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (mediaId: string | null) => settingsApi.updateDefaultMedia(mediaId),
    retry: false,
    onSuccess: async (data, mediaId) => {
      const resolvedMediaId = data?.media_id !== undefined ? data.media_id : mediaId ?? null;
      const nextData: DefaultMediaSetting = {
        media_id: resolvedMediaId,
        media: data?.media ?? null,
      };
      const freshness = await applyMutationEffects(queryClient, { domain: "default-media", canonical: { key: queryKeys.defaultMedia, data: nextData } });
      toast({
        title: resolvedMediaId ? "Default media updated" : "Default media cleared",
        description: !freshness.refreshed ? "Saved, but active data could not refresh. Retry loading data." : resolvedMediaId
          ? "New default media has been saved."
          : "Default media has been removed.",
      });
    },
    onError: (error) => {
      const message = error instanceof ApiError ? error.message : "Unable to update default media.";
      toast({
        title: "Update failed",
        description: message,
        variant: "destructive",
      });
    },
  });
};

export const useUpdateDefaultMediaVariants = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (variants: Record<string, string | null>) => settingsApi.updateDefaultMediaVariants(variants),
    retry: false,
    onSuccess: async (data) => {
      const nextData: DefaultMediaVariantsSetting = {
        global_media_id: data?.global_media_id ?? null,
        global_media: data?.global_media ?? null,
        variants: data?.variants ?? [],
      };

      const freshness = await applyMutationEffects(queryClient, { domain: "default-media", canonical: { key: queryKeys.defaultMediaVariants, data: nextData } });
      toast({
        title: "Default media variants updated",
        description: freshness.refreshed ? "Aspect-ratio fallback media has been saved." : "Saved, but active data could not refresh. Retry loading data.",
      });
    },
    onError: (error) => {
      const message = error instanceof ApiError ? error.message : "Unable to update default media variants.";
      toast({
        title: "Update failed",
        description: message,
        variant: "destructive",
      });
    },
  });
};

export const useDefaultMediaTargets = () =>
  {
    const enabled = useSettingsQueriesEnabled();
    return useQuery({
      queryKey: queryKeys.defaultMediaTargets,
      queryFn: ({ signal }) => settingsApi.getDefaultMediaTargets(signal),
      staleTime: 60_000,
      enabled,
    });
  };

export const useUpdateDefaultMediaTargets = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    // A 409 is a deliberate stale-revision result. Retrying can submit the
    // same draft against a freshly fetched revision without operator review.
    retry: false,
    mutationFn: (assignments: DefaultMediaTargetsSetting["assignments"]) => {
      const current = queryClient.getQueryData<DefaultMediaTargetsSetting>(queryKeys.defaultMediaTargets);
      return settingsApi.updateDefaultMediaTargets(assignments, current?.revision);
    },
    onSuccess: async (data) => {
      const nextData: DefaultMediaTargetsSetting = {
        assignments: data?.assignments ?? [],
        revision: data?.revision ?? "",
      };

      const freshness = await applyMutationEffects(queryClient, { domain: "default-media", canonical: { key: queryKeys.defaultMediaTargets, data: nextData } });
      toast({
        title: "Default media assignments updated",
        description: freshness.refreshed ? "Screen and group default media assignments have been saved." : "Saved, but active data could not refresh. Retry loading data.",
      });
    },
    onError: (error) => {
      const reason = error instanceof ApiError && error.details && typeof error.details === "object"
        ? (error.details as { reason?: string }).reason
        : undefined;
      if (error instanceof ApiError && error.status === 409 && reason === "DEFAULT_MEDIA_TARGETS_STALE") {
        void refreshQueryDependencies(queryClient, [queryKeys.defaultMediaTargets]);
        return;
      }
      const message = error instanceof ApiError ? error.message : "Unable to update default media assignments.";
      toast({
        title: "Update failed",
        description: message,
        variant: "destructive",
      });
    },
  });
};

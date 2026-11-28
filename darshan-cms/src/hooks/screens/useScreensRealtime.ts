import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ScreenPreviewUpdateEvent,
  ScreenRefreshRequiredEvent,
  ScreensSubscribeAck,
  ScreenStateUpdateEvent,
} from "@/api/types";
import { queryKeys } from "@/api/queryKeys";
import { createQueryHintRefresher } from "@/api/queryHintRefresh";
import { connectScreensSocket } from "@/lib/screensSocket";
import { useAppSelector } from "@/store/hooks";
import {
  SCREENS_REFRESH_DEBOUNCE_MS,
  shouldRefetchScreenDetail,
} from "@/hooks/screens/screensRealtimeUtils";

const EMPTY_SCREEN_IDS: string[] = [];

interface UseScreensRealtimeOptions {
  enabled?: boolean;
  activeScreenId?: string | null;
  includePreview?: boolean;
  onlineOnly?: boolean;
  syncMode?: "overview" | "invalidate";
  listQueryKey?: readonly unknown[];
  groupsQueryKey?: readonly unknown[];
  stateQueryKeys?: ReadonlyArray<readonly unknown[]>;
  onStateUpdate?: (payload: ScreenStateUpdateEvent) => void;
  onPreviewUpdate?: (payload: ScreenPreviewUpdateEvent) => void;
  onRefreshRequired?: (payload: ScreenRefreshRequiredEvent) => void;
  onScheduleRequestsChanged?: () => void;
}

export const useScreensRealtime = ({
  enabled = true,
  activeScreenId,
  includePreview = false,
  onlineOnly = false,
  syncMode = "overview",
  listQueryKey,
  groupsQueryKey,
  stateQueryKeys,
  onStateUpdate: handleStateUpdate,
  onPreviewUpdate: handlePreviewUpdate,
  onRefreshRequired: handleRefreshRequired,
  onScheduleRequestsChanged: handleScheduleRequestsChanged,
}: UseScreensRealtimeOptions) => {
  const queryClient = useQueryClient();
  const authToken = useAppSelector((state) => state.auth.token);
  const user = useAppSelector((state) => state.auth.user);
  const isAuthenticated = Boolean(authToken || user);
  const [isConnected, setIsConnected] = useState(false);
  const [rejectedScreenIds, setRejectedScreenIds] = useState<string[]>([]);
  const [pendingEmergencyScreenIds, setPendingEmergencyScreenIds] = useState<string[]>([]);
  const refreshTimeoutRef = useRef<number | null>(null);
  const stateRefreshTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || !isAuthenticated) {
      setIsConnected((current) => (current ? false : current));
      setRejectedScreenIds((current) => (current.length > 0 ? EMPTY_SCREEN_IDS : current));
      setPendingEmergencyScreenIds((current) => (current.length > 0 ? EMPTY_SCREEN_IDS : current));
      return;
    }

    const socket = connectScreensSocket(authToken);
    if (!socket) return;

    const overviewQueryKey = queryKeys.screensOverview({
      includeMedia: true,
      includePreview,
      onlineOnly,
    });
    const shouldSyncOverview = syncMode === "overview";

    // server_time is emission time, not an entity revision. A delayed snapshot
    // can have a newer emission time; reconcile all unversioned hints via REST.
    const hintRefresher = createQueryHintRefresher(queryClient);
    const refreshQuery = hintRefresher.refresh;

    const refetchOverview = () =>
      shouldSyncOverview
        ? refreshQuery(overviewQueryKey)
        : Promise.resolve();

    const refetchList = () =>
      listQueryKey ? refreshQuery(listQueryKey) : Promise.resolve();

    const refetchGroups = () =>
      groupsQueryKey ? refreshQuery(groupsQueryKey) : Promise.resolve();

    const refetchDetail = () => {
      if (!activeScreenId) return Promise.resolve();
      return refreshQuery(queryKeys.screenNowPlayingVariants(activeScreenId));
    };
    const refetchDependents = () => Promise.allSettled((stateQueryKeys ?? []).map(refreshQuery));

    const subscribe = () => {
      socket.emit(
        "screens:subscribe",
        {
          includeAll: true,
          screenIds: activeScreenId ? [activeScreenId] : [],
        },
        (ack?: ScreensSubscribeAck) => {
          setRejectedScreenIds(Array.isArray(ack?.rejected) ? ack.rejected : []);
        },
      );
    };

    const onConnect = () => {
      setIsConnected(true);
      subscribe();
      // Realtime messages are notifications, not the source of truth.  A
      // reconnect can have missed a schedule mutation while this browser was
      // offline, so let schedule consumers reconcile their API-backed data.
      handleScheduleRequestsChanged?.();
      void refetchOverview();
      void refetchList();
      void refetchGroups();
      void refetchDetail();
      void refetchDependents();
    };

    const onReconnect = () => {
      setIsConnected(true);
      subscribe();
      handleScheduleRequestsChanged?.();
      void refetchOverview();
      void refetchList();
      void refetchGroups();
      void refetchDetail();
      void refetchDependents();
    };

    const onDisconnect = () => {
      setIsConnected(false);
    };

    const onConnectError = () => {
      setIsConnected(false);
      void refetchOverview();
      void refetchList();
      void refetchGroups();
      void refetchDetail();
      void refetchDependents();
    };

    const queueStateRefresh = () => {
      // Bound latency under a continuous fleet stream; a trailing debounce
      // would postpone refresh forever when events arrive faster than 500ms.
      if (stateRefreshTimeoutRef.current) return;
      stateRefreshTimeoutRef.current = window.setTimeout(() => {
        stateRefreshTimeoutRef.current = null;
        void Promise.allSettled([refetchOverview(), refetchList(), refetchGroups(), refetchDetail(),
          ...(stateQueryKeys ?? []).map(refreshQuery)]);
      }, SCREENS_REFRESH_DEBOUNCE_MS);
    };

    const onStateUpdate = (payload: ScreenStateUpdateEvent) => {
      queueStateRefresh();
      handleStateUpdate?.(payload);
    };

    const onPreviewUpdate = (payload: ScreenPreviewUpdateEvent) => {
      queueStateRefresh();
      handlePreviewUpdate?.(payload);
    };

    const refreshScreenIds = new Set<string>();
    const emergencyVersions = new Map<string, number>();
    let nextEmergencyVersion = 0;
    let refreshGroupsNeeded = false;
    const onRefreshRequired = (payload: ScreenRefreshRequiredEvent) => {
      handleRefreshRequired?.(payload);
      for (const id of payload.screen_ids ?? []) refreshScreenIds.add(id);
      refreshGroupsNeeded ||= payload.reason !== "EMERGENCY" || (payload.group_ids?.length ?? 0) > 0;
      if (payload.reason === "EMERGENCY" && Array.isArray(payload.screen_ids)) {
        for (const id of payload.screen_ids) emergencyVersions.set(id, ++nextEmergencyVersion);
        setPendingEmergencyScreenIds(current => [...new Set([...current, ...payload.screen_ids!])]);
      }
      // Fixed-window batching bounds discovery under continuous hints.
      if (refreshTimeoutRef.current) return;
      refreshTimeoutRef.current = window.setTimeout(() => {
        refreshTimeoutRef.current = null;
        const screenIds = [...refreshScreenIds];
        refreshScreenIds.clear();
        const capturedEmergencyVersions = new Map(emergencyVersions);
        const tasks: Array<Promise<unknown>> = [refetchOverview(), refetchList(), refetchDependents()];
        if (refreshGroupsNeeded) tasks.push(refetchGroups());
        refreshGroupsNeeded = false;
        if (shouldRefetchScreenDetail({ screen_ids: screenIds }, activeScreenId)) tasks.push(refetchDetail());
        void Promise.allSettled(tasks).finally(() => {
          const cleared = new Set<string>();
          for (const [id, version] of capturedEmergencyVersions) {
            if (emergencyVersions.get(id) === version) {
              emergencyVersions.delete(id);
              cleared.add(id);
            }
          }
          setPendingEmergencyScreenIds(current => current.filter(id => !cleared.has(id)));
        });
      }, SCREENS_REFRESH_DEBOUNCE_MS);
    };
    const onScheduleRequestsChanged = () => {
      queueStateRefresh();
      handleScheduleRequestsChanged?.();
    };

    socket.on("connect", onConnect);
    socket.on("reconnect", onReconnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);
    socket.on("screens:state:update", onStateUpdate);
    socket.on("screens:preview:update", onPreviewUpdate);
    socket.on("screens:refresh:required", onRefreshRequired);
    socket.on("schedule-requests:changed", onScheduleRequestsChanged);

    if (socket.connected) {
      onConnect();
    } else {
      socket.connect();
    }

    return () => {
      hintRefresher.dispose();
      if (stateRefreshTimeoutRef.current) {
        window.clearTimeout(stateRefreshTimeoutRef.current);
        stateRefreshTimeoutRef.current = null;
      }
      if (refreshTimeoutRef.current) {
        window.clearTimeout(refreshTimeoutRef.current);
        refreshTimeoutRef.current = null;
      }
      socket.off("connect", onConnect);
      socket.off("reconnect", onReconnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
      socket.off("screens:state:update", onStateUpdate);
      socket.off("screens:preview:update", onPreviewUpdate);
      socket.off("screens:refresh:required", onRefreshRequired);
      socket.off("schedule-requests:changed", onScheduleRequestsChanged);
    };
  }, [
    activeScreenId,
    authToken,
    isAuthenticated,
    enabled,
    handlePreviewUpdate,
    handleRefreshRequired,
    handleScheduleRequestsChanged,
    handleStateUpdate,
    includePreview,
    groupsQueryKey,
    stateQueryKeys,
    listQueryKey,
    onlineOnly,
    queryClient,
    syncMode,
  ]);

  return {
    isConnected,
    rejectedScreenIds,
    pendingEmergencyScreenIds,
  };
};

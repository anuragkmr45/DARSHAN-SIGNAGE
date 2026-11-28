import { apiClient } from "../apiClient";
import { endpoints } from "../endpoints";
import type {
  Notification,
  NotificationUnreadCountResponse,
  PaginatedApiResponse,
  PaginationParams,
} from "../types";

export const notificationsApi = {
  list: (params?: PaginationParams & { read?: boolean }, signal?: AbortSignal) =>
    apiClient.request<PaginatedApiResponse<Notification>>({
      path: endpoints.notifications.base,
      method: "GET",
      query: params,
      signal,
    }),

  getById: (notificationId: string, signal?: AbortSignal) =>
    apiClient.request<Notification>({
      path: endpoints.notifications.byId(notificationId),
      method: "GET",
      signal,
    }),

  markRead: (notificationId: string) =>
    apiClient.request<void>({
      path: endpoints.notifications.markRead(notificationId),
      method: "POST",
    }),

  markAllRead: () =>
    apiClient.request<void>({
      path: endpoints.notifications.markAllRead,
      method: "POST",
    }),

  getUnreadCount: (signal?: AbortSignal) =>
    apiClient.request<NotificationUnreadCountResponse>({
      path: endpoints.notifications.unreadCount,
      method: "GET",
      signal,
    }),

  remove: (notificationId: string) =>
    apiClient.request<void>({
      path: endpoints.notifications.byId(notificationId),
      method: "DELETE",
    }),
};

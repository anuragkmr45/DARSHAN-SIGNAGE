import { apiClient } from "../apiClient";
import { endpoints } from "../endpoints";
import type {
  ScheduleRequest,
  ScheduleRequestListParams,
  ScheduleRequestListResponse,
  ScheduleRequestPayload,
  ScheduleRequestPublishResponse,
  ScheduleRequestReviewResponse,
  ScheduleRequestStatusSummary,
  ScheduleRequestListItem,
} from "../types";

export const scheduleRequestsApi = {
  getById: (requestId: string, signal?: AbortSignal) =>
    apiClient.request<ScheduleRequestListItem>({
      path: `${endpoints.scheduleRequests.base}/${encodeURIComponent(requestId)}`,
      method: "GET", query: { include: "schedule,schedule_items,presentations" }, signal,
    }),
  list: (params?: ScheduleRequestListParams, signal?: AbortSignal) =>
    apiClient.request<ScheduleRequestListResponse>({
      path: endpoints.scheduleRequests.base,
      method: "GET",
      signal,
      query: params,
    }),
  statusSummary: (params?: Pick<ScheduleRequestListParams, "q" | "date_field" | "date_from" | "date_to">, signal?: AbortSignal) =>
    apiClient.request<ScheduleRequestStatusSummary>({
      path: endpoints.scheduleRequests.statusSummary,
      method: "GET",
      signal,
      query: params,
    }),
  approve: (requestId: string, payload?: { comment?: string }) =>
    apiClient.request<ScheduleRequestReviewResponse>({
      path: endpoints.scheduleRequests.approve(requestId),
      method: "POST",
      body: payload,
    }),
  publish: (requestId: string, payload?: { aspect_override?: { acknowledged: true; issue_hash: string; reason?: string } }) =>
    apiClient.request<ScheduleRequestPublishResponse>({
      path: endpoints.scheduleRequests.publish(requestId),
      method: "POST",
      body: payload,
    }),
  reject: (requestId: string, payload?: { comment?: string }) =>
    apiClient.request<ScheduleRequestReviewResponse>({
      path: endpoints.scheduleRequests.reject(requestId),
      method: "POST",
      body: payload,
    }),
  cancel: (requestId: string) =>
    apiClient.request<ScheduleRequestReviewResponse>({
      path: endpoints.scheduleRequests.cancel(requestId),
      method: "POST",
    }),
  takeDown: (requestId: string, payload?: { reason?: string }) =>
    apiClient.request<ScheduleRequestReviewResponse>({
      path: endpoints.scheduleRequests.takeDown(requestId),
      method: "POST",
      body: payload,
    }),
  create: (payload: ScheduleRequestPayload) =>
    apiClient.request<ScheduleRequest>({
      path: endpoints.scheduleRequests.base,
      method: "POST",
      body: payload,
    }),
};

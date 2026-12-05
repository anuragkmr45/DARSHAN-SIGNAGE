import { apiClient } from "../apiClient";
import { endpoints } from "../endpoints";
import type {
  PaginatedResponse,
  PaginationParams,
  Presentation,
  PresentationDetail,
  PresentationSlot,
  PresentationSlotPayload,
  PresentationSlotsResponse,
} from "../types";

export const presentationsApi = {
  create: (payload: { name: string; description?: string; layout_id: string; scope_to_layout?: true }) =>
    apiClient.request<Presentation>({
      path: endpoints.presentations.base,
      method: "POST",
      body: payload,
    }),

  list: (params?: PaginationParams, signal?: AbortSignal) =>
    apiClient.request<PaginatedResponse<Presentation> | { items: Presentation[]; pagination: { page: number; limit: number; total: number } }>({
      path: endpoints.presentations.base,
      method: "GET",
      query: params,
      signal,
    }).then(result => 'pagination' in result
      ? { items: result.items, ...result.pagination }
      : result),

  getById: (presentationId: string, signal?: AbortSignal) =>
    apiClient.request<PresentationDetail>({
      path: endpoints.presentations.byId(presentationId),
      method: "GET",
      signal,
    }),

  listSlots: (presentationId: string, signal?: AbortSignal) =>
    apiClient.request<PresentationSlotsResponse>({
      path: endpoints.presentations.slots(presentationId),
      method: "GET",
      signal,
    }),

  update: (presentationId: string, payload: Partial<{ name: string; description?: string }>) =>
    apiClient.request<Presentation>({
      path: endpoints.presentations.byId(presentationId),
      method: "PATCH",
      body: payload,
    }),

  remove: (presentationId: string) =>
    apiClient.request<void>({
      path: endpoints.presentations.byId(presentationId),
      method: "DELETE",
    }),

  createSlot: (presentationId: string, payload: PresentationSlotPayload) =>
    apiClient.request<PresentationSlot>({
      path: endpoints.presentations.slots(presentationId),
      method: "POST",
      body: payload,
    }),

  replaceSlots: (presentationId: string, items: PresentationSlotPayload[]) =>
    apiClient.request<{ items: PresentationSlot[] }>({
      path: endpoints.presentations.slots(presentationId),
      method: "PUT",
      body: { items },
    }),
};

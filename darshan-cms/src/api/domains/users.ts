import { apiClient } from "../apiClient";
import { endpoints } from "../endpoints";
import type { PaginatedResponse, PaginationParams, User, PasswordPolicySettings } from "../types";

export interface InviteUserPayload {
  email: string;
  role_id: User["role_id"];
  department_id?: string;
  additional_department_ids?: string[];
}

export interface UserInvitation {
  id: string;
  email?: string;
  role_id?: User["role_id"];
  role?: User["role"];
  invited_at?: string;
  expires_at?: string;
  status?: string;
  invite_status?: string;
  invite_expires_at?: string;
}

export interface CreateUserPayload {
  email: string;
  role_id: User["role_id"];
  department_id?: string;
  additional_department_ids?: string[];
  password?: string;
  first_name?: string;
  last_name?: string;
}

export type UpdateUserPayload = Partial<Omit<User, "role">> & { role_id?: User["role_id"] };

const normalizePaginatedResponse = <T>(
  payload: PaginatedResponse<T> | { items?: T[]; pagination?: { page?: number; limit?: number; total?: number } },
  fallbackPage = 1,
  fallbackLimit = 10,
): PaginatedResponse<T> => {
  if ("page" in payload && "limit" in payload && "total" in payload) {
    return payload;
  }

  return {
    items: payload.items ?? [],
    page: payload.pagination?.page ?? fallbackPage,
    limit: payload.pagination?.limit ?? fallbackLimit,
    total: payload.pagination?.total ?? (payload.items?.length ?? 0),
  };
};

export const usersApi = {
  passwordPolicy: (signal?: AbortSignal, targetUserId?: string) =>
    apiClient.request<PasswordPolicySettings>({ path: endpoints.users.passwordPolicy, method: "GET", signal,
      query: targetUserId ? { target_user_id: targetUserId } : undefined }),
  create: (payload: CreateUserPayload) =>
    apiClient.request<User>({
      path: endpoints.users.base,
      method: "POST",
      body: payload,
    }),

  invite: (payload: InviteUserPayload) =>
    apiClient.request<{ id: string; email: string; invite_token: string; invite_expires_at?: string }>({
      path: endpoints.users.invite,
      method: "POST",
      body: payload,
    }),

  reissueInvite: (userId: string) => apiClient.request<{ id: string; email: string; invite_token: string; invite_expires_at?: string }>({
    path: endpoints.users.reissueInvite(userId), method: "POST",
  }),

  listInvitations: (
    params?: PaginationParams & { status?: string; email?: string; invited_after?: string; role_id?: string },
    signal?: AbortSignal,
  ) =>
    apiClient
      .request<
        PaginatedResponse<UserInvitation> | { items?: UserInvitation[]; pagination?: { page?: number; limit?: number; total?: number } }
      >({
        path: endpoints.users.invite,
        method: "GET",
        query: params,
        signal,
      })
      .then((response) => normalizePaginatedResponse(response, params?.page ?? 1, params?.limit ?? 10)),

  activate: (payload: { token: string; password: string; role_id?: User["role_id"] }) =>
    apiClient.request<void>({
      path: endpoints.users.activate,
      method: "POST",
      body: payload,
    }),

  resetPassword: (userId: string, payload: { new_password: string }) => {
    if (typeof payload?.new_password !== "string" || !payload.new_password.length) throw new Error("An explicit new password is required.");
    return apiClient.request<{ id: string; email: string; message: string }>({
      path: endpoints.users.resetPassword(userId),
      method: "POST",
      body: { new_password: payload.new_password },
    });
  },

  list: (
    params?: PaginationParams & {
      role_id?: string;
      role?: string;
      department_id?: string;
      is_active?: boolean;
      search?: string;
    },
    signal?: AbortSignal,
  ) =>
    apiClient
      .request<PaginatedResponse<User> | { items?: User[]; pagination?: { page?: number; limit?: number; total?: number } }>({
        path: endpoints.users.base,
        method: "GET",
        query: params,
        signal,
      })
      .then((response) => normalizePaginatedResponse(response, params?.page ?? 1, params?.limit ?? 10)),

  getById: (userId: string, signal?: AbortSignal) =>
    apiClient.request<User>({
      path: endpoints.users.byId(userId),
      method: "GET",
      signal,
    }),

  update: (userId: string, payload: UpdateUserPayload) =>
    apiClient.request<User>({
      path: endpoints.users.byId(userId),
      method: "PATCH",
      body: payload,
    }),

  remove: (userId: string) =>
    apiClient.request<void>({
      path: endpoints.users.byId(userId),
      method: "DELETE",
    }),
};

import { apiClient } from "../apiClient";
export type WithdrawalParent = { requestId: string; publishId?: never } | { publishId: string; requestId?: never };
export type WithdrawalOperation = { operation_id: string; authority_status: "WITHDRAWN"; committed_at: string;
  actor_id: string; reason: string | null; delivery_generation: number; status_resource?: string;
  allowed_actions: { reconcile: string | null } };
export type WithdrawalTarget = { screen_id: string | null; name?: string; status: "PENDING" | "CONTROL_ACCEPTED" | "RENDERER_APPLIED" | "MISSING" | "RESTRICTED_OR_UNKNOWN";
  required_revision?: string; control_accepted_at?: string | null; renderer_applied_at?: string | null; replacement_ready_at?: string | null };
export type WithdrawalDetail = WithdrawalOperation & { target_counts: { total: number; confirmed: number; missing: number; pending: number };
  targets: WithdrawalTarget[]; restricted_in_page: number; next_cursor: string | null };
const base = (parent: WithdrawalParent) => parent.requestId ? `/schedule-requests/${encodeURIComponent(parent.requestId)}/playback-transitions`
  : `/publishes/${encodeURIComponent(parent.publishId)}/playback-transitions`;
export const playbackTransitionsApi = {
  list: (parent: WithdrawalParent, signal?: AbortSignal) => apiClient.request<{ items: WithdrawalOperation[]; next_cursor: string | null }>({ path: base(parent), signal }),
  detail: (parent: WithdrawalParent, operationId: string, cursor?: string, signal?: AbortSignal) => apiClient.request<WithdrawalDetail>({
    path: `${base(parent)}/${encodeURIComponent(operationId)}`, query: { cursor, limit: 20 }, signal }),
  reconcile: (parent: WithdrawalParent, operationId: string, key: string) => apiClient.request<{ operation_id: string; delivery_generation: number; repeated: boolean }>({
    path: `${base(parent)}/${encodeURIComponent(operationId)}/reconcile`, method: "POST", headers: { "Idempotency-Key": key }, body: {} }),
};

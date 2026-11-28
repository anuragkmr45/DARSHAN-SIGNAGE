import { partialMatchKey, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { queryKeys } from "./queryKeys";
import { apiClient } from "./apiClient";

export type MutationDomain = "screen" | "pairing" | "screen-capture" | "emergency" | "group" | "schedule" | "settings" | "backup" | "default-media" | "user" | "invitation" | "role" | "department" | "layout" | "presentation" | "media" | "webhook" | "api-key" | "sso" | "notification" | "live-source" | "live-runtime" | "chat-message" | "chat-pins" | "chat-bookmarks" | "chat-conversation" | "chat-read" | "chat-restore";

/** Business dependencies only. POST preflights, signing and telemetry do not call this. */
export function mutationDependencyKeys(domain: MutationDomain, id?: string): QueryKey[] {
  const playback: QueryKey[] = [["screens", "list"], ["screens", "summary"], ["screens", "overview"],
    ["screens", "schedule-timeline"], ["screens", "now-playing"], ["screens", "snapshot"],
    ["screens", "delivery-status"],
    ["screen"], ["screen-status"], ["screen-availability"], ["device-schedule"], ["schedule-reservations"],
    ["dashboard", "all-screens-overview"], ["schedule-snapshot-group-members"]];
  switch (domain) {
    case "screen": return [...playback, id ? ["screen", id] : ["screen"], id ? ["screen-status", id] : ["screen-status"], id ? ["screen-availability", id] : ["screen-availability"],
      ["screen-groups"], id ? ["screen-display-state", id] : ["screen-display-state"], queryKeys.defaultMediaScreens];
    case "screen-capture": return [["screens", "snapshot"], ["screens", "now-playing"], ["screens", "overview"], ["screens", "list"], ["screens", "delivery-status"]];
    case "pairing": return [...playback, ["screen"], ["screen-status"], ["screen-display-state"], ["device-pairing"], ["device-pairings"], queryKeys.defaultMediaScreens];
    case "emergency": return [...playback, queryKeys.emergencyStatus, ["emergency", "history"], ["schedule-requests"], ["schedule-request"]];
    case "group": return [...playback, ["screen-groups"], id ? ["screen-group", id] : ["screen-group"],
      queryKeys.defaultMediaScreenGroups];
    case "schedule": return [...playback, ["schedule-requests"], ["schedule-request"], ["schedules"], ["reports"], ["playback-transitions"]];
    case "default-media": return [...playback, queryKeys.defaultMedia, queryKeys.defaultMediaTargets, queryKeys.defaultMediaVariants];
    case "settings": return [];
    case "backup": return [queryKeys.settingsBackupRuns];
    case "user": return [["users"], ["user"], ["departments"], ["department-operators"], ["self-authorization"], ["chat", "users-directory"], ["chat", "create", "users"], ["chat", "invite", "users"]];
    case "invitation": return [["invitations"]];
    case "role": return [["roles"], ["role"], ["users"], ["department-operators"], ["self-authorization"]];
    case "department": return [["departments"], ["department"], ["department-operators"], ["users"], ["media"], ["layouts"], ["presentations"], ["schedule-requests"]];
    case "layout": return [["layouts"], ["layout"], ["presentations"], ["schedule-request"], ["schedule-requests"]];
    case "presentation": return [["presentations"], ["presentation"], ["live-authoring-presentations"], ["live-authoring-preparation"], ["schedule-request"], ["schedule-requests"]];
    case "media": return [["media"], ["chat", "attachment-picker"], ["dashboard", "media-storage-modal"], ["reports-storage"], ["metrics-overview"], ["settings", "branding", "media-picker"], queryKeys.defaultMedia, queryKeys.defaultMediaVariants, queryKeys.defaultMediaTargets, ["presentation"], ["presentations"]];
    case "webhook": return [["webhooks"]];
    case "api-key": return [["api-keys"]];
    case "sso": return [["sso-config"]];
    case "notification": return [["notifications"]];
    case "live-source": return [queryKeys.liveSessions, ["live-authoring-sources"], ["live-authoring-source"], ["schedule-request"], ["schedule-requests"]];
    case "live-runtime": return [["live-runtime-occurrences"], ...playback];
    case "chat-message": return [["chat", "messages", id], ["chat", "thread", id], ["chat", "catch-up", id], ["chat", "pins", id], ["chat", "bookmarks", id], ["chat", "conversations"]];
    case "chat-pins": return [["chat", "pins", id]];
    case "chat-bookmarks": return [["chat", "bookmarks", id]];
    case "chat-read": return [["chat", "conversations"]];
    case "chat-conversation": return [["chat", "conversations"], ...(id ? [["chat", "resolve-conversation", id], ["chat", "members", id]] : [])];
    case "chat-restore": return [["chat", "conversations"], ["chat", "deleted-conversations"], ["chat", "deleted-messages"], ["chat", "resolve-conversation"], ["chat", "messages"], ["chat", "thread"], ["chat", "pins"], ["chat", "bookmarks"]];
  }
}

const cancelReads = (client: QueryClient, keys: QueryKey[]) => Promise.all(keys.map(queryKey => client.cancelQueries({ queryKey })));
const refetchDependencies = async (client: QueryClient, keys: QueryKey[]) => {
  const results = await Promise.allSettled(keys.map(queryKey => client.invalidateQueries({ queryKey, refetchType: "active" }, { throwOnError: true })));
  return results.every(result => result.status === "fulfilled");
};

/** Fresh evidence after a hint, conflict, or explicit read retry; says nothing about a write. */
export async function refreshQueryDependencies(client: QueryClient, keys: QueryKey[]) {
  const generation = apiClient.getSessionGeneration();
  await cancelReads(client, keys);
  if (generation !== apiClient.getSessionGeneration()) return false;
  return refetchDependencies(client, keys);
}

/** Called only after a write committed. A refresh error must never turn it into a failed write. */
export async function applyMutationEffects(client: QueryClient, input: {
  domain: MutationDomain;
  id?: string;
  canonical?: { key: QueryKey; data: unknown };
  patch?: () => void;
  expectedGeneration?: number;
}) {
  const generation = input.expectedGeneration ?? apiClient.getSessionGeneration();
  if (generation !== apiClient.getSessionGeneration()) return { saved: true as const, refreshed: false };
  const keys = [...mutationDependencyKeys(input.domain, input.id), ...(input.canonical ? [input.canonical.key] : [])];
  const distinct = [...new Map(keys.map(key => [JSON.stringify(key), key])).values()];
  // A namespace already covers its canonical detail key. Invalidating both
  // would cancel our own fresh GET and immediately start a duplicate request.
  const unique = distinct.filter(key => !distinct.some(other => other.length < key.length && partialMatchKey(key, other)));
  await cancelReads(client, unique);
  if (generation !== apiClient.getSessionGeneration()) return { saved: true as const, refreshed: false };
  if (input.canonical) client.setQueryData(input.canonical.key, input.canonical.data);
  input.patch?.();
  return { saved: true as const, refreshed: await refetchDependencies(client, unique) };
}

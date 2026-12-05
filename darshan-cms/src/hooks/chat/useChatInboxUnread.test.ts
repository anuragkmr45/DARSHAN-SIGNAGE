import { afterEach, expect, test, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
const state = vi.hoisted(() => ({ client: null as QueryClient | null, query: {} as any,
  listeners: new Map<string, () => void>(), cleanups: [] as Array<() => void> }));
vi.mock("react", () => ({ useEffect: (effect: () => (() => void) | undefined) => { const cleanup = effect(); if (cleanup) state.cleanups.push(cleanup); } }));
vi.mock("@tanstack/react-query", async original => ({ ...await original<typeof import("@tanstack/react-query")>(), useQueryClient: () => state.client }));
vi.mock("./useChatQueries", () => ({ chatQueryKeys: { conversations: ["chat", "conversations"] }, useChatConversationsList: () => state.query }));
vi.mock("@/store/hooks", () => ({ useAppSelector: () => "session" }));
vi.mock("@/lib/chatSocket", () => ({ connectChatSocket: () => ({ connected: false,
  on: (event: string, callback: () => void) => state.listeners.set(event, callback),
  off: (event: string) => state.listeners.delete(event) }) }));
import { useChatInboxUnread } from "./useChatInboxUnread";
afterEach(() => { state.cleanups.splice(0).forEach(cleanup => cleanup()); state.client?.clear(); state.listeners.clear(); vi.useRealTimers(); });
test("missing or failed REST evidence remains unknown rather than crashing or inventing zero", () => {
  state.client = new QueryClient();
  state.query = { data: {} }; expect(useChatInboxUnread(true).unreadTotal).toBeUndefined();
  state.query = { data: { items: [{ unread_count: 4 }] }, isError: true }; expect(useChatInboxUnread(true).unreadTotal).toBeUndefined();
  state.query = { data: { items: [{ unread_count: 4 }, { unread_count: 2 }] } };
  expect(useChatInboxUnread(true).unreadTotal).toBe(6);
  expect(useChatInboxUnread(false).unreadTotal).toBeUndefined();
});
test("private inbox hint cancels a pre-hint read and cleanup does not own conversation subscriptions", async () => {
  vi.useFakeTimers(); const client = state.client = new QueryClient();
  state.query = {};
  const pending: Array<{ signal: AbortSignal; resolve: (data: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: ["chat", "conversations"], queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  useChatInboxUnread(true);
  state.listeners.get("chat:inbox:changed")!();
  await vi.advanceTimersByTimeAsync(500);
  expect(pending).toHaveLength(2); expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve({ items: [{ unread_count: 3 }] }); await vi.advanceTimersByTimeAsync(0);
  pending[0].resolve({ items: [{ unread_count: 0 }] }); await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(["chat", "conversations"])).toEqual({ items: [{ unread_count: 3 }] });
  state.cleanups.splice(0).forEach(cleanup => cleanup());
  expect(state.listeners.size).toBe(0); unsubscribe();
});

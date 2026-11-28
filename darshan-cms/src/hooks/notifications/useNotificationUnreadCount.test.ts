import { afterEach, expect, test, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const setup = vi.hoisted(() => ({ listeners: new Map<string, (payload?: unknown) => void>(), client: null as QueryClient | null }));
vi.mock("react", () => ({ useEffect: (effect: () => unknown) => effect(), useMemo: (fn: () => unknown) => fn(), useState: (value: unknown) => [value, vi.fn()] }));
vi.mock("@tanstack/react-query", async original => ({ ...await original<typeof import("@tanstack/react-query")>(),
  useQueryClient: () => setup.client, useQuery: () => ({ data: { unread_total: 0 }, isLoading: false, refetch: vi.fn() }) }));
vi.mock("@/store/hooks", () => ({ useAppSelector: (selector: (state: unknown) => unknown) => selector({ auth: { token: "test", user: {} } }) }));
vi.mock("@/lib/notificationsSocket", () => ({ connectNotificationsSocket: () => ({ connected: false, connect: vi.fn(), emit: vi.fn(),
  on: (event: string, callback: (payload?: unknown) => void) => setup.listeners.set(event, callback), off: vi.fn() }) }));
import { useNotificationUnreadCount, notificationUnreadCountQueryKey } from "./useNotificationUnreadCount";

afterEach(() => { setup.client?.clear(); setup.listeners.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a late notification count cannot replace saved read status and old pending REST is canceled", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const pending: Array<{ signal: AbortSignal; resolve: (value: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: notificationUnreadCountQueryKey,
    queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  client.setQueryData(notificationUnreadCountQueryKey, { unread_total: 0 });
  useNotificationUnreadCount();
  setup.listeners.get("notifications:count")!({ unread_total: 7 });
  expect(client.getQueryData(notificationUnreadCountQueryKey)).toEqual({ unread_total: 0 });
  for (let i = 0; i < 6; i++) {
    setup.listeners.get("notifications:count")!({ unread_total: 7 });
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(pending).toHaveLength(2);
  expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve({ unread_total: 0 });
  await vi.advanceTimersByTimeAsync(0);
  pending[0].resolve({ unread_total: 7 });
  await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(notificationUnreadCountQueryKey)).toEqual({ unread_total: 0 });
  unsubscribe();
});

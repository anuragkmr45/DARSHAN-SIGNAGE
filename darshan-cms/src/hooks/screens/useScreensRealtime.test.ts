import { afterEach, expect, test, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { queryKeys } from "@/api/queryKeys";

const setup = vi.hoisted(() => ({ listeners: new Map<string, (payload: any) => void>(), client: null as QueryClient | null, states: [] as unknown[] }));
vi.mock("react", () => ({
  useEffect: (effect: () => unknown) => effect(), useMemo: (fn: () => unknown) => fn(),
  useRef: (current: unknown) => ({ current }), useState: (value: unknown) => {
    const index = setup.states.push(value) - 1;
    return [value, (next: unknown) => { setup.states[index] = typeof next === "function" ? next(setup.states[index]) : next; }];
  },
}));
vi.mock("@tanstack/react-query", async (original) => ({ ...await original<typeof import("@tanstack/react-query")>(), useQueryClient: () => setup.client }));
vi.mock("@/store/hooks", () => ({ useAppSelector: (selector: (state: unknown) => unknown) => selector({ auth: { token: "test", user: {} } }) }));
vi.mock("@/lib/screensSocket", () => ({ connectScreensSocket: () => ({
  connected: false, connect: vi.fn(), emit: vi.fn(),
  on: (event: string, handler: (payload: any) => void) => setup.listeners.set(event, handler), off: vi.fn(),
}) }));
import { useScreensRealtime } from "./useScreensRealtime";

afterEach(() => { setup.client?.clear(); setup.listeners.clear(); setup.states.length = 0; vi.useRealTimers(); vi.unstubAllGlobals(); });

test("continuous hints let a slow own REST refresh finish and queue a trailing fresh read", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = queryKeys.screensScheduleTimeline();
  const pending: Array<{ signal: AbortSignal; resolve: (data: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  useScreensRealtime({ stateQueryKeys: [key] });
  for (let i = 0; i < 6; i++) {
    setup.listeners.get("screens:state:update")!({ screen: { id: "A" } });
    await vi.advanceTimersByTimeAsync(250);
  }
  expect(pending).toHaveLength(2);
  expect(pending[0].signal.aborted).toBe(true);
  expect(pending[1].signal.aborted).toBe(false);
  pending[1].resolve({ authority: "current" });
  await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual({ authority: "current" });
  expect(pending).toHaveLength(3);
  pending[0].resolve({ authority: "obsolete" });
  pending[2].resolve({ authority: "latest" });
  await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual({ authority: "latest" });
  unsubscribe();
});

test("unversioned late state is an invalidation hint, never an overwrite of newer REST authority", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = queryKeys.screenNowPlaying("screen-1", { includeMedia: true, includePreview: true });
  const current = { screen_id: "screen-1", publish: null, emergency: null, server_time: "2026-11-28T10:00:00Z" };
  client.setQueryData(key, current);
  const invalidate = vi.spyOn(client, "invalidateQueries");
  useScreensRealtime({ activeScreenId: "screen-1", includePreview: true });
  setup.listeners.get("screens:state:update")!({ server_time: "2026-11-28T10:00:01Z",
    screen: { id: "screen-1", name: "Lobby", status: "ACTIVE", publish: { publish_id: "withdrawn-A" } } });
  expect(client.getQueryData(key)).toEqual(current);
  await vi.advanceTimersByTimeAsync(500);
  expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: queryKeys.screenNowPlayingVariants("screen-1") }));
});

test("health/search filtering and page order come from REST under a continuous event stream", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = queryKeys.screensList({ health: "ONLINE", q: "lobby", page: 2, limit: 1 });
  const initial = { items: [{ id: "screen-1", name: "Lobby A", health_state: "ONLINE" }], total: 2 };
  const authoritative = { items: [{ id: "screen-2", name: "Lobby B", health_state: "ONLINE" }], total: 1 };
  client.setQueryData(key, initial);
  const fetchPage = vi.fn(async () => authoritative);
  const observer = new QueryObserver(client, { queryKey: key, queryFn: fetchPage, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  useScreensRealtime({ syncMode: "invalidate", listQueryKey: key });
  for (let i = 0; i < 6; i++) {
    setup.listeners.get("screens:state:update")!({ screen: { id: "screen-1", name: "No longer matches", status: "OFFLINE", health_state: "OFFLINE" } });
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(fetchPage).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(key)).toEqual(authoritative);
  unsubscribe();
});

test.each(["screens:refresh:required", "schedule-requests:changed", "connect", "reconnect"])("%s cancels an old dependent timeline read before fetching fresh authority", async (event) => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = queryKeys.screensScheduleTimeline({ windowStart: "2026-11-28T00:00:00Z", onlyActiveNow: true });
  const pending: Array<{ signal: AbortSignal; resolve: (value: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, retry: false, queryFn: ({ signal }) =>
    new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  expect(pending).toHaveLength(1);
  useScreensRealtime({ stateQueryKeys: [key] });
  setup.listeners.get(event)!({ reason: "TAKE_DOWN", screen_ids: ["screen-1"] });
  await vi.advanceTimersByTimeAsync(500);
  expect(pending[0].signal.aborted).toBe(true);
  expect(pending).toHaveLength(2);
  pending[1].resolve({ screens: [], authority: "withdrawn" });
  await vi.advanceTimersByTimeAsync(0);
  pending[0].resolve({ screens: [{ id: "screen-1", publish: "withdrawn-A" }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual({ screens: [], authority: "withdrawn" });
  unsubscribe();
});

test("continuous refresh hints have bounded latency and emergency cleanup cannot erase newer pending hints", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = queryKeys.screensScheduleTimeline();
  const completions: Array<() => void> = [];
  const invalidate = vi.spyOn(client, "invalidateQueries").mockImplementation(() => new Promise<void>(resolve => completions.push(resolve)));
  useScreensRealtime({ stateQueryKeys: [key] });
  const hint = setup.listeners.get("screens:refresh:required")!;
  hint({ reason: "EMERGENCY", screen_ids: ["A"] });
  await vi.advanceTimersByTimeAsync(100);
  hint({ reason: "EMERGENCY", screen_ids: ["B"] });
  await vi.advanceTimersByTimeAsync(100);
  hint({ reason: "TAKE_DOWN", screen_ids: ["C"] });
  expect(setup.states[2]).toEqual(["A", "B"]);
  await vi.advanceTimersByTimeAsync(300);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
  hint({ reason: "EMERGENCY", screen_ids: ["A"] });
  completions.splice(0).forEach(resolve => resolve());
  await vi.advanceTimersByTimeAsync(0);
  expect(setup.states[2]).toEqual(["A"]);
  await vi.advanceTimersByTimeAsync(500);
  completions.splice(0).forEach(resolve => resolve());
  await vi.advanceTimersByTimeAsync(0);
  expect(setup.states[2]).toEqual([]);
});

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

const state = vi.hoisted(() => ({ client: null as QueryClient | null,
  auth: { token: "session-a", user: { id: "self" } } as any,
  values: [] as any[], refs: [] as Array<{ current: any }>, stateIndex: 0, refIndex: 0,
  cleanup: undefined as undefined | (() => void), connected: true,
  acknowledgements: [] as Array<(payload: unknown) => void>,
  listeners: new Map<string, (payload?: any) => void>(), callbacks: [] as Array<{ run: () => void; ms: number }>,
}));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useMemo: (fn: () => unknown) => fn(),
  useRef: (value: unknown) => state.refs[state.refIndex++] ?? (state.refs[state.refIndex - 1] = { current: value }),
  useState: (initial: unknown) => {
    const index = state.stateIndex++;
    if (!(index in state.values)) state.values[index] = initial;
    return [state.values[index], (next: any) => { state.values[index] = typeof next === "function" ? next(state.values[index]) : next; }];
  },
  useEffect: (effect: () => (() => void) | undefined) => { state.cleanup?.(); state.cleanup = effect(); },
}));
vi.mock("@tanstack/react-query", async original => ({ ...await original<typeof import("@tanstack/react-query")>(), useQueryClient: () => state.client }));
vi.mock("@/store/hooks", () => ({ useAppSelector: (select: (value: unknown) => unknown) => select({ auth: state.auth }) }));
vi.mock("@/api/domains/chat", () => ({ chatApi: { resolveConversation: vi.fn(async () => ({})) }, normalizeChatError: () => ({ httpStatus: 0 }) }));
vi.mock("@/lib/chatSocket", () => ({ connectChatSocket: () => ({
  connected: state.connected, connect: vi.fn(),
  emit: (_event: string, _payload: unknown, ack?: (payload: unknown) => void) => { if (ack) state.acknowledgements.push(ack); },
  on: (event: string, callback: (payload?: any) => void) => state.listeners.set(event, callback),
  off: (event: string, callback: (payload?: any) => void) => { if (state.listeners.get(event) === callback) state.listeners.delete(event); },
}) }));
import { useChatRealtime } from "@/hooks/chat/useChatRealtime";
import { apiClient } from "@/api/apiClient";

const render = (room = "room-a", onRejected?: (id: string) => void) => {
  state.stateIndex = 0; state.refIndex = 0;
  return useChatRealtime({ activeConversationId: room, subscribedConversationIds: [room], onActiveConversationRejected: onRejected });
};
const hint = (patch: Record<string, unknown> = {}) => state.listeners.get("chat:typing")!({ conversationId: "room-a", userId: "peer", isTyping: true, ttlSeconds: 7, ...patch });
const typing = () => state.values[1] as Record<string, string[]>;

beforeEach(() => {
  vi.useFakeTimers();
  state.client = new QueryClient(); state.auth = { token: "session-a", user: { id: "self" } };
  state.values = []; state.refs = []; state.stateIndex = 0; state.refIndex = 0;
  state.listeners.clear(); state.callbacks = []; state.connected = true; state.cleanup = undefined; state.acknowledgements = [];
  vi.stubGlobal("window", { clearTimeout, setTimeout: (run: () => void, ms: number) => {
    state.callbacks.push({ run, ms }); return setTimeout(run, ms);
  } });
});
afterEach(() => {
  state.cleanup?.(); state.cleanup = undefined; state.client?.clear();
  vi.useRealTimers(); vi.unstubAllGlobals();
});

test("recipient typing expires at its bounded lifetime even when no stop packet arrives", async () => {
  render(); hint({ ttlSeconds: 600 });
  expect(typing()["room-a"]).toEqual(["peer"]);
  await vi.advanceTimersByTimeAsync(6999);
  expect(typing()["room-a"]).toEqual(["peer"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(typing()["room-a"]).toEqual([]);
  hint({ ttlSeconds: Number.NaN });
  await vi.advanceTimersByTimeAsync(4000);
  expect(typing()["room-a"]).toEqual([]);
});

test("renewal owns its timer, stop clears it, and unrelated/self hints are ignored", async () => {
  render(); hint();
  const oldTimeout = state.callbacks.find(callback => callback.ms === 7000)!;
  await vi.advanceTimersByTimeAsync(6000); hint();
  oldTimeout.run();
  expect(typing()["room-a"]).toEqual(["peer"]);
  hint({ conversationId: "other" }); hint({ userId: "self" });
  expect(typing()["other"]).toBeUndefined();
  hint({ isTyping: false });
  expect(typing()["room-a"]).toEqual([]);
  await vi.advanceTimersByTimeAsync(7000);
  expect(typing()["room-a"]).toEqual([]);
});

test("a subscription refresh clears both timers and rendered hints; disposed handlers cannot revive them", async () => {
  render(); hint();
  const oldTyping = state.listeners.get("chat:typing")!;
  const oldTimeout = state.callbacks.find(callback => callback.ms === 7000)!;
  render(); // Same room, new list/subscription lifecycle, as after a REST refresh.
  expect(typing()).toEqual({});
  oldTyping({ conversationId: "room-a", userId: "peer", isTyping: true, ttlSeconds: 7 }); oldTimeout.run();
  expect(typing()).toEqual({});
  hint(); expect(typing()["room-a"]).toEqual(["peer"]);
  await vi.advanceTimersByTimeAsync(7000);
  expect(typing()["room-a"]).toEqual([]);
});

test("disconnect, route and authentication replacements clear hints and fence old callbacks", () => {
  render(); hint();
  const disconnectedTyping = state.listeners.get("chat:typing")!;
  state.listeners.get("disconnect")!();
  expect(typing()).toEqual({});
  disconnectedTyping({ conversationId: "room-a", userId: "peer", isTyping: true });
  expect(typing()).toEqual({});
  state.listeners.get("reconnect")!(); hint();
  const oldTyping = state.listeners.get("chat:typing")!;
  render("room-b"); expect(typing()).toEqual({});
  oldTyping({ conversationId: "room-a", userId: "peer", isTyping: true });
  expect(typing()).toEqual({});
  const oldSessionTyping = state.listeners.get("chat:typing")!;
  state.auth = { token: undefined, user: undefined }; render("room-b");
  oldSessionTyping({ conversationId: "room-b", userId: "peer", isTyping: true });
  expect(typing()).toEqual({});
});

test("a delayed subscription rejection cannot act on a newer route or logged-out session", () => {
  const rejected = vi.fn();
  render("room-a", rejected);
  const previousRouteAck = state.acknowledgements[0];
  render("room-b", rejected);
  previousRouteAck({ subscribed: [], rejected: ["room-a"] });
  expect(rejected).not.toHaveBeenCalled();
  expect(state.values[2]).toEqual([]);
  const previousSessionAck = state.acknowledgements[1];
  state.auth = { token: undefined, user: undefined }; render("room-b", rejected);
  previousSessionAck({ subscribed: [], rejected: ["room-b"] });
  expect(rejected).not.toHaveBeenCalled();
  expect(state.values[2]).toEqual([]);
});

test("an older subscription acknowledgement cannot override a newer reconnect or a current rejection", () => {
  const rejected = vi.fn();
  render("room-a", rejected);
  const oldAck = state.acknowledgements[0];
  state.listeners.get("disconnect")!();
  oldAck({ subscribed: [], rejected: ["room-a"] });
  expect(rejected).not.toHaveBeenCalled();
  state.listeners.get("connect")!();
  const currentAck = state.acknowledgements[1];
  currentAck({ subscribed: ["room-a"], rejected: [] });
  oldAck({ subscribed: [], rejected: ["room-a"] });
  expect(rejected).not.toHaveBeenCalled();
  expect(state.values[2]).toEqual([]);
  currentAck({ subscribed: [], rejected: ["room-a"] });
  expect(rejected).toHaveBeenCalledTimes(1);
  expect(rejected).toHaveBeenCalledWith("room-a");
});

test("a subscription acknowledgement is fenced immediately when the cookie session generation changes", () => {
  const rejected = vi.fn();
  render("room-a", rejected);
  const ack = state.acknowledgements[0];
  apiClient.invalidateSession(); // Authentication is fenced before Redux/effect cleanup.
  ack({ subscribed: [], rejected: ["room-a"] });
  expect(rejected).not.toHaveBeenCalled();
  expect(state.values[2]).toEqual([]);
});

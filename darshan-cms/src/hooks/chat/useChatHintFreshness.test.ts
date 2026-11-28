import { afterEach, expect, test, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const setup = vi.hoisted(() => ({ listeners: new Map<string, (payload?: unknown) => void>(), client: null as QueryClient | null, listMessages: vi.fn() }));
vi.mock("react", () => ({ useEffect: (effect: () => unknown) => effect(), useMemo: (fn: () => unknown) => fn(),
  useRef: (value: unknown) => ({ current: value }), useState: (value: unknown) => [value, vi.fn()] }));
vi.mock("@tanstack/react-query", async original => ({ ...await original<typeof import("@tanstack/react-query")>(), useQueryClient: () => setup.client }));
vi.mock("@/store/hooks", () => ({ useAppSelector: (selector: (state: unknown) => unknown) => selector({ auth: { token: "test", user: { id: "actor" } } }) }));
vi.mock("@/lib/chatSocket", () => ({ connectChatSocket: () => ({ connected: false, connect: vi.fn(), emit: vi.fn(),
  on: (event: string, callback: (payload: unknown) => void) => setup.listeners.set(event, callback), off: vi.fn() }) }));
vi.mock("@/api/domains/chat", async original => {
  const module = await original<typeof import("@/api/domains/chat")>();
  return { ...module, chatApi: { ...module.chatApi, listMessages: setup.listMessages } };
});
import { useChatRealtime } from "./useChatRealtime";
import { chatQueryKeys } from "./useChatQueries";
import { applyMutationEffects } from "@/api/mutationEffects";

afterEach(() => { setup.client?.clear(); setup.listeners.clear(); setup.listMessages.mockReset(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a delayed reconnect catch-up cannot reinsert a row after a committed mutation reconciled it away", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = chatQueryKeys.messages("room");
  const current = { pages: [{ items: [{ id: "message", seq: 1, body_text: "Current edit" }] }], pageParams: [{ latest: true }] };
  client.setQueryData(key, current);
  let resolveRead!: (value: unknown) => void;
  setup.listMessages.mockImplementation(() => new Promise(resolve => { resolveRead = resolve; }));
  useChatRealtime({ activeConversationId: "room" });
  setup.listeners.get("connect")!();
  await vi.advanceTimersByTimeAsync(0);
  await applyMutationEffects(client, { domain: "chat-message", id: "room", patch: () => client.setQueryData(key, current) });
  resolveRead({ items: [{ id: "removed", seq: 2, body_text: "Obsolete body" }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual(current);
});

test("a delayed edit event cannot overwrite canonical message state or reuse a pre-edit pending read", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = chatQueryKeys.messages("room");
  const current = { pages: [{ items: [{ id: "message", seq: 1, body_text: "Current edit" }] }], pageParams: [{ latest: true }] };
  const pending: Array<{ signal: AbortSignal; resolve: (data: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  client.setQueryData(key, current);
  useChatRealtime({ activeConversationId: "room" });
  setup.listeners.get("chat:message:updated")!({ conversationId: "room", messageId: "message", patch: { body_text: "Old edit" } });
  expect(client.getQueryData(key)).toEqual(current);
  await vi.advanceTimersByTimeAsync(500);
  expect(pending).toHaveLength(2);
  expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve(current);
  await vi.advanceTimersByTimeAsync(0);
  pending[0].resolve({ pages: [{ items: [{ id: "message", seq: 1, body_text: "Old edit" }] }], pageParams: [{ latest: true }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual(current);
  unsubscribe();
});

test("a delayed pin event cannot restore a pin removed by a successful write", () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = chatQueryKeys.pins("room");
  client.setQueryData(key, { items: [] });
  useChatRealtime({ activeConversationId: "room" });
  setup.listeners.get("chat:pin:update")!({ conversationId: "room", messageId: "message", pinned: true, pin: { id: "old-pin", message_id: "message" } });
  expect(client.getQueryData(key)).toEqual({ items: [] });
});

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

test("a restoration hint cancels an old tombstone read and replayed delete/update events only reconcile canonical state", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = chatQueryKeys.messages("room");
  const page = (deleted: boolean) => ({ pages: [{ items: [{ id: "message", seq: 1, body_text: deleted ? null : "Canonical restored instruction", deleted_at: deleted ? "2026-12-07T12:00:00Z" : null, attachments: [], reactions: [] }] }], pageParams: [{ latest: true }] });
  const tombstone = page(true), restored = page(false);
  const pending: Array<{ signal: AbortSignal; resolve: (data: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  client.setQueryData(key, tombstone);
  useChatRealtime({ activeConversationId: "room" });
  setup.listeners.get("chat:message:updated")!({ conversationId: "room", messageId: "message", patch: {} });
  expect(client.getQueryData(key)).toEqual(tombstone);
  await vi.advanceTimersByTimeAsync(500);
  expect(pending).toHaveLength(2); expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve(restored); await vi.advanceTimersByTimeAsync(0);
  pending[0].resolve(tombstone); await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual(restored);
  // An old deletion broadcast cannot re-hide the restored message.
  setup.listeners.get("chat:message:deleted")!({ conversationId: "room", messageId: "message", seq: 1 });
  expect(client.getQueryData(key)).toEqual(restored);
  await vi.advanceTimersByTimeAsync(500);
  pending[2].resolve(restored); await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual(restored);
  // Nor can a replayed restoration/edit payload resurrect a newer real deletion.
  client.setQueryData(key, tombstone);
  setup.listeners.get("chat:message:updated")!({ conversationId: "room", messageId: "message", patch: { deleted_at: null, body_text: "Untrusted event body" } });
  expect(client.getQueryData(key)).toEqual(tombstone);
  await vi.advanceTimersByTimeAsync(500);
  pending[3].resolve(tombstone); await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual(tombstone);
  unsubscribe();
});

test("a content-free restore inbox hint refreshes another administrator's open deleted lists and fences their older GETs", async () => {
  vi.useFakeTimers(); vi.stubGlobal("window", { setTimeout, clearTimeout });
  const client = setup.client = new QueryClient();
  const key = ["chat", "deleted-messages", 1];
  const before = { items: [{ id: "keep-a" }, { id: "restored-b" }, { id: "keep-c" }] };
  const after = { items: [{ id: "keep-a" }, { id: "keep-c" }] };
  const pending: Array<{ signal: AbortSignal; resolve: (data: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  client.setQueryData(key, before);
  useChatRealtime({ activeConversationId: "unrelated-room" });
  setup.listeners.get("chat:inbox:changed")!({});
  await vi.advanceTimersByTimeAsync(500);
  expect(pending).toHaveLength(2); expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve(after); await vi.advanceTimersByTimeAsync(0);
  pending[0].resolve(before); await vi.advanceTimersByTimeAsync(0);
  expect(client.getQueryData(key)).toEqual(after);
  unsubscribe();
});

import { afterEach, expect, test, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const setup = vi.hoisted(() => ({ client: null as QueryClient | null, toast: vi.fn(), closers: [] as Array<() => void> }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useCallback: (callback: unknown) => callback }));
vi.mock("@tanstack/react-query", async original => {
  const module = await original<typeof import("@tanstack/react-query")>();
  return { ...module, useQueryClient: () => setup.client, useMutation: (options: unknown) => {
    const observer = new module.MutationObserver(setup.client!, options as never);
    setup.closers.push(observer.subscribe(() => {}));
    return { ...observer.getCurrentResult(), mutateAsync: observer.mutate.bind(observer),
      mutate: (...args: Parameters<typeof observer.mutate>) => { void observer.mutate(...args).catch(() => {}); } };
  } };
});
vi.mock("@/api/domains/chat", async original => {
  const module = await original<typeof import("@/api/domains/chat")>();
  return { ...module, chatApi: { ...module.chatApi, pinMessage: async () => ({ pin: { id: "pin", message_id: "message" } }) } };
});
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: setup.toast }) }));
import { chatQueryKeys, usePinMessage } from "./useChatQueries";

afterEach(() => { setup.closers.splice(0).forEach(close => close()); setup.client?.clear(); setup.toast.mockReset(); });

test("a pin commit cancels a pending pins read before its canonical patch and current REST refresh", async () => {
  const client = setup.client = new QueryClient();
  const key = chatQueryKeys.pins("conversation");
  const pin = { id: "pin", message_id: "message" };
  const pending: Array<{ signal: AbortSignal; resolve: (value: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key,
    queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  const result = usePinMessage().mutateAsync({ conversationId: "conversation", messageId: "message" });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].signal.aborted).toBe(true);
  expect(client.getQueryData(key)).toEqual({ items: [pin] });
  pending[1].resolve({ items: [pin] }); await result;
  pending[0].resolve({ items: [] });
  expect(client.getQueryData(key)).toEqual({ items: [pin] });
  expect(setup.toast).not.toHaveBeenCalled();
  unsubscribe();
});

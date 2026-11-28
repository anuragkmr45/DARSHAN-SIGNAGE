import { afterEach, expect, test, vi } from "vitest";
import { MutationCache, MutationObserver, QueryClient } from "@tanstack/react-query";
import { apiClient } from "@/api/apiClient";
import { applyMutationEffects } from "@/api/mutationEffects";
import { sessionMutationCallbacks, sessionMutationOptions } from "./useSessionMutation";

afterEach(() => { apiClient.invalidateSession(); });

test("the actual MutationCache fulfillment boundary can switch accounts before onSuccess; owned options fence it", async () => {
  for (const guarded of [false, true]) {
    let client!: QueryClient;
    const key = ["settings", "general"];
    const fulfilled = vi.fn();
    client = new QueryClient({ mutationCache: new MutationCache({ onSuccess: async () => {
      expect(fulfilled).toHaveBeenCalledOnce();
      apiClient.invalidateSession(); client.clear();
      client.setQueryData(key, { owner: "actor B" });
    } }) });
    const options = {
      mutationFn: async (variables: { owner: string }) => { fulfilled(); return Promise.resolve(variables); },
      onSuccess: (data: { owner: string }) => applyMutationEffects(client, { domain: "settings", canonical: { key, data } }),
    };
    if (guarded) {
      const observer = new MutationObserver(client, sessionMutationOptions(options));
      const notice = vi.fn();
      const unsubscribe = observer.subscribe(() => {});
      await observer.mutate({ variables: { owner: "actor A" }, generation: apiClient.getSessionGeneration() }, sessionMutationCallbacks({ onSuccess: notice }));
      expect(notice).not.toHaveBeenCalled();
      unsubscribe();
    } else {
      const observer = new MutationObserver(client, options);
      await observer.mutate({ owner: "actor A" });
    }
    expect(client.getQueryData(key)).toEqual({ owner: guarded ? "actor B" : "actor A" });
    client.clear();
  }
});

test("current-session writes retain their original API variables and caller context", async () => {
  const client = new QueryClient();
  const variables = { name: "Saved screen" };
  const write = vi.fn(async (input: typeof variables) => ({ ...input, id: "screen" }));
  const saved = vi.fn();
  const observer = new MutationObserver(client, sessionMutationOptions({ mutationFn: write,
    onMutate: () => ({ draft: "keep" }), onSuccess: saved }));
  await observer.mutate({ variables, generation: apiClient.getSessionGeneration() });
  expect(write.mock.calls[0][0]).toEqual(variables);
  expect(saved.mock.calls[0].slice(0, 3)).toEqual([{ id: "screen", name: "Saved screen" }, variables, { draft: "keep" }]);
  client.clear();
});

test("a session switch during asynchronous onMutate cannot start an old action with the new account", async () => {
  const write = vi.fn(async (variables: { owner: string }) => variables);
  const errorNotice = vi.fn();
  const client = new QueryClient({ mutationCache: new MutationCache({ onMutate: async () => { apiClient.invalidateSession(); } }) });
  const observer = new MutationObserver(client, sessionMutationOptions({ mutationFn: write, onError: errorNotice }));
  await expect(observer.mutate({ variables: { owner: "actor A" }, generation: apiClient.getSessionGeneration() })).rejects.toThrow("The session changed");
  expect(write).not.toHaveBeenCalled();
  expect(errorNotice).not.toHaveBeenCalled();
  client.clear();
});

import { expect, test, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { applyMutationEffects } from "./mutationEffects";
import { queryKeys } from "./queryKeys";
import { apiClient } from "./apiClient";

test("a canonical Screen patch and its family dependency share one fresh read", async () => {
  const client = new QueryClient();
  const key = ["screen", "screen-A"];
  const pending: Array<{ signal: AbortSignal; resolve: (data: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const close = observer.subscribe(() => {});
  const result = applyMutationEffects(client, { domain: "screen", id: "screen-A", canonical: { key, data: { name: "Saved" } } });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1].resolve({ name: "Saved" }); await result;
  expect(pending[1].signal.aborted).toBe(false);
  close(); client.clear();
});

test("effects begun after a fulfilled write and account switch retain the write's original generation", async () => {
  const client = new QueryClient();
  const key = queryKeys.settingsGeneral;
  const expectedGeneration = apiClient.getSessionGeneration();
  const oldResponse = await Promise.resolve({ owner: "actor A" });
  apiClient.invalidateSession(); client.clear();
  client.setQueryData(key, { owner: "actor B" });
  await applyMutationEffects(client, { domain: "settings", expectedGeneration, canonical: { key, data: oldResponse } });
  expect(client.getQueryData(key)).toEqual({ owner: "actor B" });
  client.clear();
});

test("a default-media save reconciles active inspector aliases without a socket and leaves inactive availability stale", async () => {
  const client = new QueryClient();
  const detailKey = ["screen", "screen-A"];
  const statusKey = ["screen-status", "screen-A"];
  const availabilityKey = ["screen-availability", "screen-A"];
  const inactiveKey = queryKeys.screensList({ page: 3, q: "Offline" });
  const cacheKey = queryKeys.screenMediaCacheReports("screen-A");
  const pending: Array<{ signal: AbortSignal; key: string; resolve: (data: unknown) => void }> = [];
  const observers = [detailKey, statusKey, availabilityKey].map(key => new QueryObserver(client, { queryKey: key,
    queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, key: key[0], resolve })) }));
  const unsubscribe = observers.map(observer => observer.subscribe(() => {}));
  client.setQueryData(inactiveKey, { items: [], total: 7 });
  const cacheRead = vi.fn(async () => ({ reports: [] }));
  client.setQueryData(cacheKey, { reports: [] });
  const unrelated = new QueryObserver(client, { queryKey: cacheKey, queryFn: cacheRead, staleTime: Infinity });
  const closeUnrelated = unrelated.subscribe(() => {});
  const result = applyMutationEffects(client, { domain: "default-media", canonical: { key: queryKeys.defaultMedia, data: { media_id: "new-default" } } });
  await vi.waitFor(() => expect(pending).toHaveLength(6));
  expect(pending.slice(0, 3).every(read => read.signal.aborted)).toBe(true);
  pending.slice(3).forEach(read => read.resolve({ default_media_id: "new-default" }));
  expect(await result).toEqual({ saved: true, refreshed: true });
  pending.slice(0, 3).forEach(read => read.resolve({ default_media_id: "old-default" }));
  expect(client.getQueryData(detailKey)).toEqual({ default_media_id: "new-default" });
  expect(client.getQueryData(statusKey)).toEqual({ default_media_id: "new-default" });
  expect(client.getQueryData(availabilityKey)).toEqual({ default_media_id: "new-default" });
  expect(client.getQueryData(inactiveKey)).toEqual({ items: [], total: 7 });
  expect(client.getQueryState(inactiveKey)?.isInvalidated).toBe(true);
  expect(cacheRead).not.toHaveBeenCalled();
  expect(client.getQueryState(cacheKey)?.isInvalidated).toBe(false);
  closeUnrelated(); unsubscribe.forEach(close => close()); client.clear();
});

test("logout during awaited cancellation cannot publish a prior session's canonical mutation response", async () => {
  const client = new QueryClient();
  const key = queryKeys.settingsGeneral;
  let release!: () => void;
  vi.spyOn(client, "cancelQueries").mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  const patch = vi.fn();
  const result = applyMutationEffects(client, { domain: "settings", canonical: { key, data: { owner: "actor A" } }, patch });
  apiClient.invalidateSession(); client.clear();
  client.setQueryData(key, { owner: "actor B" });
  release();
  expect(await result).toEqual({ saved: true, refreshed: false });
  expect(client.getQueryData(key)).toEqual({ owner: "actor B" });
  expect(patch).not.toHaveBeenCalled();
  client.clear();
});

test("role changes cancel pending authorization evidence before reading the current allowed actions", async () => {
  const client = new QueryClient();
  const key = queryKeys.selfAuthorization("actor", 3);
  const pending: Array<{ signal: AbortSignal; resolve: (data: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  client.setQueryData(["roles", 2, 20, "operator"], { items: [], total: 80 });
  const effects = applyMutationEffects(client, { domain: "role" });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve({ user_id: "actor", capabilities: [] });
  expect(await effects).toEqual({ saved: true, refreshed: true });
  pending[0].resolve({ user_id: "actor", capabilities: [{ action: "manage", subject: "all" }] });
  expect(client.getQueryData(key)).toEqual({ user_id: "actor", capabilities: [] });
  expect(client.getQueryData(["roles", 2, 20, "operator"])).toEqual({ items: [], total: 80 });
  expect(client.getQueryState(["roles", 2, 20, "operator"])?.isInvalidated).toBe(true);
  unsubscribe(); client.clear();
});

test("a committed group update cancels the old alias read and refreshes queue members without changing drafts or totals", async () => {
  const client = new QueryClient();
  const key = ["schedule-snapshot-group-members", "G"];
  const pending: Array<{ signal: AbortSignal; resolve: (value: unknown) => void }> = [];
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) =>
    new Promise(resolve => pending.push({ signal, resolve })) });
  const unsubscribe = observer.subscribe(() => {});
  client.setQueryData(["unsaved-layout-draft"], { text: "Keep my typing" });
  client.setQueryData(["screen-groups", "inactive-filter"], { items: [], total: 0 });
  const effects = applyMutationEffects(client, { domain: "group", id: "G", canonical: { key: ["screen-group", "G"], data: { name: "New" } } });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve({ name: "New", screen_ids: ["B"] });
  expect(await effects).toEqual({ saved: true, refreshed: true });
  pending[0].resolve({ name: "Old", screen_ids: ["A"] });
  expect(client.getQueryData(key)).toEqual({ name: "New", screen_ids: ["B"] });
  expect(client.getQueryData(["unsaved-layout-draft"])).toEqual({ text: "Keep my typing" });
  expect(client.getQueryData(["screen-groups", "inactive-filter"])).toEqual({ items: [], total: 0 });
  expect(client.getQueryState(["screen-groups", "inactive-filter"])?.isInvalidated).toBe(true);
  unsubscribe(); client.clear();
});

test("refresh failure preserves the canonical committed result and reports saved separately", async () => {
  const client = new QueryClient();
  const key = ["settings", "general"];
  client.setQueryData(key, { name: "Old" });
  const observer = new QueryObserver(client, { queryKey: key, queryFn: async () => { throw new Error("offline"); }, retry: false, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  expect(await applyMutationEffects(client, { domain: "settings", canonical: { key, data: { name: "Saved" } } })).toEqual({ saved: true, refreshed: false });
  expect(client.getQueryData(key)).toEqual({ name: "Saved" });
  unsubscribe(); client.clear();
});

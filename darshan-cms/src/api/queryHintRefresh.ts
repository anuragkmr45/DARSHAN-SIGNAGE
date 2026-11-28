import type { QueryClient, QueryKey } from "@tanstack/react-query";

type Waiting = { promise: Promise<void>; resolve: () => void; reject: (reason: unknown) => void };
type Refresh = { running: boolean; queued?: Waiting };

/** Cancel reads predating a hint; let our own slow read finish before the next cycle. */
export function createQueryHintRefresher(client: QueryClient) {
  const entries = new Map<string, Refresh>();
  let disposed = false;
  const start = (key: QueryKey, identity: string, entry: Refresh): Promise<void> => {
    entry.running = true;
    return (async () => {
      await client.cancelQueries({ queryKey: key });
      if (!disposed) await client.invalidateQueries({ queryKey: key });
    })().finally(() => {
      entry.running = false;
      const queued = entry.queued;
      entry.queued = undefined;
      if (queued && !disposed) void start(key, identity, entry).then(queued.resolve, queued.reject);
      else {
        queued?.resolve();
        entries.delete(identity);
      }
    });
  };
  return {
    refresh: (key: QueryKey): Promise<void> => {
      if (disposed) return Promise.resolve();
      const identity = JSON.stringify(key);
      const entry: Refresh = entries.get(identity) ?? { running: false };
      entries.set(identity, entry);
      if (!entry.running) return start(key, identity, entry);
      if (!entry.queued) {
        let resolve!: () => void, reject!: (reason: unknown) => void;
        const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
        entry.queued = { promise, resolve, reject };
      }
      return entry.queued.promise;
    },
    dispose: () => { disposed = true; },
  };
}

import { describe, expect, it, vi } from "vitest";
import { loadAllScheduleTargets } from "./scheduleTargetReads";

const rows = (start: number, count: number) => Array.from({ length: count }, (_, n) => ({ id: `target-${start + n}` }));

describe("complete schedule target reads", () => {
  for (const total of [0, 1, 100, 101, 201]) {
    it(`loads all ${total} targets using the production pagination envelope`, async () => {
      const signal = new AbortController().signal;
      const load = vi.fn(async (page: number, ownedSignal?: AbortSignal) => {
        expect(ownedSignal).toBe(signal);
        return { items: rows((page - 1) * 100, Math.min(100, total - (page - 1) * 100)), pagination: { total } };
      });
      const result = await loadAllScheduleTargets(load, signal);
      expect(result).toHaveLength(total);
      expect(load).toHaveBeenCalledTimes(Math.max(1, Math.ceil(total / 100)));
    });
  }

  it("rejects a later-page failure instead of publishing a partial successful list", async () => {
    await expect(loadAllScheduleTargets(async page => {
      if (page === 2) throw new Error("denied or unavailable");
      return { items: rows(0, 100), pagination: { total: 101 } };
    })).rejects.toThrow("denied or unavailable");
  });

  it("rejects incomplete or repeated pages", async () => {
    await expect(loadAllScheduleTargets(async () => ({ items: [], pagination: { total: 1 } }))).rejects.toThrow("incomplete");
    await expect(loadAllScheduleTargets(async () => ({ items: rows(0, 100), pagination: { total: 201 } }))).rejects.toThrow("changed");
  });

  it("does not continue canceled or pagination-free reads", async () => {
    const controller = new AbortController();
    const load = vi.fn(async () => { controller.abort(); return { items: rows(0, 100), pagination: { total: 101 } }; });
    await expect(loadAllScheduleTargets(load, controller.signal)).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(1);
    await expect(loadAllScheduleTargets(async () => ({ items: rows(0, 1) }))).rejects.toThrow("pagination");
  });
});

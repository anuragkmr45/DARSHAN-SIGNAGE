import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { screensApi } from "@/api/domains/screens";
import { applyMutationEffects } from "@/api/mutationEffects";
import type { ScheduleWizardState } from "@/pages/ScheduleCreator";

const capture = vi.hoisted(() => ({ options: [] as Array<{ queryKey: QueryKey; queryFn: (context: { signal: AbortSignal }) => Promise<unknown> }> }));
vi.mock("@tanstack/react-query", async importOriginal => ({
  ...await importOriginal<typeof import("@tanstack/react-query")>(),
  useQuery: (options: (typeof capture.options)[number]) => {
    capture.options.push(options);
    return { data: [], isLoading: false, isFetching: false, isError: false };
  },
}));
vi.mock("@/hooks/useAuthorization", () => ({ useAuthorization: () => ({ can: () => true }) }));
import { StepScreenSelect } from "./StepScreenSelect";
import { StepReview } from "./StepReview";

afterEach(() => { vi.restoreAllMocks(); capture.options = []; });

describe("mounted authoring target query mutation dependencies", () => {
  for (const component of ["Step3", "Review"] as const) {
    it(`${component} cancels an old page and refreshes its actual all-page key after a Screen mutation`, async () => {
      if (component === "Step3") {
        renderToStaticMarkup(createElement(StepScreenSelect, { selectedScreenIds: [], selectedGroupIds: [], onUpdateSelection: () => {} }));
      } else {
        renderToStaticMarkup(createElement(StepReview, {
          state: { selectedLayout: null, slotMedia: [], selectedScreenIds: ["screen-1"], selectedGroupIds: [], scheduleName: "", scheduleDescription: "", timezone: "UTC", startAt: "", endAt: "", priority: 0 } as ScheduleWizardState,
          approvalNotes: "", onUpdateNotes: () => {}, validationErrors: [], isCheckingAvailability: false, onRecheckAvailability: () => {},
        }));
      }
      // Use the actual rendered component's key and query function, rather than
      // reconstructing the expected key or calling an isolated key helper.
      const options = capture.options.find(option => option.queryKey[0] === "screens")!;
      expect(options).toBeDefined();
      let version = "old", heldPageReached = false, heldPageAborted = false;
      let releaseOldPage!: (value: never) => void;
      const page = (pageNumber: number, cohort: string) => ({
        items: Array.from({ length: pageNumber === 1 ? 100 : 1 }, (_, index) => ({
          id: `screen-${(pageNumber - 1) * 100 + index + 1}`, name: `${cohort}-${(pageNumber - 1) * 100 + index + 1}`,
        })), pagination: { page: pageNumber, limit: 100, total: 101 },
      });
      vi.spyOn(screensApi, "list").mockImplementation(async (params, signal) => {
        const pageNumber = Number(params?.page ?? 1), cohort = version;
        if (cohort === "old" && pageNumber === 2) {
          heldPageReached = true;
          signal?.addEventListener("abort", () => { heldPageAborted = true; }, { once: true });
          // Simulate a server/buffer that continues after client cancellation.
          return await new Promise<never>(resolve => { releaseOldPage = resolve; });
        }
        return page(pageNumber, cohort) as never;
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const observer = new QueryObserver(client, options);
      const unsubscribe = observer.subscribe(() => {});
      try {
        await vi.waitFor(() => expect(heldPageReached).toBe(true));
        version = "new";
        const refreshed = await applyMutationEffects(client, { domain: "screen", id: "screen-101" });
        expect(refreshed.refreshed).toBe(true);
        expect(heldPageAborted).toBe(true);
        const current = client.getQueryData<Array<{ id: string; name: string }>>(options.queryKey)!;
        expect(current).toHaveLength(101);
        expect(current[100].name).toBe("new-101");
        releaseOldPage(page(2, "old") as never);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(client.getQueryData(options.queryKey)).toEqual(current);
      } finally {
        releaseOldPage?.(page(2, "old") as never);
        unsubscribe(); client.clear();
      }
    });
  }
});

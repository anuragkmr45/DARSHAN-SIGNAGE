import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("../apiClient", () => ({ apiClient: { request } }));
import { scheduleRequestsApi } from "./scheduleRequests";

describe("schedule request reuse read contract", () => {
  beforeEach(() => { request.mockReset(); });

  it("requests schedule items and their readable presentation references with the caller's AbortSignal", async () => {
    const signal = new AbortController().signal;
    const response = {
      id: "source-request",
      schedule: { id: "source-schedule" },
      schedule_items: [{
        id: "source-item", presentation_id: "current-presentation",
        screen_ids: ["screen-1"], screen_group_ids: ["group-1"],
      }],
      presentations: [{ id: "current-presentation" }],
    };
    request.mockResolvedValue(response);

    await expect(scheduleRequestsApi.getById("source-request", signal)).resolves.toBe(response);

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      path: "/schedule-requests/source-request", method: "GET",
      // The backend filters items to readable presentations. Asking for items
      // without presentations produces an empty array even for a valid source.
      query: { include: "schedule,schedule_items,presentations" }, signal,
    });
  });

  it("encodes the source ID and preserves cancellation rejection without a fallback read or write", async () => {
    const controller = new AbortController();
    const failure = new DOMException("Source read cancelled", "AbortError");
    request.mockRejectedValue(failure);
    controller.abort();

    const outcome = await scheduleRequestsApi.getById("source/request?old=1", controller.signal).then(
      () => ({ resolved: true, error: undefined }),
      error => ({ resolved: false, error }),
    );
    expect(outcome.resolved).toBe(false);
    expect(outcome.error).toBe(failure);

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({
      path: "/schedule-requests/source%2Frequest%3Fold%3D1", method: "GET",
      query: { include: "schedule,schedule_items,presentations" }, signal: controller.signal,
    });
  });
});

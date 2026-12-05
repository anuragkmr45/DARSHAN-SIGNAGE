import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScheduleReservationPreviewPayload } from "@/api/types";
import { AUTHORING_AVAILABILITY_MAX_AGE_MS, currentScheduleAvailability, scheduleAvailabilityKey, type CheckedScheduleAvailability } from "./scheduleAvailability";

afterEach(() => { vi.restoreAllMocks(); });
const payload = (): ScheduleReservationPreviewPayload => ({ start_at: "2026-12-05T10:00:00.000Z", end_at: "2026-12-05T11:00:00.000Z", screen_ids: ["screen-b", "screen-a", "screen-b"], screen_group_ids: ["group-b", "group-a", "group-b"] });
const result = (draftKey = scheduleAvailabilityKey(payload())): CheckedScheduleAvailability => ({ data: { server_time: "2026-12-05T09:55:00.000Z", reservation_conflicts: [], resolved_screen_ids: ["screen-a", "screen-b"] }, draftKey, checkedAt: "2026-12-05T09:55:01.000Z", sampledMonotonicMs: 1000 });

describe("schedule availability identity", () => {
  it("deduplicates/sorts each target set without mutating the payload", () => {
    const p = payload(), before = JSON.stringify(p);
    expect(scheduleAvailabilityKey(p)).toBe(scheduleAvailabilityKey({ ...p, screen_ids: ["screen-a", "screen-b"], screen_group_ids: ["group-a", "group-b"] }));
    expect(JSON.stringify(p)).toBe(before);
    expect(scheduleAvailabilityKey({ ...p, screen_ids: [] })).not.toBe(scheduleAvailabilityKey(p));
    expect(scheduleAvailabilityKey({ ...p, screen_group_ids: [] })).not.toBe(scheduleAvailabilityKey(p));
  });

  it("normalizes equivalent UTC instants while retaining exact subsecond window changes", () => {
    const p = payload();
    expect(scheduleAvailabilityKey(p)).toBe(scheduleAvailabilityKey({ ...p, start_at: "2026-12-05T15:30:00+05:30", end_at: "2026-12-05T16:30:00+05:30" }));
    expect(scheduleAvailabilityKey(p)).toBe(scheduleAvailabilityKey({ ...p, start_at: "2026-12-05T10:00:00Z", end_at: "2026-12-05T11:00:00Z" }));
    expect(scheduleAvailabilityKey({ ...p, start_at: "2026-12-05T10:00:00.001Z" })).not.toBe(scheduleAvailabilityKey(p));
    expect(scheduleAvailabilityKey({ ...p, end_at: "2026-12-05T11:00:00.001Z" })).not.toBe(scheduleAvailabilityKey(p));
  });

  it("does not collapse a screen target into a same-named group target", () => {
    expect(scheduleAvailabilityKey({ ...payload(), screen_ids: ["target"], screen_group_ids: [] })).not.toBe(scheduleAvailabilityKey({ ...payload(), screen_ids: [], screen_group_ids: ["target"] }));
  });

  it("keeps the saved-draft schedule identity separate when the same window excludes its own reservation", () => {
    expect(scheduleAvailabilityKey(payload())).not.toBe(scheduleAvailabilityKey({ ...payload(), schedule_id: "draft-one" }));
    expect(scheduleAvailabilityKey({ ...payload(), schedule_id: "draft-one" })).not.toBe(scheduleAvailabilityKey({ ...payload(), schedule_id: "draft-two" }));
  });
});

describe("checked schedule availability freshness", () => {
  it("accepts only the exact current window and target key", () => {
    const checked = result();
    expect(currentScheduleAvailability(checked, checked.draftKey, 1000)).not.toBeNull();
    for (const changes of [{ start_at: "2026-12-05T10:01:00Z" }, { end_at: "2026-12-05T11:01:00Z" }, { screen_ids: ["other"] }, { screen_group_ids: ["other"] }]) {
      expect(currentScheduleAvailability(checked, scheduleAvailabilityKey({ ...payload(), ...changes }), 1000)).toBeNull();
    }
    expect(currentScheduleAvailability(undefined, checked.draftKey, 1000)).toBeNull();
  });

  it("advances server time only by measured monotonic elapsed time", () => {
    const checked = result(), before = JSON.stringify(checked), wall = vi.spyOn(Date, "now").mockReturnValue(0);
    const first = currentScheduleAvailability(checked, checked.draftKey, 1500)!;
    expect(first.serverNowMs).toBe(Date.parse(checked.data.server_time) + 500);
    wall.mockReturnValue(8_000_000_000_000);
    expect(currentScheduleAvailability(checked, checked.draftKey, 2500)!.serverNowMs).toBe(Date.parse(checked.data.server_time) + 1500);
    expect(first.checkedAt).toBe(checked.checkedAt);
    expect(JSON.stringify(checked)).toBe(before);
  });

  it("accepts the inclusive sixty-second bound and rejects an older or reset-clock result", () => {
    const checked = result();
    expect(AUTHORING_AVAILABILITY_MAX_AGE_MS).toBe(60_000);
    expect(currentScheduleAvailability(checked, checked.draftKey, 61_000)).not.toBeNull();
    expect(currentScheduleAvailability(checked, checked.draftKey, 61_000.001)).toBeNull();
    expect(currentScheduleAvailability(checked, checked.draftKey, 999.999)).toBeNull();
  });

  it.each([NaN, Infinity, -Infinity])("rejects invalid current monotonic time %s", (monotonicNow) => {
    const checked = result(); expect(currentScheduleAvailability(checked, checked.draftKey, monotonicNow)).toBeNull();
  });

  it.each([NaN, undefined, null, Infinity, -Infinity])("rejects an invalid sampled monotonic anchor %s", (sampled) => {
    const checked = result(); checked.sampledMonotonicMs = sampled as number;
    expect(currentScheduleAvailability(checked, checked.draftKey, 1000)).toBeNull();
  });

  it.each(["server_time", "reservation_conflicts", "resolved_screen_ids"])("fails closed on malformed %s", (field) => {
    const checked = result();
    Object.assign(checked.data, { [field]: field === "server_time" ? "not-a-time" : undefined });
    expect(currentScheduleAvailability(checked, checked.draftKey, 1000)).toBeNull();
  });

  it.each([{ ids: [""] }, { ids: [null] }, { ids: [4] }])("rejects malformed resolved target IDs %j", ({ ids }) => {
    const checked = result(); checked.data.resolved_screen_ids = ids as string[];
    expect(currentScheduleAvailability(checked, checked.draftKey, 1000)).toBeNull();
  });
});

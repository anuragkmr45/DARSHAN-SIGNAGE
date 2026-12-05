import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScheduleItem } from "@/api/types";
import {
  buildQuickPresetWindow,
  minimumScheduleStart,
  resolveQuickPresetRange,
  type ScheduleQuickPresetId,
} from "./scheduleQuickPresets";

const originalTimeZone = process.env.TZ;
beforeEach(() => { process.env.TZ = "UTC"; });
afterEach(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

function range(preset: ScheduleQuickPresetId, now: string) {
  return resolveQuickPresetRange(preset, [], new Date(now));
}

function inTimeZone<T>(timeZone: string, run: () => T): T {
  const previous = process.env.TZ;
  process.env.TZ = timeZone;
  try { return run(); } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

function busy(start_at: string, end_at: string): ScheduleItem {
  return { id: "busy", schedule_id: "schedule", presentation_id: "presentation", start_at, end_at, priority: 0 };
}

describe("calendar schedule quick presets", () => {
  it("starts Today at the first whole minute at least two actual minutes away", () => {
    const now = new Date("2026-03-18T10:15:40.123Z");
    const window = buildQuickPresetWindow("today", now)!;
    expect(window.start.toISOString()).toBe("2026-03-18T10:18:00.000Z");
    expect(window.start.getTime() - now.getTime()).toBeGreaterThanOrEqual(120_000);
    expect(window.end.toISOString()).toBe("2026-03-19T00:00:00.000Z");
    expect(now.toISOString()).toBe("2026-03-18T10:15:40.123Z");
  });

  it("does not add an unnecessary minute at an exact minute boundary", () => {
    expect(minimumScheduleStart(new Date("2026-03-18T10:15:00Z"))?.toISOString())
      .toBe("2026-03-18T10:17:00.000Z");
    expect(minimumScheduleStart(new Date("2026-03-18T10:15:00.001Z"))?.toISOString())
      .toBe("2026-03-18T10:18:00.000Z");
  });

  it.each(["06:00", "21:20"])("does not impose business hours on Today at %s", (time) => {
    const [hour, minute] = time.split(":").map(Number);
    const now = new Date(Date.UTC(2026, 2, 18, hour, minute));
    const window = buildQuickPresetWindow("today", now)!;
    expect(window.start.getTime()).toBe(now.getTime() + 120_000);
    expect(window.end.toISOString()).toBe("2026-03-19T00:00:00.000Z");
  });

  it("uses the whole next calendar day for Tomorrow", () => {
    expect(range("tomorrow", "2026-03-18T10:15:40Z")).toEqual({
      startAt: "2026-03-19T00:00", endAt: "2026-03-20T00:00",
    });
  });

  it("keeps the remaining ISO week instead of adding seven days", () => {
    expect(range("this_week", "2026-03-18T10:15:40Z")).toEqual({
      startAt: "2026-03-18T10:18", endAt: "2026-03-23T00:00",
    });
    expect(range("this_week", "2026-03-16T00:00:00Z")).toEqual({
      startAt: "2026-03-16T00:02", endAt: "2026-03-23T00:00",
    });
  });

  it.each([
    ["2026-01-31T12:00:00Z", "2026-02-01T00:00"],
    ["2026-02-28T12:00:00Z", "2026-03-01T00:00"],
    ["2028-02-28T12:00:00Z", "2028-03-01T00:00"],
    ["2028-02-29T12:00:00Z", "2028-03-01T00:00"],
    ["2000-02-28T12:00:00Z", "2000-03-01T00:00"],
    ["2100-02-28T12:00:00Z", "2100-03-01T00:00"],
    ["2026-12-31T12:00:00Z", "2027-01-01T00:00"],
  ])("ends the current calendar month correctly from %s", (now, endAt) => {
    expect(range("this_month", now)?.endAt).toBe(endAt);
  });

  it("rolls Today and Tomorrow over the year boundary", () => {
    expect(range("today", "2026-12-31T12:00:00Z")).toEqual({
      startAt: "2026-12-31T12:02", endAt: "2027-01-01T00:00",
    });
    expect(range("tomorrow", "2026-12-31T12:00:00Z")).toEqual({
      startAt: "2027-01-01T00:00", endAt: "2027-01-02T00:00",
    });
  });

  it("never shortens or shifts a requested range around busy schedules", () => {
    const now = new Date("2026-03-18T10:15:40Z");
    const allBusy = [busy("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z")];
    const splitBusy = [busy("2026-03-18T10:30:00Z", "2026-03-18T11:00:00Z"), busy("invalid", "invalid")];
    for (const preset of ["today", "tomorrow", "this_week", "this_month"] as const) {
      const expected = resolveQuickPresetRange(preset, [], now);
      expect(resolveQuickPresetRange(preset, allBusy, now)).toEqual(expected);
      expect(resolveQuickPresetRange(preset, splitBusy, now)).toEqual(expected);
    }
  });

  it.each([
    ["today", "2026-03-18T23:57:00.001Z"],
    ["this_week", "2026-03-22T23:57:00.001Z"],
    ["this_month", "2026-03-31T23:57:00.001Z"],
  ] as const)("does not extend an exhausted %s period", (preset, now) => {
    expect(range(preset, now)).toBeNull();
  });

  it("retains a final one-minute window when its two-minute lead fits exactly", () => {
    expect(range("today", "2026-03-18T23:57:00Z")).toEqual({
      startAt: "2026-03-18T23:59", endAt: "2026-03-19T00:00",
    });
  });

  it("does not turn a whole Tomorrow into a partial day when its start is too close", () => {
    expect(range("tomorrow", "2026-03-18T23:58:00Z")).toEqual({
      startAt: "2026-03-19T00:00", endAt: "2026-03-20T00:00",
    });
    expect(range("tomorrow", "2026-03-18T23:58:00.001Z")).toBeNull();
  });

  it("rejects an invalid or out-of-range clock without producing malformed inputs", () => {
    for (const now of [new Date(NaN), new Date(8_640_000_000_000_000)]) {
      expect(minimumScheduleStart(now)).toBeNull();
      for (const preset of ["today", "tomorrow", "this_week", "this_month"] as const) {
        expect(buildQuickPresetWindow(preset, now)).toBeNull();
        expect(resolveQuickPresetRange(preset, [], now)).toBeNull();
      }
    }
  });

  it("rejects an unknown preset instead of silently selecting a month", () => {
    expect(buildQuickPresetWindow("unknown" as ScheduleQuickPresetId, new Date("2026-03-18Z"))).toBeNull();
  });
});

describe("browser-local timezone and DST boundaries", () => {
  it("fills India local inputs and round-trips them to the intended UTC instants", () => inTimeZone("Asia/Kolkata", () => {
    const now = new Date("2026-03-18T04:45:40Z");
    const result = resolveQuickPresetRange("today", [], now)!;
    expect(result).toEqual({ startAt: "2026-03-18T10:18", endAt: "2026-03-19T00:00" });
    expect(new Date(result.startAt).toISOString()).toBe("2026-03-18T04:48:00.000Z");
    expect(new Date(result.endAt).toISOString()).toBe("2026-03-18T18:30:00.000Z");
  }));

  it.each([
    ["2026-03-07T17:00:00Z", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z", 23],
    ["2026-10-31T16:00:00Z", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z", 25],
  ] as const)("keeps a whole DST calendar day from %s", (now, start, end, hours) => inTimeZone("America/New_York", () => {
    const window = buildQuickPresetWindow("tomorrow", new Date(now))!;
    expect(window.start.toISOString()).toBe(start);
    expect(window.end.toISOString()).toBe(end);
    expect(window.end.getTime() - window.start.getTime()).toBe(hours * 3_600_000);
    expect(resolveQuickPresetRange("tomorrow", [], new Date(now))).not.toBeNull();
  }));

  it("keeps the two-minute lead while the local clock skips a DST hour", () => inTimeZone("America/New_York", () => {
    expect(range("today", "2026-03-08T06:59:40Z")).toEqual({
      startAt: "2026-03-08T03:02", endAt: "2026-03-09T00:00",
    });
  }));

  it("ends a week at local Monday midnight across a DST change", () => inTimeZone("America/New_York", () => {
    const window = buildQuickPresetWindow("this_week", new Date("2026-03-02T15:15:40Z"))!;
    expect(window.end.toISOString()).toBe("2026-03-09T04:00:00.000Z");
    expect(window.end.getDay()).toBe(1);
    expect(window.end.getHours()).toBe(0);
  }));

  it("ends a month at local midnight across the European DST change", () => inTimeZone("Europe/Berlin", () => {
    const window = buildQuickPresetWindow("this_month", new Date("2026-03-10T10:00:00Z"))!;
    expect(window.end.toISOString()).toBe("2026-03-31T22:00:00.000Z");
  }));

  it("refuses an unrepresentable second DST occurrence instead of submitting a past instant", () => inTimeZone("America/New_York", () => {
    expect(minimumScheduleStart(new Date("2026-11-01T05:59:40Z"))?.toISOString()).toBe("2026-11-01T06:02:00.000Z");
    expect(range("today", "2026-11-01T05:59:40Z")).toBeNull();
    expect(range("this_week", "2026-11-01T06:15:00Z")).toBeNull();
    expect(range("tomorrow", "2026-11-01T06:15:00Z")).toEqual({
      startAt: "2026-11-02T00:00", endAt: "2026-11-03T00:00",
    });
    expect(range("today", "2026-11-01T06:58:00Z")?.startAt).toBe("2026-11-01T02:00");
  }));
});

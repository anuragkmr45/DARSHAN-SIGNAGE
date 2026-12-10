import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepScheduleDetails } from "./StepScheduleDetails";

afterEach(() => { vi.useRealTimers(); });

function displayedDuration(startAt: string, endAt: string): string {
  const markup = renderToStaticMarkup(createElement(StepScheduleDetails, {
    scheduleName: "QA event", scheduleDescription: "", timezone: "Asia/Kolkata",
    startAt, endAt, priority: 0, onUpdate: () => {},
  }));
  const text = markup.match(/<p[^>]*aria-live="polite"[^>]*>([^<]*)<\/p>/)?.[1];
  if (!text) throw new Error("Schedule duration is missing from the rendered form");
  return text;
}

describe("schedule window duration", () => {
  it("shows the minutes in a partial hour instead of truncating them", () => {
    expect(displayedDuration("2026-11-10T10:00", "2026-11-10T11:30")).toBe("1 hour, 30 minutes");
  });

  it("keeps day, hour and minute portions visible", () => {
    expect(displayedDuration("2026-11-10T10:00", "2026-11-11T12:15")).toBe("1 day, 2 hours, 15 minutes");
  });

  it("labels an invalid or reversed window", () => {
    expect(displayedDuration("2026-11-10T11:30", "2026-11-10T10:00")).toBe("Invalid range");
    expect(displayedDuration("not-a-date", "2026-11-10T10:00")).toBe("Invalid range");
  });
});

describe("calendar quick preset controls", () => {
  it("labels the remaining calendar periods and directs operators to review conflicts", () => {
    const markup = renderToStaticMarkup(createElement(StepScheduleDetails, {
      scheduleName: "QA event", scheduleDescription: "", timezone: "UTC",
      startAt: "", endAt: "", priority: 0, hasSelectedTargets: true,
      onApplyQuickPreset: () => {}, onUpdate: () => {},
      activeQuickPreset: "tomorrow",
    }));
    expect(markup).toContain("Rest of This Week");
    expect(markup).toContain("Rest of This Month");
    expect(markup).toContain("Tomorrow covers the whole next day");
    expect(markup).toContain("Review conflicts before continuing");
    expect(markup).not.toContain("first free slot");
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Tomorrow<\/button>/);
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("uses the same rounded two-minute lead for the start input", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 18, 10, 15, 40, 123));
    const markup = renderToStaticMarkup(createElement(StepScheduleDetails, {
      scheduleName: "QA event", scheduleDescription: "", timezone: "UTC",
      startAt: "", endAt: "", priority: 0, onUpdate: () => {},
    }));
    expect(markup).toMatch(/id="start-at"[^>]*min="2026-03-18T10:18"/);
  });
});

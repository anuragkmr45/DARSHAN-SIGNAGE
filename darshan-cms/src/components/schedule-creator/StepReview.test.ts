import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleWizardState } from "@/pages/ScheduleCreator";

const fixture = vi.hoisted(() => ({ failed: false, groupRead: true, screenRead: true }));
vi.mock("@tanstack/react-query", () => ({ useQuery: ({ queryKey }: { queryKey: string[] }) => ({
  data: queryKey[0] === "screens" ? [{ id: "screen-101", name: "Last-page screen" }] : [{ id: "group-101", name: "Last-page group" }],
  isError: fixture.failed,
}) }));
vi.mock("@/hooks/useAuthorization", () => ({ useAuthorization: () => ({ can: (_action: string, subject: string) => subject === "ScreenGroup" ? fixture.groupRead : fixture.screenRead }) }));
import { StepReview } from "./StepReview";

const state = {
  selectedLayout: { id: "layout", name: "Three slots", aspect_ratio: "16:9", spec: { slots: [{ id: "one", x: 0, y: 0, w: 1, h: 1 }] } },
  slotMedia: [{ clientItemId: "entry", slotId: "one", mediaId: "video", mediaName: "Moving content", mediaType: "VIDEO", mediaUrl: "https://media.invalid/ready.mp4", durationSeconds: 30, order: 0, fitMode: "cover", loopEnabled: true, audioEnabled: false }],
  selectedScreenIds: ["screen-101"], selectedGroupIds: ["group-101"],
  scheduleName: "Future event", scheduleDescription: "", timezone: "UTC", startAt: "2026-12-07T10:00", endAt: "2026-12-07T11:00", priority: 0,
} as unknown as ScheduleWizardState;
const render = (extra = {}) => renderToStaticMarkup(createElement(StepReview, {
  state, approvalNotes: "", onUpdateNotes: () => {}, validationErrors: [], isCheckingAvailability: false, onRecheckAvailability: () => {}, ...extra,
}));

describe("schedule review truth and preview ownership", () => {
  beforeEach(() => { fixture.failed = false; fixture.groupRead = true; fixture.screenRead = true; });
  it("shows names from the complete target lists and preserves explicit IDs on read failure", () => {
    expect(render()).toContain("Last-page screen");
    expect(render()).toContain("Last-page group");
    fixture.failed = true;
    const html = render();
    expect(html).toContain("screen-101");
    expect(html).toContain("group-101");
    expect(html).toContain("Some target names could not be refreshed");
  });
  it("does not mount hidden video/PDF previews before the operator opens preview", () => {
    const html = render();
    expect(html).toContain("Preview layout and item settings");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("<canvas");
    expect(html).not.toContain("https://media.invalid");
  });
  it("does not expose cached screen names after losing individual-screen read access", () => {
    fixture.screenRead = false;
    const html = render();
    expect(html).not.toContain("Last-page screen");
    expect(html).toContain("screen-101");
    expect(html).toContain("Last-page group");
  });
  it("shows only parent-owned fresh availability evidence and keeps failure explicit", () => {
    expect(render({ availabilityCheckedAt: "2026-12-07T09:00Z" })).toContain("Availability checked at");
    expect(render({ availabilityCheckedAt: "invalid" })).not.toContain("Availability checked at");
    const error = render({ availabilityCheckedAt: "2026-12-07T09:00Z", availabilityError: "Current draft could not be checked" });
    expect(error).toContain('role="alert"');
    expect(error).toContain("Current draft could not be checked");
    expect(error).not.toContain("Availability checked at");
    expect(render({ isCheckingAvailability: true })).toContain("Checking target availability again");
  });
});

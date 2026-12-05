import { describe, expect, it } from "vitest";
import type { ScreenSnapshot } from "@/api/types";
import { getSnapshotInsight } from "./StepScreenSelect";

const snapshotAt = (serverTime: string, emergency: unknown = null): ScreenSnapshot => ({
  server_time: serverTime,
  emergency,
  snapshot: {
    schedule: {
      items: [
        {
          id: "first",
          start_at: "2026-09-07T10:00:00.000Z",
          end_at: "2026-09-07T10:05:00.000Z",
          presentation: { name: "First presentation" },
        },
        {
          id: "second",
          start_at: "2026-09-07T10:05:00.000Z",
          end_at: "2026-09-07T10:10:00.000Z",
          presentation: { name: "Second presentation" },
        },
      ],
    },
  },
});

describe("getSnapshotInsight", () => {
  it("uses backend server time and half-open schedule windows", () => {
    const insight = getSnapshotInsight(snapshotAt("2026-09-07T10:05:00.000Z"));

    expect(insight.status).toBe("playing");
    expect(insight.activeItems.map((item) => item.id)).toEqual(["second"]);
    expect(insight.title).toBe("Scheduled window current");
    expect(insight.description).toContain("not confirmation of visible playback");
  });

  it("reports emergency override separately without invalidating the schedule", () => {
    const insight = getSnapshotInsight(
      snapshotAt("2026-09-07T10:02:00.000Z", { id: "emergency-1", active: true }),
    );

    expect(insight.status).toBe("playing");
    expect(insight.title).toBe("Emergency selected by backend");
    expect(insight.description).toBe(
      "The backend reports an emergency selection. This schedule snapshot does not verify what the physical player is displaying.",
    );
  });

  it("does not infer current playback from the browser clock when server time is absent", () => {
    const insight = getSnapshotInsight(snapshotAt(""));

    expect(insight.status).toBe("unknown");
    expect(insight.activeItems).toEqual([]);
  });

  it("does not turn a group snapshot without server time into current playback", () => {
    const snapshot = snapshotAt("");
    snapshot.group_id = "group-one";
    expect(getSnapshotInsight(snapshot).status).toBe("unknown");
    expect(getSnapshotInsight({ ...snapshot, emergency: { id: "e" } }).status).toBe("unknown");
  });

  it("excludes malformed and reversed windows from the timeline", () => {
    const snapshot = snapshotAt("2026-09-07T10:05:00.000Z");
    snapshot.snapshot!.schedule!.items!.push(
      { id: "invalid", start_at: "bad", end_at: "bad" } as never,
      { id: "reversed", start_at: "2026-09-07T11:00Z", end_at: "2026-09-07T10:00Z" } as never,
    );
    expect(getSnapshotInsight(snapshot).items.map(item => item.id)).toEqual(["first", "second"]);
  });
});

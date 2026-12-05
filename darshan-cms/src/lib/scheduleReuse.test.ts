import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutItem, MediaAsset, PresentationDetail, ScheduleRequestListItem } from "@/api/types";

const reads = vi.hoisted(() => ({ request: vi.fn(), presentation: vi.fn(), layout: vi.fn(), media: vi.fn() }));
vi.mock("@/api/domains/scheduleRequests", () => ({ scheduleRequestsApi: { getById: reads.request } }));
vi.mock("@/api/domains/presentations", () => ({ presentationsApi: { getById: reads.presentation } }));
vi.mock("@/api/domains/layouts", () => ({ layoutsApi: { getById: reads.layout } }));
vi.mock("@/api/domains/media", () => ({ mediaApi: { getById: reads.media } }));
import { buildScheduleReuseDraft, loadScheduleReuseDraft, scheduleReuseProblem } from "./scheduleReuse";

const originalTimeZone = process.env.TZ;
const now = () => new Date("2026-12-05T10:15:40.123Z");
beforeEach(() => { process.env.TZ = "UTC"; vi.resetAllMocks(); });
afterEach(() => {
  vi.useRealTimers();
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

function fixture() {
  const request: ScheduleRequestListItem = {
    id: "request-old", status: "TAKEN_DOWN", notes: "Old approval instructions", review_notes: "Approved before",
    schedule: { id: "schedule-old", name: "Original event", description: "Keep this description", timezone: "Asia/Kolkata", start_at: "2026-03-18T10:00:00.125Z", end_at: "2026-03-18T11:30:45.875Z" },
    schedule_items: [{ id: "item-old", schedule_id: "schedule-old", presentation_id: "presentation-current", source_kind: "PRESENTATION", start_at: "2026-03-18T10:00:00.125Z", end_at: "2026-03-18T11:30:45.875Z", priority: 1, screen_ids: ["screen-one", "screen-one"], screen_group_ids: ["group-one", "group-one"] }],
    media: [{ id: "image-current", filename: "stale.png", status: "DELETED", media_url: "https://example.invalid/expired-cached-url" }],
    presentation_slots: [{ id: "stale-slot", slot_id: "removed", media_id: "deleted-old-media", order: 0, duration_seconds: 0, fit_mode: "cover", audio_enabled: false, loop_enabled: false }],
  };
  const layout: LayoutItem = { id: "layout-current", name: "Current layout", description: "Current geometry", aspect_ratio: "16:9", spec: { slots: [{ id: "main", x: 0, y: 0, w: 0.5, h: 1 }, { id: "document", x: 0.5, y: 0, w: 0.5, h: 1 }] }, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-12-05T00:00:00.000Z" };
  const presentation: PresentationDetail = { id: "presentation-current", name: "Current presentation", layout_id: layout.id, slots: [
    { id: "slot-image-old", presentation_id: "presentation-current", slot_id: "main", media_id: "image-current", order: 0, duration_seconds: 15, fit_mode: "contain", audio_enabled: false, loop_enabled: true },
    { id: "slot-pdf-old", presentation_id: "presentation-current", slot_id: "document", media_id: "pdf-current", order: 1, duration_seconds: 20, fit_mode: "cover", audio_enabled: false, loop_enabled: false, page_number: 2 },
  ] };
  const assets: MediaAsset[] = [
    { id: "image-current", filename: "fresh-image.png", display_name: "Fresh current image", type: "IMAGE", status: "READY", content_type: "image/png", media_url: "https://example.invalid/fresh-image" },
    { id: "pdf-current", filename: "current-document.pdf", name: "Current document", type: "DOCUMENT", status: "READY", content_type: "application/pdf", page_count: 3, media_url: "https://example.invalid/fresh-document" },
  ];
  return { request, layout, presentation, assets, media: new Map(assets.map(asset => [asset.id, asset])) };
}

function draft(f: ReturnType<typeof fixture>, mode: "replay" | "reschedule" = "replay", date = now()) {
  return buildScheduleReuseDraft(f.request, f.presentation, f.layout, f.media, mode, date);
}

function prepareReaders(f: ReturnType<typeof fixture>) {
  reads.request.mockResolvedValue(f.request);
  reads.presentation.mockResolvedValue(f.presentation);
  reads.layout.mockResolvedValue(f.layout);
  reads.media.mockImplementation((id: string) => Promise.resolve(f.media.get(id)));
}

describe("fresh schedule reuse drafts", () => {
  it("replays at a rounded >=two-minute lead and preserves the exact source duration", () => {
    const f = fixture(), result = draft(f);
    expect(result.startAt).toBe("2026-12-05T10:18");
    expect(result.endAt).toBe("2026-12-05T11:48:45.750");
    expect(new Date(result.startAt!).getTime() - now().getTime()).toBeGreaterThanOrEqual(120_000);
    expect(new Date(result.endAt!).getTime() - new Date(result.startAt!).getTime()).toBe(Date.parse(f.request.schedule_items![0]!.end_at) - Date.parse(f.request.schedule_items![0]!.start_at));
    expect(result.priority).toBe(1);
    expect(result.scheduleName).toBe("Original event — Replay");
    expect(result.approvalNotes).toBe("");
  });

  it("reschedules with blank times while preserving current media, layout and audience", () => {
    const f = fixture(), result = draft(f, "reschedule");
    expect(result).toMatchObject({ selectedLayout: f.layout, startAt: "", endAt: "", scheduleName: "Original event — Rescheduled", scheduleDescription: "Keep this description", timezone: "UTC", selectedScreenIds: ["screen-one"], selectedGroupIds: ["group-one"] });
    expect(result.slotMedia).toHaveLength(2);
    expect(result.slotMedia![0]).toMatchObject({ slotId: "main", mediaId: "image-current", mediaName: "Fresh current image", mediaUrl: "https://example.invalid/fresh-image", durationSeconds: 15, fitMode: "contain", loopEnabled: false });
    expect(result.slotMedia![1]).toMatchObject({ slotId: "document", mediaId: "pdf-current", pageNumber: 2, pageCount: 3, durationSeconds: 20, fitMode: "cover" });
    expect(JSON.stringify(result)).not.toContain("expired-cached-url");
    expect(JSON.stringify(result)).not.toContain("deleted-old-media");
  });

  it("generates fresh client occurrence IDs without copying server draft or approval IDs", () => {
    const f = fixture(), before = JSON.stringify({ request: f.request, layout: f.layout, presentation: f.presentation, assets: f.assets });
    const first = draft(f), second = draft(f);
    const ids = [...first.slotMedia!, ...second.slotMedia!].map(item => item.clientItemId);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    for (const key of ["id", "presentationId", "presentationLayoutId", "presentationSlotSyncKey", "presentationSlotSyncPresentationId", "scheduleId", "scheduleSyncKey", "scheduleItemSyncKey", "scheduleItemSyncScheduleId", "status", "review_notes"]) expect(first).not.toHaveProperty(key);
    expect(JSON.stringify({ request: f.request, layout: f.layout, presentation: f.presentation, assets: f.assets })).toBe(before);
  });

  it("preserves current video loop and audio settings without applying them to images or PDFs", () => {
    const f = fixture(); f.assets[0]!.type = "VIDEO"; f.assets[0]!.content_type = "video/mp4";
    f.presentation.slots[0]!.audio_enabled = true;
    expect(draft(f).slotMedia![0]).toMatchObject({ mediaType: "VIDEO", loopEnabled: true, audioEnabled: true });
    expect(draft(f).slotMedia![1]!.loopEnabled).toBe(false);
  });

  it.each(["LIVE", "ticket", "approval"])("refuses live reuse identified by %s", (kind) => {
    const f = fixture();
    if (kind === "LIVE") f.request.schedule_items![0]!.source_kind = "LIVE";
    if (kind === "ticket") f.request.schedule_items![0]!.live_session_id = "live-source";
    if (kind === "approval") f.request.live_approval = { items: [{ id: "live-approved" }] } as unknown as ScheduleRequestListItem["live_approval"];
    expect(scheduleReuseProblem(f.request)).toMatch(/live/i);
    expect(() => draft(f)).toThrow(/live/i);
  });

  it.each([0, 2])("refuses %s ordinary source windows", (count) => {
    const f = fixture(); f.request.schedule_items = Array.from({ length: count }, () => ({ ...fixture().request.schedule_items![0]! }));
    expect(() => draft(f)).toThrow(/one presentation|multi-item/i);
  });

  it.each(["presentation", "layout", "slot", "empty"])("refuses a missing or changed %s reference", (kind) => {
    const f = fixture();
    if (kind === "presentation") f.presentation.id = "other-presentation";
    if (kind === "layout") f.presentation.layout_id = "other-layout";
    if (kind === "slot") f.layout.spec.slots = f.layout.spec.slots.filter(slot => slot.id !== "document");
    if (kind === "empty") f.presentation.slots = [];
    expect(() => draft(f)).toThrow(/layout|presentation/i);
  });

  it.each(["missing", "DELETED", "PROCESSING", "wrong-id"])("refuses %s current media instead of falling back to cached request data", (kind) => {
    const f = fixture();
    if (kind === "missing") f.media.delete("image-current");
    else if (kind === "wrong-id") f.media.set("image-current", { ...f.assets[0]!, id: "different-returned-id" });
    else f.assets[0]!.status = kind;
    expect(() => draft(f)).toThrow(/media.*ready|accessible/i);
  });

  it.each([0, -1, 1.5, 4])("refuses an unavailable document page %s", (page) => {
    const f = fixture(); f.presentation.slots[1]!.page_number = page;
    expect(() => draft(f)).toThrow(/page/i);
  });

  it("requires an audience and deduplicates the current target lists", () => {
    const f = fixture(); f.request.schedule_items![0]!.screen_ids = []; f.request.schedule_items![0]!.screen_group_ids = [];
    expect(() => draft(f)).toThrow(/targets|audience/i);
  });

  it.each([["invalid", "2026-03-18T11:00Z"], ["2026-03-18T10:00Z", "2026-03-18T10:00Z"], ["2026-03-18T11:00Z", "2026-03-18T10:00Z"]])("refuses an invalid replay interval %s to %s", (start, end) => {
    const f = fixture(); Object.assign(f.request.schedule_items![0]!, { start_at: start, end_at: end });
    expect(() => draft(f)).toThrow(/duration|reschedule/i);
    expect(draft(f, "reschedule")).toMatchObject({ startAt: "", endAt: "" });
  });

  it.each([0, -1, NaN, Infinity])("refuses invalid copied slot duration %s", (seconds) => {
    const f = fixture(); f.presentation.slots[0]!.duration_seconds = seconds;
    expect(() => draft(f)).toThrow();
    expect(() => draft(f, "reschedule")).toThrow();
  });

  it.each([-1, 0.5, NaN])("refuses invalid copied slot order %s", (order) => {
    const f = fixture(); f.presentation.slots[0]!.order = order;
    expect(() => draft(f)).toThrow(/order|settings/i);
  });

  it.each([NaN, 1.5])("refuses a non-integer source priority %s", (priority) => {
    const f = fixture(); f.request.schedule_items![0]!.priority = priority;
    expect(() => draft(f)).toThrow(/priority/i);
  });

  it("does not revive retired webpage media through a reuse shortcut", () => {
    const f = fixture(); f.assets[0]!.type = "WEBPAGE";
    expect(() => draft(f)).toThrow(/webpage|retired/i);
  });

  it("refuses an unavailable replay clock", () => {
    expect(() => draft(fixture(), "replay", new Date(NaN))).toThrow(/time|future/i);
  });

  it("preserves UTC duration across a spring DST jump and refuses an ambiguous repeated hour", () => {
    process.env.TZ = "America/New_York";
    const f = fixture(); Object.assign(f.request.schedule_items![0]!, { start_at: "2026-03-18T10:00:00Z", end_at: "2026-03-18T10:05:00Z" });
    const spring = draft(f, "replay", new Date("2026-03-08T06:59:40Z"));
    expect(spring.startAt).toBe("2026-03-08T03:02");
    expect(new Date(spring.endAt!).getTime() - new Date(spring.startAt!).getTime()).toBe(300_000);
    expect(() => draft(f, "replay", new Date("2026-11-01T05:59:40Z"))).toThrow(/ambiguous|manually/i);
    expect(draft(f, "reschedule", new Date("2026-11-01T05:59:40Z"))).toMatchObject({ startAt: "", endAt: "" });
  });
});

describe("authorized current-reference reads for schedule reuse", () => {
  it("uses only read endpoints, forwards one AbortSignal, and fetches each current media ID once", async () => {
    vi.useFakeTimers(); vi.setSystemTime(now());
    const f = fixture(); f.presentation.slots.push({ ...f.presentation.slots[0]!, id: "another-occurrence", order: 2 }); prepareReaders(f);
    const abort = new AbortController();
    const result = await loadScheduleReuseDraft(f.request.id, "replay", abort.signal);
    expect(reads.request).toHaveBeenCalledTimes(1);
    expect(reads.request).toHaveBeenCalledWith(f.request.id, abort.signal);
    expect(reads.presentation).toHaveBeenCalledTimes(1);
    expect(reads.presentation).toHaveBeenCalledWith(f.presentation.id, abort.signal);
    expect(reads.layout).toHaveBeenCalledTimes(1);
    expect(reads.layout).toHaveBeenCalledWith(f.layout.id, abort.signal);
    expect(reads.media).toHaveBeenCalledTimes(2);
    expect(reads.media).toHaveBeenCalledWith("image-current", abort.signal);
    expect(reads.media).toHaveBeenCalledWith("pdf-current", abort.signal);
    expect(result.slotMedia).toHaveLength(3);
    expect(result.startAt).toBe("2026-12-05T10:18");
  });

  it("rejects live/multi-window sources before reading presentation or media", async () => {
    const f = fixture(); f.request.schedule_items![0]!.source_kind = "LIVE"; prepareReaders(f);
    await expect(loadScheduleReuseDraft(f.request.id, "replay")).rejects.toThrow(/live/i);
    expect(reads.presentation).not.toHaveBeenCalled(); expect(reads.layout).not.toHaveBeenCalled(); expect(reads.media).not.toHaveBeenCalled();
  });

  it("rejects a response for another request before loading its references", async () => {
    const f = fixture(); prepareReaders(f); reads.request.mockResolvedValue({ ...f.request, id: "different-request" });
    await expect(loadScheduleReuseDraft(f.request.id, "replay")).rejects.toThrow(/selected request|does not match/i);
    expect(reads.presentation).not.toHaveBeenCalled(); expect(reads.layout).not.toHaveBeenCalled(); expect(reads.media).not.toHaveBeenCalled();
  });

  it("preserves access-denied and later media-read failures instead of returning a partial/cached draft", async () => {
    const f = fixture(); prepareReaders(f); reads.request.mockRejectedValueOnce(new Error("Denied source request"));
    await expect(loadScheduleReuseDraft(f.request.id, "replay")).rejects.toThrow("Denied source request");
    expect(reads.presentation).not.toHaveBeenCalled();
    reads.media.mockImplementation((id: string) => id === "pdf-current" ? Promise.reject(new Error("Current PDF unavailable")) : Promise.resolve(f.media.get(id)));
    await expect(loadScheduleReuseDraft(f.request.id, "reschedule")).rejects.toThrow("Current PDF unavailable");
  });

  it("does not continue dependent reads after a canceled source request", async () => {
    const f = fixture(), abort = new AbortController(); prepareReaders(f);
    reads.request.mockImplementation((_id: string, signal: AbortSignal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Canceled", "AbortError")), { once: true })));
    const pending = loadScheduleReuseDraft(f.request.id, "replay", abort.signal); abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(reads.presentation).not.toHaveBeenCalled(); expect(reads.layout).not.toHaveBeenCalled(); expect(reads.media).not.toHaveBeenCalled();
  });
});

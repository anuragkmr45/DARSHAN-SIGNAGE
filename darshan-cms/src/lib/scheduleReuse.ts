import type { LayoutItem, MediaAsset, PresentationDetail, ScheduleRequestListItem } from "@/api/types";
import type { ScheduleWizardState, SlotMedia } from "@/pages/ScheduleCreator";
import { scheduleRequestsApi } from "@/api/domains/scheduleRequests";
import { presentationsApi } from "@/api/domains/presentations";
import { layoutsApi } from "@/api/domains/layouts";
import { mediaApi } from "@/api/domains/media";
import { createUuid } from "@/lib/uuid";
import { resolveMediaDisplayName, resolveMediaPreviewType } from "@/lib/media";
import { formatLocalDateTime, minimumScheduleStart } from "@/lib/scheduleQuickPresets";
import { browserScheduleTimeZone } from "@/lib/scheduleTimeZone";

export type ScheduleReuseMode = "replay" | "reschedule";

export function scheduleReuseProblem(request: ScheduleRequestListItem): string | null {
  const items = request.schedule_items ?? [];
  if (request.live_approval?.items?.length || items.some(item => item.source_kind === "LIVE" || item.live_session_id)) {
    return "Create a new Live broadcast for live content; its approval and admissions cannot be replayed.";
  }
  if (items.length !== 1 || !items[0]?.presentation_id) {
    return "This shortcut supports one presentation window. Create a new schedule for a multi-item timeline.";
  }
  return null;
}

function localInput(date: Date): string {
  const seconds = date.getSeconds(), milliseconds = date.getMilliseconds();
  const value = formatLocalDateTime(date) + (seconds || milliseconds
    ? `:${String(seconds).padStart(2, "0")}${milliseconds ? `.${String(milliseconds).padStart(3, "0")}` : ""}` : "");
  if (new Date(value).getTime() !== date.getTime()) {
    throw new Error("This window crosses an ambiguous local clock hour. Use Reschedule and choose future times manually.");
  }
  return value;
}

export function buildScheduleReuseDraft(
  request: ScheduleRequestListItem, presentation: PresentationDetail, layout: LayoutItem,
  media: ReadonlyMap<string, MediaAsset>, mode: ScheduleReuseMode, now = new Date(),
): Partial<ScheduleWizardState> {
  const problem = scheduleReuseProblem(request);
  if (problem) throw new Error(problem);
  const item = request.schedule_items![0]!;
  if (!Number.isInteger(item.priority)) throw new Error("The source priority is invalid. Create a new schedule.");
  if (presentation.id !== item.presentation_id || presentation.layout_id !== layout.id || !Array.isArray(layout.spec?.slots)) {
    throw new Error("The source layout changed or is unavailable. Create a new schedule with current content.");
  }
  const validSlots = new Set(layout.spec.slots.map(slot => slot.id));
  if (!presentation.slots.length || presentation.slots.some(slot => !validSlots.has(slot.slot_id))) {
    throw new Error("The source presentation no longer matches its layout. Choose a current layout and media.");
  }
  const slotMedia: SlotMedia[] = presentation.slots.map(slot => {
    if (!Number.isFinite(slot.duration_seconds) || slot.duration_seconds <= 0 || !Number.isInteger(slot.order) || slot.order < 0) {
      throw new Error("A saved media duration or order is invalid. Create a new schedule with current settings.");
    }
    const asset = media.get(slot.media_id);
    if (!asset || asset.id !== slot.media_id || asset.status !== "READY") {
      throw new Error("Some source media is no longer ready or accessible. Choose current media in a new schedule.");
    }
    const type = resolveMediaPreviewType(asset);
    if (type === "WEBPAGE") throw new Error("This source contains retired webpage media. Create a new schedule with current media.");
    const page = slot.page_number ?? 1;
    if (type === "DOCUMENT" && (!Number.isSafeInteger(page) || page < 1 || (asset.page_count != null && page > asset.page_count))) {
      throw new Error("A saved document page is no longer available. Choose a current page in a new schedule.");
    }
    return { clientItemId: createUuid(), slotId: slot.slot_id, mediaId: asset.id,
      mediaName: resolveMediaDisplayName(asset), mediaType: type, mediaUrl: asset.media_url ?? null,
      mediaThumbnail: type === "IMAGE" ? asset.media_url ?? undefined : undefined,
      mediaContentType: asset.content_type ?? asset.source_content_type ?? null,
      order: slot.order, durationSeconds: slot.duration_seconds, fitMode: slot.fit_mode,
      audioEnabled: slot.audio_enabled, loopEnabled: type === "VIDEO" && slot.loop_enabled,
      pageNumber: type === "DOCUMENT" ? page : undefined, pageCount: type === "DOCUMENT" ? asset.page_count ?? null : null };
  });
  const screens = [...new Set(item.screen_ids ?? request.screens?.map(screen => screen.id) ?? [])];
  const groups = [...new Set(item.screen_group_ids ?? request.screen_groups?.map(group => group.id) ?? [])];
  if (!screens.length && !groups.length) throw new Error("The source schedule has no reusable targets. Create a new schedule and select an audience.");
  let startAt = "", endAt = "";
  if (mode === "replay") {
    const duration = Date.parse(item.end_at) - Date.parse(item.start_at);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("The source duration is invalid. Use Reschedule to choose a new window.");
    const start = minimumScheduleStart(now);
    if (!start || !Number.isFinite(start.getTime())) throw new Error("Current time is unavailable. Choose future times manually.");
    startAt = localInput(start); endAt = localInput(new Date(start.getTime() + duration));
  }
  return { selectedLayout: layout, slotMedia, selectedScreenIds: screens, selectedGroupIds: groups,
    scheduleName: mode === "reschedule" ? (request.schedule?.name || presentation.name).slice(0, 200) : `${(request.schedule?.name || presentation.name).slice(0, 170)} — Replay`,
    scheduleDescription: request.schedule?.description ?? "", timezone: browserScheduleTimeZone(),
    startAt, endAt, priority: item.priority, approvalNotes: "" };
}

/** Read current authorized references; never reuse approval, publication or server draft IDs. */
export async function loadScheduleReuseDraft(requestId: string, mode: ScheduleReuseMode, signal?: AbortSignal) {
  const request = await scheduleRequestsApi.getById(requestId, signal);
  if (request.id !== requestId) throw new Error("The returned schedule does not match the selected request.");
  const problem = scheduleReuseProblem(request);
  if (problem) throw new Error(problem);
  const presentation = await presentationsApi.getById(request.schedule_items![0]!.presentation_id, signal);
  if (!presentation.layout_id) throw new Error("The source layout is unavailable.");
  const layout = await layoutsApi.getById(presentation.layout_id, signal);
  const assets = await Promise.all([...new Set(presentation.slots.map(slot => slot.media_id))].map(id => mediaApi.getById(id, signal)));
  return buildScheduleReuseDraft(request, presentation, layout, new Map(assets.map(asset => [asset.id, asset])), mode);
}

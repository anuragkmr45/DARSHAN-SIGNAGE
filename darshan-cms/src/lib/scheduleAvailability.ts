import type { ScheduleReservationPreviewPayload, ScheduleReservationPreviewResponse } from "@/api/types";

export const AUTHORING_AVAILABILITY_MAX_AGE_MS = 60_000;
export interface CheckedScheduleAvailability {
  data: ScheduleReservationPreviewResponse;
  draftKey: string;
  checkedAt: string;
  sampledMonotonicMs: number;
}

export function scheduleAvailabilityKey(payload: ScheduleReservationPreviewPayload): string {
  const instant = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : value ?? null;
  return JSON.stringify({ schedule_id: payload.schedule_id ?? null,
    start_at: instant(payload.start_at), end_at: instant(payload.end_at),
    screen_ids: [...new Set(payload.screen_ids ?? [])].sort(),
    screen_group_ids: [...new Set(payload.screen_group_ids ?? [])].sort() });
}

export function currentScheduleAvailability(
  result: CheckedScheduleAvailability | undefined, draftKey: string, monotonicNow: number,
) {
  if (!result || result.draftKey !== draftKey || !Number.isFinite(monotonicNow) || !Number.isFinite(result.sampledMonotonicMs)) return null;
  const elapsed = monotonicNow - result.sampledMonotonicMs;
  const serverTime = Date.parse(result.data.server_time);
  if (elapsed < 0 || elapsed > AUTHORING_AVAILABILITY_MAX_AGE_MS || !Number.isFinite(serverTime) ||
      !Array.isArray(result.data.reservation_conflicts) || !Array.isArray(result.data.resolved_screen_ids) ||
      result.data.resolved_screen_ids.some(id => typeof id !== "string" || !id)) return null;
  return { ...result.data, serverNowMs: serverTime + elapsed, checkedAt: result.checkedAt };
}

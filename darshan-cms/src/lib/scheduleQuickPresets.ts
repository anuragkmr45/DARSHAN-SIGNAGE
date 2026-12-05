import type { ScheduleItem } from "@/api/types";

export type ScheduleQuickPresetId = "today" | "tomorrow" | "this_week" | "this_month";

export interface ScheduleQuickPresetWindow {
  start: Date;
  end: Date;
}

export interface ResolvedScheduleQuickPreset {
  startAt: string;
  endAt: string;
}

const MINUTE_MS = 60_000;
const MIN_START_LEAD_MS = 2 * MINUTE_MS;

/** Inputs use the browser's local timezone; the API receives UTC instants. */
export function formatLocalDateTime(value: Date): string {
  const year = String(value.getFullYear()).padStart(4, "0");
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  const hours = String(value.getHours()).padStart(2, "0");
  const minutes = String(value.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

/** Round up after adding the lead, so nonzero seconds cannot shorten it. */
export function minimumScheduleStart(now: Date = new Date()): Date | null {
  const earliest = new Date(Math.ceil((now.getTime() + MIN_START_LEAD_MS) / MINUTE_MS) * MINUTE_MS);
  return Number.isFinite(earliest.getTime()) ? earliest : null;
}

function localDayBoundary(reference: Date, daysAhead: number): Date {
  const boundary = new Date(reference);
  boundary.setDate(boundary.getDate() + daysAhead);
  boundary.setHours(0, 0, 0, 0);
  return boundary;
}

/** Calendar ends are exclusive. Week and month mean their remaining future portion. */
export function buildQuickPresetWindow(
  preset: ScheduleQuickPresetId,
  now: Date = new Date(),
): ScheduleQuickPresetWindow | null {
  const earliest = minimumScheduleStart(now);
  if (!earliest) return null;

  let start = earliest;
  let end: Date;
  switch (preset) {
    case "today":
      end = localDayBoundary(now, 1);
      break;
    case "tomorrow":
      start = localDayBoundary(now, 1);
      end = localDayBoundary(now, 2);
      break;
    case "this_week": {
      const isoDay = (now.getDay() + 6) % 7;
      end = localDayBoundary(now, 7 - isoDay);
      break;
    }
    case "this_month":
      end = new Date(now);
      end.setDate(1);
      end.setMonth(end.getMonth() + 1);
      end.setHours(0, 0, 0, 0);
      break;
    default:
      return null;
  }

  // A whole tomorrow must not silently become a partial day when midnight is too close.
  if (!Number.isFinite(end.getTime()) || start < earliest || end <= start) return null;
  return { start, end };
}

export function resolveQuickPresetRange(
  preset: ScheduleQuickPresetId,
  _scheduleItems: ScheduleItem[] = [],
  now: Date = new Date(),
): ResolvedScheduleQuickPreset | null {
  const window = buildQuickPresetWindow(preset, now);
  if (!window) return null;

  const startAt = formatLocalDateTime(window.start);
  const endAt = formatLocalDateTime(window.end);
  // datetime-local cannot distinguish both occurrences of a repeated DST hour.
  // Refuse an unrepresentable instant instead of sending an earlier/past UTC time.
  if (new Date(startAt).getTime() !== window.start.getTime() ||
      new Date(endAt).getTime() !== window.end.getTime()) return null;

  // Conflicts are validated by the reservation preview. A preset never changes
  // its requested calendar window to fit around an existing schedule.
  return { startAt, endAt };
}

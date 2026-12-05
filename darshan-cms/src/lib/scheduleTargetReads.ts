import { screensApi } from "@/api/domains/screens";

type TargetPage<T> = { items: T[]; total?: number; pagination?: { total: number } };

// Both target endpoints return pagination.total. Do not expose a partial first
// page as a complete picker, or silently turn a failed later page into success.
export async function loadAllScheduleTargets<T extends { id: string }>(
  loadPage: (page: number, signal?: AbortSignal) => Promise<TargetPage<T>>,
  signal?: AbortSignal,
): Promise<T[]> {
  const items = new Map<string, T>();
  for (let page = 1; ; page++) {
    signal?.throwIfAborted();
    const response = await loadPage(page, signal);
    signal?.throwIfAborted();
    const total = response.pagination?.total ?? response.total;
    if (!Array.isArray(response.items) || !Number.isSafeInteger(total) || total! < 0) {
      throw new Error("Target list pagination is unavailable. Retry loading targets.");
    }
    const previousSize = items.size;
    for (const item of response.items) items.set(item.id, item);
    if (page * 100 >= total!) {
      if (items.size < total!) throw new Error("Target list was incomplete. Retry loading targets.");
      return [...items.values()];
    }
    if (items.size === previousSize || response.items.length < 100) {
      throw new Error("Target list changed before all pages loaded. Retry loading targets.");
    }
  }
}

export const loadAllScheduleScreens = (signal?: AbortSignal) =>
  loadAllScheduleTargets((page, ownedSignal) => screensApi.list({ page, limit: 100 }, ownedSignal), signal);

export const loadAllScheduleGroups = (signal?: AbortSignal) =>
  loadAllScheduleTargets((page, ownedSignal) => screensApi.listGroups({ page, limit: 100 }, ownedSignal), signal);

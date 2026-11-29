import { ApiError } from "@/api/apiClient";

export interface SiteTimeWait {
  reason: string;
  status: "healthy" | "waiting" | "unavailable";
  utcAccuracy: "site-relative" | "verified" | "unknown";
  expectedSource: string | null;
  actualSource: string | null;
  retryAfterMs: number;
}

/** Diagnostics never grant authority or retry a credential-consuming write. */
export function readSiteTimeWait(error: unknown): SiteTimeWait | null {
  if (!(error instanceof ApiError) || error.status !== 503 || error.code !== "TIME_SYNC_REQUIRED") return null;
  const details = error.details && typeof error.details === "object" ? error.details as Record<string, unknown> : {};
  const value = details.time_health;
  const health = value && typeof value === "object" && (value as Record<string, unknown>).schema_version === 1
    ? value as Record<string, unknown> : {};
  const delay = details.retry_after_ms;
  return {
    reason: typeof health.reason === "string" && health.reason ? health.reason : error.message,
    status: health.status === "healthy" || health.status === "waiting" ? health.status : "unavailable",
    utcAccuracy: health.utc_accuracy === "verified" || health.utc_accuracy === "site-relative" ? health.utc_accuracy : "unknown",
    expectedSource: typeof health.expected_source === "string" ? health.expected_source : null,
    actualSource: typeof health.actual_source === "string" ? health.actual_source : null,
    retryAfterMs: typeof delay === "number" && Number.isFinite(delay) ? Math.min(30000, Math.max(1000, delay)) : 5000,
  };
}

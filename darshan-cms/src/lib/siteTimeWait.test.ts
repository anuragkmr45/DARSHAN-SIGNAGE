import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/apiClient";
import { readSiteTimeWait } from "./siteTimeWait";

const error = (details: unknown, code = "TIME_SYNC_REQUIRED", status = 503) =>
  new ApiError({ status, code, message: "Site time is not ready", details });

describe("site-time wait response", () => {
  it("uses the backend reason and accuracy without claiming verified UTC", () => {
    expect(readSiteTimeWait(error({ time_health: { schema_version: 1, status: "waiting", reason: "No site sample", expected_source: "site-ntp", actual_source: null, utc_accuracy: "site-relative" }, retry_after_ms: 2400 })))
      .toEqual({ reason: "No site sample", status: "waiting", utcAccuracy: "site-relative", expectedSource: "site-ntp", actualSource: null, retryAfterMs: 2400 });
  });
  it("bounds retry delay and ignores malformed diagnostics", () => {
    for (const [delay, expected] of [[-1, 1000], [0, 1000], [1e12, 30000], [NaN, 5000], [Infinity, 5000]]) {
      expect(readSiteTimeWait(error({ retry_after_ms: delay }))?.retryAfterMs).toBe(expected);
    }
    expect(readSiteTimeWait(error({ time_health: { schema_version: 99, reason: "Untrusted version", utc_accuracy: "verified" } }))?.reason).toBe("Site time is not ready");
  });
  it("does not classify permission or invalid credential errors as time wait", () => {
    expect(readSiteTimeWait(error({}, "UNAUTHORIZED", 401))).toBeNull();
    expect(readSiteTimeWait(error({}, "TIME_SYNC_REQUIRED", 400))).toBeNull();
    expect(readSiteTimeWait(new Error("TIME_SYNC_REQUIRED"))).toBeNull();
  });
});

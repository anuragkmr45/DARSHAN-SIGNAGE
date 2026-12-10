# Live main-process trace follow-up, 10 December 2026

The earlier intermittent Live fallback remains **FAIL/open**. It did not reproduce in this bounded diagnostic run. No product-code fix, longer deadline, weakened guard or permanent network remedy is claimed.

Workspace at capture: release-01, commit 93340581ddc2cb5a0c102c688ef4ea9b8ef9a450. Exact timestamps are in activation/native/teardown receipts; this continues saved work after the earlier sprint rather than starting another two-hour sprint.

## What was captured

A separate QA-only Windows runtime, runtime-live-main-trace-20261210-r38diag, adds passive main-process timing to retained R36c ASAR 397f409125676f9d5dde2d98570c93be40f2fdb36245a1f5f8475516e1b1f25e.

Diagnostic ASAR: 9aaa9d2b8185a526f93147c6876e7829f0634bd239e0a2c6d3aa987d7abf15eb.
Probe: 5558be6043c71dcf5da47e615de2ff3b2b1a5825bb387eaff0dd6aec627a3da0.

Native packaging compared 6,192 original members. Only the diagnostic require and observer module differ. The EXE shell and signed release packages were preserved. This is not a rebuilt or qualified installer.

Four deferred hooks observe scheduling, grant budgets, signing, strict transport, response IDs, cancellation/late settlement and event-loop timing. They retain original promises/results/exceptions and make no authority requests themselves. Eight isolated Node assertions passed, including privacy, cancellation, promise identity and BOM-aware receipt parsing. These assertions are **SIMULATED**, separate from native playback.

The first guarded diagnostic launch failed because the QA observer could not parse an existing PowerShell-written receipt. BOM-aware parsing corrected that helper. Two early circular partial-export hook failures were retained; all four hooks subsequently bound once, with no observed double wrapping. Failed observer launchers/readers and the incomplete initial log filter remain recorded.

## Actual Windows result

Windows ANURAGKMR45 / 192.168.1.7 displayed generated moving QA content using production transport. Source selection is **SIMULATED**; native receiving/rendering is actual.

- **PASS:** 1,179 healthy native samples from 11:42:57.919 through 11:52:55.769 UTC, one receiver/admission, 423→6,113 decoded frames and 1,179 distinct pixel hashes. This is a 9m57.850s sampled interval, not 15–20-minute, fleet or long-soak qualification.
- **PASS:** 237 receiver renewals and parsed grants, no renewal rejection. All 237 response UUIDs match Backend HTTP 200 completions.
- Client elapsed: 141.5–713.8 ms; signing: 1.69–7.59 ms; preparation before HTTPS dispatch: 3.09–17.37 ms. Backend elapsed: 123.4–646.6 ms, median 168.2 ms. Minimum observed LIVE budget after refresh was 7,895 ms.
- The two retained slower Backend renewals still passed; one included a 496 ms Media RPC with sub-millisecond pool acquisition. That is a baseline, not proof of a fault.
- **PASS:** No earlier r35/r36 temporary EF traffic-priority table remained; this run made no network configuration changes.
- **FAIL/open:** Historical intermittent fallback resolution. Detail: **NOT REPRODUCED** here; no permanent cause established. This result cannot close the earlier failures.

## Exact normal CMS Take Down

Exact active publication 300a62c5-62d1-4910-a616-3d5514bf071d, run dd69bd16-f97f-467c-89e6-72a01be05a12, generation 1 was withdrawn through the normal CMS UI.

- **PASS:** CMS commit 11:52:55.786 UTC; main LIVE_CONTROL_REMOVED at 11:52:55.981, with 7,311.6 ms authority remaining. This was not a lease expiry, normal Live Stop or natural end.
- **PASS:** Native default at 11:52:56.296 UTC, 510 ms after commit.
- **PASS:** All 13 teardown/capacity checks; revoked presenter/receiver, confirmed Backend/Media teardown, zero SFU participants and released reservations.
- **PASS:** Old valid receiver identity first received HTTP 200 authentication controls, then HTTP 410 LIVE_REVOKED without grants on both renewal and ticket. Signing keys remained in place; protected files unchanged. Publisher old-admission denial is recorded separately.

## Restoration and evidence

Managed Media stopped through its unchanged physical-process/witness procedure. Original Backend and Windows task/configuration were restored; six protected files, 46 personal profile files, registry, cache bytes/file identities/timestamps were preserved. Temporary Backend and HTTPS gateway returned to stopped state.

The old broad original-player observer and its display-adjusted variant failed their full fences. Their FAILs remain. A separate exact-original-renderer read showed PAIRED_RUNTIME/default, online, Backend available, unlocked/READY and a complete 576×1024 image; screenshot retained. This narrow observation does not silently pass the older broader contract.

Same report, new section live-main-trace-20261210-r1:
outputs/cms-issues-20261205-r2/DARSHAN-FIX-EVIDENCE.html.

Detailed evidence:
outputs/cms-issues-20261205-r2/live-main-trace-20261210-r1/.

QUALIFICATION.json, CORRELATED_RENEWAL_SUMMARY.json, BACKEND_CORRELATION.json, native samples/screenshots, preserved harness failures, restoration receipts and an independent read-only review distinguish current actual results from prior FAILs. Previous report bytes are retained, and the prior final-acceptance seal remains untouched.

No product source changed in this follow-up. The diagnostic metadata's source_base_commit names the workspace at capture; it does not claim that the entire retained R36c binary was rebuilt from that commit. Backend/Media used historical frozen compiled inputs, so this is not a complete current-source target qualification.

**Decision: NO-GO for closing the Live blocker or declaring the release ready.** Normal chooser, audio, actual fleet, wired, long-soak, full native installer and current full single-VM package qualification remain unrun/unqualified. No production deployment, push or final ZIP.

Next evidence needed is a genuine renewal/fallback failure under the reviewed main-process observer, correlated with Backend timing. A cause-specific product change should follow that measurement.

# Native video-loop evidence

`readyState >= 2` in every polling sample is not a valid uninterrupted-loop
oracle. Native HTML video looping seeks to the beginning; its seeking property
can change before the queued seeking event runs, briefly exposing
`HAVE_METADATA`. This alone establishes neither a visible blank nor a stall.
See the [HTML media specification](https://html.spec.whatwg.org/multipage/media.html).

Use this read-only check on an event/frame trace collected from the **actual
paired player**, with its verified source frame rate:

```sh
node scripts/qa/native-video-loop-evidence.cjs TRACE.json 12
node --test scripts/qa/native-video-loop-evidence.test.cjs
```

The trace schema is the existing native forensic collector's `COLLECTED` JSON:
`events` (seeking/waiting/seeked/playing), `frames` (`requestVideoFrameCallback`),
`states` (independent animation-frame observations), `final` and `errors`.
Rows carry monotonic time, scene/video reference IDs, media time, duration,
readiness, seeking, loop, dimensions, pause/end flags and dropped-frame count.
Frame rows additionally carry `callback_now`, `media_time` and
`presented_frames`. Do not pass signed media URLs or credentials to the checker.

The declared QA budget allows at most one source-frame period for seek recovery
and two periods between frame callbacks. It requires at least two uniquely
correlated native seeks and frame wraps. Low readiness is allowed only while
seeking at the beginning of that exact wrap, with bounded measured recovery.
Errors, pauses, missing recovery, unexplained low readiness, observed owner
changes, dropped frames, counter freezes and callback stalls fail. Missing
native evidence, unknown frame rate and sparse readiness-only logs are BLOCKED.
Exit codes are 0 PASS, 1 FAIL, 2 BLOCKED. No application deadline changes.

This supersedes the all-samples readiness rule **for native loop cadence only**.
Keep PDF/image readiness, visible-owner/remount, authority, Take Down and pixel
checks separate. Reference stability in a trace bound to the initial element
does not establish that it remains the current visible element: correlate the
independent current DOM and real IPC observations. A frame callback is not a
physical-panel observation. Capture latency and partial desktop captures must
remain explicit; never label their unobserved intervals PASS.

## 5 December Windows result

The original 1/309 readiness FAIL is preserved. On the unchanged paired Windows
candidate (`6015373…` ASAR), the exact same 3-second/12-fps MP4 produced 28
native loop seeks and 1,030 frame callbacks in 85 seconds. Event seek recovery
was 2.3–9.5 ms; including the earlier property observation through playing gave
a maximum 10.4 ms. All wrap callback gaps were 66.4–83.6 ms; the largest gap
anywhere was 100.3 ms. The corrected check passes without changing the Player.
The earlier single sample lacks native events and cannot be retroactively
qualified; the new run establishes the mechanism and current behavior.

Independent current-DOM and real-IPC observations matched the publication and
unchanged owners. Normal CMS Take Down occurred 167.019 seconds before expiry;
default restoration and preservation passed. The supplied encoded file has
valid observed durations/timestamps; no re-encoding cause was established.

Pixel evidence is narrower: 127 later compositor ROIs were nonblack, but no
capture establishes the exact pixels during the 2–10 ms seeking intervals.
One initial handover ROI was near-black **before the first loop**; its cause
remains unresolved. The separate Windows desktop burst retained 26 nonblack
frames (~2.6 Hz) and then was BLOCKED by a metadata-read failure. Neither result
qualifies gap-free physical output. Raw traces, original failures and screenshots
remain under `outputs/cms-issues-20261205-r2/`; the same shareable HTML report
links the new receipts. No product rebuild, guard relaxation or push is needed
for this QA-only correction.

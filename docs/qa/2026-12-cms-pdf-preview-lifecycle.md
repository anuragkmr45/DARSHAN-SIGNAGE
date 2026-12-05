# CMS PDF preview lifecycle — 2026-12-05

Two independent renderer ownership races were reproduced before correction:

- Disposing the preview while the dynamic pdf.js import was pending still allowed the old continuation to create a document loader/network worker after cleanup.
- Disposing or replacing a source/page while `getPage()` was pending allowed its old continuation to resize and render into the replacement's shared canvas. Guarding only the final ready status did not protect the pixels.

`MediaPreview.tsx` now checks its existing disposed/render generation immediately after those two awaits, before loader creation or canvas access. It retains the existing render cancellation, pending-resize scheduling and single destroy owner: a pending load destroys its loading task; a resolved document destroys its document proxy without also destroying the same worker through its loader.

**PASS:** four controlled lifecycle unit cases invoke the production private PDF component/effect through the production JSX. They defer import and page resolution, retain one replacement canvas, and assert that an old owner cannot start a loader, paint/resize the new canvas or alter its ready status. Two controls verify loading and active-render cancellation/destroy behavior. Before the patch: two failures/two controls passed. After the patch: all four passed; the two existing media-source selection cases also passed (six total). Logs: `.local/cms-chat-freshness-20261205/pdf-lifecycle-{before,after}.log`.

The PDF worker/bytes are controlled in these unit checks; they are not actual PDF rendering, browser delivery or deployment acceptance. The actual first-preview failure was separately traced by the coordinator to direct-storage trust and the QA gateway's module MIME handling. Those delivery corrections and actual preview validation remain separate. These lifecycle checks do not disable TLS/CORS, alter URLs, change page selection or claim that the actual delivery failure was caused by either race. No additional dependencies or downloads were used.

## Actual delivery and rendering

**FAIL — retained before evidence:** the same actual ChatGPT browser tab 39 initially had PDF canvases at opacity 0 and storage-backed images with `naturalWidth:0`. A completed image element or visible card alone was insufficient; the earlier DOM-only image PASS is retracted. The worker-only intermediate state still failed while direct-storage requests remained untrusted. See [before-state](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-actual-before-fix.json) and [worker-only intermediate state](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-actual-new-worker-before-routing.json).

The worker import now uses `?worker&url`, giving the Vite build a new JavaScript worker asset ending in `.js`; the QA gateway also serves module JavaScript with the correct MIME. The optional `MINIO_CMS_PUBLIC_ENDPOINT` / file `media.cmsPublicEndpoint` selects a separate CMS signing origin. This local test uses the existing CMS loopback gateway, with certificate-verified HTTPS forwarding to storage. Production requires HTTPS; device/default/internal endpoints remain unchanged. No browser certificate import, certificate-warning bypass, disabled TLS validation or signed-URL rewriting was used. The 55 focused configuration/signing checks and native-path audit remain separate from browser rendering.

**PASS — actual coordinator observations, same SPA:** after the QA server changes, normal Documents filtering in that existing tab displayed both stored Reports PDF thumbnails at opacity 1 (141×200), with readable report text and tables. No manual browser/business-data refresh was used. Normal Preview and Queue→Reschedule navigation then produced:

| Actual surface | Observed result | Evidence |
| --- | --- | --- |
| Documents and Preview modal | Stored PDF first page visibly rendered; modal canvas 348×492, opacity 1. | [Library screenshot](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-library-working-no-refresh.jpg), [modal receipt](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-dialog-actual.json), [modal screenshot](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-dialog-working-no-refresh.jpg) |
| Images | Actual content decoded at 576×1024, replacing the earlier zero natural width. | [Image receipt](../../outputs/cms-issues-20261205-r2/real-user-r3/media-images-actual-after-routing.json) |
| Existing mixed-grid Reschedule, Step 2 | Both PDF preview surfaces ready, image decoded, video 320×180 with readyState 4. | [Step 2 receipt](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-grid-media-actual.json), [Step 2 screenshot](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-grid-media-working-no-refresh.jpg) |
| Mixed-grid Review | Both PDF preview surfaces ready; image 576×1024 and video 320×180/readyState 4; report text/tables visually verified. No submission or publication. | [Review receipt](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-grid-review-actual.json), [Review screenshot](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-grid-review-working-no-refresh.jpg) |

These actual observations cover the stored PDF's **first page**, including its duplicate preview surfaces; they do not establish actual second-page navigation, video motion over time or native Windows playback.

**PASS — actual transfer, separate from UI:** the [authorized transfer receipt](../../outputs/cms-issues-20261205-r2/real-user-r3/cms-pdf-transfer-actual-r1.json) records the expected 55723 PDF bytes/hash, a 206 range response, 403 for a tampered signature, stripped browser credential headers at the gateway, and strict upstream CA verification. The initial helper blocker is preserved; a successful byte transfer alone is not a rendering claim.

**SIMULATED**, assertions **PASS — affected browser regressions:** [three controlled Chromium cases](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-preview-affected-review-r1.json) cover document card/modal navigation through a real two-page fixture, deleted image/document preview without restore/autoplay, and Review preserving both PDF occurrence pages. This two-page/deleted-content coverage is distinct from the actual first-page observations above. The [current CMS gate record](../../outputs/cms-issues-20261205-r2/real-user-r3/pdf-cms-current-gates-r1.json) retains the 483-unit/build results. Production target, fleet/soak and new Windows-player qualification remain **NOT RUN** in this CMS follow-up.

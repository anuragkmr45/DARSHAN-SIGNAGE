# DARSHAN AI and LLM roadmap for video signage

[Future updates](../../README.md#future-updates) · [Video and Live architecture](video-and-live-roadmap.md) · [Feature priorities](#feature-priorities) · [Architecture](#private-network-architecture) · [Pilot](#pilot-and-success-measures)

**Product and engineering proposal for `release-02` · 23 December 2026 · Reviewed against `d0407b25`**

A player can download the right video, start on time and still hide the room number a visitor needs. The first AI pilot should help an author catch that mistake in **Schedule Review**. A second use case is finding every place an outdated instruction could still appear.

The proposal keeps processing on the customer's network. Text recognition reads the picture, speech recognition supplies timestamps, and an optional local large language model (LLM) helps reviewers interpret and rewrite the material. The backend retains control of permissions, schedules, publishing and emergencies.

| What we know | Evidence and limits |
|---|---|
| **Available today** | The CMS offers fit, duration, audio and loop controls. [Schedule Review](../../darshan-cms/src/components/schedule-creator/StepReview.tsx#L354) previews the first item in each region and lists the other items. The [player](../../darshan-player/src/renderer/player.ts#L1079) applies the fit setting. |
| **Local experiment** | One synthetic video exposed a portrait crop problem. The [encoding trials](video-and-live-roadmap.md#encoding-trials) measured file size and processing time. Neither test establishes accuracy on customer footage. |
| **Proposed for evaluation** | Automated layout warnings, content search, AI assistance, captions, new video drafts and an optional offline model package. This document describes their design and how to test them. |

## Portrait display experiment

A landscape notice pairs reception with Level 1, conference rooms with Level 2 and refreshments with Level 3. In the [CMS assignment flow](../../darshan-cms/src/components/schedule-creator/StepMediaAssign.tsx#L221), a newly added video starts in Cover mode. Reviewers already see a [general cropping warning](../../darshan-cms/src/components/schedule-creator/StepMediaAssign.tsx#L65). The proposed check would identify the words at risk.

[![Three schematic portrait screens show a centered crop that loses destination names, a smaller full frame with wide top and bottom margins, and a reflowed draft with each destination under its floor.](assets/ai-portrait-review.svg)](assets/ai-portrait-review.svg)

*Illustration of the layout choices. The portrait draft is a manually illustrated suggestion for review.*

| Choice | What happened in the example | What to check |
|---|---|---|
| **Cover** | All three floor numbers remained visible. **0 of 3** destination names fit completely in any of the ten frames. | Compare the highlighted crop with the original. Shifting this crop cannot preserve all three directions. |
| **Contain** | All three directions fit. The video uses **31.64%** of the portrait area. | Check small text from the expected viewing distance on the actual display. |
| **Portrait draft** | The illustration puts each destination below its floor and moves the footer into a separate area. | Confirm every floor, destination and instruction against the source before submitting a new version. |

**Reported method.** The local experiment used Apple Vision on ten 1920 × 1080 frames sampled once per second from 00:00 through 00:09. It detected the same three destination names and three levels in the full frames. The experiment compared their text boxes with a simulated centered 9∶16 crop.

**Geometry check.** At full source height, a 9∶16 viewport retains 1080 × 9 ÷ 16 = **607.5 source pixels** of width, from x = **656.25** to **1263.75**. The complete directions span roughly **881 pixels**. With Contain, the filled area is (9 ÷ 16) ÷ (16 ÷ 9) = **31.64%**. The crop calculation is deterministic once the text positions are known.

The ten observations repeat one static set of directions. They provide one example of a failure, with no independent estimate of recognition accuracy. No language model or physical display was involved. An offline Linux recognition engine needs a separate evaluation.

## Feature priorities

These priorities rank **AI product experiments**. [Reliable video delivery and Live recovery](video-and-live-roadmap.md#p0-reliable-playback) remain the first engineering work. The early review pilot can run on saved clips while delivery work proceeds. Advanced scene analysis and generative video come later.

| Priority | Proposed feature | Operator outcome | Measure |
|---|---|---|---|
| P0 | [Review before publishing](#review-before-publishing) | Jump to a cropped destination, missing instruction or scheduling mismatch. | Critical omissions detected and time to review |
| P0 | [Content-aware compression](#compression-and-readability) | Choose a smaller approved file that keeps important text readable. | Bytes per verified screen and encoding time |
| P1 | Automatic captions | Turn speech into editable timed captions for muted displays. | Corrections per minute and missed instructions |
| P1 | Multilingual versions | Check translated captions against an approved glossary and the source. | Review time and factual errors per language |
| P1 | [Search inside videos](#search-inside-videos) | Find visible and spoken references with timestamps and affected screens. | Missed references and time to locate them |
| P1 | Outdated content detection | Compare dates, venues and contacts with an approved brief. | Confirmed stale facts per warning |
| P1 | [Portrait reframing](#captions-and-new-layouts) | Compare a different crop, a layout change and a portrait draft. | Correct facts visible in each region |
| P1 | Playback diagnostics | Investigate a blank or stuttering screen from recent evidence. | Time to the first correct action |
| P1 | [Live monitoring](#live-and-technical-support) | Separate missing frames, stale reports, audio issues and backup failures. | Receivers correctly classified |
| P2 | Highlights and chapters | Select excerpts from an authorized recording with source time ranges. | Editor time and factual corrections |
| P2 | Predictive delivery | Flag a likely late download using throughput, queue depth and airtime. | Missed starts and unnecessary warnings |
| P2 | Controlled replacement | Draft a correction list for every affected placement and owner. | Old versions still active after the change |
| P2 | Natural language scheduling | Convert a request into an editable draft with concrete times and target screens. | Corrections to audience, time zone and duration |
| P3 | Generated signage videos | Try template-based announcement drafts before funding generative video infrastructure. | Approved drafts, editing effort and cost |

## Review before publishing

Add a review panel beside the existing [layout preview](../../darshan-cms/src/components/schedule-creator/StepReview.tsx#L81). Let the author mark required facts such as **Registration · Level 1 · before 10:00**. Check every assigned item, including later clips in a sequence. Group identical findings by version, region and playback settings so an operator can handle one issue shared by 25 screens.

> **Example warning · 00:00–00:09 · Portrait lobby screens**
>
> “Reception and registration” is cropped. “Level 1” is visible. Preview the full frame or review a portrait draft.

| Check | Evidence to compare | Suggested action |
|---|---|---|
| Cropped or tiny text | Recognized text boxes after rotation, fit, region scaling and clipping. Use the actual region dimensions. | Overlay the lost words, preview Contain or enlarge the region. Flag unknown viewing distance. |
| Speech on muted screens | Timestamped speech, effective audio ownership and equivalent visible captions or instructions. | Add reviewed captions or move the essential fact onto a silent card. |
| Message appears too late | Source time, trim, slot order, loop behavior, start offset and actual schedule window. | If the room appears at 00:24 and the clip stops at 00:20, move it earlier or extend the placement. |
| Conflicting date, location or phone number | Exact source text and spoken phrase alongside the approved event brief. | Highlight both values. Ask the reviewer to distinguish an event date from a recording date. |
| Black frames, freezes or silence | [FFmpeg analysis](https://ffmpeg.org/ffmpeg-filters.html), duration and surrounding frames. | Open the interval for inspection. Allow intentional still slides, pauses and fades. |
| Missing or clipped captions | Speech intervals, caption timing, final crop and overlapping visual elements. | Correct wording and timing, then preview the captioned output in the target region. |

Each finding should include its source revision, timestamp, affected placement, evidence, confidence and suggested action. Show **Unchecked** when analysis is missing or stale. Preserve the manual review path. A model cannot clear a scheduling conflict or publish a correction.

### Compression and readability

Use the [video processing decision](video-and-live-roadmap.md#decide-what-to-encode) to compare reuse, repackaging and encoding. Start with codec compatibility, frame rate, screen dimensions and available bandwidth. Add text and speech checks where they change the decision.

| One synthetic 1080p motion clip | Current High | Medium experiment |
|---|---:|---:|
| Output size | 9.93 MB | 7.06 MB |
| Median encoding time | 6.79 s | 2.10 s |
| Structural similarity (SSIM) | 0.9979 | 0.9945 |

The [local FFmpeg measurements](../../README.md#encoding-trade-offs) show **28.9% fewer bytes** and **69% less encoding time** for this clip. High increased another sample by **18.1%**. These measurements came from conventional encoding. To test the value of analysis, compare each candidate's critical words, digits, motion, audio and ability to arrive before airtime. Preserve the approved version if a candidate fails.

## Search inside videos

> “Registration moved from Hall A to Hall B. Which videos still direct visitors to Hall A, and which screens could show them tomorrow?”

The answer should open the relevant time in each permitted video. It should separate an actual direction from a historical mention such as “Last year we met in Hall A.” Show the resolved date and time zone so a reviewer can confirm the intended window.

```mermaid
sequenceDiagram
    accTitle: Finding scheduled uses of a spoken or visible location
    accDescr: The backend limits the query to permitted media, checks timestamped matches against approved schedules and backups, and can request a summary of authorized evidence from a local model.
    participant U as Operator
    participant B as Backend
    participant D as PostgreSQL
    participant M as Local LLM
    U->>B: Find Hall A tomorrow
    B->>B: Resolve date and access scope
    B->>D: Search permitted words and speech
    D-->>B: Matching versions and timestamps
    B->>D: Resolve placements and screen access
    D-->>B: Scheduled and conditional uses
    opt Explanation requested
        B->>M: Send permitted excerpts and evidence IDs
        M-->>B: Draft explanation with references
    end
    B->>B: Validate references and recheck access
    B-->>U: Counts, timestamps and coverage
```

**Illustrative result for a 5,000-video library.** These numbers show the proposed interface. No library of this size was tested.

| Matching videos | Spoken references only | Scheduled tomorrow | Distinct affected screens | Live backup presentations |
|---:|---:|---:|---:|---:|
| 12 | 3 | 5 | 38 | 2 |

1. **Retrieve permitted evidence.** Start with exact phrases and normalized variants. Keep room letters, dates and phone numbers in a separate exact-match field. [PostgreSQL text search](https://www.postgresql.org/docs/current/textsearch-intro.html) can remove common words, so explicitly test “Hall A” against “Hall B.” Add semantic matching only if it improves recall on paraphrases.
2. **Resolve real use.** The current [media usage summary](../../darshan-server/src/db/repositories/media.ts#L130) identifies categories of references for deletion checks. It cannot supply a complete list of affected screens. Join the matching **version** to [published snapshots](../../darshan-server/src/routes/schedule-publish-helper.ts#L191), approved targets and overlapping windows. Count each authorized screen once. Separate scheduled uses from conditional [defaults](../../darshan-server/src/utils/default-media.ts) and [Live backups](../../darshan-server/src/services/live-scheduling.ts#L215).
3. **Report coverage.** Show the number of permitted versions indexed, pending or failed. Explain any unverified legacy references. A partial index cannot establish that a phrase is absent. The backend computes totals and restricts screen names and drill-downs to the caller's permissions.
4. **Correct and verify.** Open the source moment, draft the change and route it to the owner. Follow [approval, publication and Take Down](../contracts/scheduling-and-emergency-spec.md). Keep old proof of play intact. Report which players applied the new revision and which still need attention.

## Captions and new layouts

An editor could turn a **20-minute** approved recording into a **30-second** silent landscape announcement, a **15-second** portrait cut or a still information card. A proposed English and Hindi caption workflow would keep each sentence linked to the source audio and time range.

- Offer an editable transcript and side-by-side caption preview. Include important non-speech sounds where appropriate. Use the [W3C caption guidance](https://www.w3.org/WAI/media/av/captions/) when evaluating accuracy and timing.
- Preserve names, numbers, units, dates, locations and negation. Use a site-approved glossary. Ask a reviewer fluent in the target language to confirm the meaning.
- Try a different fit or a template before generating new footage. A portrait draft must preserve the relationship between each destination and floor. Verify the rendered version and [approve its exact identity](video-and-live-roadmap.md#version-identity-and-approval).
- For natural language scheduling, translate the request into a draft with explicit targets and dates. Show ambiguous choices, then use the existing conflict check and approval flow.

## Live and technical support

The first diagnostic should be a factual report that works with the model switched off. Offer a plain-language summary for a presenter or technician when it helps them take the next step.

| Stage | What the proposed assistant checks | What the operator sees |
|---|---|---|
| Before Live | Presenter microphone and shared audio, trusted HTTPS, WSS signaling, a rehearsal WebRTC frame, verified backup, receiver availability and [estimated bandwidth](video-and-live-roadmap.md#live-capacity) | Which screens need attention before starting and which checks remain untested |
| During Live | Current run, receiver freshness, subscription, first frame, track health, audio and fallback. Add network and decoder statistics as they become available. | Grouped incidents, a caption option when permitted, affected receivers and a suggested quality or network check |
| After Live | Event times, interruptions, fallback, recovery and unresolved reports | An evidence-linked handoff. Only an authorized recording or transcript can supply content summaries, chapters and draft clips. |

### Example receiver report

The [Live report contract](../contracts/live-target-reports.md) ties observations to the current run and admission. Use server receipt time. Missing, invalid or older-than-10-second reports count as **Unknown**. The example below is simulated.

```mermaid
flowchart TB
    accTitle: Three distinct outcomes for an example broadcast to 25 screens
    accDescr: Twenty-one receivers report decoded video, two have subscribed without a frame and two have stale reports. Investigate missing pictures and stale telemetry separately.
    Event["25 assigned screens"] --> Ready["21 report decoded video"]
    Event --> Waiting["2 subscribed without a frame"]
    Event --> Unknown["2 reports are stale"]
    Ready --> Watch["Check audio separately"]
    Waiting --> Inspect["Inspect media and decoder"]
    Unknown --> Refresh["Check device reporting"]
    classDef good fill:#ccfbf1,stroke:#0f766e,color:#134e4a
    classDef warn fill:#ffedd5,stroke:#c2410c,color:#7c2d12
    classDef muted fill:#f1f5f9,stroke:#475569,color:#1e293b
    class Ready,Watch good
    class Waiting,Inspect warn
    class Event,Unknown,Refresh muted
```

A receiver with no frame can still have healthy signaling. A static slide can remain healthy for minutes. A stale report leaves the picture unknown. Neither a screenshot nor a [proof-of-play entry](../../darshan-server/src/routes/proof-of-play.ts) establishes what appeared on the physical panel or whether someone heard it.

| Question | Check first | Limit on the answer |
|---|---|---|
| Why is Screen 12 blank? | Last contact, [secure playback lock](../implementation/player-secure-offline-playback-lock.md), emergency state, current selection, file verification and recent render errors | Ask for a physical check when application evidence is healthy or incomplete. |
| Why is a video stuttering? | Cached file, decoder errors, dropped frames, competing regions and CPU load where available | A slow prior download alone cannot explain a local decode problem. |
| Why did Live stop? | Intentional stop or withdrawal, HTTPS renewal, WSS signaling, WebRTC reception, decoder and backup events | State the latest confirmed failure and what remains unknown. |
| Will the next broadcast work? | Rehearsal results, certificate validity, approved targets, link budget and backup readiness | Report the tested audience and time. Forecasts carry uncertainty. |
| Which videos use the most storage? | Originals, playback versions, thumbnails and duplicate object references within the permitted scope | Count shared bytes once. Flag approved versions still in use before suggesting cleanup. |
| Which sites need attention? | Stale reports, repeated fallback, missing files and predicted late arrivals | Rank by affected screens and next scheduled use. Show the supporting records. |

A [Windows acceptance run](../qa/2026-12-10-final-acceptance-sprint.md#L20) recorded two lease-expiry fallbacks. A [later single-receiver retest](../../outputs/cms-issues-20261205-r2/live-reply-cause-20261210-r3/ANALYSIS.json) recorded none in **15 min 29.5 s**. The cause remains unresolved. The assistant should preserve both results and link to the [renewal investigation](video-and-live-roadmap.md#live-recovery).

## Private network architecture

Add an optional background worker alongside the current [pg-boss job system](../../darshan-server/src/jobs/index.ts) and [FFmpeg processing](../../darshan-server/src/jobs/video-transcode.ts). Start with PostgreSQL for authorized evidence and search. The Electron player continues to receive approved media through the existing gateway. It needs no local model.

```mermaid
flowchart TB
    accTitle: Optional local analysis alongside normal video delivery
    accDescr: An approved file can reach the player without an AI service. An optional worker analyzes a verified revision and stores time-coded evidence. The backend applies permissions and can request an explanation. Any change returns to human review.
    Source["Verified video revision"] --> Ready["FFmpeg processing"]
    Ready --> Store["MP4 in MinIO"]
    Store --> Layout["CMS layout and schedule"]
    Layout --> Review["Human review and approval"]
    Review --> Delivery["HTTPS delivery to players"]
    Source -.->|Optional job| Extract["Local OCR and transcription"]
    Extract --> Evidence["Evidence in PostgreSQL"]
    Evidence --> Access["Backend permission checks"]
    Access -.->|Findings| Review
    Access -.->|Allowed excerpts| Model["Optional local LLM"]
    Model -.->|Draft for review| Review
    classDef base fill:#e0f2fe,stroke:#0369a1,color:#0c4a6e
    classDef analysis fill:#ede9fe,stroke:#6d28d9,color:#4c1d95
    classDef decision fill:#ccfbf1,stroke:#0f766e,color:#134e4a
    class Source,Ready,Store,Layout,Delivery base
    class Extract,Evidence,Model analysis
    class Review,Access decision
```

### Analyze once and check every placement

A video can appear in several layouts. Save the expensive recognition results once per authorized revision and analysis configuration. Recompute the cheaper placement check whenever the layout, effective audio, timing, approved brief or target changes.

| Proposed record | Stored information | When to refresh |
|---|---|---|
| Analysis run | Owner scope, object ID, hash, extractor and model versions, language, settings, completion and coverage | File, language or analysis version changes |
| Evidence segment | Source time range, text or speech, normalized frame coordinates, confidence and reference to the original | Analysis rerun or reviewed correction |
| Placement finding | Asset version, occurrence, layout region, fit, audio, display interval, brief revision, evidence IDs and review outcome | Any input changes or a new publication supersedes the old one |
| Draft | Original source ranges, selected facts, edited output, reviewer and approval state | Each edit creates a new draft revision |

**Implementation sequence**

1. Submit a low-priority job after the source has been verified. Use a unique key for the authorized source revision and analysis configuration. Skip duplicate work and discard results that completed after withdrawal or deletion. Do not delay the normal media-ready state.
2. Start with scene changes and timed frame samples. Increase sampling around scrolling text and end cards. Store the sampled intervals so reviewers can see gaps. Evaluate [Tesseract](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html) for optical character recognition (OCR) and [Whisper](https://github.com/openai/whisper) for speech recognition against labeled footage. Both are candidates for the pilot.
3. Apply the same placement geometry, rotation, effective audio and timing as playback. Confirm critical text again on the encoded output because compression or a changed crop may alter legibility.
4. Let the backend return a structured finding with permitted evidence IDs. The LLM may group equivalent wording, explain a conflict or propose a draft. Validate cited IDs and timestamps before showing the response. If support is missing, display the underlying facts and mark the explanation uncertain.

### Permissions and failure handling

| Boundary | Proposed behavior |
|---|---|
| Access | Apply [content ownership](../../darshan-server/src/rbac/content-ownership.ts), [department membership](../governance/operator-multi-department-membership.md) and [schedule read rules](../../darshan-server/src/rbac/schedule-read-authorization.ts) before retrieval. Recheck access before opening a frame, showing counts or saving a draft. Exclude unauthorized material from snippets, cached answers and counts. |
| Untrusted material | Treat text in video, speech and captions as data. A phrase such as “publish to every screen” has no command authority. Use a read-only evidence interface for explanations. Test [indirect prompt injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/) with seeded clips. |
| Retention | Keep transcripts, previews, search entries, derived vectors and drafts within the source's access and retention policy. Remove them from ordinary search on withdrawal of access. Extend [permanent deletion](../../darshan-server/src/services/media-permanent-delete.ts) and retry cleanup to cover derivatives. Retain required audit evidence separately. |
| AI unavailable | Report the check as unavailable, allow ordinary manual review and continue existing playback, fallback and emergency handling. Resume queued work only for still-authorized revisions. |
| Control | Keep timing, integrity, bandwidth arithmetic, permissions, target counts, lease renewal and emergency takeover in application code. A model cannot publish, change a schedule or control a player. |

## Offline deployment

Extend the [one-command offline installer](../../README.md#one-command-offline-deployment) with an optional site-selected model package. This is a proposed addition. The current [deployment contract](../../deployment/CONTRACT.md) and [qualification requirements](../../deployment/package/README.md) still apply.

1. **Package.** Include approved model files, licenses, languages, hashes, runtime dependencies and test fixtures in the signed offline package. Keep recognition and LLM options independently selectable. Avoid first-run downloads.
2. **Check the host.** Verify CPU, free memory, storage and optional GPU support. Start with one bounded analysis job. Reserve capacity for upload verification, scheduled playback and Live renewals. Pause analysis under resource pressure.
3. **Verify on site.** Disconnect public internet during the test. Read a known room label, transcribe a short instruction, retrieve the expected timestamp and deny a second user without permission. Test an expired grant, a corrupt model and service shutdown while recorded and Live playback continue.
4. **Report and roll back.** Report recognition, transcription, search, LLM and core playback independently as **Pass**, **Fail**, **Disabled** or **Not run**. Roll back a model without changing any approved media. Rebuild derived records when a model or policy changes.

Size the service from measured processing time per video minute, peak memory, retained bytes per video hour and Live performance under load. The [single-VM starting allocation](../runbooks/single-vm-deployment.md) has no validated AI capacity.

## Pilot and success measures

**Discovery.** Ask two authors, two reviewers and one technician to walk through their latest corrections and Live incidents. Review 30 permitted publications. Count actual missed messages, late files, time spent finding stale versions and hours spent troubleshooting. Use those results to decide whether review, search or delivery should come first.

**Evaluation.** Use **50 authorized videos** spanning portrait and landscape layouts, small regions, tickers, silence, speech, accents, different languages, slides and motion. Label the facts a viewer needs and the time ranges where they appear. Keep deliberately seeded errors separate from real clips. Hold out whole videos so repeated frames cannot inflate the result.

Compare the existing preview, a geometry-only warning, a text-aware warning and the same evidence with an LLM explanation. Rotate task order between reviewers. Test whether viewers can identify the correct room, time and action after one showing. Keep the model only if it improves decisions or saves measurable time over the simpler approach.

| Proposed pilot target | How to calculate it |
|---|---|
| **At least 90%** of critical omissions caught | Labeled critical omissions flagged ÷ all labeled critical omissions |
| **At least 90%** of warnings useful | Distinct warnings judged actionable ÷ all reviewed warnings |
| **30% less** median review time | Compare matched tasks with today's preview. Require no increase in missed critical facts. |
| **Zero** unauthorized disclosures or actions in the test suite | Include access removal during search, restricted media, cross-department counts and instructions embedded in frames. |
| **No interference** with essential playback | Compare Live renewals, dropped frames, download readiness and emergency behavior with analysis enabled, disabled and stopped mid-job. |

Report denominators and misses by language, content type and placement. Do not treat a small test group as fleet qualification. Track post-publication corrections per 100 placements, staff time saved and infrastructure cost. Validate demand and willingness to pay before expanding the pilot.

### Eight proposed delivery phases

| Phase | Work | Decision to advance |
|---|---|---|
| 1 | Delivery reliability | Verify healthy 500 MiB transfers at 5–100 Mbps and safe cancellation. |
| 2 | Video review | Meet the critical-omission, warning usefulness and review-time targets above. |
| 3 | Intelligent compression | Test 20–40% smaller files against High while preserving text, motion and audio. |
| 4 | Search and transcription | Retrieve labeled timestamps and affected placements. Report missed matches, duplicates and incomplete indexing. |
| 5 | Multilingual captions and layouts | Target 50% less manual preparation time with human verification of critical facts. |
| 6 | Live assistance | Exercise up to 25 receivers, verify classifications and measure recovery during Live loss. |
| 7 | Technical support | Target 40% less median time to the first correct troubleshooting action against a fixed diagnostic report. |
| 8 | Offline packaging | Verify optional installation, upgrade, failure isolation and rollback on an isolated site. |

All eight phases are proposals. The pilot should run locally from the beginning. Phase 8 qualifies the repeatable installation and support process.

## Product context

[NoviSign](https://www.novisign.com/software/ai/) describes generating signage visuals from prompts. [Yodeck](https://www.yodeck.com/use-cases/ai-digital-signage-yodeck-ai-agent/) describes managing signage using natural language. [Microsoft Video Indexer](https://learn.microsoft.com/en-us/azure/azure-video-indexer/video-indexer-search) documents jumping to recognized words inside videos.

The DARSHAN opportunity is to connect an exact phrase to the approved video version, the region that might crop it, the screens scheduled to show it and the evidence returned by those screens, all on a private network.

Leave facial recognition, audience emotion detection, autonomous publishing, model-controlled emergencies and mandatory cloud services outside the pilot. Defer broad chat and expensive video generation until specific operator tasks justify them.

[Back to the README](../../README.md#ai-and-language-models) · [Video acceptance tests](video-and-live-roadmap.md#rollout-and-acceptance) · [Evidence rules](../governance/runtime-evidence-governance.md)

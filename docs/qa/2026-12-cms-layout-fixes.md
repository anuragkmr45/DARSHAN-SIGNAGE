# CMS layout issue corrections (2026-12-04)

Scope: reported issues 1, 3, 4 and 10 from Darshan_Test_sheet. Issue 3's screenshot is the **Create Schedule → Layout** step, despite its description saying Schedule Queue.

## Changes

- **Create Schedule → Media → Select Media:** the picker now has one dismiss control (accessible ×), rather than × plus a redundant Cancel footer. Header space is reserved for × so Upload Media cannot overlap it. Escape and × close without adding media; choosing a card still immediately adds that item. Browser regression exposed an additional keyboard problem: this imperative dialog had no Radix DialogTrigger to restore focus to. Closing now restores focus to the exact Add Media button that opened it, if still mounted.
- **Create Schedule → Layout:** ownership and creator badges wrap within the card rather than shrinking beside each other and extending into neighboring cards. Preview retains its aspect ratio and width; the layout header can wrap on narrow windows.
- **Create Schedule → Media:** each grid pane has an explicit shrink constraint; the assigned-media scroller's Radix measurement wrapper uses block layout instead of its intrinsic-width table layout. This prevents card controls from laying out beyond the visible scroller and being cut off. Header actions wrap; the thumbnail/text arrangement stacks on small screens. No media-fit, duration, audio or loop semantics changed.
- **Dashboard/Screens → Details:** reserve the absolute close-button area in the sheet header so Edit/Save/Cancel controls do not overlap ×. No global dialog or sheet behavior was changed.

## Validation

Browser tests use real Chromium rendering with intercepted API fixtures, not a deployed target or real player. Existing scheduling workflow retains its payload/approval/dirty-draft assertions. New checks cover badge containment; one picker dismiss control; Upload/× non-overlap; Escape and focus restoration; assigned-card input/button/fit-control containment at 1280/1024/390 widths; and Edit/× non-overlap in details at 1440/820/390 widths. Screenshots are emitted with the test output.

- Initial focused screen details viewport test: PASS.
- Initial picker workflow: FAIL exposed missing keyboard focus restoration; corrected in this change.
- Concurrent-run failures due to an intermediate new sidebar unread hook crashing on malformed conversation envelopes were reported to the chat task and corrected there; later page reload interference required stable test server execution.
- Final focused scheduling + screen viewport run: PASS (2 tests). Screenshots inspected for badge containment, single dismiss/header clearance, assigned controls at desktop/mobile and screen header clearance.
- Final affected scheduling workflow rerun with a long original video filename: PASS (1 test, 23.8 seconds). Includes fit/duration control bounds at 1280/1024/390 widths, Escape focus restoration and normal full schedule/approval payload checks.
- Required complete screens suite: PASS, 32 tests (4.1 minutes), using `E2E_BASE_URL=http://127.0.0.1:5176 npx playwright test tests/screens.e2e.spec.ts --output ../.local/layout-screen-suite`. No target acceptance is claimed.

Build and complete CMS unit validation are run once by the coordinating agent after all changes settle. The required complete screens browser suite must also pass before declaring the screen workflow complete.

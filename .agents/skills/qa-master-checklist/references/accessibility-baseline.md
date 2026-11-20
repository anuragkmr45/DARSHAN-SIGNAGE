# Accessibility Planning Baseline

Use this reference for test planning, not for claiming conformance.

## Standards

- Use the accessibility standard required by the organization or contract.
- When none is specified, use the current stable W3C Web Content Accessibility Guidelines recommendation. WCAG 2.2 was the stable recommendation when this reference was last verified.
- WCAG 3 is a working draft, not a replacement conformance target until W3C publishes it as a Recommendation.
- For a structured evaluation, use the current W3C Accessibility Conformance Evaluation Methodology where applicable.
- Verify versions from official W3C sources when current-version accuracy matters and record the retrieval date.

## Evidence layers

Keep these results separate:

- automated scan findings
- keyboard and focus journey results
- screen-reader results with reader, browser, OS, and version
- zoom, reflow, contrast, motion, and pointer/touch results
- document/media accessibility checks when present
- unresolved human or assistive-technology testing

Automated tools find only part of the accessibility surface. Do not convert a clean automated scan into a conformance claim.

## Minimum journey coverage

For each critical user journey, plan applicable checks for:

- semantic structure and landmarks
- accessible names, descriptions, and control state
- keyboard order, operation, traps, and visible focus
- error identification, instructions, and status announcements
- dialogs, drawers, menus, toasts, and dynamic updates
- color-independent meaning and required contrast
- 200% zoom and narrow reflow without loss of operation
- reduced motion and animation interruption
- captions, transcripts, audio controls, and alternatives for time-based media
- timeout, authentication, and recovery flows

Record exact failures and affected success criteria; avoid vague outcomes such as “accessible.”

# Short renderer lease polling correction

The native manual run in OUTPUT/results/manual-live-until-081500Z logged local
LEASE_DEADLINE_EXPIRED before fallback and automatic recovery. The complete
native cause is not proven by this correction.

A separate production-clock regression demonstrates that a fixed1000ms renderer
poll misses a timely main renewal when its current valid budget is shorter than
that interval. Two regression cases fail on the unchanged implementation.

Poll at half the remaining budget, capped at1000ms and floored at1ms. Keep the
independent expiry timer, pre-invoke accounting, view-epoch validation, rejection
and late-response fences. No lease is extended by polling alone. Fault coverage
includes delayed IPC, timely main renewal and subsequent revocation.

Qualification: focused simulated regression only until canonical gates and an
exact rebuilt/installed Windows continuity run are recorded. Existing5020fab
artifacts do not include this source change. Do not promote them as corrected.

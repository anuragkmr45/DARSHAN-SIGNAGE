# Final single-laptop checks —2026-11-29

Exact candidate77441dd, unchanged installer. See summary.json for scope and retained harness failures. The bounded idle test passed190.7seconds with AC/DCsleep60seconds,19samples, unchanged last-input tick, no competing power request and no KernelPower42 event. OriginalAC900/DC600 restored and independently checked during cleanup. This is not a long-soak or standard-token repeat; the interactive power-policy worker ran Highest and its fresh unpaired player inherited that token. No earlier passed playback journey or external blocker was retried.

The old staging inventory and final post-removal independent inventory passed. The temporary installation, user profile/updater cache/task/root were removed; no persisted user environment edits were made, unrelated startup entry preserved and player power request released. Private isolated config/state/certificates/diagnostics retained0700 on developmenthost; final installer unchanged.

Permanent parser coverage executes the actual Indices function in idle-worker.ps1: min/max/increment distinction, zero/max boundaries, missingAC and missingDC rejection. The worker requires an ownership manifest and must be copied only into the recorded isolated QA root; it changes both AC/DC sleep settings temporarily and restores them in finally. Do not run it against a shared profile.

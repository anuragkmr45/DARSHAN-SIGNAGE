# Post-review closure, recovery direction and native readback fix

The actual selected site config now contributes every referenced path to Doctor's
input closure. An alternative in-root CA byte change invalidates the closure.
Any recovery-intent locks forward progress: resume cannot run Doctor/candidate
finish after partial recovery, even when candidate files remain and later actor
records exist. Explicit recovery must verify the original state first.

Execution-mode candidate verification now delegates to the admitted effects.
Fresh and paired Candidate observations require both owned application and
uninstall registration. Standalone verify retains its explicit bytes-only scope.

Native build.cmd `/optimize+ /warnaserror+` PASS; **63 fixtures PASS** as Session1
normal user, `elevated_administrator=false`. The new regressions cover each gate
above, including complete synthetic fresh runtime bytes without registration.
No NSIS, Electron/Player, Doctor replay or registry writes occurred in this delta.

An initial63-case run passed the new registration denial but hit the existing
240-character limit in a later old fixture because of its long output directory.
That failure is retained. The unchanged binary passed63 cases using a shorter,
new owned case root; no product path rule was relaxed.

Build-only helper SHA-256: `8f866a271b191170d3196a995618806aadd902c1fa88b547f59e4206f25b2ed5`.
The Windows certutil and local hashes match. This is evidence provenance, not
independent release bootstrap approval.

The prior FINAL_RECORD.json, its helper/source cohort and all actual native/Doctor
records remain unchanged. The six earlier receipt-v2 NSIS effects and successful
current-payload Doctor are not re-labelled as testing these new gates. Final
public signed-plan effect acceptance and the native failure matrix remain NOT RUN.

See [structured record](FINAL_RECORD.json),
[63-case result](fixture-registration-r3/RESULT.json),
[preserved path-bound harness failure](fixture-registration-r2/RESULT.json).

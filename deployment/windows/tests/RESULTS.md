# Native Windows validation — 2026-12-11

**57/57 reusable native fixtures PASS**, compilation with `/warnaserror+` using
the installed Framework64 C# compiler. The final run used a limited interactive
Session1 token: `elevated_administrator=false`. No runtime/compiler download or
execution-policy change was made.

Coverage includes explicit operations and persisted intent, strict JSON,
Windows path/alias/reparse policy, canonical signed site policy, independent
manifest and fixed release-key trust, signed-file locking/staging/reverification,
actual native adapter preflight and owned QA byte verification, journal locks
and corruption, compatibility/recovery blockers, uncertain effects, explicit
recovery and doctor failure, durable native PID/start/image receipts, missing
start/terminal receipts, timeouts, receipt corruption and forbidden replay.

This fixture suite creates only owned temporary files, synthetic RSA payloads,
short-lived native test children and its own temporary limited task. It never
runs NSIS, Electron, a Player or its native cache guard, and never edits an
existing profile, product registration, autostart or persistent user environment.
Its signed test assets use an internal test constructor; public trust pin and
public CLI remain unchanged. The native adapter test uses fake runtime bytes,
does not create a profile, and makes no playback claim.

A **separate bounded actual NSIS rehearsal** ran one approved installer and one
verified native uninstaller with exact stopped-original preservation and
original task/runtime restoration. It covered only an absent-registration
fresh baseline. It does not qualify public mutation, paired update or reset.
The actual original window was ONLINE / DEFAULT MEDIA showing a complete static
image, not OTP/empty content. No moving-video or candidate-playback claim is made.

The [native evidence report](../../../outputs/unified-deployment-20261211/windows/REPORT.md)
records exact machine/private facts, commands, failures, terminal receipts,
full preservation comparisons, restored-window frames and the missing initial
coordinator-binary limitation. Fixed real-QA coordinator/inspection sources were
moved to retained evidence rather than versioned target implementation.

Still unqualified: paired NSIS update and pre-existing registration/shortcut
restoration, full ACL/file-ID/ADS preservation, reset/profile migration, generic
approved-facts acceptance, administrator-owned task boundaries, effective doctor
configuration/transport acceptance, power loss, actual crash recovery, unusual
long names, candidate desktop/LIVE/offline playback, login and reboot. The public
helper's native mutation gates remain **BLOCKED**.

The bounded follow-up adds collision-free typed canonical preservation records,
declared collection completeness, exact profile/registration/shortcut/task/env
comparisons, prescribed runtime/registration replacements, and paired-plan
admission tied to every recognized native effect receipt. Receipt v2 binds the
transaction state/effect/SID/arguments; copied, legacy, unknown-effect and
uninstall-only uncertain receipts fail closed. Tests include binary/map/array
encoding collisions and raw integer-width distinctions. These modeled complete
records do not substitute for qualified native collectors or actual paired
acceptance. [Source-bound fixture result](PRESERVATION-RESULTS.json) records the
exact tested source hashes; [supported scenarios](../SUPPORTED-SCENARIOS.md)
states the remaining gates. This follow-up performed no actual installer,
uninstaller, Player/doctor/UI, existing profile/registration or autostart change.

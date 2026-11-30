# AGENTS.md

## Purpose
This repo is the Electron signage player. Future agents must treat main-process lifecycle, persistence, IPC, and renderer state as one runtime system.

## Required workflow
1. Trace the feature end-to-end before editing.
2. Inspect the real flow in this order when relevant:
   - main-process lifecycle/state machine
   - service/client implementation
   - persistence/local identity handling
   - renderer IPC/UI consumer
   - existing tests
   - docs/runbooks
3. Edit the smallest correct set of files.
4. If lifecycle or recovery behavior changes, update tests and docs in the same change.
5. Do not declare a feature complete until required local validation passes.

## Player-specific tracing rules
- Trace main-process state machine -> service -> persistence -> IPC -> renderer UI.
- Lifecycle changes require state-machine test updates.
- Runtime/recovery changes require integration or fault coverage, not only isolated unit coverage.
- Integration fixtures must verify resolved certificate/key paths are inside their owned temporary directory before constructing CertificateManager. Clear the configuration/service singleton graph on setup and teardown; a leaked default path can overwrite a real local identity even when requests are mocked.
- Keep device identity logic in main process; renderer must consume snapshots only.

## Testing policy
Every feature change must include one or more of:
- unit tests for touched services/state transitions
- integration tests for lifecycle flows
- fault-injection tests when networking/recovery semantics change
- docs update if operator/device workflow changes

Renderer-only UI checks are not enough when lifecycle behavior changes.

## Minimum validation before completion
- `npm run build`
- `npm run test:unit`
- `npm run test:integration` when lifecycle or pairing flow changes
- `npm run test:fault` when networking/recovery behavior changes

## File change guidance
- Take Down reliability requires authority fencing before disk/media work, paired accepted snapshot/ETag identity, separate authority/readiness/persistence/renderer outcomes, identity-bound replay and monotonic offline deadlines. Use the platform's `docs/implementation/take-down-control-protocol.md` contract during implementation.
- Renderer tests must challenge stale successes, errors, aborts and every awaited PDF acquisition. Native Windows install/upgrade/reboot/suspend/file-lock and physical-output gates cannot be passed by Linux mocks or generic command ACKs. Record dependency/artifact provenance and unexecuted gates explicitly.
- Keep public lifecycle states explicit and deterministic.
- Preserve cached playback and offline replay behavior unless the task explicitly changes it.
- Prefer one centralized outbound auth/header path and one error-classification path.
- Do not add renderer-derived identity state.

## Native Windows lessons from Take Down QA
- NSIS uninstall is self-relaunching: waiting on its original launcher or the first removed EXE is not a completion check. For owned synchronous QA, copy the uninstaller outside INSTDIR, pass `_?=<install directory>` last and unquoted (it consumes spaces), wait that process, and verify registration/shortcuts/data preservation before ending SSH or deleting staging. Use the ownership-guarded `scripts/qa/windows-uninstall-owned-player.ps1` and native `.test.ps1`; do not patch the product installer or delete user data to mask a premature QA assertion.
- A retained Electron process must recreate a missing/destroyed window on second launch only after initial startup finishes. Recheck the current window after restore, preserve restore/focus, and route renderer restoration through idempotent PlayerFlow.initialize: the first window may close before initial service binding, so attachWindow alone can miss default-media and item-playing listeners. Qualify close/relaunch against the exact installed ASAR, not only helper tests.
- Capture initialized verification maps in definite local variables before async worker closures; purge clears that same map in place. Check file change time as well as identity, size and modification time across hashing so a same-size rewrite with restored mtime cannot acquire a readiness receipt.
- PoP replay must expose one joinable in-flight flush. Shutdown stops periodic scheduling before joining active HTTP/spool work, and completed callbacks must not resurrect timers. Test fixtures stop owned timers before restoring fake clocks or evicting modules.
- LIVE fallback readiness is revocable: purge, changed file stamps, released pins and promoted prefetch owners require fresh verification/protection before reuse. Keep receiver liveness, first decoded frame and ongoing media health separate; static/low-frame-rate screen shares need no frame-counter progress. Receiver recovery keeps the runtime identity fixed and binds each new media participant to its exact admission after backend-confirmed teardown. Idle backoff must preserve realtime wakeups, known window boundaries and active lease renewal.
- Shared LIVE preparation must merge download intent: a required downloader joining a verification-only operation must not complete with that operation's cold-cache miss. Upgrade once under the same controller/promise and recheck occurrence/generation after every await. Mark final result publication separately from promise cleanup; a late downloader must start fresh work after a published miss, and obsolete cleanup must never release its replacement's pin.
- Asynchronous startup-cache verification must publish its completed payload to both lifecycle listeners and the mounted renderer. Recheck generation/current ownership after synchronous listeners before IPC. A durable desired-version checkpoint does not establish that a restarted process has installed that version; reconcile missing current default media under the current signed selection while preserving intentional empty content and security locks.
- npm scripts must quote globs and grep expressions with JSON-escaped double quotes, which work in both Windows CMD and POSIX shells. Unix single quotes reach Mocha literally under CMD. Verify canonical `npm run` gates on Windows; a direct Mocha invocation is separate evidence and cannot qualify a broken package script.
- Cache purge must fence new reads/writes/pins and old prefetch continuations, join complete per-key mutations and released-owner pin verifications, and wait for actual reader/writer `close` events before deleting files. A stream's `destroyed` flag is insufficient. Shutdown cleanup must join an already active forced purge.
- A playback guard status read can be the first deadline observer; publish that transition through the same event path as the timer so renderer disposal cannot be silently skipped.
- Use `test/helpers/module-paths.cjs` for fixture module-cache predicates on both Windows and Linux. Do not assert POSIX mode bits on Windows; preserve real bytes, link safety and descriptor-close checks.
- Runtime-root overrides do not relocate Electron userData or persist through OS login by themselves. Native QA must record/restore user environment, login items, manual tasks and the actual Chromium profile; a login helper task must not masquerade as native autostart.
- A disposal epoch change is not proof that pixels cleared. Hung ordinary windows need prompt main-process retirement before restart backoff; protect a newer ordinary disposal/window while still recovering when security cancellation blocks the owner. Test these interleavings through the registered handler.
- Bound legacy secure freshness with independent monotonic elapsed time as well as wall time; reject future persisted anchors, invalidate known freshness on suspend, and never let a pairing seed/bare backend success renew a strict authority deadline. Preserve permissive policy behavior and immediate purge semantics.

Pairing diagnostics IPC must preserve the local hostname returned by PairingService.runDiagnostics; renderer hostname diagnostics remain available even when the backend is unreachable. Focused regression: test/unit/main/diagnostics-hostname.test.ts executes the registered response mapping without Electron startup or profile access.

Replacement/recovered windows must reapply display placement independently of the previous BrowserWindow. Production fullscreen/kiosk flags alone do not prove full monitor coverage: compare actual bounds with full display bounds after first show and recovery; a taskbar work-area rectangle can persist despite stale true flags. Keep per-window placement reset and post-show geometry regression coverage in display-manager.test.ts.

Authenticated bootstrap and secure backend-return recovery must share one revalidation owner. A newly accepted authority packet can synchronously request recovery while bootstrap is still fetching; retain that intent without launching a competing snapshot refresh. Drain it only if bootstrap ends still locked, and restore stopped runtime loops after recovery. Keep the real guard-event overlap and failed-bootstrap/later-expiry regressions in player-flow.test.ts.

Unit fixtures must isolate canonical DARSHAN runtime/config/cache/MTLS selectors and all legacy/site-profile aliases before importing service singletons. Native QA user environments can otherwise override HEXMON-only fixtures and delete a paired QA identity. Assert resolved runtime/config/cache/certificate/device-state paths are under the owned temp root; restore process environment afterward and verify an inherited sentinel profile remains byte-identical. Build test subprocesses also clear player environment prefixes.

- Before adding another Windows sleep inhibitor, trace PowerManager startup/config/watchdog/cleanup and the pinned Chromium OS implementation. Chromium130 deliberately uses DISPLAY-only requests on Windows11; SYSTEM None in powercfg is not a failure there. Distinguish active native requests from measured idle-duration qualification and user-initiated Sleep.

- Windows QA sleep-policy parsing must select named current AC/DC indices, not count all hex tokens (powercfg also emits min/max/increment). Normalize ISO timestamps and CreationTimeUtc to UTC before ownership-age comparisons. Validate all captured process owners before stopping a main process that may remove captured children.

## Air-gapped site time and approved completion recovery

- Read site time policy from the protected machine file, including equally protected explicit overrides. Never infer a time source from the API hostname, configure OS time from the normal player, or replace site-relative agreement with a claim of independently verified UTC. Production/QA missing policy fails closed; optional dev must report not configured rather than healthy.
- Bind health to the current OS boot and monotonic sample age. Keep the sample UTC/uptime anchor across reads: repeated small corrections can accumulate beyond the allowed bound even when every individual jump is small. A fresh protected collector sample is required after a discontinuity. Validate file/parent ownership and effective write/delete permissions; a successful service/resync command is not a health measurement.
- Time/source loss gates new pairing, credential installation and authority renewal. It must not erase a still-valid accepted monotonic playback budget; healthy time alone cannot renew that budget or revive revoked content. Preserve cleanup/command acknowledgement paths. Include protected-read time in authority boundary elapsed time, and retain the single bootstrap/recovery owner with bounded jittered retries.
- A time-wait renderer state must resolve to no ordinary content; its retry button resumes recovery instead of renewing pairing or clearing identity. Diagnostics and doctor remain available before authentication; required unhealthy time makes doctor return a nonzero health result.
- Persist the exact completion UUID/device/approval reservation before cryptography, then publish its immutable CSR/public-key receipt data before the first POST. Retain the protected binder across successful pairing and recovery; deleting it before clearing pending work creates an unrecoverable crash window. A UUID or visible OTP is not ownership proof. Send the existing binder only in the protected header for this device; missing-binder migration requires fresh authenticated RECOVERY approval under the valid existing key. Bind the exact request UUID, binder-text hash and CSR SPKI DER hash into the signed completion URL; never grant revoked keys a recovery exception or mint a replacement binder for an existing receipt.
- Recover an old receipt exactly first. A terminal error is not proof that an OTP was never consumed. Only healthy time plus a fresh authenticated same-device confirmed superseding approval may retire the old local pending record and reserve a new request UUID. Reject old/unconfirmed/stale-generation/late/changed-identity responses. Automatic and manual completion/recovery must share an owner.
- Private-key publication must be exclusive across independent creators: publish a complete mode0600 temporary key by hard link and reuse the winner. Never fall back to overwriting an existing key on an unsupported filesystem. Keep fixture private material inside owned temporary roots and compare hashes in failure assertions, not key bytes.
- A warm admission must not wait behind protected ACL/CIM IO. Reuse only the last verified current-boot sample within its original monotonic age and cumulative UTC/uptime bound; refresh protection/config asynchronously. Initial, expired, known-bad and jumped states cannot become healthy from a cache timestamp or completed read alone.
- Time waiting cannot hide genuine revocation. Exact-pair negative reads require the persisted pairing CA signature, bound device/deployment/current generation/epoch and nondecreasing revision. They fence ordinary content and older in-flight hydration before persistence, preserve independent emergencies, retain a durable negative watermark, and never grant a selection or renew a lease. Normal TLS and genuine device-signature/revocation checks remain in force.
- A negative-only renderer disposal has no positive control receipt: keep operator confirmation pending until healthy time permits a fresh positive control and the existing matched renderer observation/receipt path. Never manufacture renderer acknowledgement or replacement readiness from the revocation proof or a generic command ACK.

## Pending Live ticket recovery
- Bound an allocated admission that has never received its first valid ticket with a separate monotonic preparation deadline. This deadline grants no playback authority. Retire obsolete local contexts and use a fresh request identity within the same authenticated runtime; keep Take Down, lease expiry and late-response epoch fences intact.
- Verify recovery using both actual renderer frames and backend/media admission identities. A recovered receiver does not prove its healthy peer continued; sample both independently. QA publisher/health-writer limits must cover the fault and recovery interval, and expired fixture attempts remain unqualified.

- Live receiver media-health reporting must observe genuine native unmute/playing events as well as periodic checks: low-FPS healthy intervals may fall between one-second polls. Preserve decoded-frame readiness, current-track membership, authority/lease checks and the existing five-second media-health cutoff. Remove/fence listeners on track replacement and teardown. Keep full production-renderer/coordinator regression coverage for polling-phase alias, permanent mute, expiry, revocation and stale events; this simulation does not replace installed native continuity evidence.

- Independent renderer lease polling must run before the current remaining budget expires, including valid sub-second pulses. Poll sooner without extending the independently enforced deadline or accepting late/revoked authority. Preserve short-budget, delayed-IPC, stalled-main and revocation regressions. A simulated polling correction does not establish the cause or resolution of an installed Windows interruption.

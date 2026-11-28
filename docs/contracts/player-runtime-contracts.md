# Player Runtime Contracts

## Accepted authority versus resource readiness —2026-11-28

New ordinary authority acceptance synchronously fences removed selection before persistence/media preparation. One immutable accepted representation binds payload, ETag, representation revision and authority/selection identity. A304 may renew validation only with fresh complete control paired to that exact cached representation; invalid control forces a full bounded read. Requests use monotonic elapsed validity and high-water generation/revision. Suspend invalidates the lease; reachability alone cannot renew it, including after the new capability was accepted in a standard runtime profile.

Current renderer/window/sender, UUID content epoch, exact installed selection and unpredictable observation/disposal request must match before application evidence is submitted. CONTROL_ACCEPTED does not establish disposal; RENDERER_APPLIED can prove empty disposal while B prepares. Prepared media alone establishes no renderer acknowledgement. The REPLACEMENT_READY receipt requires observed current installed selection/readiness and an accepted matching RENDERER_APPLIED receipt first; it does not independently prove physical display/audio output. Persistence failure keeps the removed selection fenced in memory and requires trusted bootstrap on restart. Ordinary media descriptors carry delivered object SHA-256/size/identity rather than source document size. Keep missing legacy hashes explicitly unverified. [Detailed protocol](../implementation/take-down-control-protocol.md) and [developer ledger](../implementation/take-down-loop-ledger.md) define implemented slices and unclosed gates.

An ordinary disposal missing its acknowledgement retires the still-current unproved surface through main-process window hiding before delayed recreation, without reporting a false applied receipt. A security-created blocked epoch alone does not prove renderer clearance. Current observed application evidence and replacement-window identity prevent obsolete recovery from retiring healthy newer content.

Legacy authenticated freshness under a backend-required/secure policy is capped by both wall-clock age and monotonic elapsed time. Future persisted validation anchors grant neither a seed nor offline pairing grace; valid past legacy validation keeps its existing policy. Suspend invalidates known secure freshness even if the monotonic clock pauses. Permissive legacy offline configuration is not enabled for backend enforcement by this accounting. Accepted complete-control authority retains its separate deadline, which a legacy seed or bare connectivity success cannot renew.

Last code-truth audit: 2026-06-28.

The Electron player contract is implemented across main process services, a preload bridge, renderer playback/pairing code, and local runtime state. The backend player-facing REST contract is described in `backend-api-contracts.md`; realtime/command behavior is described in `realtime-command-contracts.md`.

## Runtime Boundary

| Contract area | Code source of truth | Data/API dependency | Consumers | Verification status |
|---|---|---|---|---|
| Electron lifecycle, kiosk/window policy | `darshan-player/src/main/index.ts`, `src/main/runtime-mode.ts` | Electron app/window/session APIs | Player main/renderer | Code-backed; target OS/window-manager behavior needs runtime verification. |
| Preload bridge | `darshan-player/src/preload/index.ts` | IPC channels exposed as `window.darshan` and legacy `window.hexmon` | Renderer | Code-backed. |
| Player config loader | `src/common/config.ts`, `src/common/file-config.ts`, `src/common/platform-paths.ts` | env, optional player JSON config, legacy runtime paths | Player main/common | Code-backed and test-backed. |
| Logging/redaction | `src/common/logger.ts`, `src/common/redaction.ts`, `main/services/log-shipper.ts` | local log files, support/log upload bundles | Operator tools/backend upload | Code-backed; support bundles still require human no-secret review. |
| Pairing/certs/state | `main/services/pairing-service.ts`, `cert-manager.ts`, `device-state-store.ts` | pairing APIs, device cert files, local state | Player main/backend | Code-backed; real pairing requires backend/CMS runtime. |
| Player flow state machine | `main/services/player-flow.ts`, `common/types.ts`, renderer pairing UI | backend pairing-status, snapshot/default-media services | Player main/renderer | Code-backed; live startup/recovery needs packaged-device QA. |
| HTTP and request queue | `main/services/network/http-client.ts`, `request-queue.ts`, `offline-replay-budgets.ts` | backend REST APIs, local queue files | Player main/backend | Code-backed; replay under network outage needs runtime verification. |
| Realtime client | `main/services/realtime-service.ts`, `network/websocket-client.ts` | Socket.IO `/device`, desired-state/commands REST | Player main/backend realtime | Code-backed; LAN/proxy behavior needs runtime verification. |
| Command processor | `main/services/command-processor.ts` | commands and ACK REST endpoints | Player main/backend | Code-backed. |
| Snapshot and schedule playback | `main/services/snapshot-manager.ts`, `snapshot-parser.ts`, `snapshot-evaluator.ts`, `renderer/player.ts`, `common/playback-policy.ts` | device snapshot REST, media cache | Player main/renderer | Code-backed; media rendering needs target hardware QA. |
| Default media playback | `main/services/settings/default-media-service.ts`, `renderer/default-media-player.ts` | device default-media REST, local cache metadata | Player main/renderer | Code-backed; realtime assignment latency needs runtime verification. |
| Media cache/reporting | `main/services/cache/cache-manager.ts`, `media-cache-reporter.ts`, `media-cache-purge.ts` | object URLs, cache files, media-cache-report REST | Player main/backend/CMS | Code-backed; disk-full/URL-expired tests need runtime evidence. |
| Proof-of-play | `main/services/pop-service.ts`, renderer `player-active-playback` IPC | proof-of-play REST, local spool | Player main/backend/CMS | Code-backed; no fake crash backfill by design. |
| Screenshots | `main/services/screenshot-service.ts` | Electron capture APIs, screenshot REST, queue | Player main/backend/CMS | Needs OS/display-driver runtime verification. |
| Heartbeat/metrics/health | `main/services/telemetry/heartbeat.ts`, `telemetry-service.ts`, `health-server.ts`, `player-metrics.ts`, `system-stats.ts` | heartbeat REST, local metrics/health | Player main/backend/CMS | Code-backed; CMS online status depends on backend receipt. |
| Secure/offline playback policy | `common/offline-security-policy.ts`, `main/services/secure-playback-guard.ts`, `common/player-content-source.ts` | pairing validation freshness, config, lifecycle events | Player main/renderer | Code-backed; theft/network-switch behavior needs real-device QA. |
| Operator CLI | `main/cli.ts`, `main/services/operator-tools.ts`, `cli-runner.ts` | local runtime state, backend diagnostics | Operator | Code-backed and covered by targeted tests. |

## Config Versus Runtime State

| Category | Location / selector | Must contain | Must not contain |
|---|---|---|---|
| Player site config | `/etc/darshan/player/config.json` selected by `DARSHAN_PLAYER_CONFIG_FILE` | non-secret backend URL, Socket.IO URL, environment labels, polling/realtime intervals, cache limits, diagnostics flags | device id, cert private keys, tokens, pairing state, proof-of-play, request queue, media files |
| Runtime identity state | paths resolved by `platform-paths.ts` and `config.ts` | device id, pairing validation state, cert metadata, install/runtime session ids | committed config examples or docs |
| Cache/evidence state | player cache paths | media cache, snapshot/default-media metadata, request queue, PoP spool, screenshots/logs | source-controlled config |

## Renderer IPC Contract

| IPC surface | Code source of truth | Purpose |
|---|---|---|
| `config:get` / `config:set` and legacy aliases | `main/index.ts`, `preload/index.ts` | Renderer/operator config access where supported. |
| `pairing-request`, `pairing-status`, `pairing-complete`, `submit-pairing` | `main/index.ts`, `pairing-service.ts`, `renderer/pairing.ts` | OTP pairing and validation. |
| `default-media:get`, `default-media:changed` | `main/index.ts`, default-media service, preload | Default media fetch/update. |
| `media:read-pdf` | `main/index.ts`, renderer PDF playback | PDF render support. |
| `get-player-state`, `get-device-info`, `get-diagnostics`, `get-health` | `main/index.ts`, service diagnostics | Local diagnostics and UI state. |
| `player-active-playback` | `main/index.ts`, renderer playback, PoP service | Active playback reporting for heartbeat/PoP. |
| `player-playback-progress`, `player-playback-resume-state` | `main/index.ts`, `playback-progress-store.ts` | Mid-schedule restart/resume state. |
| `renderer-log` | `main/index.ts`, redaction/logger | Sanitized renderer-to-main logging. |

## Player Runtime Guarantees

- Local identity alone is not pairing authority; backend pairing-status validation gates paired runtime except valid offline grace behavior.
- Media moves through HTTP/object storage/local cache, not Socket.IO.
- Socket.IO wakes REST fetches; missed notifications recover through polling/desired-state.
- Proof-of-play after crash/power loss is not backfilled as fake continuous playback.
- Reset-pairing clears identity-bound state and playback progress, while preserving media cache, request queue, PoP spool, logs, and screenshots unless explicit cache clearing is requested.

## Runtime Verification Required

Windows auto-start uses Electron's per-user login item with openAtLogin enabled
for a normal non-dev profile unless the autostart environment switch is false.
Registration occurs during a normal player launch; operator CLI commands exit
before this registration. Windows must reach that user's login session after a
machine restart. The application does not configure Windows auto-logon or a
pre-login player service.

Startup shows the lifecycle bootstrap state, validates a complete saved identity,
then enters paired playback. A pending pairing opens the approval-wait state;
missing or partial identity enters pairing/recovery. Production/QA opens a
fullscreen kiosk on the saved, uniquely identifiable pinned output when available,
otherwise the primary output. Legacy cached/offline grace remains bounded by its
security policy. A persisted playback-authority watermark or a non-null cached control envelope
requires fresh authority after restart; a saved pairing timestamp cannot renew it.
An orphan cached control without its watermark is not evaluated. If every write
fails and no protocol evidence survives, the process cannot infer a durable
tombstone; legacy cold-boot policy has not been silently broadened. Installed
Windows startup registration and native screen behavior still require the checks
below.

- packaged player autostart on each target OS image
- fullscreen/kiosk behavior on Ubuntu/RPi/AXON hardware
- video/image/PDF/office rendering; retired webpage items remain unavailable
- screenshot capture
- LAN backend/CMS/Socket.IO connectivity and outage recovery
- secure offline lock behavior under real network switch/theft scenarios

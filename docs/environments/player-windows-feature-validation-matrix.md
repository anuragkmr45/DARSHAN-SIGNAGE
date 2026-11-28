# Windows Feature Validation Matrix

## Dated native evidence and current qualification boundary

The matrix below retains its original manual release requirements; its historical `Not Tested` entries are not a current execution report. Actual Windows11 developer execution is recorded in [dated evidence](../qa/take-down-developer-evidence-2026-11-28.json), under `native_windows_20261128`, from initial player `3c33048` through corrected frozen player `fc7e144`; per-stage source/artifact hashes remain in that record. This does not qualify Windows10 or later player source `0b9da82`.

| Executed Windows11 scope | Actual result and limit |
| --- | --- |
| NSIS package/install/same-path upgrade | Passed; pairing identity retained. Successful install path had no spaces. Username/runtime/userData spaces passed; executable install path containing spaces remains open. |
| Initial installed first screen (baseline3c33048) | Unpaired launch showed Connect this screen / pairing code / awaiting approval. Actual CSR approval against the isolated HTTPS backend passed. |
| Reboot/login autostart | Launched automatically after sign-in, with Explorer as parent and no helper launch task. Observed delay about33 seconds after Explorer, not a startup timing guarantee. Current green scheduled fixture appeared. |
| Scheduled Take Down/default/standby | Actual installed player returned to default or standby; separate authority, renderer and readiness timestamps retained. REST fallback passed with realtime disabled. |
| PDF, video and audio | User confirmed PAGE1/PAGE2 alternation and moving video/audible tone; Take Down returned to blue with sound stopped. |
| Renderer failure | Actual renderer process killed; main survived, replacement renderer started and user confirmed blue default. |
| Suspend/resume | Actual S0 Modern Standby events, engine stop and user-confirmed blue recovery. S3 is unavailable on this host; wall-clock manipulation was not tested. |
| Offline authority expiry | Original native failure reproduced and corrected. Frozen corrected package stopped/purged before recovery from fresh authority. Capture limitations are retained in evidence. |
| Screenshot | Actual command/capture/upload/ACK and strict-TLS object fetch passed; subsequent rate limit was preserved. |
| Cleanup | QA installation, launch entries, helper tasks, profiles, selectors, source/dependencies and task temp removed. System tools/personal data preserved. |

Frozen native installer SHA-256: `37d72048326843b6d9f97c4c30b1ab804591807b5b4f410683ba08ee1ed0fc35`; executable: `58feae33cfe0a7b8f08ca3512ccda4e05fe16b226540fc6b746128864cde9bf4`. Source manifest and exact commands/results are retained in dated evidence. Current-player full unit remains unpassed after the constrained Linux heap abort; new packaged/full-unit/hang/clock/native execution awaits authenticated SSH. No historical human QA status is changed by this developer-evidence addendum.

## Added acceptance cases —2026-11-28

| Master cases | Windows behavior | State |
| --- | --- | --- |
| TD-23/40/45/57 | Disk/rename failure, suspend/clock/restart, current-window receipt, NSIS login autostart and correct first screen | Not Tested |
| TD-20..39/46 | Immediate ordinary fencing independent of replacement I/O, exact current/default authority, replay/cache/command correctness and emergency/security precedence | Not Tested |
| TD-58..60 | 1/8/9/10/12/20 real targets, measured fleet/fault/soak and preserved250ms schedule end clearance | Not Tested |

Bind evidence to the actual installed binary/config/lock hashes. A new software renderer receipt is separate from physical display/audio observation. [Full injections and evidence requirements](../qa/take-down-reliability-test-plan-2026-11-28.md).

## Status Key

- `Static pass` = code audit found no blocker
- `Automated coverage` = local test coverage exists for an important branch
- `Manual Windows validation required` = must be executed on Windows 10/11
- `Legacy Linux-only` = not part of supported Windows workflow

## Matrix

| Feature | Primary code/files | Automated coverage | Manual Windows validation | Current status |
| --- | --- | --- | --- | --- |
| Windows packaging (`package:win`) | `package.json` | No Windows-native packaging test in this audit | Run `npm run package:win` on Windows and inspect NSIS output | Manual Windows validation required |
| NSIS install/upgrade/uninstall | `package.json` | None | Install, relaunch, upgrade, uninstall on Windows 10/11 | Manual Windows validation required |
| First launch with no backend config | `src/common/config.ts`, `src/main/index.ts`, `src/renderer/pairing.ts` | `test/unit/common/config.test.ts` covers non-invented backend behavior | Verify packaged app stays in configuration-required/pairing state on Windows | Static pass + manual Windows validation required |
| Windows runtime root / AppData pathing | `src/common/platform-paths.ts` | `test/unit/common/platform-paths.test.ts` | Verify logs, cache, certs, config, screenshots write under AppData | Static pass + automated coverage |
| CLI parsing | `src/main/cli.ts`, `src/main/cli-runner.ts` | `test/unit/main/cli.test.ts` | Run packaged or Node-driven `doctor`, `clear-cache`, `collect-logs`, `pair request`, `pair submit` on Windows | Static pass + automated coverage |
| Runtime mode / kiosk policy | `src/main/runtime-mode.ts`, `src/main/index.ts` | `test/unit/main/runtime-mode.test.ts` | Verify fullscreen, cursor hiding, keyboard/mouse blocking in `qa` and `production` | Static pass + automated coverage |
| Single instance / relaunch focus | `src/main/index.ts` | No direct automated coverage reviewed | Launch twice and confirm existing window is focused correctly | Manual Windows validation required |
| Autostart | `src/main/services/autostart.ts` | No Windows-branch test reviewed | Verify login-item registration, sign-out/sign-in relaunch, disable path | Manual Windows validation required |
| Power-management degradation | `src/main/services/power-manager.ts` | No Windows-branch test reviewed | Confirm no `xset` failures break runtime; confirm Electron blocker behavior is acceptable | Static pass + manual Windows validation required |
| Pairing request/submit flow | `src/main/services/pairing-service.ts`, `src/renderer/pairing.ts`, `src/main/services/cert-manager.ts` | `test/integration/pairing-flow.test.ts` covers logic, not Windows packaged runtime | Pair against a real backend from Windows and confirm cert storage | Static pass + manual Windows validation required |
| mTLS certificate storage | `src/main/services/cert-manager.ts`, `src/common/platform-paths.ts` | No Windows-specific coverage reviewed | Verify cert files are written and reused across relaunch | Manual Windows validation required |
| Image playback | `src/renderer/player.ts`, `src/renderer/default-media-player.ts` | Renderer/unit coverage exists, not Windows-native | Validate slideshow/image playback on Windows | Manual Windows validation required |
| Video playback | `src/renderer/player.ts`, `src/renderer/default-media-player.ts` | No Windows codec/runtime test reviewed | Validate autoplay, looping, and codec behavior on Windows | Manual Windows validation required |
| PDF playback | `src/renderer/player.ts`, renderer media flow | No Windows-native coverage reviewed | Validate PDF display/performance on Windows | Manual Windows validation required |
| Retired webpage handling | `src/common/media-compat.ts`, `src/renderer/player.ts`, `src/main/services/snapshot-manager.ts` | Unit coverage rejects retired webpage/URL items and prevents source or old-preview fetches | Confirm an old item shows controlled `Content unavailable` without a source/preview network request | Static pass + automated coverage + manual Windows validation required |
| Screenshot capture and upload | `src/main/services/screenshot-service.ts` | `test/unit/services/screenshot-service.test.ts` exists, not Windows-native | Validate capturePage path, saved files, upload flow | Static pass + manual Windows validation required |
| Log collection | `src/main/services/operator-tools.ts`, `src/common/platform-paths.ts` | No Windows-native coverage reviewed | Run `collect-logs` and inspect archive contents/paths | Manual Windows validation required |
| Cache clear | `src/main/services/operator-tools.ts`, cache services | No Windows-native coverage reviewed | Run `clear-cache` and confirm only intended runtime data is removed | Manual Windows validation required |
| System telemetry / health | `src/main/services/telemetry/*` | General coverage only | Verify heartbeat/system stats on Windows; temperature may be absent and acceptable | Static pass + manual Windows validation required |
| POP spool / offline buffering | `src/main/services/pop-service.ts`, `src/main/services/log-shipper.ts` | Unit coverage exists, not Windows-native | Validate spool file creation/flush under AppData paths | Manual Windows validation required |
| Operator doctor output | `src/main/services/operator-tools.ts` | CLI parsing coverage only | Confirm Windows output is useful and does not treat absent Linux tools as fatal | Manual Windows validation required |
| Linux shell scripts | `scripts/*.sh`, `scripts/darshan-player.service` | N/A | Not applicable to Windows | Legacy Linux-only |
| Linux legacy import | `src/common/platform-paths.ts` | `test/unit/common/platform-paths.test.ts` | Confirm it does not run on Windows | Static pass + automated coverage |

## Recommended Release Gate

Do not declare Windows fully signed off until these rows are manually executed on a Windows machine and recorded:

- Windows packaging
- NSIS install/upgrade/uninstall
- first launch / config-required state
- pairing
- kiosk behavior
- image/video/PDF playback and retired-webpage fail-closed handling
- screenshot capture
- log collection
- autostart

Use `player-windows-runtime-validation-checklist.md` as the execution record.

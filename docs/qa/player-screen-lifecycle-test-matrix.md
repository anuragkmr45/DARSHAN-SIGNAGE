# Screen Lifecycle Test Matrix

## Added player convergence coverage —2026-11-28

`TD-20..46` cover separate authority/reachability clocks, complete control/high-water generation, cache and ENOSPC faults, exact ETag304 pairing, heartbeat replay, lease/resource conflicts, suspend/restart and renderer/PDF disposal. `TD-55..60` require mixed-version/native Windows/fleet/soak regression. Keep control accepted, old surface disposed, replacement ready and physical observation distinct. A generic command ACK cannot close renderer state. New cases remain Not Tested; source/unit/IPC checks are developer evidence only. [Detailed injections](take-down-reliability-test-plan-2026-11-28.md).

| Scenario | Current test files | Test level | Gap status |
| --- | --- | --- | --- |
| First-time pairing | `test/integration/pairing-flow.test.ts`, `test/unit/services/player-flow.test.ts` | integration, unit | Covered |
| Already-paired boot | `test/unit/services/player-flow.test.ts` | unit | Covered |
| Same-device recovery | `test/unit/services/player-flow.test.ts`, `test/integration/pairing-flow.test.ts` | unit, integration | Covered |
| Stale heartbeat handling | `test/unit/services/player-flow.test.ts` | unit | Partial |
| Deleted screen | `test/unit/services/player-flow.test.ts` | unit | Covered |
| Expired/revoked credentials | `test/unit/services/player-flow.test.ts` | unit | Covered |
| Transient network failure | `test/fault-injection/network-failures.test.ts`, `test/unit/services/player-flow.test.ts` | fault, unit | Covered |
| Unsupported codec targeting | Backend responsibility | N/A | Out of scope |
| Realtime dashboard update | N/A in player scope | N/A | Out of scope |
| Proof-of-play backlog replay | `test/unit/services/pop-service.test.ts` | unit | Covered |
| Screenshot failure | `test/unit/services/screenshot-service.test.ts` | unit | Covered |
| Command dedupe | `test/unit/services/command-processor.test.ts` | unit | Covered |
| Invalid CSR / expired code / device-id mismatch | `test/integration/pairing-flow.test.ts` | integration | Partial |

## Standard validation commands
- `npm run build`
- `npm run test:unit`
- `npm run test:integration`
- `npm run test:fault`

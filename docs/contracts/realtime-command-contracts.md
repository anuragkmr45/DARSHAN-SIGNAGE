# Realtime And Command Contracts

## Ordinary authority and receipt integration —2026-11-28

The optional `playback_control` version1 envelope is emitted by device heartbeat, desired-state and snapshot reads when a protected ordinary recovery witness is configured. It captures device/deployment/generation/epoch/revision plus exact current/next selection and reported publication validity in one PostgreSQL transaction before optional media hydration. Missing/changed/mismatched configured witness returns503; no silent legacy fallback. Witness-disabled service retains legacy fields and periodic retained-target repair. Wire details, validity bounds, signed receipt token,304 header pairing and receipt phases are in [the protocol](../implementation/take-down-control-protocol.md).

Request/publication operation list/detail/reconcile resources reuse current parent permissions. Repair keys identify one retained generation, preserve original audit and reread current authority. Old queued PUBLISH/EMERGENCY work is a cause to reconcile current state. Boundary capture, legacy REFRESH intent and notified-revision checkpoint commit together. Failed/expired/pruned command work remains tied to retained targets and bounded background repair; exhausting command growth never removes authority or permits old content.

A signed device heartbeat may carry `playback_receipt`; browser or legacy serial-only credentials cannot produce application evidence. Control acceptance, renderer disposal and replacement readiness are separate durable phases, with UUID content epoch/current renderer session and exact authority evidence. Generic ACK and routed wake do not close renderer targets. Software receipts do not prove physical display output. Implementation/developer checks are in [the ledger](../implementation/take-down-loop-ledger.md); native/fleet acceptance is still open.

Last full code-truth audit: 2026-06-28. Desired-state prerequisite update: 2026-11-03.

Realtime in DARSHAN is notification-only. PostgreSQL plus REST APIs remain authoritative for commands, desired state, schedules, default media, emergency state, telemetry, and evidence.

## Contract Rules

- WebSocket/Socket.IO messages wake clients; they do not carry media bytes or full state.
- `deviceCommands`, `commandOutbox`, and `deviceDesiredState` are backend data contracts.
- Players must tolerate duplicate or missed notifications.
- Polling and heartbeat fallback remain mandatory.

## Device Realtime Contract

| Contract area | Code source of truth | Data/API dependency | Consumers | Verification status |
|---|---|---|---|---|
| Device namespace | `darshan-server/src/realtime/device-gateway.ts`, `server/index.ts`, player `realtime-service.ts` | Socket.IO namespace, default `/device` | Player | Code-backed; proxy/LAN runtime test required. |
| HELLO / HELLO_ACK | backend device gateway and player realtime service | device id, session metadata, local desired-state hints | Player/backend | Code-backed. |
| `COMMAND_AVAILABLE` | `services/outbox-dispatcher.ts`, `realtime/device-gateway.ts`, player realtime service | command/outbox rows | Player | Wake notification only; player fetches REST commands. |
| `RESYNC_REQUIRED` | outbox/realtime services and player realtime service | desired state and resource hints | Player | Wake notification only; player fetches desired state/snapshot/default media. |
| `SERVER_TIME` / `ERROR` | device gateway/player realtime service | clock/auth/error metadata | Player | Code-backed. |
| Payload hardening | player realtime service, backend metrics/hardening | notification payload size/config | Backend/player | Code-backed; gateway/proxy test required. |

## Command Lifecycle Contract

| Stage | Code source of truth | Data/API dependency | Notes |
|---|---|---|---|
| Create command | `darshan-server/src/services/command-lifecycle-service.ts`, `playback-refresh-commands.ts`, route/service callers | `deviceCommands`, `deviceCommandStatusHistory` | Commands are durable intent. |
| Record desired state | `device-desired-state-service.ts` | `deviceDesiredState`, `deviceDesiredStateHistory` | State versions drive reconciliation. |
| Write outbox event | `command-outbox-service.ts`, command lifecycle service | `commandOutbox` | Outbox is notification intent, not state authority. |
| Dispatch outbox | `outbox-dispatcher.ts`, device gateway, realtime bus | Socket.IO, optional Valkey Pub/Sub | Dispatch failure does not remove durable command truth. |
| Player fetch | `darshan-player/src/main/services/command-processor.ts` | `GET /api/v1/device/:deviceId/commands` | Polling and realtime wake both converge on REST fetch. |
| Player ACK | player command processor/request queue, backend `routes/device-telemetry.ts` | `POST /api/v1/device/:deviceId/commands/:commandId/ack` | ACK failure is retryable through player queue paths where supported. |

## Desired-State Version Semantics

Migration `0059_device_desired_live_version.sql` adds nullable, opaque
`live_version` to `device_desired_state` and its history. Existing records remain
null. This field is a prerequisite for later live reconciliation; it does not
enable a live run, player capability or public live-version setter.

- The sequential desired-state writer and the command lifecycle bulk writer
  preserve `live_version` when the internal input is omitted/undefined. An
  explicit internal null clears it; a supplied string replaces it. Preservation
  happens in the SQL upsert, so an ordinary concurrent command cannot overwrite
  a newer live version with a value read before the transaction.
- Each history row records the resulting current versions. Only explicit live
  writes add a `desired_live_version` metadata/outbox hint; ordinary command
  payloads retain their existing shape. Idempotency conflicts do not reapply the
  skipped command's desired versions.
- The public Screen command route checks `update Screen` against the loaded
  record before writing commands, history, outbox or desired state. Omitted
  snapshot/default/emergency fields stay omitted when forwarded internally,
  including on PING; they do not become implicit clears. Explicit ordinary
  version fields retain their existing behavior.
- Bulk command rows are correlated to inputs by generated command UUID,
  preserving each input's desired values and the returned order even when a
  screen appears more than once. Physical INSERT order is canonical screen UUID
  then binary idempotency key order; state writes use canonical screen order,
  while commands within one screen retain their logical input order. UUID letter
  case is normalized before duplicate-screen detection.
- Device desired-state REST and CMS screen delivery-state responses include
  nullable `live_version`. The CMS field is optional for older servers; the
  current ordinary-player decoder tolerates this added response field.

Code sources: `services/device-desired-state-service.ts`,
`services/command-lifecycle-service.ts`, `routes/device-telemetry.ts`,
`routes/screens.ts`, and the current/history definitions in `db/schema.ts`.
Focused owned-database and HTTP coverage is in
`services/device-desired-state-live.test.ts`; supporting developer results are
recorded in the
[live recovery prerequisite report](../../qa-artifacts/evidence/live-recovery-prerequisites-developer-verification-2026-11-03.md).
The production run/admission/epoch authority and ordinary-player live consumption
remain separate implementation and acceptance work.

## Refresh Reasons And Consumers

### Transactional Take Down (implementation branch, 2026-11-28)

Migration `0066_playback_withdrawal_ledger.sql` adds canonical withdrawal operations,
historical recipients and per-screen authority counters. Both existing request and
publication Take Down endpoints call the same transaction-owned withdrawal service.
The authority update, released ownership, initial target records, REFRESH commands,
command history, desired-state invalidation and outbox intent commit or roll back
together. Both durable intent flags must be enabled; otherwise withdrawal fails
with `WITHDRAWAL_INTENT_DISABLED` before changing authority.

Responses retain existing fields and add `operation_id` and
`authority_status: WITHDRAWN`. This status means the backend commit succeeded;
it does not mean the player received control, rendered replacement media or cleared
the physical display. Targets remain PENDING until correlated evidence exists.
Retries through either proven linked endpoint retain operation UUID, actor, time
and reason. Ambiguous historical linkage returns a conflict; schedule UUID alone
is insufficient proof. Audience recovery unions reservations, concrete/saved
publication recipients, snapshot recipients and frozen occurrence targets. Current
ordinary group members only supplement wake recipients. Historical target UUIDs
do not hold a required live-Screen foreign key.

Commands use operation UUID plus delivery generation for idempotence. Command SQL
inserts are globally screen/key ordered in bounded chunks, followed by ordered
history/desired-state/outbox work in the same transaction; same-screen input
semantics and caller return order are preserved. Optional browser hints occur after
commit and their failure cannot turn the committed operation into an HTTP failure.

Complete control, authority writers, the external recovery witness, receipt
validation, scoped repair resources and retained-target reconciliation are now
implemented on this branch. Witness configuration remains explicit. Developer
evidence and remaining compatibility/native/fleet acceptance are recorded in the
[control protocol](../implementation/take-down-control-protocol.md) and
[execution ledger](../implementation/take-down-loop-ledger.md).

## Durable player command execution

The player persists ACCEPTED before queue admission and RUNNING before side
effects, then persists the COMPLETED result before ACK. A duplicate command joins
the running execution; validated attempt_count orders delivery tokens ahead of
lease expiry, so a delayed older envelope cannot replace a newer claim. Completed
results can be acknowledged under a fresh delivery token without repeating the
side effect. Token-resource404 retires that delivery, while actual401/403 still
enters identity recovery. These are separate outcomes.

Heartbeat, queued heartbeat replay and command polling await durable acceptance,
allowing authority heartbeats to continue during long media work. The player
admits at most four active executions and64 queued executions. ACK fallback
considers at most eight observed delivery tokens. Saturation is explicit and a
later server delivery remains recoverable.

A crash after RUNNING but before a durable result leaves nonreentrant actions
UNCERTAIN; they are not automatically repeated. Idempotent REFRESH/RESYNC/PING
can recover. A failure to persist RUNNING prevents the side effect. This does not
provide exactly-once execution across process loss. The existing REBOOT command
uses Electron app.relaunch/app.quit to restart the player application; it does
not restart Windows.

| Trigger | Code source of truth | Expected player action |
|---|---|---|
| Schedule publish/takedown | `routes/schedules.ts`, `schedule-publish-helper.ts`, `playback-refresh-dispatch.ts` | Fetch commands, desired state, snapshot. |
| Default media change | `routes/settings.ts`, default-media utilities, refresh dispatch | Fetch commands/desired state/default media. |
| Emergency start/clear | `routes/emergency.ts`, command refresh services | Fetch commands/snapshot/emergency state. |
| Screen group membership | screen/group route services and refresh dispatch | Reconcile desired state and snapshot. |
| Manual command/screenshot/cache/reboot/ping | screen/device command route paths and command processor | Execute command side effect then ACK. |

## Browser Realtime Contract

| Namespace / channel | Code source of truth | Purpose |
|---|---|---|
| Screens | backend `realtime/screens-namespace.ts`, CMS screen realtime hooks | Screen state refresh hints. |
| Chat | backend `realtime/chat-namespace.ts`, CMS chat hooks | Conversation/message updates. |
| Notifications | backend `realtime/notifications-namespace.ts`, CMS notification socket | Notification count/list hints. |

Browser realtime does not replace REST query state.

## Valkey Fanout Contract

| Behavior | Code source of truth | Notes |
|---|---|---|
| Pub/Sub bus | `darshan-server/src/realtime/realtime-bus.ts`, `valkey-realtime-bus.ts` | Optional multi-node fanout provider. |
| Device node registry | `realtime/device-node-registry.ts`, `device-connection-registry.ts` | Maps device connection to node with TTL. |
| Failure fallback | realtime bus and outbox dispatcher error handling | REST/polling remains recovery path. Needs target outage verification. |

## Runtime Verification Required

- Socket.IO `/device` connection through production nginx/CMS proxy path.
- Valkey outage and recovery while publish/default-media/emergency changes occur.
- Reconnect storm behavior with target fleet size.
- Emergency fanout latency under realistic LAN and player count.
- Browser realtime channels after deployed CMS build and runtime config.

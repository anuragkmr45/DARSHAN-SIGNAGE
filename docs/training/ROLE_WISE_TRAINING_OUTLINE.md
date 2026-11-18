# DARSHAN customer training: role-wise outline

Prepared: 2026-11-18. Audited source: `release-01`, commit
`620acaf0889a7c08306d9ef079866a3e139c39fc`.

**Status:** preparation outline based on a read-only source audit, not recorded
training or runtime acceptance. Verify procedures on the customer's exact builds
and configuration before recording. Code remains authoritative. Unchecked items
below are unresolved or unverified; they are not failed tests.

## Role-wise learning index

Complete the common foundation first, then the applicable paths in order.
People with several responsibilities follow several paths. Technician, reviewer,
emergency controller and presenter are responsibilities, not additional built-in
roles. Built-in roles are SUPER_ADMIN, ADMIN, DEPARTMENT and OPERATOR; custom
permissions, ownership and object state determine actual actions.

| Audience | Learning order | Handoffs |
| --- | --- | --- |
| Everyone | [Foundation](#foundation) → relevant role path → [Support](#support) | Account issuer and support owner |
| Administrator/access manager | Foundation → [Organisation setup](#administrator) → Screen administration where assigned → Support | Invited users, authors, technicians, operations |
| Technician/Screen administrator | Foundation → [Device preparation and recovery](#technician) → publisher playback verification → Support | Pairing operator and publisher |
| Department manager/operator/custom author | Foundation → [Content authoring](#author) → reviewer handoff → Support | Reviewer/publisher and restore administrator |
| Reviewer/publisher | Foundation → authoring concepts → [Review/publication](#reviewer) → Support | Author and physical-output technician |
| Operations/emergency controller | Foundation → [Operations](#operations) → Support | Screen owners and technicians |
| Chat participant/owner/moderator | Foundation → [Conversations](#chat) → Support | Participants and restore administrator |
| Live author/reviewer/presenter/technician | Foundation → relevant role path → [Enabled live workflow](#live) → Support | Author → reviewer → presenter → receiver technician |

### Demonstration preparation rules

For each journey record: actor/permissions, prerequisites, starting page, normal
steps, meaningful alternatives, failure/recovery, time/state transitions,
observable success and next person's handoff. Show empty, denied, stale, loading,
failed and uncertain-result states where applicable. Accepted input is not proof
of device completion. Resolve affected checklist items before recording.

Use approved synthetic data. Never record credentials, valid one-time codes,
tokens, private keys, signed URLs or customer conversations. Add recording links
and reviewed timestamps only when those recordings exist. This outline does not
prescribe a video count.

<a id="foundation"></a>
## 1. Common foundation — everyone

### F01. Getting access

- Find the correct organisation's site address and receive invitation through the
  approved private channel; this invitation flow sends no automatic email.
- Open `/activate`, enter code, choose policy-compliant password, then sign in.
- Handle invalid, expired, used or replaced codes; request renewal.
- Recognise inactive account, wrong credentials and temporary login throttling.

### F02. Workspace and access recovery

- Recognise account/role/organisation; navigate sidebar, account menu and notifications.
- Understand permission-dependent pages/buttons and ownership restrictions.
- Distinguish missing permission, empty results, load failure and stale data.
- Use Refresh/Retry; reconcile authoritative state after an uncertain action.
- Sign in again after expiry/access changes; log out safely on shared machines.

### F03. Results, notifications and production lock

- Distinguish Media, Layout, Presentation, Schedule, Request and Published Snapshot.
- Understand organisation/department/restricted ownership; viewing does not confer
  editing, deletion or sharing rights.
- Distinguish Submitted → Approved → Published → Applied → Reporting playback →
  Physically visible. These are evidence stages, not one status field.
- Filter All/Unread/Read notifications, mark one/all read and open message/thread links.
- Handle successful navigation with failed read update, or an inaccessible target.
- Find object IDs for support; follow close-tools/reload guidance for production lock.

<a id="administrator"></a>
## 2. Administrator — prepare the organisation

### A01. Accounts, departments and roles

- Distinguish ADMIN and SUPER_ADMIN capabilities; create users directly or invite.
- Privately hand over codes, explain activation, renew codes and invalidate predecessors.
- Create departments; assign primary and authorised additional departments.
- Explain ownership of newly created content and creator mutation restrictions.
- Create custom roles with permissions/inheritance; inspect fixed built-in roles.
- Verify intended user's actual available pages/actions after authorisation.

### A02. Maintaining access

- Edit identity, role, memberships and active status; explain session invalidation.
- Reset operator password and privately hand over one-time-visible temporary value.
- Disable/delete accounts while preserving historical ownership information.
- Understand final-active-SUPER_ADMIN protection; resolve department deletion blockers
  by moving users/content first.
- **UNRESOLVED U03:** mandatory first-login password change was not established.

### A03. Site settings and targeted default content

- Configure General/time, Security/session/password, Branding permission and
  Appearance/accent/sidebar; Save and verify effect.
- Handle save failure, withdrawn permission and stale/conflicting changes.
- Explain site-wide settings versus local form/browser state.
- Assign ready default Media to compatible Screens/Groups; explain Screen-specific
  precedence, group priorities and stable tie resolution.
- Replace Media, change priority or clear assignment; verify on unscheduled player.
- **UNRESOLVED U06:** actual visible no-Schedule/no-default state.

### A04. Backup and support responsibilities

- Identify installed backup mode and available Advanced controls; sidecar mode
  does not provide manual application backup.
- Hand backup failure and restore requests to operations; do not imply a CMS restore wizard.
- **UNRESOLVED U05:** stale three-set UI wording conflicts with current retention implementation.

<a id="technician"></a>
## 3. Screen technician and Screen administrator

### T01. Ubuntu/Windows installation and preparation

- Follow separate OS procedures using approved package, site configuration and CA.
- Check backend address, time, network, display, audio and storage.
- Verify autostart, reboot startup and display-sleep prevention; explain production
  fullscreen/input restrictions and hidden development controls.
- **UNRESOLVED U07:** supported OS/session/display matrix, installation rights and kiosk policy.

### T02. Fresh pairing and existing-identity recovery

- Read hostname/latest code/expiry; hand correct device's code to CMS operator.
- Confirm pairing with intended name/location; wait for credential provisioning.
- Verify identity, fresh heartbeat and playback; handle expired/replaced code,
  backend/CA failure and incomplete provisioning.
- Distinguish Recovery Required and Fresh Pairing Required; inspect diagnostics.
- Recovery sequence: generate latest code → CMS Confirm → player credential completion
  → health/heartbeat/playback verification. Code generation alone is insufficient.
- **UNRESOLVED U02:** CMS instruction to enter code on player conflicts with hidden
  production controls; validate exact supported recovery procedure before recording.

### T03. Screens, Groups and deletion

- Find/filter Screens, inspect details, edit authorised properties and Group membership.
- Explain effects on targeting/defaults; delete unused targets.
- Interpret blocker categories; remove current/future references before retrying.
- Verify permitted deletion's actual player identity result on customer build.

### T04. Display placement and screenshots

- Inspect inventory; choose primary/pinned output; distinguish queued/applied/verified.
- Handle changed profile revision, missing output and primary fallback.
- Request fresh screenshot, check timestamp and confirm physical output separately.

### T05. Offline, reboot and support diagnostics

- Distinguish outage, identity failure and content failure; verify cached behavior,
  restart and authoritative reconnection.
- Use installed player's doctor, pairing-status and sanitised log collection.
- Clear cache/reset pairing only through approved support procedure.
- **UNRESOLVED U04:** teach installed policy; standard cached playback and secure
  lock differ. Two minutes is not a universal offline limit.

<a id="author"></a>
## 4. Content author

### C01. Find, inspect, upload and recover Media

- Search/filter within ownership scope; recognise view-only content and original
  document format versus rendered preview; inspect document pages.
- Check accepted formats/server size policy; name/upload file and wait for processing.
- Verify Ready plus working preview; transfer completion alone is insufficient.
- Handle format/size rejection, interrupted upload, expired session and conversion
  failure; escalate where no supported retry control exists.
- Delete permitted Media; request authorised restore and verify readiness before reuse.

### C02. Layout authoring

- Choose dimensions; draw/add/position/resize/delete slots; grid/snap/zoom/undo/redo.
- Save/reopen to verify; Cancel, unsaved changes, load/save failure and view-only layouts.

### C03. Schedule creation and submission

- Layout → assign/order slot Media → Screens/Groups → window/timezone → review.
- Set duration, fit mode, document page and video loop; check aspect compatibility.
- Submit, find Pending request and hand ID/context to reviewer; submission does not publish.
- Resume retained wizard progress where supported; handle permissions, unavailable
  dependencies, target conflicts and uncertain saves.

### C04. Review outcomes and correction

- Read notes and distinguish reservation/request/time states, Pending hold expiry,
  rejection, cancellation and take-down.
- Cancel eligible request; obtain fresh review after relevant changes.
- **UNRESOLVED U01:** complete in-place rejected-request Edit/Resubmit workflow was
  not established. Validate supported replacement-submission procedure first.

<a id="reviewer"></a>
## 5. Reviewer and publisher

### R01. Review and decision

- Find correct request/author; inspect Media/pages/Layout/targets/window/live review.
- Approve/reject with useful notes; handle expired holds/stale eligibility; return
  decision to author. Approval does not establish playback.

### R02. Publish and recover partial success

- Publish Approved request or authorised Approve & Publish; review permitted
  aspect/letterboxing confirmation before publication.
- If approval saved but publication failed, reload and continue from Approved.
- Reconcile lost-response outcome before repeating action.

### R03. Confirm playback and take down

- Select each actual target; inspect Delivery, Now Playing, snapshot, heartbeat,
  active slots, publish/snapshot IDs, fresh screenshot and separate PoP.
- Distinguish assigned/applied/reported/physically visible; escalate contradictory
  evidence and hand physical check to technician.
- Confirm correct publication/audience, take down with optional reason and verify
  state/device convergence. Another eligible Schedule/default can become effective.

<a id="operations"></a>
## 6. Operations and emergency controller

### O01. Operational picture

- Interpret registered/online/long-offline, active assignment/applied/playback counts,
  Last Publish and freshness; distinguish missing scrape configuration from offline.
- Open available history views; escalate unavailable diagnostics.

### O02. Emergency takeover and clearing

- Choose ready Media/message, severity, authorised direct/Group/global scope,
  expiry/audit note and global confirmation where required.
- Verify actual takeover; clear with reason or observe expiry; confirm eligible content resumes.
- Handle denied scope, unsupported capability, failed activation and failed clearing.

### O03. Reports, audit and proof of play

- Choose Availability period; interpret known-time uptime, estimated outage,
  unknown time and Never seen.
- Inspect audit actors/actions; filter PoP by time/Screen/Media/completion.
- Export correct scope; snapshot PDF is independent of selected availability period.
- Explain independent permissions instead of assuming administrator-only access.

<a id="chat"></a>
## 7. Chat participant, conversation owner and moderator

### H01. Conversation and messaging basics

- Choose DM/closed group/open forum; discover permitted people and create/invite
  according to policy; open shared links and notification message/thread links.
- Send, recognise pending/failed outcomes, reply in thread or also-to-channel.
- Upload/select authorised ready attachments; distinguish staging/processing/ready;
  handle readable-but-not-shareable Media and preview received attachments.
- React, edit/delete where permitted, pin/unpin, bookmark and use available views.
- Check whether uncertain message arrived before explicit Retry.
- **UNRESOLVED U09:** actual response-loss/retry behavior requires two-session exercise.

### H02. Management, moderation and recovery

- Edit details/policies, view/remove eligible members; distinguish local/site roles.
- Apply/reverse mute/ban and expiry; archive/unarchive eligible conversations.
- Delete/request authorised restoration; explain DM restrictions and named-admin restore rule.
- Handle removed membership, withdrawn permission and disabled composer.
- **UNRESOLVED U10:** agree customer's standard chat policies and moderation owner.

<a id="live"></a>
## 8. Live workflow — enabled installations only

Include only when deployed Backend runtime, Media node, browser and players support
it. Source creation, scheduling and broadcasting are distinct stages.

### L01. Author/reviewer preparation

- Create Live Source with assigned presenter and permitted audio options.
- Schedule Live Event: fallback Presentation → prepare immutable fallback → capable
  targets → window → frozen review/consent → submit → approve/publish.
- Handle changed source/fallback/audience/window, failed preparation and uncertain
  review/submission using provided exact-retry/reload controls.

### L02. Presenter operation

- Sign in as assigned presenter; check window, eligibility and media/capacity preflight.
- Choose screen/window in native chooser → preview → explicitly Start.
- Handle cancellation, microphone denial/retry without microphone, stale eligibility
  and connection failures; distinguish preview/connecting/publication/receiver playback.
- Stop; resolve uncertain Start/Stop through provided retry; review a new explicit
  attempt where permitted. Explain administrator disable versus presenter Stop.

### L03. Receiver verification and faults

- Verify complete fallback readiness; inspect receiver/frame/audio reports and physical output.
- Verify live↔fallback; recognise missing/corrupt fallback and Content unavailable.
- Explain window end, authority expiry, emergency, network loss and restart after teardown.
- **UNRESOLVED U08:** customer capture/browser/OS/audio/fan-out and readiness acceptance.

<a id="support"></a>
## 9. Support handoff — everyone

- Identify responsible administrator/technician/reviewer/operations contact.
- Report object name/ID, intended action, observed state and timestamp.
- Distinguish confirmed failure and unknown outcome; supply approved screenshot or
  sanitised diagnostics and explain how recovery will be confirmed.
- **UNRESOLVED U11:** actual contacts, escalation ownership and evidence-sharing channel.

## Unresolved points checklist

Record owner, decision, date, exact build/configuration and evidence when closing.
Keep open if any required platform or meaningful branch is still unverified.

| Status | ID | Point | Required closure evidence |
| --- | --- | --- | --- |
| [ ] | U00 | Deployed baseline and access | Artifact/source IDs, effective roles and non-secret feature flags compared to audited baseline |
| [ ] | U01 | Rejected/stale/expired request correction | Supported correction/new-submission demonstration; reused versus new records identified |
| [ ] | U02 | Existing-device recovery wording | CMS generation/confirmation plus production player credential completion; agreed steps without nonexistent controls |
| [ ] | U03 | Temporary password first login | Verify forced-change behavior and supported password-change/help path |
| [ ] | U04 | Offline security policy | Approved policy and disconnect/reboot/reconnect evidence, including lease/lock/cache behavior |
| [ ] | U05 | Backup retention mismatch | Reconcile three-set UI label with 30-day sidecar requirement and actual retention; identify restore owner |
| [ ] | U06 | No eligible content appearance | Exact packaged-player observation; distinguish intentional no-content from missing/corrupt assigned content |
| [ ] | U07 | Supported platforms/kiosk setup | Browser/Windows/Ubuntu/session/display decisions and CA/install/autostart/sleep/input/reboot evidence |
| [ ] | U08 | Enabled live acceptance | Capture, Media join, receiver frame/audio, Stop/restart, fallback/fault and representative fan-out evidence |
| [ ] | U09 | Uncertain mutations | Controlled response-loss chat/publish/approve-publish checks with safe reconciliation/retry outcomes |
| [ ] | U10 | Chat policy | Agreed conversation/membership/attachment/moderation/archive/restore authority and owners |
| [ ] | U11 | Support escalation | Named contacts, approved diagnostics and evidence transfer route |

## Recording-readiness checklist

- [ ] Check actual per-role route/button visibility and backend permission outcomes.
- [ ] Demonstrate success, meaningful failure and recovery on frozen customer artifacts.
- [ ] Verify cross-person handoffs with separate accounts.
- [ ] Confirm timezone/expiry/grace/freshness labels and timing.
- [ ] Include supported Ubuntu/Windows device differences.
- [ ] Confirm physical playback separately from publish/delivery status.
- [ ] Omit unavailable live workflow from customer index until enabled and verified.
- [ ] Review all footage/example data for secrets and customer information.
- [ ] Add recording paths and review timestamps; retain unresolved limitations explicitly.

## Excluded features

No procedures for retired webpage rendering, API-key creation/authentication,
automatic webhook delivery, unexposed SSO, unused placeholder controls or live
recording. Re-audit before adding new capability; retained code/schema is not
proof of availability.

## Code navigation for future updates

Pointers below support the outline, not runtime approval.

| Area | Source starting points |
| --- | --- |
| Routes/access | [App.tsx](../../darshan-cms/src/App.tsx), [AuthenticatedAppShell.tsx](../../darshan-cms/src/AuthenticatedAppShell.tsx), [access.ts](../../darshan-cms/src/lib/access.ts) |
| Roles/ownership | [system-roles.ts](../../darshan-server/src/rbac/system-roles.ts), [ability](../../darshan-server/src/rbac/index.ts), [content ownership](../../darshan-server/src/rbac/content-ownership.ts) |
| Accounts/invitation | [Users.tsx](../../darshan-cms/src/pages/Users.tsx), [Operators.tsx](../../darshan-cms/src/pages/Operators.tsx), [ActivateInvitation.tsx](../../darshan-cms/src/pages/ActivateInvitation.tsx), [users-invite.ts](../../darshan-server/src/routes/users-invite.ts) |
| Screens/recovery | [Screens.tsx](../../darshan-cms/src/pages/Screens.tsx), [PairDeviceModal.tsx](../../darshan-cms/src/components/screens/PairDeviceModal.tsx), [ScreenDetailsModal.tsx](../../darshan-cms/src/components/screens/ScreenDetailsModal.tsx), [device-pairing.ts](../../darshan-server/src/routes/device-pairing.ts) |
| Authoring | [MediaLibrary.tsx](../../darshan-cms/src/pages/MediaLibrary.tsx), [LayoutEditor.tsx](../../darshan-cms/src/pages/LayoutEditor.tsx), [ScheduleCreator.tsx](../../darshan-cms/src/pages/ScheduleCreator.tsx), [scheduleAccess.ts](../../darshan-cms/src/lib/scheduleAccess.ts) |
| Review/publication | [ScheduleQueue.tsx](../../darshan-cms/src/pages/ScheduleQueue.tsx), [RequestDetailDrawer.tsx](../../darshan-cms/src/components/schedule/RequestDetailDrawer.tsx), [schedule-requests.ts](../../darshan-server/src/routes/schedule-requests.ts), [reservation-service.ts](../../darshan-server/src/services/scheduling/reservation-service.ts) |
| Emergency/evidence | [EmergencyTakeoverModal.tsx](../../darshan-cms/src/components/requests/EmergencyTakeoverModal.tsx), [emergency.ts](../../darshan-server/src/routes/emergency.ts), [metrics.ts](../../darshan-server/src/routes/metrics.ts), [screen-deletion-guard.ts](../../darshan-server/src/services/screen-deletion-guard.ts) |
| Settings/defaults/backup | [Settings.tsx](../../darshan-cms/src/pages/Settings.tsx), [DefaultMediaSection.tsx](../../darshan-cms/src/components/settings/DefaultMediaSection.tsx), [default-media.ts](../../darshan-server/src/utils/default-media.ts), [run-backup.sh](../../deploy/production/docker/backup/run-backup.sh) |
| Chat/notifications/reports | [Conversations.tsx](../../darshan-cms/src/pages/Conversations.tsx), [chat.ts](../../darshan-server/src/routes/chat.ts), [Notifications.tsx](../../darshan-cms/src/pages/Notifications.tsx), [Reports.tsx](../../darshan-cms/src/pages/Reports.tsx), [ProofOfPlay.tsx](../../darshan-cms/src/pages/ProofOfPlay.tsx), [screen-availability.ts](../../darshan-server/src/services/screen-availability.ts) |
| Live | [LiveBroadcasts.tsx](../../darshan-cms/src/pages/LiveBroadcasts.tsx), [LiveScheduleWizard.tsx](../../darshan-cms/src/components/live/LiveScheduleWizard.tsx), [LivePresenterPanel.tsx](../../darshan-cms/src/components/live/LivePresenterPanel.tsx), [live-runtime.ts](../../darshan-server/src/services/live-runtime.ts) |
| Player | [pairing.ts](../../darshan-player/src/renderer/pairing.ts), [index.html](../../darshan-player/src/renderer/index.html), [offline-security-policy.ts](../../darshan-player/src/common/offline-security-policy.ts), [runtime-mode.ts](../../darshan-player/src/main/runtime-mode.ts), [cli.ts](../../darshan-player/src/main/cli.ts), [operator-tools.ts](../../darshan-player/src/main/services/operator-tools.ts), [autostart.ts](../../darshan-player/src/main/services/autostart.ts) |
| CMS lock | [ProductionSecurityBoundary.tsx](../../darshan-cms/src/components/security/ProductionSecurityBoundary.tsx) |

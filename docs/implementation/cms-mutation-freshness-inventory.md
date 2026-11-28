# CMS mutation freshness caller inventory

Date: 2026-11-28. Baseline: a7ad077, branch codex/take-down-reliability. This is a source caller inventory, not a passing browser report. Status: current source caller audit and migration are recorded below; final workflow validation remains pending. The original 124 write entries are retained, with definition and caller locations refreshed from exact TypeScript property-access nodes after implementation. Each row enumerates an API write function and its current direct callers (hook and imperative). An unused API remains explicitly unconsumed. LIVE controller dependency injection and function-reference mutations require the supplemental rows below.

Policy for every business write: no automatic retry unless a documented idempotency token makes it safe; after commit cancel affected reads, patch only authoritative response fields, invalidate inactive dependents and await active refresh. Keep drafts/selection and distinguish saved/refresh failed. GET cancellation belongs to its React Query signal; transport must not deduplicate across signal owners. Permission checks remain route and record scoped.

Dependency sets (required target, not a claim all are implemented):

| Domain | Patch / dependencies / permission / browser case |
| --- | --- |
| screens, devicePairing | Returned matching Screen/display only; all list/detail/now-playing variants/status/availability/snapshot/delivery, overview, group/Default Media/creator pickers; current Screen/Group and pairing actions; CMS-FRESH-03/04/09/10/12 |
| scheduleRequests, schedules, scheduleReservations | Returned request/history only; Queue pages/counts/detail/reservations/device-schedule/group-member aliases, Screen playback and reports; current request or Schedule endpoint authority; CMS-FRESH-08/10/11/12/13/14 |
| media | Returned immutable media only; active/deleted lists, preview, all media/Branding/default/presentation/chat pickers, dashboard storage/reports; media/asset scope; CMS-FRESH-05 |
| settings | Canonical response and submitted draft revision only; settings bootstrap, clean forms, default targets/variants/priority, affected Screen playback and target pickers; setting section permission; CMS-FRESH-06/07 |
| users, roles, departments | Canonical matching record only; user/operator/invitation lists, roles/detail, department cards, presenter/member pickers, self-authorization and session on permission changes; current role/scope; CMS-FRESH-15 |
| layouts, presentations | Canonical matching entity only; list/detail/editor, creator pickers, reservation preflight/report dependencies; content scope; CMS-FRESH-15 |
| liveSessions, liveFallbacks, liveRuntime | Version/fingerprint-bound response only; source/detail/authoring/runtime/target reports; LIVE gate and presenter/admin scope unchanged; CMS-FRESH-15 plus LIVE regressions |
| chat, conversations | Sequenced canonical entity only; inbox/messages/thread/pins/bookmarks/members/unread/deleted/moderation; current conversation membership/moderation authority; existing chat suites plus CMS-FRESH-15 |
| auth, security | Session generation/Redux/self-authorization; no previous-session response publication; auth scope; CMS-FRESH-02/15 |
| notifications, apiKeys, webhooks, ssoConfig | Canonical matching row only; list/detail/count/test result and relevant settings; current module permissions; CMS-FRESH-15 |

For each row below the dependency set is the API domain file above; immediate patch remains canonical matching fields only and cancellation owner is the receiving query signal. Implementation and evidence checkpoints below qualify the original Not Tested baseline; no row alone constitutes browser or native proof. Exact property matching corrects the earlier prefix-search false positives (for example, screensApi.create is not a caller of screensApi.createGroup). Protocol-injected functions are listed separately.

| API write | Method | Definition | Direct callers |
| --- | --- | --- | --- |
| apiKeysApi.revoke | POST | src/api/domains/apiKeys.ts:15 | src/pages/ApiKeys.tsx:48 |
| authApi.login | POST | src/api/domains/auth.ts:11 | src/pages/Auth.tsx:64 |
| authApi.logout | POST | src/api/domains/auth.ts:24 | src/components/layout/AppHeader.tsx:71 |
| chatApi.restoreConversation | POST | src/api/domains/chat.ts:142 | src/components/chat/DeletedChatContentDialog.tsx:23 |
| chatApi.restoreMessage | POST | src/api/domains/chat.ts:143 | src/components/chat/DeletedChatContentDialog.tsx:29 |
| chatApi.createDm | POST | src/api/domains/chat.ts:144 | src/hooks/chat/useChatQueries.ts:513 |
| chatApi.createConversation | POST | src/api/domains/chat.ts:151 | src/hooks/chat/useChatQueries.ts:530 |
| chatApi.createShareLink | POST | src/api/domains/chat.ts:172 | src/hooks/chat/useChatQueries.ts:523 |
| chatApi.sendMessage | POST | src/api/domains/chat.ts:194 | src/hooks/chat/useChatQueries.ts:309 |
| chatApi.editMessage | PATCH | src/api/domains/chat.ts:217 | src/hooks/chat/useChatQueries.ts:353 |
| chatApi.deleteMessage | DELETE | src/api/domains/chat.ts:224 | src/hooks/chat/useChatQueries.ts:368 |
| chatApi.reactToMessage | POST | src/api/domains/chat.ts:230 | src/hooks/chat/useChatQueries.ts:393 |
| chatApi.pinMessage | POST | src/api/domains/chat.ts:237 | src/hooks/chat/useChatQueries.ts:412 |
| chatApi.unpinMessage | POST | src/api/domains/chat.ts:243 | src/hooks/chat/useChatQueries.ts:431 |
| chatApi.createBookmark | POST | src/api/domains/chat.ts:256 | src/hooks/chat/useChatQueries.ts:461 |
| chatApi.deleteBookmark | DELETE | src/api/domains/chat.ts:270 | src/hooks/chat/useChatQueries.ts:485 |
| chatApi.markRead | POST | src/api/domains/chat.ts:276 | src/hooks/chat/useChatQueries.ts:502 |
| chatApi.inviteMembers | POST | src/api/domains/chat.ts:283 | src/hooks/chat/useChatQueries.ts:542 |
| chatApi.removeMember | POST | src/api/domains/chat.ts:290 | src/hooks/chat/useChatQueries.ts:554 |
| chatApi.updateConversation | PATCH | src/api/domains/chat.ts:304 | src/hooks/chat/useChatQueries.ts:580 |
| chatApi.patchConversationSettings | PATCH | src/api/domains/chat.ts:311 | src/hooks/chat/useChatQueries.ts:605 |
| chatApi.archiveConversation | POST | src/api/domains/chat.ts:318 | src/hooks/chat/useChatQueries.ts:616 |
| chatApi.unarchiveConversation | POST | src/api/domains/chat.ts:324 | src/hooks/chat/useChatQueries.ts:627 |
| chatApi.deleteConversation | DELETE | src/api/domains/chat.ts:330 | src/hooks/chat/useChatQueries.ts:638 |
| chatApi.moderateConversation | POST | src/api/domains/chat.ts:336 | src/hooks/chat/useChatQueries.ts:655 |
| conversationsApi.start | POST | src/api/domains/conversations.ts:6 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| conversationsApi.sendMessage | POST | src/api/domains/conversations.ts:26 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| conversationsApi.markRead | POST | src/api/domains/conversations.ts:36 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| departmentsApi.create | POST | src/api/domains/departments.ts:48 | src/pages/Departments.tsx:69 |
| departmentsApi.update | PATCH | src/api/domains/departments.ts:62 | src/pages/Departments.tsx:69 |
| departmentsApi.remove | DELETE | src/api/domains/departments.ts:69 | src/pages/Departments.tsx:81 |
| devicePairingApi.generate | POST | src/api/domains/devicePairing.ts:15 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| devicePairingApi.complete | POST | src/api/domains/devicePairing.ts:23 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| devicePairingApi.revoke | POST | src/api/domains/devicePairing.ts:72 | src/pages/Screens.tsx:241<br>src/components/screens/PairingHealthPanel.tsx:133 |
| devicePairingApi.startRecovery | POST | src/api/domains/devicePairing.ts:79 | src/components/screens/PairDeviceModal.tsx:86 |
| devicePairingApi.request | POST | src/api/domains/devicePairing.ts:98 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| devicePairingApi.confirm | POST | src/api/domains/devicePairing.ts:106 | src/components/screens/PairDeviceModal.tsx:70 |
| deviceTelemetryApi.heartbeat | POST | src/api/domains/deviceTelemetry.ts:6 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| deviceTelemetryApi.proofOfPlay | POST | src/api/domains/deviceTelemetry.ts:13 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| deviceTelemetryApi.screenshot | POST | src/api/domains/deviceTelemetry.ts:20 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| deviceTelemetryApi.ackCommand | POST | src/api/domains/deviceTelemetry.ts:33 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| emergencyApi.trigger | POST | src/api/domains/emergency.ts:19 | src/components/requests/EmergencyTakeoverModal.tsx:187 |
| emergencyApi.clear | POST | src/api/domains/emergency.ts:34 | src/components/requests/EmergencyTakeoverModal.tsx:206 |
| layoutsApi.create | POST | src/api/domains/layouts.ts:13 | src/pages/LayoutEditor.tsx:281 |
| layoutsApi.update | PATCH | src/api/domains/layouts.ts:19 | src/pages/LayoutEditor.tsx:281 |
| layoutsApi.remove | DELETE | src/api/domains/layouts.ts:31 | src/pages/Layouts.tsx:140 |
| liveFallbacksApi.prepare | POST | src/api/domains/liveFallbacks.ts:7 | src/components/live/LiveScheduleWizard.tsx:92 |
| liveFallbacksApi.reviewDraft | POST | src/api/domains/liveFallbacks.ts:13 | src/components/live/LiveScheduleWizard.tsx:103 |
| liveFallbacksApi.submitDraft | POST | src/api/domains/liveFallbacks.ts:16 | src/components/live/LiveScheduleWizard.tsx:144 |
| liveRuntimeApi.epoch | POST | src/api/domains/liveRuntime.ts:55 | src/components/live/LiveRuntimeOccurrences.tsx:36<br>src/components/live/LiveRuntimeOccurrences.tsx:55<br>src/components/live/LiveRuntimeOccurrences.tsx:111 |
| liveRuntimeApi.createPresenterAdmission | POST | src/api/domains/liveRuntime.ts:80 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| liveRuntimeApi.observe | POST | src/api/domains/liveRuntime.ts:86 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| liveSessionsApi.create | POST | src/api/domains/liveSessions.ts:9 | src/pages/LiveBroadcasts.tsx:93 |
| liveSessionsApi.update | PATCH | src/api/domains/liveSessions.ts:11 | src/pages/LiveBroadcasts.tsx:93 |
| liveSessionsApi.remove | DELETE | src/api/domains/liveSessions.ts:13 | src/pages/LiveBroadcasts.tsx:94 |
| mediaApi.createMetadata | POST | src/api/domains/media.ts:100 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| mediaApi.presignUpload | POST | src/api/domains/media.ts:107 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| mediaApi.createUploadSession | POST | src/api/domains/media.ts:114 | src/lib/mediaUploadFlow.ts:289 |
| mediaApi.presignUploadParts | POST | src/api/domains/media.ts:131 | src/lib/mediaUploadFlow.ts:332<br>src/lib/mediaUploadFlow.ts:353 |
| mediaApi.completeUploadSession | POST | src/api/domains/media.ts:139 | src/lib/mediaUploadFlow.ts:474 |
| mediaApi.abortUploadSession | DELETE | src/api/domains/media.ts:150 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| mediaApi.complete | POST | src/api/domains/media.ts:157 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| mediaApi.restore | POST | src/api/domains/media.ts:182 | src/pages/MediaLibrary.tsx:173 |
| mediaApi.remove | DELETE | src/api/domains/media.ts:183 | src/pages/Dashboard.tsx:206<br>src/pages/MediaLibrary.tsx:260 |
| notificationsApi.markRead | POST | src/api/domains/notifications.ts:26 | src/pages/Notifications.tsx:78<br>src/pages/Notifications.tsx:99 |
| notificationsApi.markAllRead | POST | src/api/domains/notifications.ts:32 | src/pages/Notifications.tsx:84 |
| notificationsApi.remove | DELETE | src/api/domains/notifications.ts:45 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| presentationsApi.create | POST | src/api/domains/presentations.ts:14 | src/pages/ScheduleCreator.tsx:324 |
| presentationsApi.update | PATCH | src/api/domains/presentations.ts:43 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| presentationsApi.remove | DELETE | src/api/domains/presentations.ts:50 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| presentationsApi.createSlot | POST | src/api/domains/presentations.ts:56 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| presentationsApi.replaceSlots | PUT | src/api/domains/presentations.ts:63 | src/pages/ScheduleCreator.tsx:336 |
| rolesApi.create | POST | src/api/domains/roles.ts:44 | src/hooks/useRolesApi.ts:40 |
| rolesApi.update | PUT | src/api/domains/roles.ts:58 | src/hooks/useRolesApi.ts:57 |
| rolesApi.remove | DELETE | src/api/domains/roles.ts:65 | src/hooks/useRolesApi.ts:73 |
| scheduleRequestsApi.approve | POST | src/api/domains/scheduleRequests.ts:28 | src/components/schedule/RequestDetailDrawer.tsx:225<br>src/components/schedule/RequestDetailDrawer.tsx:316 |
| scheduleRequestsApi.publish | POST | src/api/domains/scheduleRequests.ts:34 | src/components/schedule/RequestDetailDrawer.tsx:290<br>src/components/schedule/RequestDetailDrawer.tsx:316 |
| scheduleRequestsApi.reject | POST | src/api/domains/scheduleRequests.ts:40 | src/components/schedule/RequestDetailDrawer.tsx:248 |
| scheduleRequestsApi.cancel | POST | src/api/domains/scheduleRequests.ts:46 | src/components/schedule/RequestDetailDrawer.tsx:270 |
| scheduleRequestsApi.takeDown | POST | src/api/domains/scheduleRequests.ts:51 | src/components/schedule/RequestDetailDrawer.tsx:352 |
| scheduleRequestsApi.create | POST | src/api/domains/scheduleRequests.ts:57 | src/pages/ScheduleCreator.tsx:370 |
| scheduleReservationsApi.preview | POST | src/api/domains/scheduleReservations.ts:9 | src/pages/ScheduleCreator.tsx:189 |
| schedulesApi.create | POST | src/api/domains/schedules.ts:25 | src/pages/ScheduleCreator.tsx:352 |
| schedulesApi.update | PATCH | src/api/domains/schedules.ts:38 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| schedulesApi.publish | POST | src/api/domains/schedules.ts:52 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| schedulesApi.displayPreflight | POST | src/api/domains/schedules.ts:63 | src/components/schedule/RequestDetailDrawer.tsx:434<br>src/components/schedule/RequestDetailDrawer.tsx:461 |
| schedulesApi.livePreflight | POST | src/api/domains/schedules.ts:70 | src/lib/liveRequestReview.ts:36 |
| schedulesApi.takeDownPublish | POST | src/api/domains/schedules.ts:79 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| schedulesApi.updateTarget | PATCH | src/api/domains/schedules.ts:92 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| schedulesApi.remove | DELETE | src/api/domains/schedules.ts:103 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| schedulesApi.createItem | POST | src/api/domains/schedules.ts:109 | src/pages/ScheduleCreator.tsx:361 |
| screensApi.create | POST | src/api/domains/screens.ts:71 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| screensApi.update | PATCH | src/api/domains/screens.ts:78 | src/components/screens/ScreenDetailsModal.tsx:259 |
| screensApi.remove | DELETE | src/api/domains/screens.ts:85 | src/pages/Screens.tsx:219 |
| screensApi.triggerScreenshot | POST | src/api/domains/screens.ts:169 | src/components/screens/ScreenDetailsModal.tsx:272 |
| screensApi.setDisplaySelection | PUT | src/api/domains/screens.ts:183 | src/components/screens/ScreenDetailsModal.tsx:286 |
| screensApi.createGroup | POST | src/api/domains/screens.ts:202 | src/components/screens/CreateGroupModal.tsx:41 |
| screensApi.updateGroup | PATCH | src/api/domains/screens.ts:248 | src/components/screens/UpdateGroupModal.tsx:54 |
| screensApi.removeGroup | DELETE | src/api/domains/screens.ts:255 | src/pages/Screens.tsx:229<br>src/components/screens/UpdateGroupModal.tsx:66 |
| securityApi.reportClientEvent | POST | src/api/domains/security.ts:10 | src/components/security/ProductionSecurityBoundary.tsx:91 |
| settingsApi.upsert | POST | src/api/domains/settings.ts:25 | No exact property-reference caller in current source; protocol injection reviewed separately below |
| settingsApi.updateGeneral | PUT | src/api/domains/settings.ts:39 | src/hooks/useSettingsApi.ts:62 |
| settingsApi.updateBranding | PUT | src/api/domains/settings.ts:53 | src/hooks/useSettingsApi.ts:84 |
| settingsApi.updateSecurity | PUT | src/api/domains/settings.ts:67 | src/hooks/useSettingsApi.ts:103 |
| settingsApi.updateAppearance | PUT | src/api/domains/settings.ts:81 | src/hooks/useSettingsApi.ts:122 |
| settingsApi.updateBackups | PUT | src/api/domains/settings.ts:95 | src/hooks/useSettingsApi.ts:141 |
| settingsApi.runBackup | POST | src/api/domains/settings.ts:102 | src/hooks/useSettingsApi.ts:163 |
| settingsApi.deleteBackupRun | DELETE | src/api/domains/settings.ts:109 | src/hooks/useSettingsApi.ts:187 |
| settingsApi.updateDefaultMedia | PUT | src/api/domains/settings.ts:137 | src/hooks/useSettingsApi.ts:244 |
| settingsApi.updateDefaultMediaVariants | PUT | src/api/domains/settings.ts:151 | src/hooks/useSettingsApi.ts:276 |
| settingsApi.updateDefaultMediaTargets | PUT | src/api/domains/settings.ts:165 | src/hooks/useSettingsApi.ts:323 |
| ssoApi.upsert | POST | src/api/domains/ssoConfig.ts:11 | src/pages/SsoConfig.tsx:86 |
| ssoApi.deactivate | POST | src/api/domains/ssoConfig.ts:27 | src/pages/SsoConfig.tsx:120 |
| usersApi.create | POST | src/api/domains/users.ts:54 | src/hooks/useUsersApi.ts:74<br>src/pages/Operators.tsx:133 |
| usersApi.invite | POST | src/api/domains/users.ts:61 | src/hooks/useUsersApi.ts:100 |
| usersApi.reissueInvite | POST | src/api/domains/users.ts:68 | src/pages/Users.tsx:81 |
| usersApi.activate | POST | src/api/domains/users.ts:87 | src/pages/ActivateInvitation.tsx:35 |
| usersApi.resetPassword | POST | src/api/domains/users.ts:94 | src/pages/Operators.tsx:154 |
| usersApi.update | PATCH | src/api/domains/users.ts:126 | src/hooks/useUsersApi.ts:127<br>src/pages/Operators.tsx:120<br>src/pages/Operators.tsx:163 |
| usersApi.remove | DELETE | src/api/domains/users.ts:133 | src/hooks/useUsersApi.ts:148<br>src/pages/Operators.tsx:144 |
| webhooksApi.create | POST | src/api/domains/webhooks.ts:14 | src/pages/Webhooks.tsx:69 |
| webhooksApi.update | PATCH | src/api/domains/webhooks.ts:30 | src/pages/Webhooks.tsx:88 |
| webhooksApi.remove | DELETE | src/api/domains/webhooks.ts:37 | src/pages/Webhooks.tsx:94 |
| webhooksApi.test | POST | src/api/domains/webhooks.ts:43 | src/pages/Webhooks.tsx:79 |

Supplemental imperative/reference entry points to verify: `useSettingsMutation` (general/branding/security/appearance/backups); `useUsersApi` (create/invite/update/remove), Users reissue invitation; Departments remove; ApiKeys revoke; Webhooks create/test/remove; RequestDetailDrawer cancel; MediaLibrary restore; DeletedChatContentDialog restoreConversation/restoreMessage. `mediaUploadFlow` creates/presigns/completes upload sessions before the business media-ready change; preflight, URL signing and security-event POSTs do not justify global query invalidation. `livePresenterController` injected API writes start/stop/observe/admission/epoch; `LiveRuntimeOccurrences` invokes `executeLiveAdminIntent` for enable/stop. Login/logout and invitation activation are separate session transitions. No profile update endpoint or Profile page exists in this baseline; do not invent a profile mutation.

Refresh cancellation is currently being migrated: Screen detail/list/summary and Dashboard overview/timeline/card reads forward signals. Most other baseline query functions still omit them. Runtime unversioned Screen socket hints now schedule bounded REST reconciliation instead of patching data whose authority cannot be ordered. Required follow-up: complete every caller dependency/retry audit, all signal forwarding, shared mutation effects, form baselines and single-SPA browser journeys before CMS-FRESH-15 can pass.

Implementation delta (source inventory above remains baseline evidence): `playbackTransitionsApi.reconcile` is a new business write called by `WithdrawalProgress`. It uses explicit backend operation scope and `allowed_actions`; no automatic retry. Its canonical result is repair generation only, never player application. A pending actor/operation Idempotency-Key persists in sessionStorage through uncertainty/navigation; successful response refreshes operation list/detail and resets target paging. Browser cases: Queue withdrawal evidence/lost repair identity, repair permission and truthful authority response.

Core migration status: `applyMutationEffects` now owns explicit cancellation/canonical exact-key patch/active refetch/inactive stale handling for Screen rename/delete, Group create/update/delete, request lifecycle/creation, generic Settings and DefaultMedia saves. Core Screens/Groups/Settings/request/device-schedule GET query consumers forward signals. Remaining domains/callers, form-draft review and full browser matrix stay pending; CMS-FRESH-15 is not complete.

Subsequent caller migration: User create/update/delete and invitation create/reissue, imperative Operators create/update/delete/activate, Role create/update/delete, and Department create/update/delete now use explicit shared domain effects. Membership/user changes refresh paginated users, department aliases and the chat user pickers/directory; role/member writes refresh the current actor's backend authorization evidence. All read scopes and enabled conditions remain in their existing owners. User/invitation/role/department list and detail APIs and current query consumers forward cancellation. Reset-password returns a one-time credential and has no roster field dependency; it retains its explicit no-auto-retry behavior through `useSafeMutation`, rather than fabricating a roster patch. Invitation activation remains a separate session transition.

Initial form reconciliation coverage: Settings General/Branding/Security/Appearance/Backups use clean/dirty field baselines and exact submitted snapshots. Browser regressions cover canonical normalization, typing after submit, background refresh with clean-field adoption, and explicit-null Branding clear. Subsequent form review and evidence are recorded below; this is not a blanket dirty-form claim.

## Current caller audit disposition

| Caller family | Current source disposition |
| --- | --- |
| Screen metadata/delete, display selection, screenshot request; Pairing confirm/recovery/revoke, including Pairing Health | Shared explicit effects; exact canonical Screen/display state only, no fabricated list rows/counts; list/detail/status/pairing/target aliases cancel and refresh. Pairing request/code generation never implies player completion. |
| Group create/update/delete | Shared group effects include detail, available-screen, creator/group-member and Default Media aliases. Dirty metadata and membership selection use server baselines; pending submission locks editable controls. |
| Queue lifecycle and partial ScheduleCreator presentation/slot/schedule/item writes | Shared domain effects. POST reservation/display/LIVE preflights are read-like validations and do not invalidate write dependencies. Queue socket hints use the shared bounded, serialized REST owner for counts/list and device/group snapshot aliases. |
| Settings/defaults/priority/backup | Shared effects; canonical null is retained. Dirty baselines cover all Settings sections and priority records; revision conflicts retain operator values and refresh current revision without automatic resubmission. Backup queue/delete refresh history, without claiming a queued job is finished. |
| User/Invitation/Operator/Role/Department | Shared effects, including the separately named `department-operators` alias and current backend self-authorization. User/Operator/Role/Department forms adopt clean current fields and preserve dirty fields; owner changes reset the correct form. Pending forms lock controls while submitting. |
| Layout and Presentation | Layout list/editor and creator aliases refresh after commit. Layout preserves post-submit typing, retains dirty geometry/history, and binds a created resource ID so a later save updates it rather than duplicating it. Presentation create/replace slots are migrated; unused update/remove/createSlot APIs remain unconsumed. |
| Media upload/restore/delete | Shared media dependencies include dashboard storage/reports, Branding/default/presentation/chat pickers. Upload completion is handled by every actual consumer: MediaLibrary, BrandingAssetField, chat AttachmentPicker and Composer. Upload-session identity, multipart signing and retry rules remain in the existing upload controller; signing POSTs are not generic business writes. |
| LIVE source/authoring/admin runtime | Source writes, preparation canonical reads, final request submission and admin occurrence reconciliation use explicit effects. The source editor intentionally preserves its loaded optimistic revision until explicit reload; silently adopting another revision would defeat its conflict fence. The existing draft journal and presenter controller own request/epoch/admission/start/stop/observation identities and local capture cleanup; they are not global-cache POST effects. |
| Chat business mutations | Explicit cancellation precedes existing sequenced canonical message/thread or pin/bookmark patches, then active REST refetch/inactive stale handling. Read marks refresh inbox only. Conversation/member/settings/archive/moderation and deleted-content restore use their own dependency sets; share-link creation returns an ephemeral link and has no row/count patch. All mutation hooks explicitly disable automatic retry. Mutable socket bodies now become bounded REST hints. Reconnect catch-up uses registered QueryClient reads/signals and its own dependency prefix, so successful writes cancel obsolete catch-up before it can restore removed rows. Existing cached canonical message bodies are not overwritten by catch-up. |
| Notification/admin integration | Notification writes refresh list/count; unversioned count hints reconcile through bounded REST. API-key revoke and Webhook CRUD/Test refresh their module reads. SSO save/deactivate has canonical null and dirty-draft handling; SsoConfig is currently an unmounted page (`rg SsoConfig src` has no router import), so source presence is not a demonstrated browser route. |
| Auth and security | Login/logout/invitation activation retain the existing session transition and stale-session response fence; session isolation unit checks cover account replacement and logout. Client security-event POSTs have no business cache effects. Production inspection guards remain unchanged. |
| Unconsumed/legacy APIs | Exact current references identify unused legacy conversations, device telemetry CMS methods, Screen create, generic Settings upsert, several direct Schedule/Publish and Presentation methods, notification delete, metadata-only media creation and abort-upload methods. No hidden UI caller or new route was invented. LIVE runtime functions passed by dependency injection are governed by the presenter controller even when there is no direct dotted caller. |

Evidence is checkpoint-specific in `take-down-cms-progress.md`. Current code migration is broader than the first core checkpoint, but CMS-FRESH-15 is not marked passed solely because callers are inventoried or a shared helper exists. Real backend/Windows/native and opt-in external chat journeys remain separate from mocked browser tests. Chat stale-edit/pin/catch-up regressions changed from three failures to green; the affected 60-case browser follow-up passed, including every previously failing Group edit path and the Dashboard/Layout/media adjunct suites. Final unit/build/static comparison results are recorded in the progress file. Shared effects also fence session changes across awaited cancellation before publishing canonical data.

## Write ownership and exact inspector dependencies

The entry-time effects fence alone was insufficient: an API result can already be fulfilled when a MutationCache callback switches accounts before the component's onSuccess runs. All direct mutation hook owners, including `useSafeMutation`, now use `useSessionMutation`. Its immutable invocation envelope captures the generation before asynchronous onMutate/cache callbacks; mutation execution, fulfilled results, option callbacks, per-call callbacks and exposed observer data remain owned by that generation. Direct async Layout/creator/LIVE/upload/notification effects carry an `expectedGeneration` captured before their awaited work. The effects helper checks it before touching the new account's reads and again after cancellation. Existing API transport fences are retained. Actual QueryClient/MutationObserver tests exercise both callback boundaries and preserve unchanged API variables/user context.

| Mutation family | Exact dependent inspector/cache families |
| --- | --- |
| Common playback authority: Screen, pairing, Group, schedule/request, default media, Emergency, LIVE admin runtime | `screens/list`, `screens/summary`, `screens/overview`, `screens/schedule-timeline`, `screens/now-playing`, `screens/snapshot`, `screens/delivery-status`; **separate** `screen`, `screen-status`, `screen-availability`; `device-schedule`, `schedule-reservations`, Dashboard all-screen overview and schedule group-member snapshots. All active variants cancel/refetch; inactive variants become stale without fabricated rows/totals. |
| Screen/display-selection and pairing only | Additional `screen-display-state` and their own Group/default-screen/pairing dependencies. Display selection/profile is a separately persisted row: backend `getScreenDisplayState` reads `ensureState`, without joining schedule/default/Emergency state. It is not treated as a default-media or Group playback dependency. |
| Group | Additional `screen-groups` (including the real `available-screens` child factory), the matching `screen-group` detail and Default Media group picker. |
| Default media | Additional default setting/variants/targets, including nested target pickers. |
| Schedule/request | Additional Queue/detail/schedules/reports/withdrawal operation evidence. |
| Screenshot request | Only snapshot, now-playing/preview, overview/list preview and command delivery status; no unrelated metadata/availability/display/cache-history fetch. |
| Media-cache report history | Excluded from ordinary playback dependency refresh; it is telemetry history, not a canonical write response. A composed socket-off inspector regression verifies active detail/status/availability refresh, inactive filtered-list staleness with unchanged totals, and an unrelated active cache-report observer remaining untouched. |

Dependency roots are collapsed using TanStack's actual `partialMatchKey` semantics. A family and its canonical detail key therefore do not invalidate twice and cancel their own new GET; an actual observer regression reproduced that duplicate request before correction.

Real-backend qualification added after product checkpoint `5150f5a`: `tests/real-backend-withdrawal.e2e.spec.ts`, run through `scripts/run-real-backend-withdrawal.mjs`, passed1/1 with75 current migrations on a disposable random goal-owned test database. This proves the one Take Down→durable pending evidence→repair/same-key replay→Dashboard/Queue SPA reopen path plus historical no-ledger unknown evidence against actual HTTP/JWT/session/CSRF and PostgreSQL, with no business network mocks. Ordinary authority is explicitly unconfigured and no native player is attached. Socket-denied Screen REST and lost-response retry are not newly qualified by this path. It does not replace the remaining full CMS-FRESH-15 journey evidence; exact transcript/boundaries are recorded in `take-down-cms-progress.md`.


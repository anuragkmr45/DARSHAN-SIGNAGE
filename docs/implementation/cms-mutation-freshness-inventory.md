# CMS mutation freshness caller inventory

Date: 2026-11-28. Baseline: a7ad077, branch codex/take-down-reliability. This is a source caller inventory, not a passing browser report. Status: migration and workflow validation remain pending. Each row enumerates an API write function and its direct callers (hook and imperative). An unused API remains explicitly unconsumed. LIVE controller dependency injection and function-reference mutations require the supplemental rows below.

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

For each row below the dependency set is the API domain file above; immediate patch remains canonical matching fields only, cancellation owner is the receiving query signal, retry is disabled/explicit-idempotency only, and browser status is Not Tested. Existing caller retry/effects must be audited during loop 6; this table is not a waiver for a missing implementation.

| API write | Method | Definition | Direct callers |
| --- | --- | --- | --- |
| apiKeysApi.revoke | POST | src/api/domains/apiKeys.ts:12 | src/pages/ApiKeys.tsx:46 |
| authApi.login | POST | src/api/domains/auth.ts:10 | src/pages/Auth.tsx:64 |
| authApi.logout | POST | src/api/domains/auth.ts:22 | src/components/layout/AppHeader.tsx:71 |
| chatApi.restoreConversation | POST | src/api/domains/chat.ts:140 | src/components/chat/DeletedChatContentDialog.tsx:16 |
| chatApi.restoreMessage | POST | src/api/domains/chat.ts:141 | src/components/chat/DeletedChatContentDialog.tsx:21 |
| chatApi.createDm | POST | src/api/domains/chat.ts:142 | src/hooks/chat/useChatQueries.ts:478 |
| chatApi.createConversation | POST | src/api/domains/chat.ts:148 | src/hooks/chat/useChatQueries.ts:493 |
| chatApi.createShareLink | POST | src/api/domains/chat.ts:167 | src/hooks/chat/useChatQueries.ts:487 |
| chatApi.sendMessage | POST | src/api/domains/chat.ts:189 | src/hooks/chat/useChatQueries.ts:302 |
| chatApi.editMessage | PATCH | src/api/domains/chat.ts:212 | src/hooks/chat/useChatQueries.ts:344 |
| chatApi.deleteMessage | DELETE | src/api/domains/chat.ts:219 | src/hooks/chat/useChatQueries.ts:356 |
| chatApi.reactToMessage | POST | src/api/domains/chat.ts:225 | src/hooks/chat/useChatQueries.ts:378 |
| chatApi.pinMessage | POST | src/api/domains/chat.ts:232 | src/hooks/chat/useChatQueries.ts:393 |
| chatApi.unpinMessage | POST | src/api/domains/chat.ts:238 | src/hooks/chat/useChatQueries.ts:408 |
| chatApi.createBookmark | POST | src/api/domains/chat.ts:250 | src/hooks/chat/useChatQueries.ts:434 |
| chatApi.deleteBookmark | DELETE | src/api/domains/chat.ts:263 | src/hooks/chat/useChatQueries.ts:454 |
| chatApi.markRead | POST | src/api/domains/chat.ts:269 | src/hooks/chat/useChatQueries.ts:468 |
| chatApi.inviteMembers | POST | src/api/domains/chat.ts:276 | src/hooks/chat/useChatQueries.ts:504 |
| chatApi.removeMember | POST | src/api/domains/chat.ts:283 | src/hooks/chat/useChatQueries.ts:516 |
| chatApi.updateConversation | PATCH | src/api/domains/chat.ts:296 | src/hooks/chat/useChatQueries.ts:542 |
| chatApi.patchConversationSettings | PATCH | src/api/domains/chat.ts:303 | src/hooks/chat/useChatQueries.ts:566 |
| chatApi.archiveConversation | POST | src/api/domains/chat.ts:310 | src/hooks/chat/useChatQueries.ts:576 |
| chatApi.unarchiveConversation | POST | src/api/domains/chat.ts:316 | src/hooks/chat/useChatQueries.ts:586 |
| chatApi.deleteConversation | DELETE | src/api/domains/chat.ts:322 | src/hooks/chat/useChatQueries.ts:596 |
| chatApi.moderateConversation | POST | src/api/domains/chat.ts:328 | src/hooks/chat/useChatQueries.ts:612 |
| conversationsApi.start | POST | src/api/domains/conversations.ts:5 | No direct dotted caller; check function reference / API not consumed |
| conversationsApi.sendMessage | POST | src/api/domains/conversations.ts:24 | No direct dotted caller; check function reference / API not consumed |
| conversationsApi.markRead | POST | src/api/domains/conversations.ts:34 | No direct dotted caller; check function reference / API not consumed |
| departmentsApi.create | POST | src/api/domains/departments.ts:45 | src/pages/Departments.tsx:66 |
| departmentsApi.update | PATCH | src/api/domains/departments.ts:58 | src/pages/Departments.tsx:66 |
| departmentsApi.remove | DELETE | src/api/domains/departments.ts:65 | src/pages/Departments.tsx:77 |
| devicePairingApi.generate | POST | src/api/domains/devicePairing.ts:13 | No direct dotted caller; check function reference / API not consumed |
| devicePairingApi.complete | POST | src/api/domains/devicePairing.ts:20 | No direct dotted caller; check function reference / API not consumed |
| devicePairingApi.revoke | POST | src/api/domains/devicePairing.ts:66 | src/components/screens/PairingHealthPanel.tsx:132<br>src/pages/Screens.tsx:243 |
| devicePairingApi.startRecovery | POST | src/api/domains/devicePairing.ts:73 | src/components/screens/PairDeviceModal.tsx:88 |
| devicePairingApi.request | POST | src/api/domains/devicePairing.ts:91 | No direct dotted caller; check function reference / API not consumed |
| devicePairingApi.confirm | POST | src/api/domains/devicePairing.ts:99 | src/components/screens/PairDeviceModal.tsx:70 |
| deviceTelemetryApi.heartbeat | POST | src/api/domains/deviceTelemetry.ts:5 | No direct dotted caller; check function reference / API not consumed |
| deviceTelemetryApi.proofOfPlay | POST | src/api/domains/deviceTelemetry.ts:11 | No direct dotted caller; check function reference / API not consumed |
| deviceTelemetryApi.screenshot | POST | src/api/domains/deviceTelemetry.ts:18 | No direct dotted caller; check function reference / API not consumed |
| deviceTelemetryApi.ackCommand | POST | src/api/domains/deviceTelemetry.ts:31 | No direct dotted caller; check function reference / API not consumed |
| emergencyApi.trigger | POST | src/api/domains/emergency.ts:18 | src/components/requests/EmergencyTakeoverModal.tsx:187 |
| emergencyApi.clear | POST | src/api/domains/emergency.ts:31 | src/components/requests/EmergencyTakeoverModal.tsx:205 |
| layoutsApi.create | POST | src/api/domains/layouts.ts:11 | src/pages/LayoutEditor.tsx:267 |
| layoutsApi.update | PATCH | src/api/domains/layouts.ts:17 | src/pages/LayoutEditor.tsx:267 |
| layoutsApi.remove | DELETE | src/api/domains/layouts.ts:28 | src/pages/Layouts.tsx:138 |
| liveFallbacksApi.prepare | POST | src/api/domains/liveFallbacks.ts:6 | src/components/live/LiveScheduleWizard.tsx:90 |
| liveFallbacksApi.reviewDraft | POST | src/api/domains/liveFallbacks.ts:12 | src/components/live/LiveScheduleWizard.tsx:100 |
| liveFallbacksApi.submitDraft | POST | src/api/domains/liveFallbacks.ts:15 | src/components/live/LiveScheduleWizard.tsx:141 |
| liveRuntimeApi.epoch | POST | src/api/domains/liveRuntime.ts:54 | src/components/live/LiveRuntimeOccurrences.tsx:34<br>src/components/live/LiveRuntimeOccurrences.tsx:53<br>src/components/live/LiveRuntimeOccurrences.tsx:102 |
| liveRuntimeApi.createPresenterAdmission | POST | src/api/domains/liveRuntime.ts:79 | No direct dotted caller; check function reference / API not consumed |
| liveRuntimeApi.observe | POST | src/api/domains/liveRuntime.ts:85 | No direct dotted caller; check function reference / API not consumed |
| liveSessionsApi.create | POST | src/api/domains/liveSessions.ts:8 | src/pages/LiveBroadcasts.tsx:93 |
| liveSessionsApi.update | PATCH | src/api/domains/liveSessions.ts:10 | src/pages/LiveBroadcasts.tsx:93 |
| liveSessionsApi.remove | DELETE | src/api/domains/liveSessions.ts:12 | src/pages/LiveBroadcasts.tsx:94 |
| mediaApi.createMetadata | POST | src/api/domains/media.ts:96 | No direct dotted caller; check function reference / API not consumed |
| mediaApi.presignUpload | POST | src/api/domains/media.ts:104 | src/lib/mediaUploadFlow.ts:330<br>src/lib/mediaUploadFlow.ts:332<br>src/lib/mediaUploadFlow.ts:353 |
| mediaApi.createUploadSession | POST | src/api/domains/media.ts:111 | src/lib/mediaUploadFlow.ts:289 |
| mediaApi.presignUploadParts | POST | src/api/domains/media.ts:127 | src/lib/mediaUploadFlow.ts:330<br>src/lib/mediaUploadFlow.ts:332<br>src/lib/mediaUploadFlow.ts:353 |
| mediaApi.completeUploadSession | POST | src/api/domains/media.ts:135 | src/lib/mediaUploadFlow.ts:474 |
| mediaApi.abortUploadSession | DELETE | src/api/domains/media.ts:146 | No direct dotted caller; check function reference / API not consumed |
| mediaApi.complete | POST | src/api/domains/media.ts:153 | src/lib/mediaUploadFlow.ts:474 |
| mediaApi.restore | POST | src/api/domains/media.ts:177 | src/pages/MediaLibrary.tsx:169 |
| mediaApi.remove | DELETE | src/api/domains/media.ts:178 | src/pages/Dashboard.tsx:204<br>src/pages/MediaLibrary.tsx:250 |
| notificationsApi.markRead | POST | src/api/domains/notifications.ts:22 | src/pages/Notifications.tsx:72<br>src/pages/Notifications.tsx:91 |
| notificationsApi.markAllRead | POST | src/api/domains/notifications.ts:28 | src/pages/Notifications.tsx:77 |
| notificationsApi.remove | DELETE | src/api/domains/notifications.ts:40 | No direct dotted caller; check function reference / API not consumed |
| presentationsApi.create | POST | src/api/domains/presentations.ts:13 | src/pages/ScheduleCreator.tsx:317 |
| presentationsApi.update | PATCH | src/api/domains/presentations.ts:38 | No direct dotted caller; check function reference / API not consumed |
| presentationsApi.remove | DELETE | src/api/domains/presentations.ts:45 | No direct dotted caller; check function reference / API not consumed |
| presentationsApi.createSlot | POST | src/api/domains/presentations.ts:51 | No direct dotted caller; check function reference / API not consumed |
| presentationsApi.replaceSlots | PUT | src/api/domains/presentations.ts:58 | src/pages/ScheduleCreator.tsx:328 |
| rolesApi.create | POST | src/api/domains/roles.ts:42 | src/hooks/useRolesApi.ts:38 |
| rolesApi.update | PUT | src/api/domains/roles.ts:55 | src/hooks/useRolesApi.ts:55 |
| rolesApi.remove | DELETE | src/api/domains/roles.ts:62 | src/hooks/useRolesApi.ts:72 |
| scheduleRequestsApi.approve | POST | src/api/domains/scheduleRequests.ts:25 | src/components/schedule/RequestDetailDrawer.tsx:222<br>src/components/schedule/RequestDetailDrawer.tsx:313 |
| scheduleRequestsApi.publish | POST | src/api/domains/scheduleRequests.ts:31 | src/components/schedule/RequestDetailDrawer.tsx:287<br>src/components/schedule/RequestDetailDrawer.tsx:313 |
| scheduleRequestsApi.reject | POST | src/api/domains/scheduleRequests.ts:37 | src/components/schedule/RequestDetailDrawer.tsx:245 |
| scheduleRequestsApi.cancel | POST | src/api/domains/scheduleRequests.ts:43 | src/components/schedule/RequestDetailDrawer.tsx:267 |
| scheduleRequestsApi.takeDown | POST | src/api/domains/scheduleRequests.ts:48 | src/components/schedule/RequestDetailDrawer.tsx:349 |
| scheduleRequestsApi.create | POST | src/api/domains/scheduleRequests.ts:54 | src/pages/ScheduleCreator.tsx:359 |
| scheduleReservationsApi.preview | POST | src/api/domains/scheduleReservations.ts:8 | src/pages/ScheduleCreator.tsx:187 |
| schedulesApi.create | POST | src/api/domains/schedules.ts:23 | src/pages/ScheduleCreator.tsx:343<br>src/pages/ScheduleCreator.tsx:351 |
| schedulesApi.update | PATCH | src/api/domains/schedules.ts:35 | No direct dotted caller; check function reference / API not consumed |
| schedulesApi.publish | POST | src/api/domains/schedules.ts:49 | No direct dotted caller; check function reference / API not consumed |
| schedulesApi.displayPreflight | POST | src/api/domains/schedules.ts:60 | src/components/schedule/RequestDetailDrawer.tsx:429<br>src/components/schedule/RequestDetailDrawer.tsx:456 |
| schedulesApi.livePreflight | POST | src/api/domains/schedules.ts:67 | src/lib/liveRequestReview.ts:36 |
| schedulesApi.takeDownPublish | POST | src/api/domains/schedules.ts:76 | No direct dotted caller; check function reference / API not consumed |
| schedulesApi.updateTarget | PATCH | src/api/domains/schedules.ts:89 | No direct dotted caller; check function reference / API not consumed |
| schedulesApi.remove | DELETE | src/api/domains/schedules.ts:100 | No direct dotted caller; check function reference / API not consumed |
| schedulesApi.createItem | POST | src/api/domains/schedules.ts:106 | src/pages/ScheduleCreator.tsx:351 |
| screensApi.create | POST | src/api/domains/screens.ts:65 | src/components/screens/CreateGroupModal.tsx:41 |
| screensApi.update | PATCH | src/api/domains/screens.ts:72 | src/components/screens/ScreenDetailsModal.tsx:252<br>src/components/screens/UpdateGroupModal.tsx:65 |
| screensApi.remove | DELETE | src/api/domains/screens.ts:79 | src/components/screens/UpdateGroupModal.tsx:80<br>src/pages/Screens.tsx:218<br>src/pages/Screens.tsx:229 |
| screensApi.triggerScreenshot | POST | src/api/domains/screens.ts:161 | src/components/screens/ScreenDetailsModal.tsx:264 |
| screensApi.setDisplaySelection | PUT | src/api/domains/screens.ts:175 | src/components/screens/ScreenDetailsModal.tsx:281 |
| screensApi.createGroup | POST | src/api/domains/screens.ts:192 | src/components/screens/CreateGroupModal.tsx:41 |
| screensApi.updateGroup | PATCH | src/api/domains/screens.ts:234 | src/components/screens/UpdateGroupModal.tsx:65 |
| screensApi.removeGroup | DELETE | src/api/domains/screens.ts:241 | src/components/screens/UpdateGroupModal.tsx:80<br>src/pages/Screens.tsx:229 |
| securityApi.reportClientEvent | POST | src/api/domains/security.ts:9 | src/components/security/ProductionSecurityBoundary.tsx:91 |
| settingsApi.upsert | POST | src/api/domains/settings.ts:22 | No direct dotted caller; check function reference / API not consumed |
| settingsApi.updateGeneral | PUT | src/api/domains/settings.ts:35 | src/hooks/useSettingsApi.ts:60 |
| settingsApi.updateBranding | PUT | src/api/domains/settings.ts:48 | src/hooks/useSettingsApi.ts:82 |
| settingsApi.updateSecurity | PUT | src/api/domains/settings.ts:61 | src/hooks/useSettingsApi.ts:101 |
| settingsApi.updateAppearance | PUT | src/api/domains/settings.ts:74 | src/hooks/useSettingsApi.ts:120 |
| settingsApi.updateBackups | PUT | src/api/domains/settings.ts:87 | src/hooks/useSettingsApi.ts:139 |
| settingsApi.runBackup | POST | src/api/domains/settings.ts:94 | src/hooks/useSettingsApi.ts:161 |
| settingsApi.deleteBackupRun | DELETE | src/api/domains/settings.ts:101 | src/hooks/useSettingsApi.ts:184 |
| settingsApi.updateDefaultMedia | PUT | src/api/domains/settings.ts:126 | src/hooks/useSettingsApi.ts:240<br>src/hooks/useSettingsApi.ts:272<br>src/hooks/useSettingsApi.ts:319 |
| settingsApi.updateDefaultMediaVariants | PUT | src/api/domains/settings.ts:139 | src/hooks/useSettingsApi.ts:272 |
| settingsApi.updateDefaultMediaTargets | PUT | src/api/domains/settings.ts:152 | src/hooks/useSettingsApi.ts:319 |
| ssoApi.upsert | POST | src/api/domains/ssoConfig.ts:10 | src/pages/SsoConfig.tsx:93 |
| ssoApi.deactivate | POST | src/api/domains/ssoConfig.ts:24 | src/pages/SsoConfig.tsx:124 |
| usersApi.create | POST | src/api/domains/users.ts:53 | src/hooks/useUsersApi.ts:72<br>src/pages/Operators.tsx:162 |
| usersApi.invite | POST | src/api/domains/users.ts:59 | src/hooks/useUsersApi.ts:98 |
| usersApi.reissueInvite | POST | src/api/domains/users.ts:66 | src/pages/Users.tsx:80 |
| usersApi.activate | POST | src/api/domains/users.ts:83 | src/pages/ActivateInvitation.tsx:35 |
| usersApi.resetPassword | POST | src/api/domains/users.ts:90 | src/pages/Operators.tsx:184 |
| usersApi.update | PATCH | src/api/domains/users.ts:119 | src/hooks/useUsersApi.ts:125<br>src/pages/Operators.tsx:149<br>src/pages/Operators.tsx:193 |
| usersApi.remove | DELETE | src/api/domains/users.ts:126 | src/hooks/useUsersApi.ts:146<br>src/pages/Operators.tsx:174 |
| webhooksApi.create | POST | src/api/domains/webhooks.ts:13 | src/pages/Webhooks.tsx:64 |
| webhooksApi.update | PATCH | src/api/domains/webhooks.ts:27 | src/pages/Webhooks.tsx:83 |
| webhooksApi.remove | DELETE | src/api/domains/webhooks.ts:34 | src/pages/Webhooks.tsx:89 |
| webhooksApi.test | POST | src/api/domains/webhooks.ts:40 | src/pages/Webhooks.tsx:74 |

Supplemental imperative/reference entry points to verify: `useSettingsMutation` (general/branding/security/appearance/backups); `useUsersApi` (create/invite/update/remove), Users reissue invitation; Departments remove; ApiKeys revoke; Webhooks create/test/remove; RequestDetailDrawer cancel; MediaLibrary restore; DeletedChatContentDialog restoreConversation/restoreMessage. `mediaUploadFlow` creates/presigns/completes upload sessions before the business media-ready change; preflight, URL signing and security-event POSTs do not justify global query invalidation. `livePresenterController` injected API writes start/stop/observe/admission/epoch; `LiveRuntimeOccurrences` invokes `executeLiveAdminIntent` for enable/stop. Login/logout and invitation activation are separate session transitions. No profile update endpoint or Profile page exists in this baseline; do not invent a profile mutation.

Refresh cancellation is currently being migrated: Screen detail reads forward signals. Most other baseline query functions still omit them. Required follow-up: complete every caller dependency/retry audit, all signal forwarding, shared mutation effects, form baselines and single-SPA browser journeys before CMS-FRESH-15 can pass.


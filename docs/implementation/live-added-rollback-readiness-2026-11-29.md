# Added LIVE rollout and rollback readiness — 2026-11-29

**Prepared instructions only. No deployment, restart, production/pilot expansion or destructive test was authorized or performed by this document's author.** The active Take Down goal and its acceptance criteria remain open. Use this procedure only after the lead qualifies a matched candidate and obtains any missing deployment authority. Current independent Linux software checks do not qualify the new packaged production player or a six-role deployment.

## Candidate and security prerequisites

Record the exact server/CMS/player/media artifacts, source manifest, configuration and rollback artifact before any authorized change. Use matched artifacts containing the receiver recovery/tombstone, presenter reconnect, cache validity/promotion, media-health and production-capability corrections. Keep the additive compatible schema/protocol support in place. An older native pass or the release-01/a706834 audit baseline is not qualification for this candidate.

The player's supported production opt-in is the actual `productionLiveCapability` path in [player-capabilities.ts](../../darshan-player/src/main/services/player-capabilities.ts):

- Keep `runtime.mode: production`, explicitly enable `livePlayback.enabled`, and retain `transportTls.strictCertificateValidation: true`.
- API must use HTTPS and the device websocket URL WSS; neither URL may contain credentials, query or fragment. Issued media signaling remains separately WSS-validated by the existing grant path. Provision the correct trusted CA and existing device identity/certificate credentials; do not accept invalid certificates or use a development marker to gain eligibility.
- The current `live_broadcast_v1` declaration travels through the existing RSA-authenticated/signed REST request and socket HELLO identity paths. The backend's authenticated capability persistence, current authorization and admission eligibility remain final. This is the existing protocol, not a new capability-body signature or a CMS override.
- Turning off the player opt-in withdraws `live_broadcast_v1` through the same current declaration. Verify the backend observes the no-LIVE replacement; an old cached capability or an “Upgrade player” UI disappearing alone is insufficient.

The backend requires protected authority/control inputs, durable desired-state/outbox configuration and an HTTPS media-control origin. Its initializer validates protected credential contents and configured trust certificate validity before services start. Keep secret-file ownership/mode/no-symlink checks, role/image verification, deployment locking and TLS validation. Do not print secret contents into evidence.

## Preflight before either enable or disable

The source template is [backend-live-runtime.sh](../../deploy/production/media/backend-live-runtime.sh); the bundle renderer installs it as **`live-runtime.sh` in the signed Backend role directory**. Do not run the source template from an arbitrary directory. The script requires root, the prepared host and active release, acquires the deployment lock, and runs `verify-role.sh`.

For enable, it first performs the protected `check-backend --metadata ./LIVE_RUNTIME.json`, then runs the configuration-only `dist-cli/scripts/live-runtime-preflight.js` inside **both API and worker** using the exact ordinary+LIVE Compose model. Both must report valid enabled configuration before either role is recreated. For disable, it runs the same CLI for both roles using the signed ordinary/default-OFF Compose model before recreating API and worker. The CLI opens no listener and makes no database/media grant or restart. A failed preflight must stop the procedure with both role restarts withheld.

After authorization and candidate qualification, use the generated role script's `enable` or `disable` action; do not manually bypass it with a partial `docker compose up`, edit signed models, or restart just API and leave worker on another configuration. The script uses the existing verified artifacts (`--no-build --pull never`) and follows replacement with `wait-ready.sh`. Preserve readiness failure evidence and stop progression if a role does not become ready.

The lead reported **6 ordering tests plus 1 real Compose check GREEN**. The actual [ordering regression](../../scripts/bundle/live-runtime-preflight-order.test.mjs) covers enable/disable × invalid API/invalid worker/valid both: either invalid role prevents restart, and both valid role checks precede restart. This validates command/configuration ordering, not an executed production restart or successful real-media rollout.

## Required Take Down → ordinary/default → disable checkpoint

Perform this only in an authorized qualification/pilot environment with an approved ordinary/default destination already configured.

1. Record the exact active LIVE occurrence/run generation, node/managed-instance identity, each receiver admission, and target audience. Take Down through the authorized operator API/CMS. Preserve the returned durable operation ID, committed authority/revision and original audit; HTTP200/`WITHDRAWN` means persisted withdrawal, not renderer disposal.
2. Require teardown evidence for the exact old LIVE run/admissions. Preserve their tombstones and capacity fencing until confirmed removal. A response for another media boot, newer admission, copied runtime, old operation revision or unmatched historical death proof cannot satisfy this checkpoint.
3. For each intended reachable target, require current signed authority selecting the expected ordinary publication/default, matching renderer-applied and replacement-ready evidence for that control/content epoch, and the actual ordinary/default presentation. A command ACK, `CONTROL_ACCEPTED`, successful media preparation or backend RUNNING alone is insufficient. Confirm expected pixels/audio on the qualification display; reports alone do not prove physical display or audible output.
4. Treat offline/missing/restricted/legacy/unknown targets explicitly as unresolved; do not aggregate them as confirmed. Stop the acceptance sequence if any required target remains on LIVE or lacks exact evidence. Do not disable LIVE to conceal unconfirmed teardown or invent a passing rollback result.
5. After that checkpoint, disable the backend LIVE model using the role script (both preflights before both restarts), and disable the player opt-in through its supported configuration. Confirm the backend receives capability withdrawal, no new LIVE admission becomes eligible, and ordinary/default/offline playback, pairing, screenshot/reporting and existing security enforcement continue.
6. Verify the retained database/control state remains readable and ordinary playback remains current after restart/reopen. Record exact candidate/configuration, per-target receipts, media teardown and physical observations separately. A source/unit transition test is not this deployed checkpoint.

## Rollback boundaries

Prefer disabling LIVE through the compatible default-OFF model while retaining the matched server/player/media protocol support. Keep ordinary authority, Take Down receipts, all applied migrations, historical audit, admission/run tombstones, pending teardown/capacity records and protected external authority material. Do not drop tables, delete history/receipts, reset pairing/device identities, rewrite immutable media bindings or rotate an authority epoch merely to clear a failure.

A previous artifact is a rollback candidate only after compatibility review proves it still understands the retained schema, ordinary authority, signed capability withdrawal, admission identities and teardown protocol. Do not assume a pre-LIVE/release-01 binary is safe. If no compatible rollback artifact is qualified, keep LIVE disabled on the compatible candidate and report the blocker. No destructive database rollback, production restore or pilot restart is authorized here.

## Evidence and unexecuted gates

| Recorded local scope | Actual boundary |
| --- | --- |
| [CMS progress](live-added-cms-progress.md):42 focused units,15 affected LIVE browser cases,337 full units/55 files; production build/budget GREEN | Controlled browser HTTP/controller/data behavior. Does not prove WebRTC media, native chooser or production transport. |
| [Backend/media progress](live-added-backend-progress.md):47 API/PostgreSQL cases, signed capability11, full server unit217 before final worker-only delta, final worker7; media33 including real SFU RPC GREEN | The real SFU probe joined **zero participants**; exact absent-participant removal/RPC/auth behavior is not receiver recovery, RTP, microphone/audio, TLS deployment or fleet proof. |
| [Player progress](take-down-player-progress.md) and lead's candidate-specific execution packet | Newly added player source/native qualification is separate from older native Windows passes. Read the exact candidate-specific Gate7 outcome from the lead packet; do not inherit a prior candidate's physical acceptance. |
| Role preflight ordering6 + real Compose1 GREEN (lead report) | Configuration/ordering validation only; no production enable/disable or six-role Take Down rollback journey executed here. |

Still required before release/pilot acceptance: a matched packaged production player; Windows10 and the required supported Windows candidate checks; six actual roles (CMS/server/data/media/OBS/Valkey) with site TLS/firewall; joined presenter/receiver WebRTC/RTP and OBS, static/low-rate video and microphone/shared audio; partial loss/renewal contention/exact receiver recovery without interrupting healthy receivers; cache purge/corruption/promotion; Start/Stop/Take Down/emergency; restart, close/reopen, sleep/resume and display changes; the deployed confirmed ordinary/default disable checkpoint; configured over-capacity rejection and measured soak/load evidence.

After separately authorized pilot access and all preceding gates pass, the planned progression is **1 receiver → small group → 9/10 receivers → 25 receivers**, with soak/observation at each stage and the configured rejection above25. Stop expansion on correctness failures and retain evidence. **This progression is not authorized or executed by this runbook; no additional hardware/access has been supplied or inferred.** Report exact missing Windows, six-role, OBS/physical/media or fleet resources instead of labeling those gates passed.

# Executable bounded local production Live qualification

Prepared only. No service, certificate import or transport setting has been changed by this preparation task. Root coordinates runtime slot, exact existing native fixture stop/restart and Windows operations.

## Prepare first

Root runs `python3 scripts/qa/site-time-local-live-runtime.py prepare` from the candidate checkout. The script refuses a preexisting namespace and freezes current tracked server/media source into `/etc/darshan/sites/owned-local-live-20261129/frozen`. It records commit, source hashes, before inventory, exact existing goal-owned PG ID and actual postgres UID/GID. Production target-only provision-private CLI creates distinct Live authority/control/witness secrets; fixture leaf TLS/CA copies stay private. It creates separate actual host tmpfs heartbeat/lease directories and prepares production file-backed secrets and TLS inputs. No services start.

Private state is `/etc/darshan/sites/owned-local-live-20261129/runtime-state.json`; public machine output contains status/IDs/paths/scope only. The private API environment-before snapshot is preserved. OpenSSL issues role-specific PG, Valkey and S3 leaf certificates using existing owned fixture CA; its private key is never printed or copied into public artifacts.

## Activate strict owned state transports

After runtime slot, root runs `python3 /etc/darshan/sites/owned-local-live-20261129/host-tools/site-time-local-live-transports.py activate-owned-transports`.

This checks the dedicated task PG identity, saves exact PostgreSQL auto-conf, installs a0600 postgres-owned leaf key, sets ssl certificate/key/on through ALTER SYSTEM and pg_reload_conf, and verifies actual certificate IP127.0.0.1/CA using OpenSSL. Existing plaintext fixture connections can continue during this transition, while production API/worker use explicit verified TLS. A new cached Valkey container has plaintext port0, TLS-only loopback18789, explicit UID1000,96MiB,0.2CPU, authenticated secret, no persistence and no client certificate requirement. Its actual TLS probe verifies NOAUTH for unauthenticated PING, then AUTH+PING succeeds. No password is logged. Its transport-state JSON records results and exact container identity.

The production patch sets NODE_ENV=production, verified PostgreSQL/Valkey CA flags, signature-only device authentication, file-backed DATABASE_URL/JWT_SECRET/MinIO/Valkey credentials, HTTPS S3 endpoint, normal authenticated TLS Valkey throttling and realtime transport, and supported EXTERNAL_SIDECAR backup policy. The backup policy selects external backup handling; this Live probe does not claim to execute or qualify a backup. Existing goal-owned backup qualification remains separate.

## Root switches the existing API

The existing native fixture source directly requires plain process.env.DATABASE_URL and exact plaintext owned-storage configuration. Production config forbids direct DATABASE_URL. Therefore switching that fixture entry to production is impossible without bypass/source changes.

After completing earlier native fixture cases, root stops ONLY its recorded native fixture process. Keep its private environment, DB, keys, pairing and admin token untouched. `start-owned-runtime` refuses if API port34443 remains occupied. The orchestrator launches the actual ordinary production `src/index.ts --role=api` on the same HTTPS192.168.1.9:34443 using frozen current source, same DB/JWT/ordinary playback authority and protected file-backed credentials. This preserves actual pairing and signature identities while running production validators and normal bootstrap.

## Start and verify actual production runtime

Root runs `python3 scripts/qa/site-time-local-live-runtime.py start-owned-runtime`. It refuses a changed candidate commit or unready TLS transports. It starts:

- Actual production API512MiB/0.75CPU and worker512MiB/0.75CPU using cached server image tools plus frozen current source and locked host node_modules mounted RO; no old image source is counted as current.
- Owned S3 HTTPS gateway18787 using a CA-signed per-role leaf, normal exact Host/path/body preservation and fixed task MinIO upstream127.0.0.1:32778. Backend/browser/receiver-to-gateway TLS is strict. The final samehost loopback segment remains plaintext in this isolated fixture; it does not qualify remote MinIO transport/deployment. Node uses NODE_EXTRA_CA_CERTS for verified S3 trust.
- Strict backend-authority media supervisor+SFU using cached exact livekit-server-sdk2.19.2 and `/usr/local/bin/livekit-server`, frozen current media src RO,512MiB/1CPU, signature/TLS authority inputs and current protected simulated-time health files.
- Separate actual host watchdog and physical-death witness pinned to exact container/image/process/heartbeat. Host root-owned tmpfs lease is RO inside media. The supervisor generates its own fresh authority node UUID. No handcrafted host lease or development authority bypass is used.

It requires actual strict media readiness, production worker ready log and verified HTTPS API readiness before outputting PRODUCTION_TLS_API_MEDIA_AND_WORKER_READY. Failure attempts exact-owned shutdown and retains logs/state. Public18780 signaling,18784 control,18782 RTC TCP and18783 RTC UDP are private LAN only; SFU API18781 is unpublished. Protected site-time inputs remain explicitly SIMULATED, never NTP qualification.

## Actual publication and Windows presenter

`node scripts/qa/site-time-local-live-publication.mjs --prepare-owned-native-live /tmp/darshan-native-windows-qa-iwh7n1i3` creates actual owned fallback preparation, source and short LIVE schedule through authenticated REST, targeting only paired Windows screen <OWNED_MAIN_RECEIVER_UUID_FROM_PRIVATE_PAIRING_MANIFEST>. Source/target and IDs are recorded privately; there are no forged admission/run rows. Root first takes down any conflicting owned publication through normal API. Preparation requires the actual worker; failed preparation remains a failure.

`node scripts/qa/site-time-local-live-shell.mjs --serve-owned-native-live /tmp/darshan-native-windows-qa-iwh7n1i3` bundles exact production CMS controller/media/API modules in memory, serves strict HTTPS shell18786 and generated pattern `/pattern`, with verified same-origin API proxy. It has a30min bounded deadline. Production publisher modules are unchanged; QA shell imports them rather than mocking their behavior.

Root starts installed Windows Edge with isolated owned user-data directory, loopback-only CDP, background networking/component updates/sync disabled and no certificate/fake-media flags. Windows certutil may import only the public owned fixture CA if absent; record exact thumbprint/prestate and remove exactly a newly imported CA at cleanup. Existing trust is preserved. Forward exact CDP port via existing SSH master and connect installed Playwright.

Open `/` and `/pattern` on origin18786. Call `ownedLiveInit({actorId,occurrenceId,token})` through CDP in memory. Click Choose, select only exact generated `DARSHAN OWNED LIVE QA` tab through real getDisplayMedia chooser, wait PREVIEW/localFrame and click Start. No desktop capture. The actual production controller owns epoch, preflight, start/admission/ticket, renew, observations and stop. Save only sanitized window.ownedLiveSnapshot; never expose controller internals/tickets.

Require distinct real presenter and actual Windows receiver participants, native renderer first-frame and media-healthy, changing generated pixels and actual RTP/decode counters where available. SDK publication acknowledgement alone is insufficient. One presenter on the same Windows machine as one receiver remains one physical receiver, not fleet qualification. Run <=120s after preparation. Perform normal Stop/Take Down and verify default/fallback return, exact participant removal and no stale rejoin.

## Cleanup

After normal presenter Stop/publication Take Down, `python3 scripts/qa/site-time-local-live-runtime.py stop-owned-runtime` stops exact owned media first, lets the still-running API acknowledge pinned physical-death witness evidence, then stops exact worker/API and identity-fenced owned host processes. Evidence and before-state are retained; no unrelated resources or identities are touched.

After production API/worker stop and root restores its earlier native fixture as needed, `python3 /etc/darshan/sites/owned-local-live-20261129/host-tools/site-time-local-live-transports.py stop-owned-transports` stops exact owned Valkey and restores exact PG auto-conf only if the current hash matches the owned change. It refuses an external-change conflict. Root exits owned Edge, removes only newly added exact CA, closes exact CDP forward and removes owned browser profile after preserving evidence. Do not remove existing fixture CA/keys, paired-player identity, existing trust or goal PG/MinIO containers.

Loopback-only supplementary probe is `node scripts/qa/site-time-local-live-rtp.mjs --run-owned-loopback-rtp`: capped cached SFU, two Chromium pages, generated canvas and positive actual inbound RTP bytes/packets/decoded frames. It proves neither backend authority nor physical Windows behavior.

## Remaining legitimate scopes prepared

Current static/lowFPS: generated pattern helper now exposes `ownedPattern.setMode('static'|'lowfps'|'dynamic')`, with actual canvas updates stopped or at1fps. Root coordinates replacing the shell only after current Take Down, then chooses the real generated tab as before. This changes generated source content only; no SDK simulation. Observe same participant/admission identity and active signed media-healthy while static frames remain valid; movement/byte growth is not required for a static-share health pass.

Targeted current-publication emergency: existing normal `scripts/qa/native-windows-fixture.py emergency --fixture <ownedfixture>` targets only mainreceiver with bounded120s emergency, and `emergency-clear` clears only owned recorded IDs. No new source/publication required. Parent coordinates trigger; observe targeted renderer emergency/old receiver teardown while other receiver/presenter stay healthy, then fresh exact admission after clear. No emergency action has been executed by preparation.

Future audio: `node scripts/qa/site-time-local-live-audio-source.mjs --enable-owned-future-tab-audio <ownedfixture>` performs normal expected_revision PATCH on the same exact owned source to screen_share_audio=true. It keeps microphone policy unchanged and verifies the existing immutable snapshot SHA remains identical before/after. Execute only after parent coordination. Then fresh independent publication via `--fresh-window-owned-native-live` reuses same source and READY fallback, with a new ten-minute window beginning15s after request; normal frozen preflight/reservations reject any overlap. Never extend old authority.

New shell includes generated-tab-audio checkbox and pattern controls with a quiet440Hz oscillator. Root explicitly clicks Start QA tone on the generated tab and uses actual getDisplayMedia chooser Share tab audio; no microphone, user desktop, fake-media flags or synthesized SDK grants. Production controller/media adapter remain unchanged. Require actual audio publication source, received RTP/audio bytes and renderer audio-ready or an honest browser/audio-degraded observation; never infer audible output solely from a track's presence.

## Confirmed terminal-ticket recovery correction

The actual first-ticket failure exposed media404/410 being flattened into generic503; the receiver kept retrying a controller-revoked admission while its backend row remained stale ACTIVE. The corrected backend media transport treats RENEW/TICKET404/410 only as a hint: it queries strict-TLS ADMISSION_STATUS and validates exact node/epoch/run/generation/admission identity, REVOKED state, confirmed teardown and zero lease. Only that evidence returns a sanitized terminal view so the existing public LIVE_REVOKED410 path can request fresh identity. Unknown/failed/unconfirmed status stays503; raw error bodies never reach clients/logs. Existing fresh-create logic retains exact old teardown and recent-other-runtime credential fences. Separate player pending-first-ticket deadline prevents permanent local context retention during generic failures.

Backend focused evidence: original regression7failed/14;404follow-up2failed/16; final17/17PASS. Current old runtime has been normally taken down and exact-stopped with evidence retained. Integrated build/full required validation and actual fixed-candidate recovery/TLS requalification remain necessary; focused GREEN is not physical acceptance.

## Integrated0077 immutable restart (prepared; execute after root gates)

Keep the stopped old runtime, old source root and closed attempts. Execute inside the existing exact owned root helper:

1. `python3 REPO/scripts/qa/site-time-local-live-runtime.py reset-stopped-attempt`
2. `python3 REPO/scripts/qa/site-time-local-live-runtime.py refresh-frozen-current-source`
3. `python3 REPO/scripts/qa/site-time-local-live-runtime.py start-owned-runtime`

Refresh refuses running/unowned services or uncommitted server/media source. It exports current committed source into a NEW immutable `frozen-current-<commit>` directory, records old source hashes/commit, copies corresponding host tools into a new commit-specific directory and preserves all previous directories. It updates only owned API/worker release labels and performs actual protected production config-only preflight. Managed media identity/host tmpfs leases are new through reset; no old authority is resumed. Actual readiness is verified HTTPS API200 plus actual signed worker heartbeat. Startup now additionally requires an actual `pg_stat_ssl` inventory with EVERY task-database TCP connection TLS and at least one pgboss connection; local Unix admin sessions and the verified observer itself are excluded. `site-time-local-live-pg-transports.mjs` writes only cipher/version/application-name/count proof; no credentials.

## Deterministic native first-ticket response loss (prepared only)

After the new player gates/install and strict runtime readiness, root starts `node REPO/scripts/qa/site-time-local-live-first-ticket-proxy.mjs --serve-owned-first-ticket-fault` inside the owned helper. Port18788 is strict CA-signed HTTPS and forwards only to verified actual API34443. The proxy accepts only actual peer192.168.1.13 and fixed main screen device paths, plus bounded signed telemetry and health routes. It rejects CMS/admin paths, other devices/peers and websocket upgrades. No raw headers, signatures, request bodies, response credentials or signed URLs are logged.

Root saves the main receiver's API config privately, uses normal production IPC to temporarily set REST apiBase to `https://192.168.1.9:18788`, and asserts wsUrl remains normal direct `wss://192.168.1.9:34443` with device/certificate/runtime production/TLS unchanged. The additional receiver stays direct and acts as control. Pairing is preserved; no identity or development flag changes.

On the first actual signed main-receiver ticket request, the proxy forwards it unchanged to the real API and drains/discards its real response without logging/copying any authority. It holds the downstream response and suppresses forwarding repeated ticket requests for that SAME admission for20monotonic seconds. New admission IDs pass through normally. It records upstream status and discarded-byte count; only actual upstream200 is evidence that the real grant was issued and lost. It generates no grant. Client timeout/503 and the new pending-first-ticket deadline should retire the old context; real backend/media must confirm old exact teardown before fresh identity joins. API/method/path signatures remain untouched, including query strings and bodies. Fault20s and proxy lifetime15min are explicit; signals/deadline close all connections. Restore the exact prior REST API config and stop exact proxy PID after evidence. No production listener is replaced.

Coverage precision: this20s suppression case directly qualifies the pending-first-ticket deadline and old-teardown/fresh-identity path. It may not exercise the backend terminal404/410 status probe because the new client can retire locally before old requests are forwarded again. Do not infer native terminal-probe coverage from this scenario alone. The17transport regressions qualify strict terminal mapping until a separate real expired-ticket attempt is explicitly observed.

Prepared optional real-TLS terminal protocol check after the gates: mount the frozen candidate server at `/app` plus locked dependencies and the one QA contract TS file at `/owned/terminal-contract.ts`, run cached server Node with `--import tsx /owned/terminal-contract.ts --run-owned-terminal-tls-contract`, working directory/app and private production api.env. Set `OWNED_CURRENT_SERVER_MODULE=/app/src/services/live-media-client.ts` and `TSX_TSCONFIG_PATH=/app/tsconfig.json`. Mount owned fixture and private/backend read-only at their exact paths. The contract temporarily overrides ONLY that process's media control URL to strict owned HTTPS18790, starts a bounded isolated HTTPS fixture with owned CA-signed leaf, and calls the actual frozen production transport. It checks real HTTPS404/410→exact fenced REVOKED+teardown+lease0, plus unconfirmed/mismatched status stays503. No actual media controller authority is mutated; generated fixture responses are explicitly synthetic. Output labels real TLS protocol evidence separately from native pending-ticket/SFU/physical evidence. Run with256MiB/0.25CPU, no other service listener changed, then remove exact transient container. Not executed during preparation.

The isolated real-TLS contract is also a single prepared orchestrator action: after source refresh, root runs `python3 REPO/scripts/qa/site-time-local-live-runtime.py run-owned-terminal-tls-contract`. It checks the current committed source fence, performs the bounded256MiB/0.25CPU transient cached-image invocation with exact RO mounts/private inputs, records PASS only if all observed connections actually use TLS, and preserves the clearly synthetic-response protocol proof separately. No actual media controller is queried or mutated by this contract fixture.

## Resume after cleanup: preserve the actual restore inputs

Use the current native fixture environment to select its database. The similarly named unit-test PG environment targets a different database and ordinary-authority witness. Restore each database from its own backup; prove the database generation matches its protected witness before starting a receiver. Never repair a mismatch by editing identity, generation or witness files.

Restore archived MinIO data before starting its daemon. Starting an empty daemon and then overwriting `.minio.sys` leaves a different drive UUID cached and causes read-quorum failures. A tmpfs data mount also loses objects on stop. Use a newly owned persistent private data root or a restore-before-exec startup, keep the original archive unchanged, and verify actual signed GET bytes before playback.

Record failed restoration attempts separately from product defects. The configured healthy realtime safety poll is five minutes; observe its automatic retry before asserting that default playback is stuck. A protected simulated time writer must remain fresh for the full native window, and is never evidence of site NTP synchronization.

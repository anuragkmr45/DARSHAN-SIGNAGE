# Media metrics TLS runtime developer verification — 2026-11-21

## Incident reproduced from deployment evidence

The `pxe-drdo/2026-11-07-r1` Media VM could not restart its metrics gateway after a host reboot. Nginx exited while opening `/etc/darshan/tls/server.crt` with `Permission denied`. The signed role mounted the Media process identity directly from `media.crt` and `media.key`, while Media preflight correctly required those originals to remain UID 1000, mode 0600. The hardened Nginx container drops `CAP_DAC_OVERRIDE`, so container UID 0 could not read UID 1000 mode-0600 files.

## Corrected contract

- The authoritative Media process certificate and key remain unchanged at UID 1000, mode 0600.
- After signed-role preflight, root validates and copies that identity into `$PRIVATE_ROOT/host/metrics-tls`.
- Both gateway copies are root:root, mode 0400, regular single-link files.
- The certificate is verified against the site CA and its public key must match the copied private key before replacement.
- The metrics gateway mounts only the root-owned copies. Its read-only filesystem, dropped capabilities, resource limits and TLS configuration remain unchanged.
- Copies persist across reboot so Docker's `unless-stopped` restart policy can start the gateway before another operator lifecycle command. Every later signed `start.sh` refreshes them before recreating the gateway.

## Developer verification

Passed on commit-under-test from branch `codex/media-metrics-tls-hotfix-20261121`:

1. `git diff --check`.
2. `node --test scripts/bundle/live-media-role.test.mjs scripts/bundle/production-bundle-config.test.mjs` — 18/18 tests passed.
3. `bash -n deploy/production/media/prepare-metrics-tls.sh deploy/production/media/start.sh`.
4. Generated the real Media role and parsed its Compose model. Assertions confirm gateway certificate/key sources end in `/host/metrics-tls/server.crt` and `/host/metrics-tls/server.key`, and never use `/media/media.crt` or `/media/media.key`.
5. Ran the generated `prepare-metrics-tls.sh` as root in an isolated container against a temporary CA/certificate/key fixture. The copies matched byte-for-byte and reported `0:0:400:1`.
6. Mounted root-owned mode-0400 copies into `nginx:1.27-alpine` with the production capability set (`ALL` dropped; only `SETUID`, `SETGID`, `CHOWN` added), a read-only root filesystem and production tmpfs paths. `nginx -t` passed.

No deployed VM, production data, customer certificate, private signing key, firewall or running release was changed during these checks.

## Remaining deployment verification

On the Media VM, install the newly signed Media role, retain the existing `/etc/darshan/sites/pxe-drdo/live` private inputs, run `sudo ./prepare-host.sh`, `sudo ./load-images.sh --verify-loaded`, `sudo ./start.sh`, then `sudo ./health-check.sh`. Confirm ports 9443, 18780, 18782, 18784/TCP and 18783/UDP and verify live start/join/stop separately. This is environment verification, not a remaining code-path assumption.

## Deployment follow-up: bounded cold-start grace

The first Media-VM installation proved the metrics gateway fix: Nginx remained up on port 9443 with the hardened capability set. It also exposed a separate cold-start defect. On a healthy 1.6 GiB Media VM with 1.1 GiB available memory, low load and available swap, Docker needed approximately 7.5 seconds to start the pinned Media container. The host watchdog allowed only 1.5 seconds for the first supervisor heartbeat, enforced `SUPERVISOR_HEARTBEAT_MISSING`, and correctly killed the exact pinned process before the witness could read Media boot metadata. A second attempt reproduced the result.

The correction gives only the pinned, pre-heartbeat boot phase a 10-second bound, matching the supervisor's existing cold-start bound. The immutable image cannot spawn its SFU/gateway children or open admission listeners before its supervisor writes that first heartbeat. After the first heartbeat, missing/stale state, host-monitor gaps and enforcement retain the existing 1.5-second runtime deadline. Unit coverage fixes both boundaries explicitly; deployment must confirm successful first heartbeat plus watchdog/witness readiness on the affected VM.

After the operator reallocated VM resources, Docker's reported Media startup improved from approximately 7.5 seconds to 2.2 seconds but still exceeded the unchanged 1.5-second initial allowance and failed at the same readiness boundary. This separates resource sizing—which still requires its own capacity acceptance—from the deterministic startup-contract defect. It does not justify widening the post-heartbeat runtime deadline.

## Deployment follow-up: production default-port origin

With the initial grace temporarily corrected on the VM, the watchdog reached `watchdog_ready`; the controller then exited with `CONTROLLER_IPC_LOST` and the witness reported `MEDIA_BOOT_METADATA_UNAVAILABLE`. The signed role supplied `CMS_PUBLIC_HOST=192.168.128.74` and `CMS_HTTPS_PORT=443`, producing `https://192.168.128.74:443`. Production runtime required `new URL(origin).origin === origin`, but Node canonically removes the explicit default port and returns `https://192.168.128.74`. The gateway therefore rejected a valid generated production origin before opening its listeners. Non-default local QA ports did not exercise this case.

Runtime configuration now validates that an entry is an HTTPS origin only—no credentials, path, query or fragment—and stores the canonical `URL.origin`. It accepts equivalent explicit/default-port forms, deduplicates them and preserves the intentional `null`/`file://` Electron origins. Focused tests cover port 443, a non-default port, a trailing root slash, duplicates and every rejected URL component. The complete Media suite passed 110 tests with nine explicitly environment-gated Docker/real-SFU cases skipped; zero tests failed. Static Media checks, 23 host-watchdog tests, 11 host-witness tests and 18 bundle/configuration tests also passed.
## Media readiness lease warm-up follow-up

The deployed v2 compatibility hotfix reached `watchdog_ready`, and the physical
witness emitted both `host_witness_armed` and `host_witness_acknowledged` against
the Backend. The first authenticated Media health request still returned a
transient `WitnessError` while the independently advancing host lease was
collecting the additional pulse required to arm admissions. The prior health
script immediately returned that first failure, causing `start.sh` to stop the
exact new container even though the witness path had succeeded.

The health script now retries the authenticated Media health request only while
the watchdog and witness remain valid and only within its existing 40 × 250 ms
readiness window. It does not extend runtime leases, weaken witness validation,
or accept an unhealthy response. Bundle coverage asserts the bounded retry and
rejects the former immediate-exit form. Exact signed-role VM activation remains
the runtime acceptance gate recorded below.

## Exact Media-VM activation result

The signed v2 Media role plus the narrowly signed readiness patch was installed
on the target Media VM. The patch installer verified the complete v2 role before
changing only `health-check.sh` and its signed role manifest. Startup then
reported both `Verified HTTPS media health, backend authority epoch and admission
headroom` and `Media node ready with pinned watchdog and host witness`; a second
explicit `health-check.sh` invocation returned the same authenticated success.

This closes Media-node startup for this exact site artifact and configuration.
The message correctly states that Backend live runtime activation is separate.
Presenter-to-player frames, audio, multi-player fan-out, capacity, fault, and
cross-VM live-broadcast acceptance remain outside this startup result.

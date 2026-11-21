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

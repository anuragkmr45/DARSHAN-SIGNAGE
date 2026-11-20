# Shared deployment startup corrections

These corrections apply to the signed Linux server roles, irrespective of the
operating system used by the bridge or any future hosting profile.

The SSO release preflight resolves protected file-backed secrets using the shared
loader and rejects direct database credentials in production. Dependency probes
use the image entrypoint so input secrets are copied to their protected runtime
locations before Node reads them. A network/configuration failure must not be
interpreted as evidence that SSO records should be deleted.

Data startup starts its metrics gateway after configuring the PostgreSQL monitoring
role. This is necessary on a clean host even when old containers made restart
tests appear successful.

The CMS Grafana proxy preserves the `/grafana/` prefix. The generated Prometheus
Grafana job explicitly scrapes `/grafana/metrics` in both player-scrape variants.

## Upstream certificate names

CMS upstream TLS verification is separate from the address used to connect.
Internal-CA certificates now include role DNS SANs (`backend.<site>`,
`minio.<site>`, `observability.<site>`). For IP-addressed upstreams these names
are used by Nginx, which does not accept an IP SAN as a DNS verification name.
Connection addresses and externally visible endpoints remain unchanged.

Provided certificates must have a matching DNS SAN. Set `BACKEND_PROXY_TLS_NAME`,
`DATA_PROXY_TLS_NAME`, and `OBSERVABILITY_PROXY_TLS_NAME` in the private bundle
build environment when their DNS identities differ from the defaults. The
assembler verifies the selected names against their certificates and CA before
packaging. Certificates containing only IP SANs must be reissued with appropriate
DNS SANs. Do not disable TLS verification or replace every identity with localhost.

## Verification

Run the server build and production CLI compilation, focused configuration and
production-command tests, then:

```bash
bash scripts/verify/validate-source-free-production-bundle.sh
bash scripts/verify/deployment-startup-docker.test.sh
```

The second test requires preloaded `postgres:15-alpine`, `nginx:1.27-alpine` and
`darshan-server-export:2026-11-17-r1`. It mounts newly compiled `dist-cli` into the
existing backend image to exercise the corrected CLI through the production
entrypoint. It creates only scoped test containers/network and deletes those on
exit. Temporary fixture files are retained under `/tmp` for diagnosis.

These checks do not replace a fresh build and installation/upgrade acceptance of
the final signed backend image. Existing signed release archives remain immutable;
build a new release ID. Preserve site CAs, database/media volumes and device
identities, and follow the existing migration/restore-evidence procedure.

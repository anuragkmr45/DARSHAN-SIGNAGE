# Shared deployment startup developer verification

Date: 2026-11-20. Base: `1c2d758702bce804411b5e3693794fa3cefae369`.
Branch: `codex/shared-deployment-startup-fixes-20261120`.

## Corrections

- SSO preflight uses the shared file-secret loader, with production direct-secret
  rejection. Active SSO/stored-secret policy remains unchanged.
- Dependency probes retain the production entrypoint, which creates protected
  runtime secrets before the probe reads them.
- Data startup explicitly starts the metrics gateway required by its health check.
- CMS preserves Grafana subpaths; Prometheus explicitly scrapes `/grafana/metrics`.
- Internal certificates include role DNS SANs. CMS uses independently verified
  DNS identities for IP-routed upstreams. Provided-certificate DNS overrides are
  validated during assembly; verification remains enabled.

## Executed evidence

- Server `npm run build`: passed.
- Production CLI TypeScript compilation and alias resolution: passed.
- Focused Vitest config/production-command suites: 31/31 passed.
- ESLint for changed server CLI and test: passed.
- Source-free bundle validator: passed for internal-CA and provided-certificate
  modes, including signed assembly and its 18 Node tests. This uses fixture image
  archives, not a rebuilt production backend image.
- Shell syntax and whitespace checks: passed.
- Docker regression: passed using isolated PostgreSQL 15 and Nginx 1.27 Alpine.
  The existing November 17 backend image ran newly compiled CLI files through its
  production entrypoint with temporary test secrets. Verified empty SSO passes,
  active SSO blocks, direct production credentials block, and empty/missing file
  secrets block. No site data was used.
- Real Nginx proxy: DNS certificate identity succeeds and preserves the complete
  `/grafana/api/health` URI; incorrect DNS and IP-name verification fail even with
  an IP SAN. Assembler identity resolver accepts the matching role DNS identity
  and rejects an incorrect explicit override.
- Scoped Docker test containers, anonymous DB volumes and network removed after
  each attempt. Fixture diagnostics retained under `/tmp/darshan-startup-test.*`.

## Boundaries and remaining acceptance

No deployed system was contacted. No signed production archive was modified.
The primary checkout and its pending QA/skill work were preserved in place.
The changes were made in an isolated Git worktree.

Before promoting a replacement release: rebuild the backend image from these
sources, generate a new signed release ID, run fresh installation and upgrade
acceptance on that exact artifact, verify real Grafana scrape/login/embedding,
and repeat restart acceptance. Source-contract tests cover Data gateway ordering
and probe entrypoint selection; a complete six-role clean runtime installation
has not been executed here. Windows/WSL networking, reboot and Media watchdog
compatibility remain separate environment acceptance work.

See `docs/runbooks/shared-deployment-startup-fixes.md` for operator implications.

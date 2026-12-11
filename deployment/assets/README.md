# Canonical deployment assets

`ASSET_PROVENANCE.json` records 23 byte-identical runtime asset copies from the
retained `deploy/production` tree, their SHA-256, source commit, active consumers,
34 retained shared assets, and additional application/runbook dependencies.
Only tracked runtime files were copied; site environments, signing keys, generated
files and Python caches were excluded. Original assets remain intact.

The canonical assembler, Media renderer, server/CMS exporters and MinIO builder
now reference these copies. The CMS Nginx parity regression also reads the copied
template. The copied README prose intentionally remains byte-identical, including
historical paths; it is provenance, not a separate deployment entry point.
Shared templates remain in `deploy/shared`. Application-owned watchdog/service
sources remain in `darshan-media`; they are not forked here.

Verify byte equality, source inventory, active builder dependency closure and
signed offline generator guards with:

```bash
python3 -B deployment/package/tests/test_handoff.py
node --test scripts/bundle/production-bundle-config.test.mjs scripts/bundle/live-media-role.test.mjs scripts/bundle/live-runtime-preflight-order.test.mjs
```

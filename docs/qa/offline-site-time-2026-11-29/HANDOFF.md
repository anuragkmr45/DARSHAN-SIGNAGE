# Offline handoff — existing Take Down/site-time goal

**Draft; final source/artifacts/native evidence are not frozen by this document.** Preserve the same branch and19-package scope. Latest package register is9/19 scoped complete,10 open. Decision remains **NO-GO / native PENDING** until the lead records exact corrected installed results. A handoff directory or passing software suite is not release approval.

Runtime correction source is `4c5b2657e64abcaef40544ccc9899adc95abfe81`. Its current ASAR is `00704d7e69bf522bfb139c92c4117fa397b2e339dbfe06916154e9e8a00e6470`. Later `fd60584483174b8fcced96861ab74c06e2f6ad04` removed an unused static private-key test helper; it did not change runtime source. Final source HEAD will also include this builder/documentation and any later verified corrections. Read the generated manifests rather than treating these draft values as final.

The earlier a939 software packet734 unit/34 integration/22 fault/39 authority PASS is retained at its exact source. Its installed automatic default recovery failure remains historical FAIL, not a native pass. The newer corrected canonical gate (`player-corrected-canonical-gates.log`, lead job39712) and Windows upgrade must reach actual terminal results before promotion. Do not duplicate or cancel existing jobs. Older731/3 state files do not supersede later results.

## Versioned directory and contents

`build-site-time-handoff.py` produces `<output-parent>/<release_id>-handoff-<source_HEAD12>/` only when explicitly executed after freeze. Default/dry-run writes no export. The output contains:

- `source/`: shallow depth1 local Git clone of the exact final branch HEAD, with no remote, tags, ancestor history or unreachable objects. This avoids exporting removed historical test-key material. Complete intended source changes must be committed first. The runtime candidate may precede HEAD only if its player runtime/build inputs are identical; test/documentation-only changes are recorded separately.
- `player-release/`: approved retained base installer plus new ASAR, exact native unpacked files, manifest, checksums and offline install/patch/repair tools. Large frozen files use same-filesystem hardlinks; do not rebuild/modify the linked source payload afterward. Reverify hashes before transfer. The old base alone does not contain the time changes.
- `component-artifacts/`: only explicitly selected, already verified public server/CMS/media/role artifacts. No old cached application image is inferred to be a current build. Their provenance/qualification belongs to the supplied component evidence.
- `public-evidence/`: reviewed public case matrix, scoped results and plans from this directory, not raw `/tmp` profiles, logs, credentials or database dumps.
- `offline/`: optional single-process gzip1 snapshots of explicitly requested installed Linux Node prefixes and locked Linux `node_modules`. These are labelled installed cache snapshots, not official distribution signatures or portable Windows caches. Archive secret/link guards may refuse a cache; preserve the explicit prerequisite instead of bypassing a guard.
- `HANDOFF_MANIFEST.json`, `SHA256SUMS`, this guide, `STAGING_REQUIRED.md` and `CONTINUATION.md`.

The checksum inventory includes shallow Git metadata as well as public files. The source clone has exactly one reachable commit; full historical development history is intentionally not included. If older sources are required for an approved compatibility scenario, provide a separately reviewed artifact without historical private material.

## Prepare and validate locally

From the repository root, using existing Python only:

```sh
python3 scripts/qa/build-site-time-handoff.py --self-test
python3 scripts/qa/build-site-time-handoff.py --dry-run \
  --source-commit "$(git rev-parse HEAD)" \
  --candidate qa-artifacts/site-time-final-2026-11-29/candidate \
  --base-installer "$APPROVED_BASE_INSTALLER"
```

Dry-run reports freeze blockers without creating a clone/archive. The builder refuses dirty tracked source, unreviewed untracked source/docs, mismatched candidate runtime inputs, unsafe output/payload paths, symlinks in public payloads, private PEM/JWT material and sensitive structured evidence fields. Source/helper fixture examples are not operational secrets; actual QA configuration, device certificates/state, private environment files and tokens are never general handoff input.

After root freezes and authorizes export, commit all intended source/docs first, then run once:

```sh
python3 scripts/qa/build-site-time-handoff.py --execute \
  --source-commit "$FINAL_SOURCE_COMMIT" \
  --candidate "$FINAL_CANDIDATE_DIRECTORY" \
  --base-installer "$APPROVED_BASE_INSTALLER" \
  --output-parent "$SAME_FILESYSTEM_HANDOFF_PARENT" \
  --component-artifact "server=$VERIFIED_PUBLIC_SERVER_ARTIFACT" \
  --component-artifact "cms=$VERIFIED_PUBLIC_CMS_ARTIFACT"
```

Add `--include-node-runtimes` and/or `--include-locked-deps` only when the lead authorizes those bounded disk/CPU exports. No npm, package fetching, Docker pull/prune or automatic image export occurs. Missing bytes are explicitly listed with versions/lock hashes/cache locations/image IDs; their presence in a local cache does not mean an offline recipient has them. Supply the approved target-OS distributions/signatures and exact offline image archives before activating a site that lacks them.

By default the manifest stays NO-GO/native PENDING. A lead may supply `--local-decision CANDIDATE_ONLY --qualification-json "$PUBLIC_EXACT_NATIVE_RESULT"` only after a sanitized PASS result explicitly binds `source_commit`, `asar_sha256` and nonempty `scope` to the candidate. This can record scoped local readiness; the builder has no GO option and never marks the whole goal complete. Final site/release authority remains separate.

Validate the output and an offline copy:

```sh
cd "$HANDOFF"
sha256sum -c SHA256SUMS
git -C source rev-parse HEAD
git -C source rev-list --count HEAD
git -C source rev-parse --is-shallow-repository
```

Expected commit equals the manifest, count1, shallowtrue, no configured remote. A failed assembly retains its own `FAILED_PRESERVE_FOR_REVIEW` manifest; do not overwrite or present that directory as a completed handoff. It may be removed only through task-owned cleanup after diagnosis.

## Offline dependencies and private site inputs

The builder inventories cached Node20.20.2/22.23.2, lock hashes and selected Docker IDs. `node:20-bookworm`, `postgres:16` and the approved MinIO image are infrastructure/test dependencies, not proof of current application-role images. Explicitly export reviewed image IDs with offline `docker image save` when authorized; never export all unrelated host images. Current server/media/CMS/OBS/Valkey role artifacts, base images, offline Linux packages and Windows build caches must be supplied or precisely listed as missing. Windows Electron/native dependencies do not come from Linux `node_modules`. A verified complete base+ASAR workflow does not need an online NSIS download.

Carry public site-time templates with placeholders. Supply actual site ID/revision/reference LAN/CIDR/domain chain, role inventory, public peer pins, TLS trust and deployment/backup/clock-restoration authority through the approved private channel. Per-host signing keys, service credentials and existing QA device identities are provisioned separately; they must not enter this directory. Never infer NTP from API URLs or weaken TLS/ACLs. Site-relative agreement does not establish independently correct UTC.

## Acceptance and continuation

Use [case-location-matrix.json](case-location-matrix.json) and [STAGING_REQUIRED.md](STAGING_REQUIRED.md) to finish independent local work before requesting staging once. Preserve actual PASS/FAIL/SIMULATED/NOT RUN labels. The offered six VMs plus one OPS do not provide Windows10,9/10/25 physical receivers, original Linux identity authority or an approved compatible rollback predecessor. Do not move ordinary local debugging into staging or waive those gaps.

The general handoff carries no production access. Installed pixels/receipts, transport RTP, physical output/audio, actual OS synchronization and deployment restore are distinct evidence. Use the self-contained continuation prompt; retain useful fixtures until exact native verification/export, then clean only ownership-recorded resources.

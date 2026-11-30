# Offline site time and release qualification

These tools extend the existing Take Down candidate. Site agreement does not prove independently correct UTC. The default proposed qualification bound is less than1000ms pairwise; it is not an achieved fleet guarantee.

## Required site facts (not inferred)

The site owner must supply the Proxmox time-reference LAN address, allowed client CIDR, site identifier/configuration revision, six role hosts and SSH identities, domain/GPO time hierarchy if any, approved private CA/auth endpoints, receiver inventory and media descriptor job. Decide who independently maintains the air-gapped reference's UTC accuracy. No public NTP or API-address inference is used.

Use `site-time.example.json` as a template. Replace every placeholder, use platform-absolute health paths, and populate all six dependency roles with explicit peer URLs and pinned PUBLIC certificates. Each host's local signed health server has a distinct protected private key; distribute its public certificate only. The bootstrap protocol signs fresh nonce-bound local health, has no command endpoint and grants no playback authority. App HTTPS remains strictly verified. A missing/unhealthy required dependency blocks positive operations.

## Offline prerequisites

Linux/Proxmox: installed Python3, OpenSSL, chronyd/chronyc, systemd and the site's approved offline OS packages. Windows: Windows PowerShell5.1, existing Windows Time service and administrator authority for provisioning only. The player stays a normal user. Node20 is needed for `site-check.cjs`; no npm package is required by it. Supply its runtime through the approved offline bundle if absent. Do not invoke package managers or online installers to satisfy these requirements.

Player build: locked node_modules restored with `npm ci --offline --ignore-scripts --no-audit --no-fund`; cached Electron runtime and existing Windows base artifact. Unified new NSIS packaging is NOT RUN until cached NSIS compiler/resources are supplied. The offline release wrapper applies the versioned ASAR payload to the checksum-approved retained base. The old base installer alone does not contain this scope.

## Local automated checks

From the repository root:

```
python3 -m unittest discover -s scripts/site-time -p 'test_*.py' -v
node --test scripts/site-time/site-check.test.cjs
```

These cover real local UDP/RSA/HTTP/TLS and injected independent clocks. Ownership/platform paths and simulated role clocks are not evidence of actual Proxmox, chrony, six-role or physical Windows synchronization.

## Provision and verify (site administrator, approved maintenance window)

On the reference, after reviewing the dry-run output:

```
python3 site_time.py provision-linux --config /protected/site-time.json --role reference --allow-cidr SITE_LAN_CIDR
sudo python3 site_time.py provision-linux --config /protected/site-time.json --role reference --allow-cidr SITE_LAN_CIDR --apply
```

On each Linux role:

```
python3 site_time.py provision-linux --config /protected/site-time.json --role client
sudo python3 site_time.py provision-linux --config /protected/site-time.json --role client --apply
sudo python3 /usr/local/lib/darshan/site-time/site_time.py collect --config /etc/darshan/site-time.json
python3 /usr/local/lib/darshan/site-time/site_time.py preflight --config /etc/darshan/site-time.json
```

On Windows, from elevated PowerShell for provisioning only:

```
.\Provision-SiteTime.ps1 -ConfigPath C:\Approved\site-time.json
.\Provision-SiteTime.ps1 -ConfigPath C:\Approved\site-time.json -Apply
```

The collector task inherits the approved PowerShell execution policy; provisioning never supplies an execution-policy override or lowers policy. Dry-run reports effective policy and flags Restricted; Apply refuses Restricted before mutation. If organizational policy blocks an unsigned collector, obtain approved signing/deployment from the policy owner. Only an exact previously owned SYSTEM collector task may migrate from the legacy override command; unrelated tasks remain untouched. Run `Test-ProvisionSiteTimePolicy.ps1` for the read-only task-command regression.

Domain/policy hosts require `-ManagedHierarchy` and an explicitly approved effective source allowlist. Administrators integrate the organisation hierarchy; the tool refuses to overwrite GPO. `-ReplaceSitePolicy` is an explicit site-policy migration, never an application patch. `-AllowInitialClockStep` requires bounded initial_step_max_ms and independent safe restoration; do not use it casually or on managed hosts.

As the normal player user:

```
.\Test-SiteTime.ps1 -ConfigPath C:\ProgramData\DARSHAN\site-time\config.json
```

PASS requires fresh boot/uptime-bound actual measurements, the approved observed source, combined offset/error within policy and all required dependency health. A running service, resync exit or marker is insufficient. Correct time must be restored from a current trusted measurement, never a saved timestamp. No OS-clock fault test is authorized without an independent automatic restoration mechanism.

## Offline player patch, repair and rollback

Keep machine-wide time policy separate from the release. Verify bundle SHA256SUMS through the approved offline distribution channel. Use the manifest's exact source/release identifier and payload digest.

Build only changed player payloads on a Linux worker with the supplied/verified cached dependencies, using `node scripts/site-time/build-offline-player-patch.cjs --base-installer /approved/base.exe --output /owned/new-release --stage /owned/new-stage`. Both output paths must be new. Commit the intended runtime source first. The original `codex/take-down-reliability` branch remains supported. For onsite fixes, use `codex/staging-fixes-YYYYMMDD-HHMM` descended from the exact supplied `SNAPSHOT.json` commit; keep that verified file immediately above `repo/` on the build worker. Missing/unrelated bases, detached or other branches, dirty runtime source and unknown installers are refused. Do not fetch a missing base or configure/push a remote; return local commits/bundles and artifacts in the results folder.

```
.\Install-OfflinePlayerRelease.ps1 -ReleaseDirectory C:\Approved\release -BaseInstaller C:\Approved\base.exe -ClosePlayer
.\Apply-PlayerPatch.ps1 -ManifestPath C:\Approved\release\manifest.json -Action Verify
.\Apply-PlayerPatch.ps1 -ManifestPath C:\Approved\release\manifest.json -Action Apply -ClosePlayer
.\Apply-PlayerPatch.ps1 -ManifestPath C:\Approved\release\manifest.json -Action Repair -ClosePlayer
```

Check each script's parameter names with `Get-Help` before site execution. Apply/repair journal and backup are per-user. Pairing, certificates, cache, settings, autostart and machine time policy are outside the payload replacement. Repeated patches are idempotent. Rollback requires an explicitly compatible time-aware predecessor in the approved manifest; rollback to a pre-time release is refused. Preserve failed transaction evidence; repair reconciles only its exact hash-bound transaction file. Do not delete the player profile or certificate to repair a clock problem.

## Unattended site gate

Prepare a private schema_version1 inventory containing all six named roles plus each tested receiver. For each host supply explicit argv arrays for dependencies, time_health, connectivity, tls_auth and application_readiness; receivers also signed_media_transfer. Use installed native probes over strict known-host SSH. Do not put credentials or signed URLs in inventory output; probes consume protected local profiles/jobs.

```
python3 site_acceptance.py --inventory /protected/site-inventory.json --output /evidence/site-result.json
python3 site_acceptance.py --inventory /protected/site-inventory.json --output /evidence/site-restart-result.json --allow-restart
node site-check.cjs --kind tls_auth --profile /protected/probe-profile.json
node site-check.cjs --kind signed_media_transfer --profile /protected/recipient-profile.json
```

`--allow-restart` is only for deployment-authorized maintenance. Each restart probe must return a changed before_instance/after_instance plus reconnected:true, then all required checks rerun. Receiver readiness requires the actual interactive foreground player and assigned content pixel assertions using Test-PlayerReadiness.ps1 in an Interactive/Limited scheduled task. A session0 process or API heartbeat does not qualify it. This verifies captured desktop pixels, not a physical monitor's output.

Exit0 means required automated checks passed, exit2 blocks activation. Missing hosts/probes, untrusted TLS, invalid auth, stale/wrong-source health, missing dependency roles or failed recipient bytes/digest block activation. The runner never approves release: Windows10, physical fleet/RTP, backup/restore/mixed versions, real six-role restart, capacity/soak, monitoring, pilot/rollback and original Linux certificate-recovery disposition remain separate mandatory evidence.

## Recovery and rollback of provisioning

Keep the emitted provisioning backup path and before-state manifest. Provisioning is privileged infrastructure work: application rollback must not restore its machine-wide time configuration. In an approved maintenance window restore only files/registry/task/service configuration recorded by that provisioning transaction, then remeasure current time and health. Windows backups include W32Time registry, prior task and service state; Linux backups include prior chrony/config/unit contents. Do not restore a stale wall-clock value or delete pre-existing shared time infrastructure. If ownership/original state is uncertain, retain that resource and report it.


## Pairing protocol and mixed-version rollout

New clients explicitly request pairing_protocol_version2. The server records the version in its own approval metadata; retries and renewals cannot downgrade it. Public UUID-only status never returns an approval code. Protected/unknown approvals require the original binding; fresh legacy protocol1 requests retain the one-shot OTP+CSR flow used by77441dd. A legacy valid-key recovery additionally proves the current unrevoked certificate and the identical CSR key, and cannot establish a new binder. New recovery requests bind their exact tuple/key to the signature and resume only the original receipt.

Upgrade existing players through the offline patch before relying on resumable completion. Existing unmarked pending approvals are not retroactively downgraded; the updated client can use its retained binding. A genuinely revoked/expired legacy key without the binding cannot bypass revocation: use approved fresh pairing or the authorized recovery workflow. No platform or Live release gate is waived by legacy wire compatibility. Full deployed mixed-version/rollback qualification remains in STAGING_REQUIRED.md.

The patch assembler omits one exact, unused LiveKit2.23.0 source test-token fixture from the extracted app stage. Its version/path/hash and declared `dist` runtime exports are checked, and the omission is recorded in both manifests. Installed dependency caches are unchanged. The handoff secret scanner remains mandatory and unchanged; unexpected fixture bytes, links or runtime exports stop packaging.

The retained Windows runtime legitimately omits development-only TypeScript declaration files. The assembler validates their declared paths and existing ancestors but requires executable runtime exports to exist; absent declarations must not be confused with a missing runtime module.

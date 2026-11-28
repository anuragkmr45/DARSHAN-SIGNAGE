# Windows feature verification over SSH

Status: prepared, not executed. The user confirmed they can log in after reboot, wake the machine and check physical playback. SSH host/user/port and authenticated access are still pending. Heavy local testing is on hold; this procedure does not waive the original acceptance gates.

## Connection and isolation

Use SSH for commands, file transfer, builds, tests, logs and cleanup. Visible Electron testing needs an existing interactive Windows login. Launch the player through a task using that logged-in user's interactive token, rather than treating the SSH shell as desktop evidence. Microsoft defines this requirement in https://learn.microsoft.com/en-us/windows/win32/api/taskschd/ne-taskschd-task_logon_type.

Before changing Windows, inspect OS/architecture, current user, available disk/RAM, Node/npm/Git, desktop session, existing DARSHAN processes/install/startup entries and test-backend reachability. Reuse existing trusted SSH host keys and local key/agent authentication. Do not disable SSH host verification or application TLS checks.

Use a QA account/profile with no production player state. If a DARSHAN installation or identity already exists, preserve it and establish an isolated QA profile before installing anything. Do not copy the affected Linux certificate profile to Windows. Create a fresh owned test identity against the approved test backend. Production endpoints/data remain outside authorization.

Create a uniquely named test root and ownership manifest. Record every created file/directory, installer entry, startup value, scheduled task, process, certificate trust entry, test Screen and backend fixture. Back up an existing setting before any authorized reversible change. Prefer process-local configuration and owned npm/tool caches; do not repurpose the user's home directory or system PATH.

## Targeted software checks

Transfer a commit-bound source archive, verify its SHA-256 on Windows, then use the canonical npm lock and Node20. Record exact versions and configuration hashes. Install/build inside the owned root. Run one process/browser worker at a time. Do not automatically start load/soak,5000-recipient fixtures or full performance suites on either machine.

Required pending validation includes the focused URL-retry/restart/window-recovery player delta; current build and affected regression gates; the CMS request-publish permission correction and changed browser cases; the remaining mounted mutation journeys listed per row in `docs/implementation/cms-mutation-freshness-inventory.md`. Previously passing604/318/204 checkpoints do not prove later source changes. Backend crash/compatibility/concurrency harnesses remain separately unexecuted/held until resources and test scope permit; authored files are not passing evidence.

## Native player checks

Follow `player-windows-runtime-validation-checklist.md` on the exact packaged executable:

1. Build/package and record installer/executable hashes; install only into the isolated QA profile and record the actual path.
2. Launch normal profile once, pair with the owned test backend, verify current schedule/default/standby and correct physical monitor. Record control acceptance, renderer disposal, replacement readiness and visible output separately.
3. Publish/Take Down/repair with warm and unavailable replacement media; disconnect realtime for fallback recovery; keep offline/legacy/pending evidence truthful. Exercise bounded URL refresh and restart after orphan cached control.
4. Inspect the actual per-user login startup entry. Reboot only while the user is available; reconnect SSH, have the user sign in, then verify automatic launch, identity validation and playback. Do not enable Windows auto-logon or install a pre-login player service.
5. Coordinate suspend/resume with the user available to wake/sign in. Check fresh authority, renderer recovery and monitor selection. Screenshots/logs are software observations; physical display/audio needs the user's confirmation.

One host cannot establish a20-player/six-role fleet capacity or soak pass. Keep those measurements pending unless the required environment is actually supplied.

## Cleanup and evidence

Collect nonsecret result logs and hashes, then stop only recorded test processes, remove owned tasks/startup entries/test installation and reverse any backed-up changes. Remove owned source/build/dependency/cache/runtime/temporary-key directories, trusted test CA entries and dedicated backend fixtures only after their ownership is verified. Preserve pre-existing Windows files, installed tools, identities, settings and user-managed SSH access. Do not use machine-wide deletion or global Docker cleanup.

No Windows cleanup is claimed before access/testing. On Linux the unused2.4GB Wine staging/cache/home, hash-verified410MB partial package, dedicated Wine image and its exact unshared979.3MB build cache were removed. Goal-owned PostgreSQL/Valkey/MinIO still support lightweight work and must be removed at final cleanup. The pre-existing Linux private key remains untouched; prior public certificate/CSR/metadata contents are unresolved and must not be erased by a broad cleanup command.

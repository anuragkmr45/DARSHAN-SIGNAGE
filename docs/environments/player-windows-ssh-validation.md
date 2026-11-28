# Windows feature verification over SSH

Status: execution started on 2026-11-28. Authenticated SSH ControlMaster access to `aayush@192.168.1.3` works. Read-only preflight identified Windows 11 Home Single Language x64 (10.0.26300), 8 logical processors, 6.26 GB RAM with about 0.84 GB free, and 323.7 GB free disk. Existing Node is v24.19.0; QA uses portable v20.20.2. No DARSHAN uninstall entry, running player, matching AppData directory or matching HKCU startup entry was found. Explorer is in session 2. The user can sign in, wake the machine and check physical playback. Native feature results remain pending; preflight is not a feature pass. Heavy local testing remains on hold.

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

## Current owned Windows artifacts

`%LOCALAPPDATA%\DARSHAN-TDQA-20261128` contains `ownership.json` and the source archive for commit `3c33048eac1e3fe4ae0446e414e57701384175e9`. Expected archive SHA-256: `bca811c72cb86a1c68a856c18b40a8e5c2452c22c6b362e2e74c612ba9997afb`. Source transfer used SFTP; the first attempted PowerShell stdin transfer stalled before bytes were written and its exact process was stopped before the successful transfer. No installer, startup change, account change or CA trust entry has been created at this checkpoint. The QA directory and local SSH helper/key/socket directory are recorded for final cleanup.

Windows execution checkpoint: portable Node v20.20.2 was SHA-256 verified against the distribution manifest; locked player `npm ci --no-audit --no-fund` completed exit0 (770 packages). `npm run build` completed exit0 natively on Windows, including both TypeScript projects and renderer bundling. Unit tests are in progress; no unit/integration/fault/native feature result is claimed yet. Windows TCP probes to Linux QA API `192.168.1.9:34443` and media `:34444` both succeeded. Fixture public CA only was copied into the owned QA root (SHA-256 `8624aa7b902163083bb7c96d19218b377ab238e5f88c4cc2cf5b5a67b3466d49`); no OS trust-store change was needed or made.

Native packaging/install checkpoint: canonical `npm run package:win` completed exit0 with Electron33.4.11/electron-builder25.1.8 and NSIS. Installer SHA-256 `5707fe42b41bed7d0668990d3d9714d61805f58dd2ea106d0f7b280f33a19464`; installed executable SHA-256 `9c3778b145ce2a8e3f97c09fda9611cc37290c9a7ae394f1b14f0d42c3b573d2`. Initial silent `/D` path containing the username space was truncated to `C:\Users\Aayush`; all installed file hashes were compared with win-unpacked, an ownership manifest saved, exact uninstaller run and only verified leftover files removed. Retry installed successfully at `C:\DARSHAN-TDQA-20261128-player`. This external owned install directory also requires final uninstall/removal. The private harness has backed up and set four user environment path selectors for actual login autostart; baseline/manifest live in the QA root `.tdqa-control`. No manual task/ordinary GUI launch has occurred yet. Packaged `--doctor` completed exit0 and reported actual HTTPS API200/realtime reachability, owned cache paths, unpaired identity, and autostart disabled before first normal launch. SSH-session display enumeration was empty and is not physical-display evidence.

The first full Windows unit run was stopped (exit-1, not passed) after sustained CPU use with stale fixture state. The outer QA `DARSHAN_CONFIG_PATH` could shadow per-test HEXMON overrides, and source-cache predicates using Unix separators did not match Windows module paths. The test runner removes that outer override; a test-only portable module-path helper/predicate patch (25 files, archive SHA-256 `5cd8370c8c9eb063c3bf4deb0baa648a9bfe45b1500985b8f00d4e8207630927`) is under focused Windows validation. No product code or packaged application changed in this fixture portability patch.

Native interactive checks executed in session2: first normal launch showed fullscreen Connect this screen / code / awaiting approval; actual CSR pairing completed against the isolated API, followed by blue default playback. Desktop capture bounds1536x864; player pairing capability reported1920x1080. A manual interactive observer initially overlaid its own PowerShell terminal; adding `-WindowStyle Hidden` fixed the harness overlay and clean later captures show full player output. No logon task exists.

Actual A Take Down: publish `ac4e5e20-0f05-4a2f-b1b3-beb9d348d648`, operation `43468fc2-2b31-4527-b50e-7a6cf5d70806`, committed14:38:24.117Z, control accepted/renderer applied14:38:25.436Z, replacement ready14:38:25.801Z. Red scheduled desktop changed to blue default. Actual B/no-default Take Down: publish `374cba15-d7a0-41e3-9e78-ee8f1aaaa420`, operation `f611d43a-86a3-4674-a93a-1234071f4d6c`, committed14:40:43.941Z, control accepted/renderer applied14:40:44.572Z, replacement ready14:40:45.180Z. Green scheduled desktop changed to DARSHAN No content assigned. Both report1targetconfirmed/0pending, exact required revisions10/19 respectively. These are single-host software/interactive-desktop observations, not fleet timing or physical-panel/audio confirmation.

Native offline test began14:41:19Z by stopping only the owned fixture API/gateway process; Windows networking and SSH remain unchanged. Current A publish is `4825b54f-e823-4b0b-a7bc-b17f57c09f03`. Expiry/recovery results are pending. Reboot/sign-in and suspend require user availability; a concise readiness question is pending.

Windows software follow-on: corrected fixture portability rerun passed47 focused tests (module-cache regression, PairingService, PlayerFlow, registered renderer lifecycle),29 integration tests including real HTTP authority/URL/lease paths, and22 fault tests; each gate exit0. This is not a replacement for the interrupted full-unit gate.

Native offline FAILED observation: API/gatewaySIGSTOP14:41:19Z, desktopcapture14:43:48.549Z still showed redA and lastsnapshot14:41:06. Player logs independently recorded repeated30sHTTP timeouts and no successful backend during the interval. Resumed only owned backend; expired queued controls were rejected14:44:03Z and freshA resumed14:44:04Z. Source review identified a candidate guard status-read race: `getStatus` can publish locked internal state/cancel its timer without emitting the change consumed by PlayerFlow. Meaningful regression/correction and packaged native rerun are in progress; this failure is not waived by passing mocks/integration.

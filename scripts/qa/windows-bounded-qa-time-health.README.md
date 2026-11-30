# Bounded Windows QA time-health fixture

This is **SIMULATED_NOT_NTP**, never a production time collector or evidence of UTC accuracy. It supplies an explicitly synthetic input for isolated application tests. It changes no OS clock, Windows Time source/service, domain policy, trust store or application security threshold. Normal players remain non-elevated and read-only.

The prepared policy retains the production limits: offset500ms, error bound500ms, combined envelope500ms, sample age90000ms, current-boot/monotonic correlation. Every health payload includes `classification: SIMULATED_NOT_NTP`; synthetic healthy samples report `utc_accuracy: unknown`. Actual Proxmox/chrony/W32Time qualification remains required.

## Platform prerequisites and boundaries

- Receiver2 `LAPTOP-U0GRIOQL` has an already approved **RemoteSigned** PowerShell5.1 path. Its isolated tests run as the normal Interactive/Limited user.
- Receiver1's effective **Restricted** policy blocks this PowerShell workflow. **BLOCKED:** use an approved native/offline provisioner or the site's separately authorized signed/policy-approved workflow. Do not use Bypass, change execution policy, unblock files, inline/encoded script loaders, dot-sourcing tricks or another route around that restriction.
- Prepare, Run, Healthy, Waiting, Stop and Restore require explicitly authorized Administrator/SYSTEM execution. The helper does not elevate itself or create a scheduled task. Observe/BootProbe only read protected state.
- The helper accepts only a fixed isolated ProgramData leaf derived from a validated fixture name. Existing roots are preserved. It never adopts or overwrites a production time policy.

## Verify before privileged use

From the source folder, under an existing approved script policy:

```powershell
powershell.exe -NoProfile -File .\windows-bounded-qa-time-health.test.ps1 -ResultPath <private-test-result.json>
```

The test dot-sources function definitions and runs the actual bounded loop/step using isolated injected clocks/IO. Native atomic replacement, exclusive file-lock contention and a real one-second monotonic timeout run only in a newly owned temporary directory. No protected policy, producer, task, player selector or OS-time change is made by this test.

Optional `-ValidatorScript <source-bound-probe.cjs> -NodePath <existing-offline-node.exe>` verifies samples through the exact candidate's extracted production schema functions on Windows. A missing Node/probe is **NOT RUN**, never a reason to download. That schema result does **not** prove protected ACL/file reading, real boot collection, synchronization or playback. Review the packet's final helper hash; earlier results do not qualify changed helper bytes.

## Authorized isolated fixture lifecycle

These commands are instructions, not a claim that protected provisioning has run. Choose a fresh operation name and preserve its source/checksum/ownership receipts privately. The examples use300seconds; valid immutable budgets are1..600seconds.

```powershell
$fixture = 'rx2-bounded-20261130'
$source = '<verified-source>\scripts\qa\windows-bounded-qa-time-health.ps1'
$prepared = & $source -Action Prepare -FixtureName $fixture -MaxRuntimeSeconds 300 | ConvertFrom-Json
$protected = Join-Path $prepared.root 'helper.ps1'
& $protected -Action Observe -FixtureName $fixture
```

Prepare refuses a pre-existing root. It creates only its isolated protected root, a source-hash-bound helper copy, immutable policy/ownership, waiting marker and unavailable initial health. SYSTEM/Administrators own/write the files; ordinary users only read. Interrupted/unknown state is retained for inspection rather than broadly deleted.

The coordinator may run the protected copy directly as the authorized elevated operator, or register one separately owned SYSTEM task invoking only:

```text
powershell.exe -NoProfile -NonInteractive -File "<protected-root>\helper.ps1" -Action Run -FixtureName "rx2-bounded-20261130"
```

Use an externally bounded task/job with a short finalization grace and exact ownership records. Do not overwrite another task. The helper itself enforces the prepared1..600second monotonic budget; it caps its one CIM boot lookup in an owned child and publishes unavailable in finalization. Run is **once only**. Re-running it cannot restart/extend an old operation's budget.

While that exact producer is RUNNING, a separately authorized coordinator may select a synthetic mode:

```powershell
& $protected -Action Healthy -FixtureName $fixture
& $protected -Action Waiting -FixtureName $fixture
```

Healthy changes only the fixed synthetic marker; the current bounded producer publishes the sample. It is not a measurement. Waiting publishes waiting immediately. Mode updates reject missing/dead/expired producers. Stop serializes with publication, so a delayed healthy result cannot overwrite a completed Stop publication.

## Preserve and restore the player selector

The helper never selects itself for an application. Before an approved normal-user QA launch, save that launch process's existing `DARSHAN_SITE_TIME_CONFIG` value. Only that launch process may receive the protected `config.json` selector. Preserve the paired identity, original config/cache and any existing production selector. Never write User/Machine environment or switch the player to dev mode.

An already-running player needs a separately authorized ordinary close/reopen to receive a changed process selector; changing another shell's environment does not update it. Do not reset pairing, copy another device's identity, disable TLS or manufacture authority. Verify actual UI and automatic recovery independently.

Stop and retain the terminal evidence before restoring the coordinator's original selector:

```powershell
& $protected -Action Stop -FixtureName $fixture
& $protected -Action Observe -FixtureName $fixture
```

Stop immediately publishes unavailable under the same exclusive file lock as writer publication. Wait for the recorded producer PID plus creation time to become terminal. Preserve sanitized results and private ownership records. Restore the original process-only selector via the approved normal-user launch, then remove only the coordinator's exact separately owned task. Finally:

```powershell
& $protected -Action Restore -FixtureName $fixture
```

Restore repeats the Stop fence, refuses a still-live exact producer, verifies terminal ownership and rejects unknown/reparse content. It removes only the manifest-listed isolated fixture files/root, returning the previously absent root to absence. It restores no OS setting because none was changed. Do not delete unrelated ProgramData, shared tasks, certificates, profiles, caches or backups.

## Failure limits and qualification

The monotonic budget is checked before each iteration and again after mode reading, immediately before a positive publication. Stop, timeout and ordinary exceptions publish unavailable and terminal state; readers retain their independent production boot/age/authority fences. Timeout tests must retain their actual durations.

This is not a hard real-time guarantee. OS scheduling stalls, blocked filesystem/ACL operations, sudden power loss or forced process termination can delay/prevent `finally`. SIGKILL/Taskkill must not be presented as a successful Stop; they may leave the last sample until its unchanged production age limit rejects it. Preserve the evidence, use the separately authorized Stop/recovery path and do not reduce age/lease protections or claim synchronization. The coordinator must arrange safe stopping/restoration before its own deadline, not rely solely on SSH disconnect or task termination.

Before using the fixture for a native application test, separately qualify actual protected Prepare/Run/Stop/Restore, production Windows ACL reading, current boot/uptime inputs and terminal-state propagation. Core/schema tests alone are **SIMULATED** evidence. Native NTP, Windows10, larger fleet, Live/RTP and six-role qualification remain separate gates.

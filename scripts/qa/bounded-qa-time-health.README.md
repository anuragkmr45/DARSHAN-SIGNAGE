# Bounded simulated QA time health

This producer is **SIMULATED_NOT_NTP**. It does not measure NTP, change the OS clock,
change policy thresholds, or qualify actual site time. Use only an already owned,
root-protected `/run/darshan-site-time-qa-<suffix>/config.json`; its health_file must
be the adjacent health.json. Keep the old producer stopped. No fixture restoration,
container recreation, or automatic policy/marker replacement is part of this helper.

## Provision and check (coordinator only)

Record existing policy/health/marker ownership, modes, hashes and producer PID/start
identity privately first. All ancestors must be root-owned and not group/world
writable; config and health must be regular, root-owned, single-link files (0644 is
accepted). Never use a production policy. Set QA_CONFIG to the exact retained QA
config path and QA_HELPER to the absolute repository helper path. Run the following
with the existing authorized root execution mechanism, **only after coordination**:

```sh
python3 - "$QA_CONFIG" <<'PY'
import hashlib, importlib.util, json, os, pathlib, sys
p=pathlib.Path(sys.argv[1])
# Explicitly inspect this exact QA path before provisioning. O_EXCL refuses any
# existing marker; never replace an existing marker to make validation pass.
assert p.parent.parent == pathlib.Path('/run')
assert p.parent.name.startswith('darshan-site-time-qa-') and p.name == 'config.json'
raw=p.read_bytes()
m={'schema_version':1,'owner':'bounded-qa-time-health.py',
   'classification':'SIMULATED_NOT_NTP','config_path':str(p),
   'config_sha256':hashlib.sha256(raw).hexdigest()}
fd=os.open(p.parent/'.bounded-qa-time-health.owner.json',
           os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as out:
    json.dump(m,out);out.write('\n');out.flush();os.fsync(out.fileno())
PY
python3 "$QA_HELPER" --qa-guard SIMULATED_NOT_NTP --config "$QA_CONFIG" --duration-seconds 600 --check
```

An already existing marker must be inspected and retained, not overwritten. The
check validates the exact marker/config hash and protected paths without writing
health or acquiring a producer lock. Record `VALIDATED_NOT_STARTED` privately.

## Start, stop, and verify

Launch the same command without `--check`, recording exact PID, `/proc/PID/stat`
start ticks and full argv in the private ownership manifest. No active-loop stdout
is emitted; this avoids log backpressure extending the lifetime. The exclusive
adjacent lock rejects simultaneous instances of this helper.

```sh
python3 "$QA_HELPER" --qa-guard SIMULATED_NOT_NTP --config "$QA_CONFIG" --duration-seconds 600
```

For an early Stop, verify the recorded PID/start ticks/argv still match, send that
exact process SIGTERM, and wait for its terminal exit. Never kill by a broad process
name. SIGTERM/SIGINT and normal timeout atomically publish `status: unavailable`
with reason `SIMULATED_QA_HELPER_STOPPED` or `SIMULATED_QA_HELPER_TIMEOUT`.
Verify health owner0/mode0644/single link, unchanged config SHA, process exit, and
actual service rejection of unavailable time. Do not start an automatic restart.

The duration is at most600 seconds measured with CLOCK_BOOTTIME (includes suspend),
and wall-clock jumps cannot extend it. Deadline/Stop is rechecked before committing
healthy data. Python cannot enforce a real-time scheduling guarantee while the OS
is stalled or filesystem I/O is uninterruptible; SIGKILL/power loss cannot run a
finally block. Consumers retain their unchanged boot/uptime/sample-age enforcement
(current retained policy90000ms), so an abruptly killed producer's last healthy
sample may remain eligible until that existing age limit. No stronger instantaneous
invalidation claim is made.

After terminal verification remove only newly owned marker/lock files if desired,
using recorded ownership/hash and confirming no producer owns the lock. Preserve
existing policy and terminal unavailable health; **never restore an old healthy
sample**. Retain private before/after evidence. The helper never edits policy.

## Focused verification

```sh
python3 -m unittest discover -s scripts/qa -p 'test_bounded_qa_time_health.py' -v
```

Tests inject wall and monotonic clocks independently, exercise exact600-second
boundary/Stop during flush, path guards and policy mutation, and run short real
SIGTERM/timeout child processes on owned temporary fixtures. Cached Node/tsx also
runs the generated healthy and terminal payloads through the actual production
SiteTimeHealthGuard schema/logic; this injected-read schema test opens no database
or network and does not replace privileged retained-fixture qualification.

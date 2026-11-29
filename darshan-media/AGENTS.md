# Media recovery invariants

Trace backend grant/revision -> controller -> adapter/SFU before changing admission lifetime. A superseded callback cannot revoke a newer admission. Keep admission, participant and run-generation tombstones; recovery needs a fresh exact identity after confirmed old teardown, without touching healthy receivers.

Tests must distinguish real controller/adapter/SFU behavior from physical media observations. The opt-in real-SFU adapter test qualifies authenticated loopback RPC and absence handling only; zero joined participants is never a WebRTC, RTP, Windows or fleet pass. Use only owned capped infrastructure and preserve protected authority/TLS inputs.

Site time is a prerequisite for new/renewed admission, never a replacement for monotonic lease/window enforcement. Keep exact revoke/teardown available while time waits. Backend-mode supervisor startup waits before SFU spawn and exposes local diagnostic readiness without weakening normal TLS. Protected file ancestors and current boot/uptime/sample correlation matter; compare actual producer JSON, including optional sanitized dependency diagnostics, rather than a handcrafted incompatible shape.

Pinned host monitoring must not synchronously wait on optional Docker management inspection. Keep at most one outstanding inspection, validate every completed target fence on the monitor thread, and preserve heartbeat/gap deadlines independently. Correlate UTC and elapsed-clock diagnostics; a blocked-inspection regression does not establish the cause of an earlier native failure without matching runtime evidence.

Diagnostic stdout/file backpressure is not authority. Start a bounded nonblocking event writer before pinning/clock anchoring; never flush or join it while host leases or enforcement budgets are active. Keep queue limits/drop telemetry and genuine monitor-gap expiry; reproduce blocked output with a real OS pipe and verify actual native continuity separately.

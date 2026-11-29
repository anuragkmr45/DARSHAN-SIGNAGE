# Media recovery invariants

Trace backend grant/revision -> controller -> adapter/SFU before changing admission lifetime. A superseded callback cannot revoke a newer admission. Keep admission, participant and run-generation tombstones; recovery needs a fresh exact identity after confirmed old teardown, without touching healthy receivers.

Tests must distinguish real controller/adapter/SFU behavior from physical media observations. The opt-in real-SFU adapter test qualifies authenticated loopback RPC and absence handling only; zero joined participants is never a WebRTC, RTP, Windows or fleet pass. Use only owned capped infrastructure and preserve protected authority/TLS inputs.

# Offline time tooling

Keep these tools dependency-free at runtime. Never add package downloads, public time sources, inferred API-to-NTP addresses, TLS bypasses or host-key bypasses. Protected site policy belongs to machine infrastructure, outside application releases.

Treat site-relative agreement separately from verified UTC. A successful command, running service or installation marker is not synchronization evidence. Require fresh independent boot/uptime-bound samples, expected source and combined offset/error bounds. Signed peer health is negative admission evidence only; it must never mint or extend playback authority.

Provisioning must validate every supplied path/key/policy before mutation, preserve exact before-state and use atomic replacements. Normal player operations must not elevate. Native clock fault tests need an independent automatic mechanism restoring CURRENT trusted time. Never change the development machine clock.

Keep PASS, FAIL, SIMULATED and NOT RUN distinct. Local fixtures and generated site runners do not qualify six-role, Proxmox/chrony, physical display or RTP deployment. A receiver process/heartbeat cannot prove rendering. Keep fixtures until the exact installed candidate is verified, then remove only ownership-recorded resources.

Run focused stdlib tests with `python3 -m unittest discover -s scripts/site-time -p 'test_*.py' -v` and TLS/recipient contracts with `node --test scripts/site-time/site-check.test.cjs`. Dependencies and runtime paths used for canonical player gates must isolate all real user identities.

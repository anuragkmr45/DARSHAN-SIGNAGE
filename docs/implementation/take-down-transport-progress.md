# Transport implementation evidence — 2026-11-28

Branch `codex/take-down-reliability`, planning baseline `a7ad077`. Developer evidence only; native Windows, two full API processes and six-VM release acceptance remain unverified.

## Reproduced failures

Node 20.20.2, locked `npm ci --no-audit --no-fund` installed 634 server packages (npm warned that the inherited lockfile is invalid/damaged; lockfile was not changed).

`DATABASE_URL=postgresql://transport:fixture@127.0.0.1:1/darshan_transport_test npx vitest run src/realtime/valkey-resp-client.test.ts` on the unchanged transport implementation with new tests: **2 failed, 1 passed**.

- TD-50: after A timed out, its delayed RESP bulk reply `a` resolved B. Expected rejection; actual result `a`.
- Additional handshake race: concurrent callers emitted `AUTH,PING,SELECT,PING`, proving a caller could run before authentication/database selection completed.

## Corrections

- Command timeout/write failure retires the socket and rejects all pending FIFO callers. A later request reconnects; old socket callbacks cannot affect the new stream.
- Connecting/handshake promise takes precedence over socket presence, so concurrent callers wait for AUTH/SELECT.
- TCP/TLS connection establishment and subscriber establishment have deadlines using the configured timeout. Pending connection sockets are tracked for close cleanup. Reconnect promise rejection is consumed and reported.
- Valkey bus keeps independent node and broadcast subscriber connections, each with its own reconnect generation. Registering one channel no longer replaces the other. Async handler rejection is reported rather than becoming unhandled.

## Passing checks

Prefix all commands with `PATH=/home/hexmon/.nvm/versions/node/v20.20.2/bin:$PATH`.

Disposable test service created with:

```
docker run --detach --rm --name darshan-takedown-transport-test-20261128 --publish 127.0.0.1::6379 valkey/valkey:8.1-alpine valkey-server --save '' --appendonly no
```

Container ID `2fa456a8ac037dfe7b313ab4d0613394019a97ef7dc21c0cc18f695aa4c4bd9e`; mapped endpoint `redis://127.0.0.1:32768`. This is isolated disposable infrastructure, not an existing application service. It remains running for cumulative checks; remove only this exact container when no longer needed. The new integration suite requires the explicit `TAKE_DOWN_TEST_VALKEY_URL` opt-in because it kills Pub/Sub connections during reconnect testing; it does not inherit ordinary VALKEY_URL.

```
DATABASE_URL=postgresql://transport:fixture@127.0.0.1:1/darshan_transport_test JWT_SECRET=transport-test-secret-at-least-32-characters MINIO_ACCESS_KEY=fixture MINIO_SECRET_KEY=fixture TAKE_DOWN_TEST_VALKEY_URL=redis://127.0.0.1:32768 npx vitest run src/realtime/valkey-resp-client.test.ts src/realtime/realtime-bus.test.ts src/realtime/realtime-bus.integration.test.ts
```

Result on final rerun: **3 files, 16 tests passed**. Actual Valkey exercised both node-first and broadcast-first registration, both deliveries, forced Pub/Sub disconnect and both reconnects. TCP fault tests exercised late FIFO reply, concurrent AUTH/SELECT, a black-holed TLS server, and remote socket closure followed by a fresh successful connection. No database connection is used by these transport tests; the fixture `_test` URL satisfies the existing global safety guard.

`npm run build`: passed (TypeScript and tsc-alias).

## Remaining scope

- TD-49 recipient dispatch concurrency belongs to outbox dispatcher, outside this slice.
- Full two-API process topology, socket receipt evidence, representative multi-VM faults, native Windows and long soak remain open.
- Tests do not establish player renderer observation or withdrawal convergence by themselves.
- Protocol and renderer independent review findings were sent to the lead: subtract clock skew from authority lease, freeze exact envelope shapes/paths, verify witness integrity, PDF duplicate-size rendering generation race, and final caller fallback fencing.

# Single-VM independent review corrections

Review input: `SINGLE_VM_FIVE_PASS_REVIEW_20261201T175155.md` and
`SINGLE_VM_BUILDER_FINAL_INSTRUCTIONS_20261201T175155.txt` in the workspace OUTPUT
directory. Findings were checked again against the changing implementation.

| Finding | Correction | Regression / qualification boundary |
|---|---|---|
| Peer metrics port mismatch | Both curl URL and resolve tuple select the expected peer's port; per-role documentation corrected | PASS: rendered compatibility script makes real verified HTTPS requests to four unequal loopback ports. PASS: rendered Prometheus contains the five correct role ports. |
| Player Live opt-in absent | Generated player profile enables Live when Media is included. Native installer explicitly selects the site profile, production mode, matching HTTPS/WSS, strict TLS and Live; native doctor checks effective configuration | PASS: actual generated Windows JSON, endpoints and CA path. PASS: both helpers parse in native Windows PowerShell 5.1. Authenticated capability/desktop qualification remains NOT RUN here. |
| Retry after Backend startup / lost marker | Existing protected witness must equal retained generation/epoch and is never rewritten on retry. Wrapper consults actual DB run state and checks authority before recording local progress | PASS: failure-injection shell fixture reruns the actual installer segment with an existing protected root-owned witness and accepted DB state. This simulated DB state is not a real DB interruption qualification. |
| Retry after finalization / password deletion | Finalizer recognizes matching completed release/site/role-manifest state before requiring a bootstrap password | PASS: generated finalizer completes, removes the password, survives a simulated caller exit before its marker and retries without repeating acceptance. A changed manifest is rejected. |
| Invalid input after old CMS removal | Input helper validates file mode/type, single-line content and Backend password policy before CMS stop; invalid input can be corrected. Old CMS containers are retained, with their IDs recorded | PASS: invalid modes/passwords/multiline values do not reach the stop boundary; corrected input resumes. Real target retirement remains NOT RUN. |
| Tar umask changes signed modes | Signed role extraction restores archive modes after signature, type and path checks | PASS: actual signed-role installer under root extracts owned archives with 0640 secrets under both 0022 and 0077 caller umasks. |
| Offline Python / host prerequisites | Hashing/path checks use compatible standard-library code; host preflight requires Python >=3.9 and an actual self-only pidfd/signal-0 probe, Ubuntu version/amd64, native tools, Docker/Compose and package resource policy before replacement | Target inventory confirms Ubuntu26.04 amd64, Docker29.1.3, Compose2.40.3 and listed native tools. Full target preflight and resource increase remain NOT RUN. Missing approved OS packages, if any, must be supplied before retirement; target downloads are never used. |
| Endpoint sweep / FDE lifecycle | Single-VM ports, Live leaf TLS inputs, ordinary authority reconciliation and start ordering are retained. Package is explicitly fresh-install-only; retry/restart are not described as update | Final generated endpoint matrix, real install/restart and old-CMS recovery qualification remain NOT RUN in this source-only record. |
| Exact artifacts / visible playback / capacity | Native Windows and runtime builds run from recorded source; final matching exports require a fresh seal after fixes | NOT RUN in this source-only record: final artifact hashes, installed native playback, Take Down/default restoration, Live RTP/teardown, emergency/clear, authorized reboot, 10–15-player/two-or-three-stream capacity and soak. |
| Live configuration preflight bypasses secret staging | Both enable/disable run the CLI through the normal image entrypoint, preserving secret staging and UID1000 | PASS: six command-order cases require the normal entrypoint and both API/worker checks before replacement; invalid role config blocks replacement. Actual enabled/disabled container execution remains separate. |
| Shutdown/recovery aborts on unavailable Backend | Manager attempts every scoped role stop, aggregates failures; recovery continues after unit errors and verifies no new-site containers run before restoring old CMS | PASS: actual shell helpers with isolated command fixtures cover unavailable Backend and failed ExecStop. Media stop retries preserve witness/outbox, fence the exact running container and stop both monitoring services. |
| Native rollback evidence incomplete | Installer preserves and checksum-verifies the complete previous runtime and records environment/login entries before replacement; installed EXE and ASAR both match native build hashes | Full runtime recovery remains NOT RUN until tested; retaining profiles alone is not runtime rollback. |

Other focused checks: 25 bundle/layout/Compose tests, seven real OpenSSL Media
certificate checks and eleven Backend production-command contract tests PASS.
Shell syntax and whitespace checks PASS. The native Player unit/integration run
must be recorded from its actual completion result; do not infer it from a build.

No target VM was cleared or deployed by these regression tests. Test archives use
their own temporary signing key, unique `/opt/darshan/qa-umask-*` directories and
cleanup; the normal release trust key and existing services are untouched.

The package author must replace this source-stage boundary with final evidence
in the handoff, keeping PASS, FAIL, SIMULATED, NOT RUN and BLOCKED distinct.
# Native path and inventory follow-up

The Windows installer helper must quote the `/D` value for electron-builder's
`StdUtils.GetParameter`. A real installation under `C:\Users\Aayush Kumar`
reproduced path truncation with the unquoted argument. The corrected argument
installed the expected EXE and ASAR, and the installed Electron doctor verified
the production profile, strict HTTPS/WSS and Live opt-in. This is installation
evidence; authenticated capability and visible playback remain separate checks.
Run the helper in the player's signed-in desktop account so any Windows root-CA
trust confirmation can be presented normally. No execution-policy override is used.

The configuration manifest's private-key inventory now includes the exact Media
TLS leaf only for single-VM Live packages. The inventory/allowlist regression
checks both topologies and disabled Live; CA private-key rejection remains in force.

Media follow-up regressions cover a separate image-load preflight before private
inputs exist, canonical CMS origins on default and nondefault HTTPS ports, and
the monitoring gateway's file ownership. The gateway runs as UID1000 to read its
UID1000 mode0600 TLS inputs, with no added capabilities and a UID1000 temporary
cache. A real cached Nginx container reproduced the previous certificate read
failure; the corrected container passed startup and certificate-verified HTTPS.
The public Nginx configuration is mode0644; private key modes are unchanged.
These checks do not substitute for the complete Media/watchdog/Live rehearsal.

Actual first Backend authority creation reproduced a Compose `run -v` merge
retaining the service's read-only witness mount. Maintenance now uses an explicit
one-shot Compose override: mutations receive a writable mount only after the
API/worker quiescence guard, and `check` remains read-only. Both normal runtime
services retain read-only mounts. Real Compose model checks covered all actions;
the corrected native one-shot container wrote the exact retained generation and
epoch into the protected host witness without changing the installed signed role.

The real Data backup container completed and checksum-verified an owned backup,
but its generated Docker health probe invoked unsupported `health` instead of
`healthcheck`. The generated command is corrected. The command/CLI contract test
executes the rendered argument against fresh, stale and tampered fixture pointers;
the supplied native container also returned success for `healthcheck`. This is
backup freshness evidence, not an isolated restore or database rollback test.

The native installation then reproduced PostgreSQL `42P08` while recording
`MIGRATIONS_APPLIED`: `$5` was inferred as both varchar and text in an UPDATE/CASE.
The deployment-state query explicitly casts that shared parameter to varchar.
A dedicated owned PostgreSQL `_test` database exercises the actual begin/mark/read
functions through every INSTALL transition, artifact mismatch, out-of-order steps,
terminal-completion requirements and completed-run refusal. Three focused tests
pass over certificate-verified PostgreSQL. The failed installation remains
preserved; this runtime change requires rebuilt matching artifacts.

The next native rehearsal stopped during Data image loading, before old CMS was
stopped: node-exporter metadata named the config digest while the containerd
image store reported its OCI descriptor digest. The archive contains both.
The metadata generator now drains the complete tar listing so `grep -q` cannot
turn SIGPIPE into an incorrect legacy fallback. A real large-listing regression
reproduces that failure. New signed metadata records both descriptor and config
digests, permitting Docker's two store representations while rejecting all other
identities and mismatched platforms; legacy records retain exact-ID behavior.
The corrected generated loader passes against the actual supplied archive and
local Docker store. No running service or signed candidate was patched. The
full offline installation must still run from a newly assembled candidate.

Native Backend acceptance then exposed a generated PDF runtime helper without
execute permission. Both QA and production assembly now include that helper in
the executable set. A regression executes the actual chmod block and helper for
both profiles. The single-VM installer checks every extracted top-level shell
helper before old CMS retirement. A rebuilt archive supplies the correct mode;
FDE installation does not require a manual chmod. Existing failed-cohort evidence
and database bindings are retained and checked before any rehearsal resume.

Native CMS startup reproduced HTTP403: the final production-directory hardening
left the public `www` tree at0750, unreadable by Nginx's worker UID101. Assembly
now sets only public web directories0755 and public files0644 after general role
modes, before signing. Real container-UID tests reproduce denial before the fix,
verify public assets after it, retain TLS-key0600 and reject linked asset trees.
The public change does not touch secrets/certificates or alter signed file bytes.

Native Observability qualification exposed three additional packaging defects:
production Backend omitted the already supplied file-backed metrics token from
its environment (HTTP401), Grafana12's default background plugin installer fetched
online plugins, and dashboard provisioning referenced a path not populated by
the production entrypoint. Production now exposes the protected token file;
Grafana disables preinstall, analytics/update checks and online key retrieval
while retaining bundled signature verification; dashboard paths point at the
actual private runtime copy. The failed owned Grafana was stopped and its evidence
preserved. A fresh isolated cohort is required; no DB manifest binding is rewritten
and downloaded plugins must not be reused as offline prerequisites.

Further independent review: pairing diagnostics now refresh from real IPC measurements every 15 seconds and after pairing/recovery transitions. One in-flight call is joined; obsolete success/error responses and unloaded windows cannot publish. Values are HTML-escaped; IPC exposes only sanitized HTTP/error codes and sample time. This does not authorize playback or change identity. Actual renderer-class recovery/interleaving tests cover these cases; matching native build required.

Recovery of partial first activation explicitly validates each selected container's site, release working directory, Compose file and declared service before any stop. Unrelated/stale labels are rejected. The ordinary active-release stop guard remains unchanged. The documented recovery command retains failed new data and restarts only recorded old CMS containers. Grafana also disables its optional news feed for offline use.

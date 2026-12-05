# Isolated normal fullscreen QA profile

The normal `dev` runtime is windowed. The normal `qa` and `production` runtimes
use fullscreen kiosk, including the display manager's full monitor bounds.
Changing only the saved JSON mode does not override `DARSHAN_RUNTIME_MODE`.

Use this explicit QA-only profile when testing the full ordinary Player against
a real backend while preserving another installation's identity, cache,
Chromium profile and OS autostart. This is a profile isolation mechanism. It
does not supply playback authority, simulate backend responses, grant the
development LIVE capability, or relax TLS, signatures or content deadlines.

Prepare an absolute owned directory, mode 0700 on Linux, with a regular,
non-symlink mode 0600 file named `.darshan-normal-qa-test.json`. Write UTF-8
without a BOM and exactly this JSON:

```json
{"version":1,"purpose":"normal-qa-integration"}
```

Launch the ordinary matching Player artifact with these values in its process
environment only:

```text
DARSHAN_QA_PROFILE_ISOLATION=1
DARSHAN_RUNTIME_MODE=qa
DARSHAN_RUNTIME_ROOT=<absolute owned profile>
DARSHAN_CONFIG_PATH=<absolute owned profile>/config.json
DARSHAN_CACHE_PATH=<absolute owned profile>/cache
DARSHAN_MTLS_CERT_DIR=<absolute owned profile>/certs
```

Clear `DARSHAN_DEV_LIVE_CAPABILITY`; the two profile flags cannot be combined.
Clear inherited player/site selectors, or explicitly place every selected
configuration, cache and identity path inside the same owned directory.
Existing symlink or junction components in these selected paths are rejected.
The read-only startup preflight also checks persisted runtime JSON and the
actual selected CONFIG2 file before constructing configuration/identity/cache
services. Every supplied cache, client certificate/key/CA and optional TLS
read path must stay inside the profile, even if another layer would override
it. Empty optional transport/observability TLS paths are allowed. Invalid
runtime JSON fails closed instead of triggering constructor fallback writes.
The QA marker cannot be replaced by the development LIVE marker. Unknown flag
values, marker fields/purposes/versions and non-QA modes fail before loading
the ordinary application or registering autostart. Normal unflagged QA and
production startup behavior remains unchanged.

Keep `runtime.mode` as `qa` in the profile config too. Configure the actual HTTPS
API, WSS endpoint, verified public transport CA and expected deployment/server
identity. Keep strict certificate validation and normal security settings.
Use normal CMS approval for a new profile's pairing; do not copy another
installation's device ID or private certificate material.

When converting an existing owned development test profile, preserve that same
profile, identity and caches. Record hashes and back up its config and marker
inside its protected QA directory. Stop only its owned Player, retain the old
marker backup, create the separate QA marker, and change only the runtime mode
and process launch selectors. Do not reset pairing or overwrite device-state,
certificate, key, completion binder or cache files. Use an artifact containing
this QA profile support before launching with the new flag.

The dispatcher selects the owned Electron `userData` and its separate private
`chromium-session` child for Electron `sessionData` before ordinary service
initialization and the single-instance lock. Chromium's own cache must not share
the application media/log cache: initializing Chromium at that same cache path
can delete the application's existing cache directories on Windows. Every
selected or persisted config/cache/identity/TLS path must be disjoint from the
Chromium child, including case-insensitive aliases and ancestor/descendant
overlap. Existing session-directory symlinks or junctions are refused. This
separation does not change normal unflagged production or development profiles
and does not reset identity or application cache contents. Autostart registration is skipped
only for the validated private integration profile. `DARSHAN_AUTOSTART_ENABLED=false`
alone is not this isolation mechanism: normal startup may change an existing
OS login entry when it applies that setting.

Verify the actual Windows desktop window covers the full display bounds after
launch, including the taskbar region. Record the same device/certificate/cache
identity before and after conversion, normal backend control and visible
playback. Source tests or fullscreen flags alone do not establish native
placement or physical output qualification.

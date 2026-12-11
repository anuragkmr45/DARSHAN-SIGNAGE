# Windows published-cache integrity

Native Windows evidence showed different same-length bytes with identical file
identity, size, mtime and ctime, including nanosecond stamps. Timestamp precision,
watchers, delayed rehashes and increasing Live deadlines do not resolve that race.

Windows published pins now acquire an unprivileged OS read-sharing handle before
the existing streamed SHA-256 verification. The handle excludes writes and
deletion/rename, including pre-existing conflicting writers. Its native volume
and file identity must match Node's exact BigInt identity. Readiness also requires
the live broker, exact owner, current generation and unchanged file stamps.
No large-file hashing runs synchronously in the watchdog/status path.

Each owner retains its own handle. Replacement verification acquires the new
handle before releasing its previous receipt. Release revokes readiness
synchronously; physical close is acknowledged asynchronously. Cache writes join
pending closes. Forced purge fences admission, joins verification/reader close,
closes the broker and waits for actual process exit before deleting files.
Unexpected broker failure revokes readiness; it cannot grant playback authority.
Parent-pipe EOF closes all handles on parent exit. No service, scheduled task,
administrator privilege, collector or time configuration is installed.

`npm run build` compiles the fixed C# helper using the Windows .NET Framework
compiler. The x64 NSIS package includes it at `resources/native/` (outside ASAR).
The compiler is a builder prerequisite, not a player operation. Windows requires
the normal .NET Framework4.6.2-or-later runtime; missing helper/runtime or failed locks fail
closed. A new ASAR alone is insufficient for older installations without the
helper: use the matching full installer and verify both ASAR and helper hashes.
Existing configuration, pairing, certificates, profile, cache and autostart must
remain selected/preserved by the supported installation/update procedure.
Long-path normalization is enabled only inside the helper using AppContext;
validated filesystem calls use Windows extended-length paths, so they do not
depend on a machine/registry long-path policy change. Native tests cover Unicode and
paths longer than MAX_PATH as well as normal short paths.

References: [Windows sharing modes](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew),
[native file identity](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/ns-fileapi-by_handle_file_information),
[.NET long-path support](https://learn.microsoft.com/en-us/dotnet/framework/migration-guide/retargeting/4.6.x).

Native tests prove write/delete/replace rejection, pre-existing-writer refusal,
multiple owners, exact release, helper death/EOF cleanup and missing-helper/link
rejection. Successful hash verification does not qualify visible playback,
installation/upgrade, fleet capacity or production deployment.

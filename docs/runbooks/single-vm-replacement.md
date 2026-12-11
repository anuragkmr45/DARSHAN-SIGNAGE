# Targeted staging single-VM fresh replacement

This procedure applies only to staging `darshan-cms` / `192.168.128.74`, site
`pxe-drdo-single`, from installed release `2026-12-02-3e8604b-single-vm`.
It is not a production updater or an in-place schema downgrade. The operator
approved replacing this site's application database and resetting its dedicated
Valkey application/job index. All six volume objects, existing MinIO objects,
monitoring contents, certificates, trust, credentials, authority identities,
original deployment files and Windows profiles/caches are retained.

Use a separately signed `fresh-replacement` handoff. The earlier signed
`fresh-install-only` folder is deliberately refused. Never delete a release
marker, rename volumes/site IDs, run `--replace-cms` over the installed site or
bypass Backend upgrade restore-evidence admission.

## Commands in the verified handoff

Verify the delivered launcher, verifier and manifest hashes against the independent
handoff receipt, then run its verifier. The launcher copies and authenticates every
signed byte into root-owned storage before importing any delivered Python module. Copy the complete folder to a private
staging directory. From that directory use the actual published manifest hash:

```bash
bash verify-package.sh
sudo bash start-replacement.sh prepare <published-manifest-sha256>
sudo bash start-replacement.sh apply <published-manifest-sha256>
sudo bash start-replacement.sh status <published-manifest-sha256>
```

`prepare` verifies signatures and actual current target state, seals the package
under root-owned transaction storage, stages a new signed versioned release,
and asks locally for the initial CMS administrator password. No password is
accepted in chat. Staging roles does not activate them or run host preparation.
The exact old container IDs, mounts, image IDs, restart policies, OIDs, protected
configuration hashes/owners/modes, authority/witness records and Valkey index
are bound before retirement. They are rechecked under the lifecycle lock.

`apply` durably fences systemd and Docker automatic restarts, stops only the
exact owned old application cohort, and never restarts the ended managed Media
instance. It renames the original application database to the signed retained
name, creates a fresh database with the original name/owner/locale, resets only
the approved actual Valkey DB index, then runs the canonical fresh-database
INSTALL/migration/finalization guards. It does not convert an upgrade into an
unguarded installation. Storage-engine image bytes must match the installed
PostgreSQL/MinIO/Valkey engines. All old MinIO objects are retained; the fresh
application database has no old media authoring records.

Ordinary and Live authority identities remain unchanged. New Media activation
creates a fresh managed instance. Six-role health and preservation checks must
pass before model, manager and release metadata are published coherently.
Systemd finalization runs outside the lifecycle flock and is followed by health.
A successful command does not qualify visible player playback or fleet capacity.

## Failure and rollback

Never repeat a failed destructive step blindly. Inspect `status` and the
protected `journal.json`, `commands.jsonl` and receipts under
`/var/lib/darshan/single-vm/pxe-drdo-single/replacement-transactions/<transaction>/`.
Command logs include timestamps, arguments, exit codes and output hashes;
password values and raw credential-bearing output are not logged.

For a fully recorded database split, the signed controller's recovery command is:

```bash
sudo bash start-replacement.sh rollback <published-manifest-sha256>
```

Recovery fences the current exact cohort, requires any new managed Media death
proof/ACK and database teardown barrier, retains the failed replacement database
under its signed failed name, and restores the original database **OID** under
its original name. The original database was never migrated by replacement.
It retains both database objects, never performs a schema downgrade or drops a
volume. A partial SQL operation without a trustworthy recorded new OID refuses
automatic recovery and requires inspection; there is no force switch.

Old lifecycle scripts remain byte-for-byte intact. A controller-owned adapter
adds only a protected final Compose `restart: no` override during recovery.
Original role verification, locks, image, compatibility, SSO cleanup, readiness,
watchdog/witness and fresh managed-Media guards remain in place. Expanded Compose
configuration must differ only in restart policy; generated adapter provenance
records the original, rendered and override SHA-256 values. No PATH/BASH_ENV
interception is used. Original witness templates are restored through the old
signed host-preparation procedure. The old ended managed instance is never
restarted. Normal restart policies return only after coherent old health and
metadata restoration. Late finalization retries finish forward without repeating
inverse SQL or creating another old cohort.

The approved Valkey reset is not undone; it contains transient application jobs,
not the retained application database. Do not infer production backup/recovery
qualification from this targeted staging database-identity recovery.

## Windows and qualification

Use the matching full Windows installer and the handoff's normal-account helper
under approved Windows execution policy. Never bypass execution policy or TLS.
Retain original profiles, certificates, pairing material, cache and autostart.
A fresh server database no longer contains old pairing records: re-enrollment
must use the normal supported player/CMS journey; do not erase an old profile to
force pairing. Keep that journey BLOCKED if the product has no supported route.

Native PostgreSQL/Valkey primitive tests and fixture transaction tests do not
qualify a complete target deployment. Actual target replacement, rollback,
paired Windows playback and restart remain NOT RUN until observed. Windows 10,
10–15-player capacity, simultaneous Live, wired/soak, backup/recovery and historical
intermittent Live reply-drop qualifications remain separately explicit.

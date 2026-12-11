# Existing single-VM updates: preparation, not an activation procedure

The existing fresh installer is not an updater. `--replace-cms` only retires the
explicit old distributed CMS project; it does not migrate an installed single-VM
site. A copied deployment directory is not installation evidence. Never remove
markers, change site/project/volume names, adopt an untracked DB implicitly, or
use a fresh installation to evade upgrade/recovery checks.

## Current supported tooling

- `scripts/single-vm/inspect-single-vm.py`: read-only live inventory. Run on the
  actual VM with local sudo and redirect stdout to a protected local JSON file.
  It records installation markers and site model separately from release-folder
  presence, systemd unit state, Docker ownership labels, image IDs, actual mounts,
  resource/tool versions, configuration hashes and public certificate information.
  It does not print environment secrets, private key bytes or certificate keys.
- `scripts/single-vm/single_vm_update.py plan`: verifies the delivery manifest hash,
  independently pinned signing key, signature and manifest-listed bytes directly.
  It never executes the package verifier. It assesses an inventory against an
  update-scoped signed site model with `volume_provisioning_mode=require-existing`.
  Fresh-install candidates, changed sites/addresses/volumes, absent/disagreeing
  installation records and mixed release directories are rejected.
- The `Journal` library provides exclusive-lock, owner/mode/no-link admission,
  durable append-before-side-effect records, immutable transaction identity,
  ordered phases, torn-write detection and explicit migration uncertainty.
  A failure at or after `MIGRATION_STARTED` requires recovery review, including
  when the migration command never returned. No journal phase authorizes effects.
- The updated manager checks the fixed maintenance marker
  `/var/lib/darshan/single-vm/<site>/update-maintenance.json` while holding its
  existing global lock. Start/restart fail closed while it exists, including a
  dangling symlink. Scoped stop/status remain available. There is no force flag.
  This is source implementation only until installed through a qualified update.

There is deliberately **no apply/rollback CLI** yet. These tools are preparation
and admission components, not a complete release-switch updater. `plan` always
reports `activation_allowed=false`; even a complete offline observation leaves
live checks, restore evidence, migration admission and actuator tests pending.
No target restart, migration, installation or playback test has been performed
by the local fixtures. The current signed fresh-install candidate cannot be
relabeled update-compatible.

## Offline preparation commands

On the actual target, from a privately copied collector directory:

```bash
umask 077
sudo python3 inspect-single-vm.py > installed-single-vm-inventory.json
```

The inspection may report permissions/tool failures. Preserve them; do not infer
that an unreadable or absent marker proves a fresh database. Do not publish this
inventory publicly; it contains internal addresses, volume names and fingerprints.

When a new signed **update** package and actual inventory exist, admission can be
assessed locally (replace the paths/hash with that package's independent record):

```bash
python3 scripts/single-vm/single_vm_update.py plan \
  --package /path/to/signed-update-package \
  --inventory /path/to/installed-single-vm-inventory.json \
  --expected-manifest-sha256 <independently-published-sha256>
```

This command is read-only. It does not stage, stop, migrate or activate anything.
Inventory supplied as a file cannot replace live target admission. All target
qualification remains NOT RUN until that admission and acceptance actually run.

## Required actuator contract before an update can be offered

1. Compare actual installed marker, installed manager model, active-role markers,
   service unit, physical Compose paths and project/service ownership. Preserve
   the old versioned release, installed metadata and exact volume/image records.
2. Build new roles with `require-existing`, exact existing volumes/projects and
   verified preserved credentials, PKI, ordinary-authority generation/epoch and
   private Live inputs. Do not rotate or recreate them from a package example.
3. Verify resource policy, signed compatibility metadata, image IDs/platforms,
   DB engine/schema/migration ledger and a forward migration plan. Require fresh
   site/policy-matching independently signed isolated-restore evidence and its
   root-owned pinned recovery key **before any stop or Live disable**. A local
   backup file or a manually typed PASS is not that evidence.
4. Install a validated maintenance fence with its own preservation/restore plan,
   coordinating the current systemd manager before taking the long-held global
   update lock. Do not hold that lock across `systemctl stop/restart`: the manager
   ExecStop takes the same lock. Maintain canonical per-role locks as well.
5. Quiesce new Live authority, stop the exact old Media instance using its signed
   role with its witness armed, preserve its immutable outbox and require the
   exact witness/body-hash acknowledgement plus confirmed admission/participant
   teardown/capacity release before interrupting Backend. Process exit is not
   acknowledgement; a fresh instance cannot free old unresolved admissions.
6. Use canonical Backend `upgrade.sh`/deployment-state, signed recovery admission
   and forward migrations. Keep existing identity, compatibility, TLS, authority,
   expiry, watchdog and teardown guards. Never replace migrations with ad hoc SQL.
7. Activate affected roles in a compatible order, establish a fresh guarded Media
   instance without rotating private identity, enable Backend Live only after
   prerequisite checks, and obtain all required role and actual-player acceptance.
8. Durably publish the new installed model/manager/service metadata and release
   record only after the commit gates. Interrupted partial publication must remain
   fenced, reconstructable and resumable, not be mistaken for the old healthy site.

## Rollback and recovery

Before a migration, restarting an old prepared role requires verified compatibility
and exact ownership. After migration begins, do not automatically start old images
or claim schema rollback. Restore the approved compatible DB/object state using
verified recovery evidence and the approved recovery plan. Preserve six volumes,
old role directories, certificates, authority witnesses, device identities and all
update evidence. `recover-old-cms.sh` only recovers retained distributed CMS
containers; it is not an installed single-VM/database rollback procedure.

## Local validation and remaining work

`python3 scripts/single-vm/update-tooling.test.py` exercises signed-package rejection,
metadata/volume/cohort checks, journal crash/lock/identity cases, and manager fence
ordering with owned fixtures. Runtime portions are SIMULATED, not staging PASS.
Actual target inventory/restore/migrations, the fenced actuator, atomic multi-file
release publication, full Windows installer preservation/visible playback and
post-migration recovery rehearsal remain outstanding. Reuse the existing Windows
EXE only while its Player tree remains unchanged; supporting-tool commits do not
relabel the compiled installer or establish compatibility with an unknown target.

## Separate authorized staging fresh replacement

The targeted fresh-database procedure is documented in
`single-vm-replacement.md`. It is a distinct operation with explicit application
data/cache-reset authorization, retained database identities and its own signed
replacement contract. It does not enable general upgrades or bypass the upgrade
restore-evidence verifier. Actual target replacement and rollback qualification
remain NOT RUN until the complete candidate is exercised there.

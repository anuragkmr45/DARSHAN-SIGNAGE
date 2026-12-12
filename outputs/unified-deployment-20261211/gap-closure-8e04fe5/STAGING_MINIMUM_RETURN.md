# Minimum staging-side return — read-only; no deployment

Staging TCP22 is unavailable from this Ubuntu builder. These commands run from a
Windows machine already on the staging network. This is a source/evidence batch,
not a deployment supplement or a verified handoff. Do not apply the old fresh
installer, alter R2, restart its ended Media or reset any volume.

Copy only these two existing files to the Windows operator's working directory:

- `scripts/single-vm/inspect-single-vm.py`
- `outputs/unified-deployment-20261211/gap-closure-8e04fe5/STAGING_READONLY_COLLECTOR.sig`

Collector SHA-256: `0c7c5af8e144c38a17b06d831aab28925bc905e008fbea99e38c7ea5f3ab7ac7`.
Signature SHA-256: `76745e99fe97f1f1caf25aae3e5fb2b4b697a894c6c511b5030c238535b36734`.
Verify the script in Windows PowerShell before transfer:

```powershell
if ((Get-FileHash .\inspect-single-vm.py -Algorithm SHA256).Hash -ine '0c7c5af8e144c38a17b06d831aab28925bc905e008fbea99e38c7ea5f3ab7ac7') { throw 'Collector changed' }
if ((Get-FileHash .\STAGING_READONLY_COLLECTOR.sig -Algorithm SHA256).Hash -ine '76745e99fe97f1f1caf25aae3e5fb2b4b697a894c6c511b5030c238535b36734') { throw 'Signature changed' }
ssh -o StrictHostKeyChecking=yes darshan-cms@192.168.128.74 "mkdir -m 700 darshan-readonly-input-20261212-c80e048"
if ($LASTEXITCODE -ne 0) { throw 'Input directory already exists or creation failed; preserve it and stop' }
scp -o StrictHostKeyChecking=yes .\inspect-single-vm.py .\STAGING_READONLY_COLLECTOR.sig darshan-cms@192.168.128.74:~/darshan-readonly-input-20261212-c80e048/
if ($LASTEXITCODE -ne 0) { throw 'Transfer failed; stop' }
ssh -o StrictHostKeyChecking=yes darshan-cms@192.168.128.74
```

Use the independently approved SSH host key; never accept a replacement blindly.
Passwords stay in the local terminal. At the Ubuntu staging prompt:

```bash
set -euo pipefail
umask 077
cd "$HOME/darshan-readonly-input-20261212-c80e048"
inv_root=$(sudo mktemp -d /var/tmp/darshan-inventory.XXXXXX)
sudo install -o root -g root -m 0600 "$PWD/inspect-single-vm.py" "$inv_root/inspect.py"
sudo install -o root -g root -m 0600 "$PWD/STAGING_READONLY_COLLECTOR.sig" "$inv_root/inspect.sig"
printf '0c7c5af8e144c38a17b06d831aab28925bc905e008fbea99e38c7ea5f3ab7ac7  %s\n' "$inv_root/inspect.py" | sudo sha256sum -c -
printf '76745e99fe97f1f1caf25aae3e5fb2b4b697a894c6c511b5030c238535b36734  %s\n' "$inv_root/inspect.sig" | sudo sha256sum -c -
key_pin=$(sudo openssl pkey -pubin -in /etc/darshan/trust/release-signing.pem -outform DER | sha256sum | cut -d ' ' -f 1)
test "$key_pin" = '7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c'
sudo openssl dgst -sha256 -verify /etc/darshan/trust/release-signing.pem -signature "$inv_root/inspect.sig" "$inv_root/inspect.py"
results_dir="$HOME/darshan-readonly-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -m 0700 "$results_dir"
sudo env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin python3 -I -B "$inv_root/inspect.py" > "$results_dir/installed-inventory.json"
sudo env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin docker info --format '{{.ServerVersion}} | {{.Driver}} | {{json .DriverStatus}}' > "$results_dir/docker-store.txt"
dpkg-query -W -f='${Package}\t${Version}\t${Architecture}\n' > "$results_dir/installed-packages.tsv"
(cd "$results_dir" && sha256sum installed-inventory.json docker-store.txt installed-packages.tsv > SHA256SUMS.txt)
printf 'RETURN DIRECTORY: %s\n' "$results_dir"
```

Return that printed directory using SCP through the staging-side Windows machine.
It contains no password or private-key bytes. The root-owned collector copy is
retained as evidence; no services, database, volumes or transaction are modified.

## What this closes, and what it does not

The three outputs establish current host/release/Compose mounts, resource and
image-store/package observations. They do not prove database ownership/schema,
protected authority bindings, native offline dependency installation or lifecycle
acceptance. Required next inputs before signed mutation commands can be issued:

1. An approved isolated staging test target/scenario; do not use the blocked R2
   site as a disposable fixture. Exact current site/endpoints/volume/CA policy.
2. Exact signed site descriptor + executionv2 and recovery/forward strategy with
   independently approved recovery evidence; actual reset/legacy authorization
   and scope only for the applicable test. R2 continuation additionally needs its
   original protected journal/snapshot plus independently signed import bindings.
3. Current exact Linux and Windows prerequisite inventories and approved offline
   providers/dependencies, including image-store compatibility proof.
4. Independently approved qualification authority public key/pin and signing
   access. Only the release signer is currently found in the builder's approved
   key directory; it cannot sign as the independent qualification authority.
5. Source/component/bundle/helper/installer/site/prerequisite exact bindings, then
   actual final public-command lifecycle/crash/recovery and Windows paired/playback
   receipts, before all12 gates can be honestly signed. Hash-only or simulated
   receipts do not replace them.

The eventual Ubuntu mutation entry point remains `sudo ./deploy.sh --package ...`
with independent manifest/key pins and explicit operation/transaction authorization.
Exact values are emitted only after the target facts above are known and signed;
there is no safe runnable mutation batch with invented manifest/transaction hashes.
The final Windows entry point remains the normal-account `Deploy-Player.exe`.

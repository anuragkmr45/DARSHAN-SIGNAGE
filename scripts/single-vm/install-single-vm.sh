#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
package_root="$(pwd -P)"
[[ "$(id -u)" == 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
replace_cms=false
password_file=''
while (( $# )); do
  case "$1" in
    --replace-cms) replace_cms=true; shift ;;
    --admin-password-file) password_file="${2:?Password file path required}"; shift 2 ;;
    *) echo 'Usage: sudo bash install-single-vm.sh [--replace-cms] [--admin-password-file <protected-local-file>]' >&2; exit 2 ;;
  esac
done
for command in python3 openssl curl jq systemctl tar sha256sum docker ip flock; do
  command -v "$command" >/dev/null || { echo "Missing offline prerequisite: $command" >&2; exit 1; }
done
docker compose version >/dev/null
bash ./verify-package.sh
bash ./check-host.sh
site="$(jq -er .site SINGLE_VM.json)"
release="$(jq -er .release SINGLE_VM.json)"
address="$(jq -er .address SINGLE_VM.json)"
[[ "$site" =~ ^[a-z0-9][a-z0-9-]{0,62}$ && "$release" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || exit 1
ip -j -4 address | jq -e --arg ip "$address" 'any(.[].addr_info[]; .local == $ip)' >/dev/null || { echo 'This package targets a different VM IPv4 address.' >&2; exit 1; }
exec 8>"/var/lock/darshan-single-vm-$site.lock"
flock -n 8 || { echo 'Another single-VM operation is active.' >&2; exit 1; }
state="/var/lib/darshan/single-vm/$site"
release_root="/opt/darshan/$release"
mkdir -p results
chmod 700 results
log="$package_root/results/install-$(date -u +%Y%m%dT%H%M%SZ).log"
exec > >(tee -a "$log") 2>&1
printf 'Installation UTC: %s\nSite: %s\nRelease: %s\n' "$(date -u +%FT%TZ)" "$site" "$release"
if [[ -e "$state/release" ]]; then
  [[ "$(cat "$state/release")" == "$release" ]] || { echo 'A different release is installed; use its documented update procedure.' >&2; exit 1; }
else
  for volume in $(jq -er '.volumes[]' SINGLE_VM.json); do
    if docker volume inspect "$volume" >/dev/null 2>&1; then echo "Fresh install refuses existing target volume: $volume" >&2; exit 1; fi
  done
  install -d -m 0700 "$state"
  printf '%s\n' "$release" > "$state/release"
fi
trust=/etc/darshan/trust/release-signing.pem
if [[ -e "$trust" ]]; then
  expected="$(openssl pkey -pubin -in trust/release-signing.pem -outform DER | sha256sum | cut -d' ' -f1)"
  actual="$(openssl pkey -pubin -in "$trust" -outform DER | sha256sum | cut -d' ' -f1)"
  [[ "$actual" == "$expected" ]] || { echo 'Existing pinned trust key differs; it was preserved.' >&2; exit 1; }
else
  install -d -m 0755 /etc/darshan/trust
  install -m 0644 trust/release-signing.pem "$trust"
fi

run_role() { local role="$1"; shift; (cd "$release_root/$role"; "$@"); }
for role in data valkey backend cms observability media; do
  archive="transfer/$site-$release-$role.tgz"
  if [[ ! -d "$release_root/$role" ]]; then
    bash transfer/install-signed-role.sh --archive "$archive" --role "$role" --release-root "$release_root"
  fi
  expected_manifest="$(tar -xOzf "$archive" --occurrence=1 "$role/ROLE_MANIFEST.sha256" | sha256sum | cut -d' ' -f1)"
  actual_manifest="$(sha256sum "$release_root/$role/ROLE_MANIFEST.sha256" | cut -d' ' -f1)"
  [[ "$actual_manifest" == "$expected_manifest" ]] || { echo "Staged $role differs from this candidate; preserved. Do not mix same-named releases." >&2; exit 1; }
  run_role "$role" ./verify-role.sh
  # Every top-level role shell helper is invoked as an executable. Validate the
  # extracted modes before retiring the old CMS or starting any new service.
  while IFS= read -r -d '' helper; do
    [[ -x "$helper" ]] || { echo "Packaged role helper is not executable: $helper" >&2; exit 1; }
  done < <(find "$release_root/$role" -maxdepth 1 -type f -name '*.sh' -print0)
  run_role "$role" ./prepare-host.sh
  if ! run_role "$role" ./load-images.sh --verify-loaded; then
    run_role "$role" ./load-images.sh
  fi
done
source ./prepare-admin-input.sh
if "$replace_cms" && [[ ! -f "$state/old-cms-stopped" ]]; then
  old_project="$(jq -er .old_cms_project SINGLE_VM.json)"
  [[ "$old_project" == darshan-pxe-drdo-cms ]] || { echo 'Unknown old CMS project; not removed.' >&2; exit 1; }
  mapfile -t containers < <(docker ps -aq --filter "label=com.docker.compose.project=$old_project")
  for container in "${containers[@]}"; do
    role="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$container")"
    case "$role" in cms|node-exporter|nginx-exporter|metrics-gateway) ;; *) echo "Unexpected service in old CMS project: $role" >&2; exit 1 ;; esac
  done
  printf '%s\n' "${containers[@]}" > "$state/old-cms-container-ids"
  printf 'Stopping %s containers from old CMS project %s; keeping containers, volumes and other projects.\n' "${#containers[@]}" "$old_project"
  if (( ${#containers[@]} )); then docker stop "${containers[@]}"; fi
  touch "$state/old-cms-stopped"
fi
for role in data valkey; do run_role "$role" ./start.sh; run_role "$role" ./health-check.sh; done
if [[ ! -f "$state/ordinary-authority.json" && -e "/etc/darshan/sites/$site/ordinary-authority/ordinary-witness.json" ]]; then
  echo 'Existing authority has no matching installation record; preserved for recovery.' >&2; exit 1
fi
if [[ ! -f "$state/ordinary-authority.json" ]]; then
    python3 - "$state/ordinary-authority.json" "$site" <<'PY'
import json,os,sys,uuid
fd=os.open(sys.argv[1],os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as out:
    json.dump({'version':1,'deployment_id':sys.argv[2],'generation':'1','epoch':str(uuid.uuid4())},out)
    out.flush();os.fsync(out.fileno())
PY
fi
witness="/etc/darshan/sites/$site/ordinary-authority/ordinary-witness.json"
if [[ -e "$witness" || -L "$witness" ]]; then
  python3 - "$witness" "$state/ordinary-authority.json" <<'PY'
import json,os,stat,sys
fd=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW)
with os.fdopen(fd) as stream:
    info=os.fstat(stream.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_mode&0o022: raise SystemExit('Unsafe existing ordinary authority; preserved')
    if json.load(stream)!=json.load(open(sys.argv[2])): raise SystemExit('Existing ordinary authority differs from retained identity; preserved')
PY
else
  run_role backend ./authority-maintenance.sh write --maintenance-confirmed --deployment "$site" \
    --generation "$(jq -er .generation "$state/ordinary-authority.json")" --epoch "$(jq -er .epoch "$state/ordinary-authority.json")"
fi
backend_state="$(run_role backend ./deployment-state.sh status)"
if jq -e '.run.status == "COMPLETE" and .run.mode == "INSTALL" and .run.last_step == "FULL_ACCEPTANCE_COMPLETE"' <<<"$backend_state" >/dev/null; then
  run_role backend ./start.sh
else
  run_role backend ./deploy.sh
fi
backend_state="$(run_role backend ./deployment-state.sh status)"
jq -e --arg release "$release" --arg site "$site" --arg manifest "$(sha256sum "$release_root/backend/ROLE_MANIFEST.sha256" | cut -d' ' -f1)" \
  '.run.release_id == $release and .run.site_name == $site and .run.role_manifest_sha256 == $manifest and .run.mode == "INSTALL" and ((.run.status == "RUNNING" and .run.last_step == "BACKEND_ACCEPTED") or (.run.status == "COMPLETE" and .run.last_step == "FULL_ACCEPTANCE_COMPLETE"))' <<<"$backend_state" >/dev/null || { echo 'Backend has not reached accepted installation state.' >&2; exit 1; }
run_role backend ./authority-maintenance.sh check
touch "$state/backend-installed"
run_role cms ./start.sh
run_role cms ./health-check.sh
run_role backend ./finalize-install.sh
touch "$state/install-finalized"
private="/etc/darshan/sites/$site/live"
if [[ ! -f "$state/live-provisioned" ]]; then
  if [[ ! -d "$private/backend" ]]; then run_role backend python3 ./provision-live-private.py backend --metadata ./LIVE_RUNTIME.json; fi
  install -m 0600 -o 1000 -g 1000 "$release_root/backend/certs/transport-ca.crt" "$private/backend/site-ca.crt"
  if [[ ! -d "$private/media" ]]; then
    imports="$(mktemp -d /var/tmp/darshan-single-live.XXXXXX)"
    trap 'rm -rf "$imports"' EXIT
    for input in authority.json control-secret witness-secret; do install -m 0600 "$private/backend/$input" "$imports/$input"; done
    run_role media python3 ./provision-private.py media --metadata ./role.json \
      --authority-import "$imports/authority.json" --control-import "$imports/control-secret" --witness-import "$imports/witness-secret" \
      --tls-cert-import "$release_root/media/tls/media.crt" --tls-key-import "$release_root/media/tls/media.key" --ca-import "$release_root/media/tls/site-ca.crt"
    rm -rf "$imports"
    trap - EXIT
  fi
  touch "$state/live-provisioned"
fi
run_role media ./start.sh
run_role backend ./live-runtime.sh enable
run_role observability ./start.sh
for role in data valkey backend cms media observability; do run_role "$role" ./health-check.sh; done
install -d -m 0750 "/opt/darshan/single-vm/$site"
install -m 0640 SINGLE_VM.json "/opt/darshan/single-vm/$site/SINGLE_VM.json"
install -m 0750 manage-single-vm.sh "/opt/darshan/single-vm/$site/manage-single-vm.sh"
cat > "/etc/systemd/system/darshan-single-vm-$site.service" <<UNIT
[Unit]
Description=DARSHAN single-VM services ($site)
Wants=network-online.target docker.service
After=network-online.target docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/darshan/single-vm/$site/manage-single-vm.sh start
ExecStop=/opt/darshan/single-vm/$site/manage-single-vm.sh stop
TimeoutStartSec=600
TimeoutStopSec=180
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable "darshan-single-vm-$site.service"
flock -u 8
systemctl start "darshan-single-vm-$site.service"
touch "$state/complete"
echo 'PASS: six-role service health. Actual player playback and Live must be verified separately.'
echo "CMS: https://$address"
echo "Evidence: $log"

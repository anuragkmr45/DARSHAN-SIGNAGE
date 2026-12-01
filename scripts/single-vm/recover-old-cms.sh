#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(id -u)" == 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
bash ./verify-package.sh
site="$(jq -er .site SINGLE_VM.json)"
release="$(jq -er .release SINGLE_VM.json)"
old_project="$(jq -er .old_cms_project SINGLE_VM.json)"
[[ "$site" =~ ^[a-z0-9][a-z0-9-]{0,62}$ && "$release" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ && "$old_project" == darshan-pxe-drdo-cms ]] || exit 1
state="/var/lib/darshan/single-vm/$site"
[[ -f "$state/old-cms-container-ids" ]] || { echo 'No recorded old CMS containers; nothing was guessed or restarted.' >&2; exit 1; }
mapfile -t previous < <(sed '/^$/d' "$state/old-cms-container-ids")
(( ${#previous[@]} )) || { echo 'No previous CMS containers were recorded.' >&2; exit 1; }
for container in "${previous[@]}"; do
  [[ "$container" =~ ^[0-9a-f]{12,64}$ ]] || exit 1
  [[ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$container")" == "$old_project" ]] || { echo 'Recorded old CMS ownership changed.' >&2; exit 1; }
  role="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$container")"
  case "$role" in cms|node-exporter|nginx-exporter|metrics-gateway) ;; *) echo 'Unexpected old CMS service; stopped.' >&2; exit 1 ;; esac
done
# Stop the service before acquiring its manager's lock, avoiding self-deadlock.
if [[ -f "/etc/systemd/system/darshan-single-vm-$site.service" ]]; then
  systemctl stop "darshan-single-vm-$site.service"
  systemctl disable "darshan-single-vm-$site.service"
fi
exec 8>"/var/lock/darshan-single-vm-$site.lock"
flock -n 8 || { echo 'Another single-VM operation is active.' >&2; exit 1; }
if [[ -f "/etc/darshan/sites/$site/live/host/active.env" ]]; then
  (cd "/opt/darshan/$release/media"; ./stop.sh)
fi
for role in observability media cms backend valkey data; do
  mapfile -t current < <(docker ps -q --filter "label=com.docker.compose.project=darshan-$site-$role")
  if (( ${#current[@]} )); then docker stop "${current[@]}"; fi
done
docker start "${previous[@]}"
date -u +%FT%TZ > "$state/old-cms-recovered-at"
rm -f "$state/old-cms-stopped"
echo 'Old CMS containers restarted. New volumes and identities retained. Verify the old distributed services and original player profile separately.'

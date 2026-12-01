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
# Partial activation may launch containers before the normal active-release
# marker exists. Recovery uses their exact site/release/Compose ownership, never
# a broad stop or a bypass of the role's normal active-release guard.
validate_recovery_container() {
  local container="$1" role="$2" directory="/opt/darshan/$release/$2" service actual_files
  local -a compose_files=(-f "$directory/docker-compose.yml")
  [[ "$container" =~ ^[0-9a-f]{12,64}$ ]] || return 1
  [[ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$container")" == "darshan-$site-$role" ]] || return 1
  [[ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")" == "$directory" ]] || return 1
  service="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$container")" || return 1
  actual_files="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$container")" || return 1
  if [[ "$actual_files" != "$directory/docker-compose.yml" ]]; then
    # live-runtime.sh deliberately recreates API/worker with this exact shipped
    # overlay. No other role/service or arbitrary extra Compose file is accepted.
    [[ "$role" == backend && ( "$service" == api || "$service" == worker ) && "$actual_files" == "$directory/docker-compose.yml,$directory/docker-compose.live.yml" ]] || return 1
    compose_files+=(-f "$directory/docker-compose.live.yml")
  fi
  docker compose --env-file "$directory/.env.production" "${compose_files[@]}" config --services | grep -Fx -- "$service" >/dev/null
}
for role in observability media cms backend valkey data; do
  selected="$(docker ps -q --filter "label=com.docker.compose.project=darshan-$site-$role")"
  while IFS= read -r container; do
    [[ -n "$container" ]] || continue
    validate_recovery_container "$container" "$role" || { echo "Recovery ownership mismatch for $role; no containers stopped." >&2; exit 1; }
  done <<<"$selected"
done
# Stop the service before acquiring its manager's lock, avoiding self-deadlock.
failed=0
if [[ -f "/etc/systemd/system/darshan-single-vm-$site.service" ]]; then
  systemctl stop "darshan-single-vm-$site.service" || { echo 'FAIL: unit stop; attempting scoped recovery stops.' >&2; failed=1; }
  systemctl disable "darshan-single-vm-$site.service" || { echo 'FAIL: disable new unit.' >&2; failed=1; }
fi
exec 8>"/var/lock/darshan-single-vm-$site.lock"
flock -n 8 || { echo 'Another single-VM operation is active.' >&2; exit 1; }
media_safe=true
if [[ -f "/etc/darshan/sites/$site/live/host/active.env" ]]; then
  (cd "/opt/darshan/$release/media"; ./stop.sh) || { echo 'FAIL: fenced Media stop; preserving witness and watchdog.' >&2; failed=1; media_safe=false; }
fi
for role in observability media cms backend valkey data; do
  # Media shutdown belongs to the exact-instance fenced helper above.
  [[ "$role" != media ]] || continue
  current_output="$(docker ps -q --filter "label=com.docker.compose.project=darshan-$site-$role")" || { failed=1; continue; }
  if [[ -n "$current_output" ]]; then
    mapfile -t current <<<"$current_output"
    for container in "${current[@]}"; do
      validate_recovery_container "$container" "$role" || { echo "Recovery ownership changed for $role; stopped." >&2; exit 1; }
    done
    docker stop "${current[@]}" || { echo "FAIL: scoped $role stop" >&2; failed=1; }
  fi
done
safe_to_restore=true
for role in observability media cms backend valkey data; do
  remaining="$(docker ps -q --filter "label=com.docker.compose.project=darshan-$site-$role")" || { safe_to_restore=false; continue; }
  if [[ -n "$remaining" ]]; then echo "FAIL: new-site $role still running; old CMS not started." >&2; safe_to_restore=false; fi
done
"$safe_to_restore" && "$media_safe" || exit 1
docker start "${previous[@]}"
date -u +%FT%TZ > "$state/old-cms-recovered-at"
rm -f "$state/old-cms-stopped"
echo 'Old CMS containers restarted. New volumes and identities retained. Verify the old distributed services and original player profile separately.'
exit "$failed"

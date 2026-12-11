#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(id -u)" == 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
action="${1:-status}"
site="$(jq -er .site SINGLE_VM.json)"
release="$(jq -er .release SINGLE_VM.json)"
[[ "$site" =~ ^[a-z0-9][a-z0-9-]{0,62}$ && "$release" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || exit 1
release_root="/opt/darshan/$release"
# An incomplete update must not be turned into a restart of the old cohort.
# Stop/status remain available for guarded teardown and inspection. There is no
# force flag: the future update/recovery procedure owns removal of this fence.
require_no_update_maintenance() {
  local requested="$1" fence="$2"
  case "$requested" in start|restart) ;; *) return 0 ;; esac
  if [[ -e "$fence" || -L "$fence" ]]; then
    echo 'Single-VM update maintenance is active; start/restart refused. Inspect the retained update journal.' >&2
    return 1
  fi
}
exec 8>"/var/lock/darshan-single-vm-$site.lock"
flock -n 8 || { echo 'Another single-VM operation is active.' >&2; exit 1; }
require_no_update_maintenance "$action" "/var/lib/darshan/single-vm/$site/update-maintenance.json"
run_role() { local role="$1"; shift; (cd "$release_root/$role"; "$@"); }
start_roles() {
  for role in data valkey backend cms; do run_role "$role" ./start.sh; done
  run_role media ./start.sh
  run_role backend ./live-runtime.sh enable
  run_role observability ./start.sh
}
stop_roles() {
  local failed=0
  # Backend availability must never prevent the remaining scoped stops. Each
  # script still runs in a fresh shell with its own fail-fast/fencing guards.
  run_role observability ./stop.sh || { echo 'FAIL: Observability stop' >&2; failed=1; }
  run_role backend ./live-runtime.sh disable || { echo 'FAIL: Backend Live disable' >&2; failed=1; }
  run_role media ./stop.sh || { echo 'FAIL: fenced Media stop' >&2; failed=1; }
  for role in cms backend valkey data; do
    run_role "$role" ./stop.sh || { echo "FAIL: $role stop" >&2; failed=1; }
  done
  return "$failed"
}
case "$action" in
  start) start_roles ;;
  restart) stop_roles; start_roles ;;
  stop) stop_roles ;;
  status)
    for role in data valkey backend cms media observability; do
      echo "Checking $role"
      run_role "$role" ./health-check.sh
    done
    ;;
  *) echo 'Usage: sudo bash manage-single-vm.sh start|stop|restart|status' >&2; exit 2 ;;
esac

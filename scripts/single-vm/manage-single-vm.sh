#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(id -u)" == 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
action="${1:-status}"
site="$(jq -er .site SINGLE_VM.json)"
release="$(jq -er .release SINGLE_VM.json)"
[[ "$site" =~ ^[a-z0-9][a-z0-9-]{0,62}$ && "$release" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || exit 1
release_root="/opt/darshan/$release"
exec 8>"/var/lock/darshan-single-vm-$site.lock"
flock -n 8 || { echo 'Another single-VM operation is active.' >&2; exit 1; }
run_role() { local role="$1"; shift; (cd "$release_root/$role"; "$@"); }
start_roles() {
  for role in data valkey backend cms; do run_role "$role" ./start.sh; done
  run_role media ./start.sh
  run_role backend ./live-runtime.sh enable
  run_role observability ./start.sh
}
stop_roles() {
  run_role observability ./stop.sh
  run_role backend ./live-runtime.sh disable
  run_role media ./stop.sh
  for role in cms backend valkey data; do run_role "$role" ./stop.sh; done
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

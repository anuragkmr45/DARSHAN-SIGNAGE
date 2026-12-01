#!/usr/bin/env bash
# Fresh installation/recovery only. Runtime mounts remain read-only.
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(id -u)" == 0 ]] || { echo 'Authority maintenance requires root.' >&2; exit 1; }
source ./.env.production
action="${1:?write, reconcile or check is required}"
shift
case "$action" in write|reconcile|check) ;; *) exit 2 ;; esac
[[ "$SITE_NAME" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || exit 1
authority="/etc/darshan/sites/$SITE_NAME/ordinary-authority"
if [[ "$action" != check ]]; then
  running="$(docker compose --env-file .env.production -f docker-compose.yml ps --status running -q api worker)"
  [[ -z "$running" ]] || { echo 'Stop both API and worker before authority maintenance.' >&2; exit 1; }
fi
install -d -m 0755 -o root -g root "$authority"
[[ ! -L "$authority" ]] || { echo 'Authority directory must not be a symlink.' >&2; exit 1; }
# Compose run -v can retain read_only from the service's existing mount. Use an
# explicit target-keyed override for this one-shot maintenance container only.
override="$(mktemp /var/tmp/darshan-authority-maintenance.XXXXXX.json)"
trap 'rm -f "$override"' EXIT
python3 - "$override" "$authority" "$action" <<'PY'
import json,sys
with open(sys.argv[1], 'w') as output:
    json.dump({'services': {'api': {'volumes': [{'type': 'bind', 'source': sys.argv[2],
        'target': '/run/darshan-authority', 'read_only': sys.argv[3] == 'check'}]}}}, output)
PY
docker compose --env-file .env.production -f docker-compose.yml -f "$override" run --rm --no-deps \
  --user 0:0 --entrypoint /bin/sh api -ec '
    cp -a /run/darshan-input-certs/. /app/certs/
    cp -a /run/darshan-input-secrets/. /run/secrets/
    exec node dist-cli/scripts/ordinary-authority-witness.js --file /run/darshan-authority/ordinary-witness.json "$@"
  ' authority-tool --action "$action" "${@}"

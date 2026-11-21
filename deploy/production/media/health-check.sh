#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source ./.env.production
source "$PRIVATE_ROOT/host/active.env"
[[ "${DARSHAN_ACTIVE_MEDIA_RELEASE:-}" == "$DARSHAN_RELEASE_ID" ]] || { echo "A different Media release is active." >&2; exit 1; }
[[ "$(docker inspect --format '{{.State.Running}}' "$DARSHAN_MEDIA_CONTAINER_ID")" == true ]] || exit 1
require_metric() {
  curl --fail --silent --show-error \
    --cacert "$PRIVATE_ROOT/media/site-ca.crt" \
    --resolve "${MEDIA_PRIVATE_HOST}:${METRICS_GATEWAY_HOST_PORT}:${MEDIA_BIND_ADDRESS}" \
    "https://${MEDIA_PRIVATE_HOST}:${METRICS_GATEWAY_HOST_PORT}/node/metrics" | {
      grep -Eq '^node_exporter_build_info'
      matched=$?
      cat >/dev/null
      exit "$matched"
    }
}
for service in node-exporter metrics-gateway; do
  [[ -n "$(docker compose --env-file .env.production -f docker-compose.yml ps -q "$service")" ]] || {
    echo "Media monitoring service is missing: $service" >&2
    exit 1
  }
done
require_metric
for attempt in $(seq 1 40); do
  watchdog="$(journalctl --quiet -u "darshan-media-watchdog@$DARSHAN_MEDIA_NODE_INSTANCE_ID.service" -o cat --no-pager -n 100)"
  witness="$(journalctl --quiet -u "darshan-media-witness-${SITE_NAME}@$DARSHAN_MEDIA_NODE_INSTANCE_ID.service" -o cat --no-pager -n 50)"
  if systemctl is-active --quiet "darshan-media-watchdog@$DARSHAN_MEDIA_NODE_INSTANCE_ID.service" &&
     systemctl is-active --quiet "darshan-media-witness-${SITE_NAME}@$DARSHAN_MEDIA_NODE_INSTANCE_ID.service" &&
     python3 ./watchdog-health.py <<<"$watchdog" >/dev/null &&
     grep -q '"event": "host_witness_armed"' <<<"$witness"; then
    # The independently advancing host lease needs more than one witness pulse
    # before the Media process can arm admissions. Reaching the armed witness
    # event proves the host process exists, but the authenticated health endpoint
    # may still return a transient not-ready response during that bounded warm-up.
    # Keep all checks inside the existing ten-second readiness budget instead of
    # killing an otherwise healthy node after the first early health response.
    if python3 ./media-health.py; then
      exit 0
    fi
  fi
  sleep 0.25
done
echo "Pinned watchdog/witness readiness not confirmed." >&2
exit 1

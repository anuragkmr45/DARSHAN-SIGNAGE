#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source ./.env.production
[[ "$(id -u)" == 0 ]] || exit 1
exec 9>"$PRIVATE_ROOT/host/lifecycle.lock"
flock -n 9 || exit 1
if [[ -f "$PRIVATE_ROOT/host/active.env" ]]; then
  source "$PRIVATE_ROOT/host/active.env"
  [[ "${DARSHAN_ACTIVE_MEDIA_RELEASE:-}" == "$DARSHAN_RELEASE_ID" ]] || { echo "Refusing stop from a stale Media release directory." >&2; exit 1; }
  [[ "$(docker inspect --format '{{.Image}}' "$DARSHAN_MEDIA_CONTAINER_ID")" == "$DARSHAN_MEDIA_IMAGE_ID" ]] || exit 1
  running="$(docker inspect --format '{{.State.Running}}' "$DARSHAN_MEDIA_CONTAINER_ID")"
  if [[ "$running" == true ]]; then
    # Witness stays alive through exact process exit and retries if Backend is down.
    systemctl is-active --quiet "darshan-media-witness-${SITE_NAME}@$DARSHAN_MEDIA_NODE_INSTANCE_ID.service" || { echo "Arm the host witness before planned stop." >&2; exit 1; }
    docker stop --time 2 "$DARSHAN_MEDIA_CONTAINER_ID" >/dev/null
  elif [[ "$running" != false ]]; then
    exit 1
  fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$DARSHAN_MEDIA_CONTAINER_ID")" == false ]] || exit 1
  systemctl stop "darshan-media-watchdog@$DARSHAN_MEDIA_NODE_INSTANCE_ID.service"
fi
docker compose --env-file .env.production -f docker-compose.yml stop node-exporter metrics-gateway
echo "Pinned media node stopped. Host witness/outbox retained until Backend acknowledges; no capacity is inferred free locally."

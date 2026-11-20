#!/usr/bin/env bash
set -euo pipefail
# Small, isolated regression: compiled preflight, real PostgreSQL and exact
# production Nginx image. No site inputs or deployed containers are used.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d /tmp/darshan-startup-test.XXXXXX)"
ID="darshan-startup-test-$$"
cleanup() {
  docker rm -fv "$ID-db" "$ID-nginx" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create "$ID" >/dev/null
docker run -d --name "$ID-db" --network "$ID" --network-alias db \
  -e POSTGRES_PASSWORD=isolated-test-only -e POSTGRES_DB=darshan_test postgres:15-alpine >/dev/null
for n in {1..30}; do
  if docker exec "$ID-db" pg_isready -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$ID-db" psql -U postgres -d darshan_test -c \
  'CREATE TABLE sso_configs(is_active boolean, client_secret text);' >/dev/null
mkdir "$WORK/secrets" "$WORK/certs"
printf 'isolated fixture\n' > "$WORK/secrets/fixture.txt"
printf '%s' 'postgresql://postgres:isolated-test-only@db:5432/darshan_test' > "$WORK/secrets/database-url"
chmod 600 "$WORK/secrets/database-url"
printf 'isolated fixture\n' > "$WORK/certs/fixture.txt"
preflight() {
  docker run --rm --network "$ID" --user 0:0 \
    -e DARSHAN_CONTAINER_ROLE=api -e NODE_ENV=production \
    -e DATABASE_URL_FILE=/run/secrets/database-url \
    "$@" \
    -v "$WORK/secrets:/run/darshan-input-secrets:ro" \
    -v "$WORK/certs:/run/darshan-input-certs:ro" \
    -v "$ROOT/darshan-server/dist-cli:/app/dist-cli:ro" \
    darshan-server-export:2026-11-17-r1 \
    node dist-cli/scripts/check-sso-release-preflight.js
}
preflight | grep -q '"status":"pass"'
if preflight -e DATABASE_URL=postgresql://fixture:fixture@db/darshan_test > "$WORK/direct.log" 2>&1; then
  echo 'Direct production secret incorrectly passed' >&2; exit 1
fi
grep -q 'must be supplied through DATABASE_URL_FILE' "$WORK/direct.log"
docker exec "$ID-db" psql -U postgres -d darshan_test -c \
  "INSERT INTO sso_configs VALUES (true, 'fixture');" >/dev/null
if preflight > "$WORK/blocked.log" 2>&1; then echo 'Active SSO incorrectly passed' >&2; exit 1; fi
grep -q '"status":"blocked"' "$WORK/blocked.log"
: > "$WORK/secrets/database-url"
if preflight > "$WORK/empty.log" 2>&1; then echo 'Empty secret incorrectly passed' >&2; exit 1; fi
grep -q 'DATABASE_URL_FILE is empty' "$WORK/empty.log"
rm "$WORK/secrets/database-url"
if preflight > "$WORK/missing.log" 2>&1; then echo 'Missing secret incorrectly passed' >&2; exit 1; fi
grep -q 'DATABASE_URL_FILE does not exist' "$WORK/missing.log"

openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj /CN=backend.test -addext 'subjectAltName=DNS:backend.test,IP:127.0.0.1' \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" >/dev/null 2>&1
# Exercise the actual assembler resolver for IP routing and DNS verification.
eval "$(sed -n '/^  nginx_tls_name() {/,/^  }/p' "$ROOT/scripts/bundle/assemble-runtime-bundle.sh")"
SITE_NAME=test
TLS_PREPARED_DIR="$WORK"
cp "$WORK/cert.pem" "$WORK/transport-ca.crt"
test "$(nginx_tls_name 127.0.0.1 backend "$WORK/cert.pem" '')" = backend.test
if nginx_tls_name 127.0.0.1 backend "$WORK/cert.pem" wrong.test > "$WORK/wrong.log" 2>&1; then
  echo 'Wrong provided certificate name incorrectly accepted' >&2; exit 1
fi
cat > "$WORK/nginx.conf" <<'EOF'
events {}
http {
  server { listen 8443 ssl; ssl_certificate /fixture/cert.pem; ssl_certificate_key /fixture/key.pem;
    location / { return 200 "$request_uri"; }
  }
  server { listen 8080;
    location /grafana/ {
      proxy_pass https://127.0.0.1:8443;
      proxy_ssl_name backend.test;
      proxy_ssl_verify on;
      proxy_ssl_trusted_certificate /fixture/cert.pem;
    }
    location /wrong-name/ {
      proxy_pass https://127.0.0.1:8443;
      proxy_ssl_name wrong.test;
      proxy_ssl_verify on;
      proxy_ssl_trusted_certificate /fixture/cert.pem;
    }
    location /ip-name/ {
      proxy_pass https://127.0.0.1:8443;
      proxy_ssl_name 127.0.0.1;
      proxy_ssl_verify on;
      proxy_ssl_trusted_certificate /fixture/cert.pem;
    }
  }
}
EOF
docker run -d --name "$ID-nginx" --network "$ID" \
  -v "$WORK:/fixture:ro" -v "$WORK/nginx.conf:/etc/nginx/nginx.conf:ro" nginx:1.27-alpine >/dev/null
for n in {1..15}; do
  if docker exec "$ID-nginx" wget -qO- http://127.0.0.1:8080/grafana/api/health > "$WORK/response" 2>/dev/null; then break; fi
  sleep 1
done
grep -qx '/grafana/api/health' "$WORK/response"
for route in wrong-name ip-name; do
  if docker exec "$ID-nginx" wget -qO- "http://127.0.0.1:8080/$route/" >/dev/null 2>&1; then
    echo "Unexpected TLS success: $route" >&2; exit 1
  fi
done
echo 'PASS: compiled file-secret SSO preflight, blocked SSO, empty/missing secrets, Nginx DNS identity, wrong-name/IP rejection, Grafana path preservation.'
echo "Isolated diagnostic files retained at $WORK"

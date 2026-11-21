#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(id -u)" == 0 ]] || { echo "Root metrics TLS preparation required." >&2; exit 1; }
source ./.env.production

source_cert="$PRIVATE_ROOT/media/media.crt"
source_key="$PRIVATE_ROOT/media/media.key"
runtime_dir="$PRIVATE_ROOT/host/metrics-tls"

# preflight.sh has already established that the source files are regular,
# single-link UID1000/mode0600 inputs. Keep those permissions unchanged and
# give only the root-running metrics gateway its own least-privilege copies.
install -d -m 0700 -o root -g root "$runtime_dir"
work_dir="$(mktemp -d "$runtime_dir/.prepare.XXXXXX")"
cleanup() { rm -rf -- "$work_dir"; }
trap cleanup EXIT

install -m 0400 -o root -g root "$source_cert" "$work_dir/server.crt"
install -m 0400 -o root -g root "$source_key" "$work_dir/server.key"

cmp -s "$source_cert" "$work_dir/server.crt"
cmp -s "$source_key" "$work_dir/server.key"
openssl verify -CAfile "$PRIVATE_ROOT/media/site-ca.crt" "$work_dir/server.crt" >/dev/null
cert_public="$(openssl x509 -in "$work_dir/server.crt" -pubkey -noout | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
key_public="$(openssl pkey -in "$work_dir/server.key" -pubout -outform DER 2>/dev/null | sha256sum | awk '{print $1}')"
[[ -n "$cert_public" && "$cert_public" == "$key_public" ]] || {
  echo "Media metrics certificate and key do not match." >&2
  exit 1
}

# Nginx has already opened any previous identity and is force-recreated only
# after both replacements complete, so it can never start on a partial pair.
mv -f -- "$work_dir/server.crt" "$runtime_dir/server.crt"
mv -f -- "$work_dir/server.key" "$runtime_dir/server.key"
chmod 0400 "$runtime_dir/server.crt" "$runtime_dir/server.key"
chown root:root "$runtime_dir/server.crt" "$runtime_dir/server.key"

[[ "$(stat -c '%u:%g:%a:%h' "$runtime_dir/server.crt")" == 0:0:400:1 ]]
[[ "$(stat -c '%u:%g:%a:%h' "$runtime_dir/server.key")" == 0:0:400:1 ]]

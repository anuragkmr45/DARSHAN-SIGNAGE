#!/usr/bin/env bash
# Public, signed static assets must be readable by the nginx worker. TLS and
# secrets are outside this tree and retain their separate protected modes.
set -euo pipefail
web_root="${1:?CMS www directory is required}"
[[ -d "$web_root" && ! -L "$web_root" && -f "$web_root/index.html" ]] || { echo 'Expected CMS static web root.' >&2; exit 1; }
[[ -z "$(find "$web_root" -type l -print -quit)" ]] || { echo 'Linked CMS asset refused.' >&2; exit 1; }
find "$web_root" -type d -exec chmod 0755 {} +
find "$web_root" -type f -exec chmod 0644 {} +

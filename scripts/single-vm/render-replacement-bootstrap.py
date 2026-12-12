#!/usr/bin/env python3
"""Render the canonical fresh-DB activation body without its fresh-install gate.
The replacement controller must have completed real retirement/reinitialization.
This is NOT a way to run the fresh installer over an existing database.
"""
from pathlib import Path
import sys

def render(source):
    start='for role in data valkey; do run_role "$role" ./start.sh; run_role "$role" ./health-check.sh; done\n'
    end='install -d -m 0750 "/opt/darshan/single-vm/$site"\n'
    if source.count(start)!=1 or source.count(end)!=1:raise ValueError('CANONICAL_BOOTSTRAP_ANCHORS_CHANGED')
    body=source[source.index(start):source.index(end)]
    # Recheck actual created storage-container policies immediately before any
    # Backend INSTALL/migration work; the initial check precedes storage start.
    body=body.replace(start,start+'python3 ./replacement_host.py check-bootstrap-admission --state "$state" --package "$package_root"\n',1)
    anchor='backend_state="$(run_role backend ./deployment-state.sh status)"\n'
    if body.count(anchor)!=2:raise ValueError('CANONICAL_BACKEND_STATE_ANCHORS_CHANGED')
    # The signed role marker makes ordinary install continuation require its
    # native restore guard. This first call performs migrations only; it cannot
    # bootstrap/start a service or skip the actual security restore/readback.
    body=body.replace(anchor,'''if [[ -e "$release_root/backend/SECURITY_IDENTITY_REQUIRED.json" || -L "$release_root/backend/SECURITY_IDENTITY_REQUIRED.json" ]]; then
  run_role backend ./install.sh --prepare-security-import
fi
'''+anchor,1)
    header='''#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(id -u)" == 0 ]] || exit 1
package_root="$(pwd -P)"
state="${1:?Protected replacement transaction state required}"
site="$(jq -er .site SINGLE_VM.json)"
release="$(jq -er .release SINGLE_VM.json)"
[[ "$site" =~ ^[a-z0-9][a-z0-9-]{0,62}$ && "$release" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || exit 1
[[ "$state" == /var/lib/darshan/single-vm/"$site"/replacement-transactions/* ]] || exit 1
python3 ./replacement_host.py check-bootstrap-admission --state "$state" --package "$package_root"
release_root="/opt/darshan/$release"
run_role(){ local role="$1"; shift; case "$role" in data|valkey|backend|cms|media|observability) ;; *) exit 1;; esac; (cd "$release_root/$role"; "$@"); }
# Inputs are proven existing, not synthesized or overwritten by this workflow.
epoch="$(jq -er .live_authority.epoch_id "$state/bootstrap-admission.json")"
authority_hash="$(jq -er .live_authority.sha256 "$state/bootstrap-admission.json")"
python3 ./check-preserved-live-inputs.py "$site" "$epoch" "$authority_hash"
run_role media ./preflight.sh
touch "$state/live-provisioned"
'''
    return header+body+'\n# Metadata publication is owned by the fenced replacement controller.\n'

if __name__=='__main__':
    source=Path(__file__).with_name('install-single-vm.sh').read_text()
    dest=Path(sys.argv[1]);data=render(source)
    with dest.open('x') as f:f.write(data)
    dest.chmod(0o750)

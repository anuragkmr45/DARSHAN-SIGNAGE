#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
model_path="$PWD/SINGLE_VM.json"
protected_model=0
if (( $# )); then
  [[ $# == 2 && "$1" == --model && "$2" == /* && -f "$2" && ! -L "$2" ]] || { echo 'Usage: check-host.sh [--model <protected-absolute-SINGLE_VM.json>]' >&2; exit 2; }
  model_path="$2"; protected_model=1
fi
for tool in python3 openssl curl jq systemctl tar sha256sum docker ip flock install stat cmp sed awk findmnt getent grep cut seq find sort head tail tr mktemp tee readlink gzip chown chmod; do
  command -v "$tool" >/dev/null || { echo "Missing offline host prerequisite: $tool. Install only from the matching approved host-prerequisites directory." >&2; exit 1; }
done
python3 - "$model_path" "$protected_model" <<'PY'
import json,os,pathlib,platform,shutil,signal,subprocess,sys
if sys.version_info < (3,9): raise SystemExit('Python 3.9 or newer is required for the Media host monitor; no target download is attempted.')
if platform.machine() not in ('x86_64','amd64'): raise SystemExit('This package requires Linux amd64.')
controllers=pathlib.Path('/sys/fs/cgroup/cgroup.controllers')
if not controllers.is_file() or not {'cpu','memory'}.issubset(controllers.read_text().split()):
    raise SystemExit('Unified cgroup v2 CPU/memory control is required for Media no-swap liveness protection; preserve the existing installation.')
docker_policy=json.loads(subprocess.check_output(['docker','info','--format','{{json .}}'],text=True))
if docker_policy.get('CgroupVersion')!='2' or docker_policy.get('CgroupDriver')!='systemd' or docker_policy.get('SwapLimit') is not True:
    raise SystemExit('Docker cgroup v2/systemd driver and swap-limit enforcement are required; preserve the existing installation.')
mount_options=subprocess.check_output(['findmnt','-n','-o','OPTIONS','--target','/sys/fs/cgroup'],text=True).strip().split(',')
if 'memory_recursiveprot' not in mount_options:
    raise SystemExit('cgroup v2 recursive memory protection is required; preserve the existing installation.')
if not hasattr(os,'pidfd_open') or not hasattr(signal,'pidfd_send_signal'):
    raise SystemExit('Python/Linux pidfd support is required by the Media host monitor.')
# Check the actual kernel API before retiring old CMS. Signal 0 only checks our
# own process; it neither changes a process nor relaxes Media's target fence.
try:
    fd=os.pidfd_open(os.getpid(),0)
    try: signal.pidfd_send_signal(fd,0)
    finally: os.close(fd)
except OSError:
    raise SystemExit('Linux pidfd access is unavailable; preserve the existing installation.')
import stat
model_path=pathlib.Path(sys.argv[1]);info=model_path.stat(follow_symlinks=False)
if sys.argv[2]=='1' and (model_path.is_symlink() or not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid() or info.st_mode&0o022):
    raise SystemExit('Protected host model required; preserve the existing installation.')
model=json.loads(model_path.read_bytes()); required=model['host_requirements']
os_release={}
for line in open('/etc/os-release'):
    if '=' in line:
        k,v=line.strip().split('=',1);os_release[k]=v.strip('"')
if os_release.get('ID')!=required['os_id'] or os_release.get('VERSION_ID')!=required['os_version']:
    raise SystemExit('Host OS differs from the package offline prerequisites inventory.')
memory=int(next(line.split()[1] for line in open('/proc/meminfo') if line.startswith('MemTotal:')))//1024
disk=shutil.disk_usage('/')
cpu=os.cpu_count() or 0
if memory<required['minimum_memory_mib'] or cpu<required['minimum_vcpus'] or disk.free<required['minimum_free_disk_bytes']:
    raise SystemExit('Host resources below package requirement: CPUs=%s memoryMiB=%s freeDiskBytes=%s; increase resources before replacement.'%(cpu,memory,disk.free))
print(json.dumps({'status':'PASS','os':os_release['PRETTY_NAME'],'architecture':platform.machine(),'python':platform.python_version(),'native_pidfd_probe':True,'vcpus':cpu,'memory_mib':memory,'free_disk_bytes':disk.free,'downloads':False}))
PY
docker version --format '{{.Server.Version}}'
docker compose version
docker info --format '{{.OSType}} {{.Architecture}}'
echo 'PASS: host prerequisites present; no OS package installation/download performed.'

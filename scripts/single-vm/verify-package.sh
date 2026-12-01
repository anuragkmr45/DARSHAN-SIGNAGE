#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
expected_key=7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c
actual_key="$(openssl pkey -pubin -in trust/release-signing.pem -outform DER | sha256sum | cut -d' ' -f1)"
[[ "$actual_key" == "$expected_key" ]] || { echo 'Release signing key differs from the pinned DARSHAN key.' >&2; exit 1; }
openssl dgst -sha256 -verify trust/release-signing.pem -signature checksums/PACKAGE_SHA256SUMS.sig checksums/PACKAGE_SHA256SUMS.txt
python3 - <<'PY'
import hashlib,pathlib,re,stat
root=pathlib.Path.cwd()
for line in (root/'checksums/PACKAGE_SHA256SUMS.txt').read_text().splitlines():
    match=re.fullmatch(r'([0-9a-f]{64})  (.+)',line)
    if not match: raise SystemExit('Invalid package checksum entry')
    expected,name=match.groups(); path=root/name
    if pathlib.PurePosixPath(name).is_absolute() or '..' in pathlib.PurePosixPath(name).parts: raise SystemExit('Unsafe checksum path')
    try: path.resolve().relative_to(root)
    except ValueError: raise SystemExit('Unsafe checksum path')
    if path.is_symlink() or not stat.S_ISREG(path.stat().st_mode): raise SystemExit('Unsafe package file: '+name)
    with path.open('rb') as stream:
        digest=hashlib.sha256()
        for chunk in iter(lambda:stream.read(1024*1024),b''): digest.update(chunk)
        digest=digest.hexdigest()
    if digest!=expected: raise SystemExit('Checksum mismatch: '+name)
print('PASS: signed package checksums verified')
PY

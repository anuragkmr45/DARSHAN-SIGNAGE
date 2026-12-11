"""Verify a signed descriptor against independently supplied trust and pin.

The package's verifier or packaged key is never executed or trusted. This module
does not install a trust anchor on a fresh machine, and does not write a journal.
"""
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tempfile

from .site import ContractError, SHA256, canonical_sha256, load_json, require, validate_site_descriptor


def _regular_bytes(path, maximum=32 * 1024 * 1024, protected=False):
    path = Path(path).absolute()
    require(all(not ancestor.is_symlink() for ancestor in (path, *path.parents)), 'LINKED_INPUT_PATH_REFUSED')
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_size <= maximum, 'BOUNDED_REGULAR_INPUT_REQUIRED')
            require(not protected or (info.st_uid in (0, os.geteuid()) and not info.st_mode & 0o022 and info.st_nlink == 1), 'PROTECTED_EXTERNAL_TRUST_ANCHOR_REQUIRED')
            with os.fdopen(os.dup(fd), 'rb') as stream:
                raw = stream.read(maximum + 1)
            require(len(raw) <= maximum, 'INPUT_TOO_LARGE')
            return raw
        finally:
            os.close(fd)
    except OSError:
        raise ContractError('INPUT_UNREADABLE') from None


def _regular_hash(path):
    """Stream large offline images/installers without keeping payload in RAM."""
    path = Path(path).absolute()
    require(all(not ancestor.is_symlink() for ancestor in (path, *path.parents)), 'LINKED_INPUT_PATH_REFUSED')
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            require(stat.S_ISREG(os.fstat(fd).st_mode), 'REGULAR_PAYLOAD_REQUIRED')
            digest = hashlib.sha256()
            with os.fdopen(os.dup(fd), 'rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            return digest.hexdigest()
        finally:
            os.close(fd)
    except OSError:
        raise ContractError('INPUT_UNREADABLE') from None


def _openssl(args, **kwargs):
    try:
        result = subprocess.run(['openssl', *args], capture_output=True, timeout=30, **kwargs)
    except (OSError, subprocess.TimeoutExpired):
        raise ContractError('SIGNATURE_VERIFIER_UNAVAILABLE') from None
    require(result.returncode == 0, 'SIGNATURE_OR_TRUST_ANCHOR_INVALID')
    return result.stdout


def verify_inputs(package_root, descriptor_path, manifest_sha256, trust_anchor_path,
                  trust_anchor_sha256, *, manifest_path='checksums/PACKAGE_SHA256SUMS.txt',
                  signature_path='checksums/PACKAGE_SHA256SUMS.sig'):
    """Return ``(validated_descriptor, receipt)`` after verifying every listed file.

    Both hashes and the external anchor path must come from the local entry
    point's explicit arguments or protected configuration, never descriptor data.
    ``trust_anchor_sha256`` pins the DER public key, not the PEM text encoding.
    ``descriptor_path`` is a package-relative name covered by the signed manifest.
    """
    require(isinstance(manifest_sha256, str) and SHA256.fullmatch(manifest_sha256), 'INDEPENDENT_MANIFEST_PIN_REQUIRED')
    require(isinstance(trust_anchor_sha256, str) and SHA256.fullmatch(trust_anchor_sha256), 'INDEPENDENT_TRUST_PIN_REQUIRED')
    root = Path(package_root).absolute()
    require(root.is_dir() and all(not p.is_symlink() for p in (root, *root.parents)), 'CANONICAL_PACKAGE_ROOT_REQUIRED')
    anchor = Path(trust_anchor_path).absolute()
    require(not anchor.is_relative_to(root), 'EXTERNAL_TRUST_ANCHOR_REQUIRED')
    def relative(name):
        require(isinstance(name, str) and bool(name) and '\\' not in name and '\x00' not in name and
                not any(c in name for c in '\r\n'), 'UNSAFE_PACKAGE_PATH')
        value = PurePosixPath(name)
        require(not value.is_absolute() and '..' not in value.parts and '.' not in value.parts and
                str(value) == name, 'UNSAFE_PACKAGE_PATH')
        return root / name
    manifest = _regular_bytes(relative(manifest_path), maximum=4 * 1024 * 1024)
    require(hashlib.sha256(manifest).hexdigest() == manifest_sha256, 'MANIFEST_PIN_MISMATCH')
    signature = _regular_bytes(relative(signature_path), maximum=1024 * 1024)
    anchor_bytes = _regular_bytes(anchor, maximum=1024 * 1024, protected=True)
    # Verify immutable snapshots; a package path cannot be swapped between the
    # hash check and the signature verifier's open(). No package code is run.
    with tempfile.TemporaryDirectory(prefix='darshan-contract-') as directory:
        paths = {name: Path(directory) / name for name in ('anchor', 'signature', 'manifest')}
        for name, raw in (('anchor', anchor_bytes), ('signature', signature), ('manifest', manifest)):
            paths[name].write_bytes(raw)
        der = _openssl(['pkey', '-pubin', '-in', str(paths['anchor']), '-outform', 'DER'])
        require(hashlib.sha256(der).hexdigest() == trust_anchor_sha256, 'TRUST_ANCHOR_PIN_MISMATCH')
        _openssl(['dgst', '-sha256', '-verify', str(paths['anchor']), '-signature',
                  str(paths['signature']), str(paths['manifest'])])
    seen, descriptor = set(), None
    try:
        lines = manifest.decode('utf-8').splitlines()
    except UnicodeError:
        raise ContractError('MALFORMED_MANIFEST') from None
    require(bool(lines), 'EMPTY_MANIFEST')
    relative(descriptor_path)
    for line in lines:
        matched = re.fullmatch(r'([a-f0-9]{64})  (.+)', line)
        require(matched is not None, 'MALFORMED_MANIFEST')
        expected, name = matched.groups()
        path = relative(name)
        require(name not in seen, 'DUPLICATE_MANIFEST_PATH')
        seen.add(name)
        if name == descriptor_path:
            raw = _regular_bytes(path, maximum=1024 * 1024)
            require(hashlib.sha256(raw).hexdigest() == expected, 'SIGNED_PACKAGE_FILE_MISMATCH')
            descriptor = validate_site_descriptor(load_json(raw))
        else:
            require(_regular_hash(path) == expected, 'SIGNED_PACKAGE_FILE_MISMATCH')
    require(descriptor is not None, 'UNSIGNED_SITE_DESCRIPTOR')
    actual = set()
    for path in root.rglob('*'):
        require(not path.is_symlink(), 'LINKED_PAYLOAD_REFUSED')
        require(path.is_file() or path.is_dir(), 'SPECIAL_PAYLOAD_REFUSED')
        if path.is_file():
            actual.add(path.relative_to(root).as_posix())
    require(actual - {manifest_path, signature_path} == seen, 'PAYLOAD_CLOSURE_MISMATCH')
    return descriptor, {
        'schema_version': 1, 'status': 'PASS', 'manifest_sha256': manifest_sha256,
        'trust_anchor_sha256': trust_anchor_sha256,
        'descriptor_sha256': canonical_sha256(descriptor), 'files_verified': len(seen),
        'source': 'INDEPENDENT_PIN_AND_EXTERNAL_TRUST_ANCHOR',
        'runtime_operations_performed': False,
    }

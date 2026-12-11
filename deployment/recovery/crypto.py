"""Pinned external public-key verification only. No signing/private-key API."""
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tempfile

HASH = re.compile('[a-f0-9]{64}')


class EvidenceRefused(ValueError):
    pass


def require(ok, reason):
    if not ok:
        raise EvidenceRefused(reason)


def canonical_hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()).hexdigest()


def payload(document):
    # Matches the authoritative server verifier's JSON.stringify(evidence)
    # property-order semantics. Protocol values are strings/bools/safe integers.
    return {key: value for key, value in document.items() if key not in ('attestation_algorithm', 'attestation_signature')}


def signing_bytes(document):
    return json.dumps(payload(document), separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()


def parse(raw):
    require(isinstance(raw, bytes) and len(raw) <= 1024 * 1024, 'BOUNDED_EVIDENCE_JSON_REQUIRED')
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, 'DUPLICATE_EVIDENCE_JSON_KEY')
            result[key] = value
        return result
    def constant(_):
        raise EvidenceRefused('NONFINITE_EVIDENCE_JSON')
    try:
        return json.loads(raw, object_pairs_hook=unique, parse_constant=constant)
    except (ValueError, UnicodeError, RecursionError) as error:
        if isinstance(error, EvidenceRefused):
            raise
        raise EvidenceRefused('INVALID_EVIDENCE_JSON') from None


def relative(name):
    require(isinstance(name, str) and name and '\\' not in name and not any(ord(c) < 32 for c in name), 'UNSAFE_EVIDENCE_PATH')
    path = PurePosixPath(name)
    require(not path.is_absolute() and '..' not in path.parts and str(path) == name, 'UNSAFE_EVIDENCE_PATH')
    return path


def read(path, maximum=1024 * 1024, protected=False):
    path = Path(path).absolute()
    require(all(not p.is_symlink() for p in (path, *path.parents)), 'LINKED_EVIDENCE_INPUT')
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= maximum, 'REGULAR_BOUNDED_EVIDENCE_INPUT_REQUIRED')
            require(not protected or (info.st_uid in (0, os.geteuid()) and not info.st_mode & 0o022), 'PROTECTED_EXTERNAL_AUTHORITY_REQUIRED')
            with os.fdopen(os.dup(fd), 'rb') as stream:
                result = stream.read(maximum + 1)
            require(len(result) <= maximum, 'EVIDENCE_INPUT_TOO_LARGE')
            return result
        finally:
            os.close(fd)
    except OSError:
        raise EvidenceRefused('EVIDENCE_INPUT_UNREADABLE') from None


def file_hash(path):
    path = Path(path).absolute()
    require(all(not p.is_symlink() for p in (path, *path.parents)), 'LINKED_BACKUP_INPUT')
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'REGULAR_BACKUP_INPUT_REQUIRED')
            digest = hashlib.sha256()
            with os.fdopen(os.dup(fd), 'rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            return digest.hexdigest()
        finally:
            os.close(fd)
    except OSError:
        raise EvidenceRefused('BACKUP_INPUT_UNREADABLE') from None


def openssl(args, **kwargs):
    try:
        result = subprocess.run(['openssl', *args], capture_output=True, timeout=30, **kwargs)
    except (OSError, subprocess.TimeoutExpired):
        raise EvidenceRefused('RECOVERY_SIGNATURE_VERIFIER_UNAVAILABLE') from None
    require(result.returncode == 0, 'RECOVERY_SIGNATURE_INVALID')
    return result.stdout


def external_key(path, pin, forbidden_roots=()):
    require(isinstance(pin, str) and HASH.fullmatch(pin), 'INDEPENDENT_AUTHORITY_PIN_REQUIRED')
    path = Path(path).absolute()
    require(not any(path.is_relative_to(Path(root).absolute()) for root in forbidden_roots), 'EXTERNAL_RECOVERY_AUTHORITY_REQUIRED')
    public = read(path, protected=True)
    der = openssl(['pkey', '-pubin', '-outform', 'DER'], input=public)
    require(hashlib.sha256(der).hexdigest() == pin, 'APPROVED_RECOVERY_AUTHORITY_MISMATCH')
    modulus=openssl(['rsa','-pubin','-noout','-modulus'],input=public)
    matched=re.fullmatch(b'Modulus=([A-Fa-f0-9]+)\n?',modulus)
    require(matched is not None and len(matched[1])>=512,'RSA_2048_OR_STRONGER_ATTESTATION_AUTHORITY_REQUIRED')
    return public


def verify_signed(document, key_path, pin, forbidden_roots=()):
    require(isinstance(document, dict) and document.get('attestation_algorithm') == 'RSA-SHA256' and
            isinstance(document.get('attestation_signature'), str), 'INDEPENDENT_SIGNED_ATTESTATION_REQUIRED')
    public = external_key(key_path, pin, forbidden_roots)
    try:
        signature = base64.b64decode(document['attestation_signature'], validate=True)
    except ValueError:
        raise EvidenceRefused('RECOVERY_SIGNATURE_INVALID') from None
    with tempfile.TemporaryDirectory(prefix='darshan-recovery-signature-') as directory:
        root = Path(directory)
        for name, value in [('key', public), ('payload', signing_bytes(document)), ('signature', signature)]:
            (root / name).write_bytes(value)
        openssl(['dgst', '-sha256', '-verify', str(root / 'key'), '-signature', str(root / 'signature'), str(root / 'payload')])
    return payload(document)

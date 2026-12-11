"""Scoped application-cache reset over authenticated, hostname-verified TLS.

Internal library only; no target discovery, CLI, logging of URL/passwords or
database-index defaults. The replacement controller owns approval and fences.
"""
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import time
from urllib.parse import unquote, urlsplit


class CacheResetRefused(Exception):
    pass


def require(value, reason):
    if not value:
        raise CacheResetRefused(reason)


def protected(path, secret=True):
    path = Path(path).absolute()
    for item in (path, *path.parents):
        require(not item.is_symlink(), 'LINKED_INPUT_REFUSED')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
                not info.st_mode & 0o022, 'UNSAFE_INPUT_FILE')
        if secret:
            require(info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'UNPROTECTED_APPROVAL_OR_SECRET')
        require(info.st_size <= 65536, 'INPUT_TOO_LARGE')
        with os.fdopen(os.dup(fd), 'rb') as stream:
            data = stream.read(65537)
        require(len(data) <= 65536, 'INPUT_TOO_LARGE')
        return data
    finally:
        os.close(fd)


def validate_inputs(contract_path, url_file_path):
    try:
        contract = json.loads(protected(contract_path))
        raw = protected(url_file_path).decode('utf-8').strip()
        parsed = urlsplit(raw)
    except (ValueError, UnicodeError):
        raise CacheResetRefused('INVALID_CONTRACT_OR_URL')
    require(isinstance(contract, dict), 'INVALID_CONTRACT')
    require(contract.get('reset_approved') is True, 'EXPLICIT_RESET_APPROVAL_REQUIRED')
    db = contract.get('approved_db_index')
    port = contract.get('expected_port')
    host = contract.get('expected_host')
    require(type(db) is int and 0 <= db <= 255, 'EXPLICIT_DATABASE_INDEX_REQUIRED')
    require(type(port) is int and 1 <= port <= 65535, 'EXPECTED_PORT_REQUIRED')
    require(isinstance(host, str) and 1 <= len(host) <= 253 and
            re.fullmatch(r'[a-z0-9_.:\-]+', host), 'EXPECTED_HOST_REQUIRED')
    try:
        connect_ip = str(ipaddress.ip_address(contract.get('expected_ip', host)))
    except ValueError:
        raise CacheResetRefused('APPROVED_NUMERIC_CONNECTION_ADDRESS_REQUIRED')
    try:
        require(parsed.scheme == 'rediss' and parsed.hostname == host and parsed.port == port,
                'STRICT_TLS_ENDPOINT_MISMATCH')
    except ValueError:
        raise CacheResetRefused('INVALID_ENDPOINT_PORT')
    require(not parsed.query and not parsed.fragment and
            re.fullmatch(r'/(0|[1-9][0-9]{0,2})', parsed.path) and
            int(parsed.path[1:]) == db, 'APPROVED_DATABASE_INDEX_MISMATCH')
    require(parsed.password is not None, 'AUTHENTICATED_URL_REQUIRED')
    password = unquote(parsed.password)
    username = unquote(parsed.username) if parsed.username else None
    require(password and len(password.encode()) <= 8192 and '\x00' not in password and
            (username is None or len(username.encode()) <= 1024), 'INVALID_CREDENTIAL_SHAPE')
    ca = contract.get('ca_file')
    expected_ca = contract.get('ca_sha256')
    require(isinstance(ca, str) and Path(ca).is_absolute() and
            isinstance(expected_ca, str) and re.fullmatch(r'[a-f0-9]{64}', expected_ca), 'PINNED_CA_REQUIRED')
    ca_bytes = protected(ca, secret=False)
    require(hashlib.sha256(ca_bytes).hexdigest() == expected_ca, 'CA_FINGERPRINT_MISMATCH')
    return contract, host, port, db, username, password, ca_bytes, connect_ip


class _TLSResp:
    """Only short simple/integer replies; one bounded ten-second operation."""
    def __init__(self, host, port, ca_bytes, connect_ip):
        self.deadline = time.monotonic() + 10
        self.socket = None
        context = ssl.create_default_context(cadata=ca_bytes.decode('ascii'))
        context.check_hostname = True
        context.verify_mode = ssl.CERT_REQUIRED
        # A pinned numeric address avoids an unbounded resolver lookup; TLS
        # still verifies the separately approved host name, never the IP alias.
        raw = socket.create_connection((connect_ip, port), timeout=self.remaining())
        try:
            raw.settimeout(self.remaining())
            self.socket = context.wrap_socket(raw, server_hostname=host)
        except BaseException:
            raw.close()
            raise

    def remaining(self):
        remaining = self.deadline - time.monotonic()
        require(remaining > 0, 'CACHE_RESET_DEADLINE')
        return remaining

    def command(self, *parts):
        args = [str(part).encode('utf-8') for part in parts]
        payload = b'*' + str(len(args)).encode() + b'\r\n' + b''.join(
            b'$' + str(len(arg)).encode() + b'\r\n' + arg + b'\r\n' for arg in args)
        self.socket.settimeout(self.remaining())
        self.socket.sendall(payload)
        line = bytearray()
        while not line.endswith(b'\r\n'):
            require(len(line) < 1024, 'BOUNDED_RESP_REPLY_REQUIRED')
            self.socket.settimeout(self.remaining())
            byte = self.socket.recv(1)
            require(byte, 'RESP_CONNECTION_CLOSED')
            line.extend(byte)
        require(line[:1] in (b'+', b':'), 'CACHE_COMMAND_REFUSED')
        if line[:1] == b':':
            require(re.fullmatch(rb':[0-9]{1,19}\r\n', line), 'INVALID_INTEGER_REPLY')
            return int(line[1:-2])
        require(line == b'+OK\r\n', 'UNEXPECTED_SIMPLE_REPLY')
        return 'OK'

    def close(self):
        if self.socket is not None:
            self.socket.close()


def reset_application_cache(contract_path, url_file_path):
    """Return counts only; this function never returns credentials or URL text."""
    _contract, host, port, db, username, password, ca_bytes, connect_ip = validate_inputs(contract_path, url_file_path)
    connection = None
    try:
        connection = _TLSResp(host, port, ca_bytes, connect_ip)
        if username is None:
            connection.command('AUTH', password)
        else:
            connection.command('AUTH', username, password)
        connection.command('SELECT', db)
        before = connection.command('DBSIZE')
        connection.command('FLUSHDB', 'SYNC')
        after = connection.command('DBSIZE')
        require(after == 0, 'APPLICATION_CACHE_NOT_EMPTY')
        return {'status': 'PASS', 'scope': 'APPROVED_DATABASE_INDEX_ONLY',
                'host': host, 'port': port, 'database': db, 'before_keys': before,
                'after_keys': after, 'strict_tls_hostname_validation': True,
                'other_database_indexes_reset': False}
    except (OSError, ssl.SSLError, UnicodeError):
        # Never surface server text, input URL, username or password in errors.
        raise CacheResetRefused('STRICT_TLS_OR_CACHE_CONNECTION_FAILED') from None
    finally:
        if connection is not None:
            connection.close()

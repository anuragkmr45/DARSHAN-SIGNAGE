"""Scoped application-cache reset over authenticated, hostname-verified TLS.

Internal library only; no target discovery, CLI, logging of URL/passwords or
database-index defaults. The replacement controller owns approval and fences.

Snapshot/restore additionally require explicit site, engine_image_id, max_keys
and max_payload_bytes in the protected contract; restore requires
restore_approved=true and the independently retained exact snapshot SHA-256.
The caller pins the actual managed container image before invoking this network
library. Snapshot files contain private cache data and are published mode0600
without replacement in a private caller-owned directory. The fixed Lua captures
only the selected index atomically and restores only empty or exact partial
native logical/absolute-expiry state. This does not reconstruct database jobs,
authorize activation, or qualify a real recovery.
"""
import hashlib
import base64
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import time
import tempfile
from urllib.parse import unquote, urlsplit


class CacheResetRefused(Exception):
    pass


def require(value, reason):
    if not value:
        raise CacheResetRefused(reason)


def protected(path, secret=True, maximum=65536):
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
        require(info.st_size <= maximum, 'INPUT_TOO_LARGE')
        with os.fdopen(os.dup(fd), 'rb') as stream:
            data = stream.read(maximum+1)
        require(len(data) <= maximum, 'INPUT_TOO_LARGE')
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

    def binary_command(self, *parts, maximum):
        """Bounded RESP2 arrays/bulk replies for the fixed native Lua scripts."""
        args=[part if isinstance(part,bytes) else str(part).encode() for part in parts]
        self.socket.settimeout(self.remaining())
        self.socket.sendall(b'*'+str(len(args)).encode()+b'\r\n'+b''.join(
            b'$'+str(len(arg)).encode()+b'\r\n'+arg+b'\r\n' for arg in args))
        budget=[maximum]
        def exact(count):
            require(0<=count<=budget[0],'CACHE_SNAPSHOT_REPLY_EXCEEDS_APPROVED_BOUND')
            budget[0]-=count;data=bytearray()
            while len(data)<count:
                self.socket.settimeout(self.remaining())
                chunk=self.socket.recv(min(count-len(data),65536))
                require(chunk,'RESP_CONNECTION_CLOSED');data.extend(chunk)
            return bytes(data)
        def line():
            data=bytearray()
            while not data.endswith(b'\r\n'):
                require(len(data)<1024,'BOUNDED_RESP_REPLY_REQUIRED');data.extend(exact(1))
            return bytes(data[:-2])
        def value(depth=0):
            require(depth<=8,'BOUNDED_RESP_DEPTH_REQUIRED')
            marker=exact(1);raw=line()
            if marker==b'-':
                # Never expose native server text, binary keys or credentials.
                reason=raw.decode('ascii','ignore').removeprefix('ERR ')
                allowed={'CACHE_SNAPSHOT_MAX_KEYS_EXCEEDED','CACHE_SNAPSHOT_MAX_PAYLOAD_EXCEEDED',
                    'CACHE_NATIVE_TYPE_NOT_SUPPORTED','CACHE_TARGET_CONFLICT','CACHE_TARGET_UNEXPECTED_KEY',
                    'CACHE_RESTORE_READBACK_FAILED','SECURITY_CACHE_MAX_KEYS_EXCEEDED',
                    'SECURITY_REPLAY_KEY_SHAPE_INVALID','SECURITY_REPLAY_VALUE_OR_TTL_INVALID',
                    'SECURITY_REPLAY_READBACK_FAILED'}
                raise CacheResetRefused(reason if reason in allowed else 'CACHE_COMMAND_REFUSED')
            if marker==b'+':return raw
            require(marker in (b':',b'$',b'*') and re.fullmatch(rb'-?[0-9]{1,19}',raw),'INVALID_RESP_REPLY')
            count=int(raw)
            if marker==b':':return count
            if count==-1:return None
            require(count>=0,'INVALID_RESP_REPLY')
            if marker==b'$':
                result=exact(count);require(exact(2)==b'\r\n','INVALID_RESP_REPLY');return result
            require(count<=budget[0],'CACHE_SNAPSHOT_REPLY_EXCEEDS_APPROVED_BOUND')
            return [value(depth+1) for _ in range(count)]
        return value()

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


# Source protocol: darshan-server/src/realtime/device-socket-replay.ts,
# buildDeviceSocketReplayKey + ValkeyDeviceSocketReplayStore.storeNonce:
# `${VALKEY_NAMESPACE}:device-socket-auth-replay:v1:${sha256}` => string '1', PX.
# Validate every security-looking key before the first DEL. No security key is
# rewritten, expired, restored, or given a renewed lifetime by this operation.
_PRESERVE_SOCKET_AUTH_LUA = r'''
local namespace=ARGV[1];local maximum=tonumber(ARGV[2])
if redis.call('DBSIZE')>maximum then return redis.error_reply('SECURITY_CACHE_MAX_KEYS_EXCEEDED') end
local keys=redis.call('KEYS','*')
if #keys>maximum then return redis.error_reply('SECURITY_CACHE_MAX_KEYS_EXCEEDED') end
local prefix=namespace..':device-socket-auth-replay:v1:'
local application={};local security={};local allowed={}
local function now()
  local t=redis.call('TIME');return tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
end
for _,key in ipairs(keys) do
  if string.find(key,'device-socket-auth-replay',1,true) then
    local suffix=string.sub(key,#prefix+1)
    if string.sub(key,1,#prefix)~=prefix or #suffix~=64 or
       not string.match(suffix,'^[0-9a-f]+$') then
      return redis.error_reply('SECURITY_REPLAY_KEY_SHAPE_INVALID')
    end
    local kind=redis.call('TYPE',key).ok
    local expiry=redis.call('PEXPIRETIME',key)
    if kind~='string' or redis.call('GET',key)~='1' or expiry<=now() then
      return redis.error_reply('SECURITY_REPLAY_VALUE_OR_TTL_INVALID')
    end
    security[#security+1]={key,expiry};allowed[key]=expiry
  else application[#application+1]=key end
end
-- All shape/type/value/expiry and enumeration-bound checks precede mutation.
local deleted=0
for _,key in ipairs(application) do deleted=deleted+redis.call('DEL',key) end
local preserved=0;local expired=0
for _,entry in ipairs(security) do
  local key=entry[1];local expiry=entry[2];local kind=redis.call('TYPE',key).ok
  if kind=='none' and expiry<=now() then expired=expired+1
  elseif kind=='string' and redis.call('GET',key)=='1' and redis.call('PEXPIRETIME',key)==expiry then
    preserved=preserved+1
  else return redis.error_reply('SECURITY_REPLAY_READBACK_FAILED') end
end
local after=redis.call('KEYS','*')
for _,key in ipairs(after) do
  if not allowed[key] or redis.call('TYPE',key).ok~='string' or redis.call('GET',key)~='1' or
     redis.call('PEXPIRETIME',key)~=allowed[key] then
    return redis.error_reply('SECURITY_REPLAY_READBACK_FAILED')
  end
end
if #after~=preserved or redis.call('DBSIZE')~=#after then
  return redis.error_reply('SECURITY_REPLAY_READBACK_FAILED')
end
return {#keys,#application,#security,deleted,preserved,expired,#after}
'''


def reset_application_cache_preserving_socket_auth(contract_path, url_file_path):
    """Reset application/job keys, preserving exact live socket replay history.

    security_cache_max_keys bounds ALL keys in the selected index, not only the
    retained security subset. Missing/foreign/malformed replay authority refuses
    before deleting application keys. Namespace equality with actual old/new
    Backend configuration and image/container ownership remain caller guards.
    """
    inputs = validate_inputs(contract_path, url_file_path)
    contract = inputs[0]
    namespace, maximum = contract.get('preserve_socket_auth_namespace'), contract.get('security_cache_max_keys')
    require(isinstance(namespace, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9:._-]{0,127}', namespace) and
            'device-socket-auth-replay' not in namespace, 'EXPLICIT_SOCKET_AUTH_NAMESPACE_REQUIRED')
    require(type(maximum) is int and 1 <= maximum <= 2147483647, 'EXPLICIT_SECURITY_CACHE_KEY_BOUND_REQUIRED')
    connection = None
    try:
        connection = _connected(inputs)
        result = connection.binary_command('EVAL', _PRESERVE_SOCKET_AUTH_LUA, 0, namespace, maximum, maximum=512)
        require(isinstance(result, list) and len(result) == 7 and
                all(type(value) is int and 0 <= value <= maximum for value in result),
                'SECURITY_REPLAY_READBACK_FAILED')
        before, applications, security, deleted, preserved, expired, after = result
        require(before == applications + security and deleted <= applications and
                security == preserved + expired and after == preserved, 'SECURITY_REPLAY_READBACK_FAILED')
        return {'status': 'PASS', 'scope': 'APPROVED_DATABASE_INDEX_APPLICATION_KEYS_ONLY',
            'database': inputs[3], 'before_keys': before, 'before_application_keys': applications,
            'before_security_keys': security, 'deleted_application_keys': deleted,
            'preserved_security_keys': preserved, 'naturally_expired_security_keys': expired,
            'after_keys': after, 'after_application_keys': 0,
            'socket_auth_replay_preserved': True, 'security_values_unchanged': True,
            'absolute_security_expiry_unchanged': True, 'strict_tls_hostname_validation': True,
            'security_namespace_sha256': hashlib.sha256(namespace.encode()).hexdigest(),
            'reset_script_sha256': hashlib.sha256(_PRESERVE_SOCKET_AUTH_LUA.encode()).hexdigest(),
            'other_database_indexes_reset': False}
    except (OSError, ssl.SSLError, UnicodeError):
        raise CacheResetRefused('STRICT_TLS_OR_CACHE_CONNECTION_FAILED') from None
    finally:
        if connection is not None:
            connection.close()


SNAPSHOT_FORMAT='DARSHAN_SCOPED_VALKEY_SNAPSHOT_V1'
_HASH=re.compile('[a-f0-9]{64}')

# Fixed scripts only. All supported native logical values have an unambiguous
# binary length-prefixed representation; unordered hashes/sets are sorted.
# STREAM FULL contains the persisted entries/groups/PEL metadata and absolute
# seen/delivery times, not relative idle-time observations.
_LOGICAL_LUA=r'''
local function encoded(v)
  if type(v)=='table' then
    local out={'a',tostring(#v),':'}
    for _,item in ipairs(v) do out[#out+1]=encoded(item) end
    return table.concat(out)
  elseif type(v)=='string' then return 's'..tostring(#v)..':'..v
  elseif type(v)=='number' then return 'n'..tostring(v)..';'
  elseif v==false then return 'f' end
  return redis.error_reply('CACHE_NATIVE_TYPE_NOT_SUPPORTED')
end
local function logical(key)
  local kind=redis.call('TYPE',key).ok
  local result
  if kind=='string' then result=redis.call('GET',key)
  elseif kind=='list' then result=redis.call('LRANGE',key,0,-1)
  elseif kind=='set' then result=redis.call('SMEMBERS',key);table.sort(result)
  elseif kind=='hash' then
    local raw=redis.call('HGETALL',key);local pairs={}
    for i=1,#raw,2 do pairs[#pairs+1]={raw[i],raw[i+1]} end
    table.sort(pairs,function(a,b) return a[1]<b[1] end);result=pairs
  elseif kind=='zset' then result=redis.call('ZRANGE',key,0,-1,'WITHSCORES')
  elseif kind=='stream' then result=redis.call('XINFO','STREAM',key,'FULL','COUNT',0)
  else return nil,nil end
  return kind,encoded(result)
end
local function milliseconds()
  local t=redis.call('TIME');return tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
end
'''

_SNAPSHOT_LUA=_LOGICAL_LUA+r'''
local maxkeys=tonumber(ARGV[1]);local maxbytes=tonumber(ARGV[2])
if redis.call('DBSIZE')>maxkeys then return redis.error_reply('CACHE_SNAPSHOT_MAX_KEYS_EXCEEDED') end
local keys=redis.call('KEYS','*')
if #keys>maxkeys then return redis.error_reply('CACHE_SNAPSHOT_MAX_KEYS_EXCEEDED') end
local entries={};local total=0;local now=milliseconds()
for _,key in ipairs(keys) do
  local dump=redis.call('DUMP',key);local expiry=redis.call('PEXPIRETIME',key)
  if dump and (expiry==-1 or expiry>now) then
    local kind,value=logical(key)
    if not kind then return redis.error_reply('CACHE_NATIVE_TYPE_NOT_SUPPORTED') end
    total=total+#key+#dump+#value
    if total>maxbytes then return redis.error_reply('CACHE_SNAPSHOT_MAX_PAYLOAD_EXCEEDED') end
    entries[#entries+1]={key,dump,expiry,kind,value}
  end
end
return {now,total,entries}
'''

_RESTORE_LUA=_LOGICAL_LUA+r'''
local maxkeys=tonumber(ARGV[1]);local maxbytes=tonumber(ARGV[2]);local count=tonumber(ARGV[3])
if redis.call('DBSIZE')>maxkeys or count>maxkeys then return redis.error_reply('CACHE_SNAPSHOT_MAX_KEYS_EXCEEDED') end
local now=milliseconds();local expected={};local active={};local expired=0;local total=0
for i=1,count do
  local offset=4+(i-1)*5
  local item={ARGV[offset],ARGV[offset+1],tonumber(ARGV[offset+2]),ARGV[offset+3],ARGV[offset+4]}
  total=total+#item[1]+#item[2]+#item[5]
  if total>maxbytes then return redis.error_reply('CACHE_SNAPSHOT_MAX_PAYLOAD_EXCEEDED') end
  if item[3]==-1 or item[3]>now then expected[item[1]]=item;active[#active+1]=item else expired=expired+1 end
end
local present=redis.call('KEYS','*');local existing=0
-- Complete validation precedes the first RESTORE. A conflicting/unexpected key
-- causes zero writes. An uncertain earlier restore is admitted only as an exact
-- logical/absolute-expiry subset of this same approved snapshot.
for _,key in ipairs(present) do
  local item=expected[key]
  if not item then return redis.error_reply('CACHE_TARGET_UNEXPECTED_KEY') end
  local kind,value=logical(key)
  if kind~=item[4] or value~=item[5] or redis.call('PEXPIRETIME',key)~=item[3] then
    return redis.error_reply('CACHE_TARGET_CONFLICT')
  end
  existing=existing+1
end
local restored=0
for _,item in ipairs(active) do
  if redis.call('EXISTS',item[1])==0 then
    redis.call('RESTORE',item[1],item[3]==-1 and 0 or item[3],item[2],'ABSTTL')
    restored=restored+1
  end
end
local after=redis.call('KEYS','*')
if #after~=#active then return redis.error_reply('CACHE_RESTORE_READBACK_FAILED') end
for _,key in ipairs(after) do
  local item=expected[key];local kind,value=logical(key)
  if not item or kind~=item[4] or value~=item[5] or redis.call('PEXPIRETIME',key)~=item[3] then
    return redis.error_reply('CACHE_RESTORE_READBACK_FAILED')
  end
end
return {#active,restored,expired,existing,now}
'''


def _snapshot_contract(contract):
    require(isinstance(contract.get('site'),str) and re.fullmatch('[a-z0-9][a-z0-9-]{0,62}',contract['site']),
            'EXPLICIT_CACHE_SITE_REQUIRED')
    require(isinstance(contract.get('engine_image_id'),str) and
            re.fullmatch('sha256:[a-f0-9]{64}',contract['engine_image_id']),'PINNED_CACHE_ENGINE_IMAGE_REQUIRED')
    for field in ('max_keys','max_payload_bytes'):
        require(type(contract.get(field)) is int and 1<=contract[field]<=9007199254740991,
                'EXPLICIT_APPROVED_CACHE_SNAPSHOT_BOUNDS_REQUIRED')
    return contract


def _connected(inputs):
    _contract,host,port,db,username,password,ca,ip=inputs
    connection=_TLSResp(host,port,ca,ip)
    try:
        connection.command('AUTH',*([username,password] if username is not None else [password]))
        connection.command('SELECT',db)
        return connection
    except BaseException:
        connection.close();raise


def _engine(connection):
    info=connection.binary_command('INFO','SERVER',maximum=65536)
    require(isinstance(info,bytes),'CACHE_ENGINE_OBSERVATION_REQUIRED')
    values={}
    for line in info.decode('ascii').splitlines():
        key,sep,value=line.partition(':')
        if sep:values[key]=value
    fields=('redis_version','redis_git_sha1','redis_build_id','valkey_version','valkey_git_sha1','valkey_build_id')
    result={key:values[key] for key in fields if key in values}
    require('redis_version' in result and all(re.fullmatch('[A-Za-z0-9._-]{1,128}',v) for v in result.values()),
            'CACHE_ENGINE_OBSERVATION_REQUIRED')
    return result


def _binding(inputs):
    contract,host,port,db,_username,_password,_ca,ip=inputs
    return {'site':contract['site'],'engine_image_id':contract['engine_image_id'],'database':db,
            'host':host,'port':port,'connection_ip':ip,'ca_sha256':contract['ca_sha256'],
            'max_keys':contract['max_keys'],'max_payload_bytes':contract['max_payload_bytes']}


def _snapshot_json(raw):
    def unique(pairs):
        result={}
        for key,value in pairs:
            require(key not in result,'DUPLICATE_CACHE_SNAPSHOT_JSON_KEY');result[key]=value
        return result
    def constant(_):raise CacheResetRefused('INVALID_CACHE_SNAPSHOT_JSON')
    try:return json.loads(raw,object_pairs_hook=unique,parse_constant=constant)
    except (ValueError,UnicodeError):raise CacheResetRefused('INVALID_CACHE_SNAPSHOT_JSON') from None


def _output_snapshot(path,data):
    path=Path(path)
    require(path.is_absolute() and '..' not in path.parts,'ABSOLUTE_CANONICAL_CACHE_SNAPSHOT_PATH_REQUIRED')
    require(all(not p.is_symlink() for p in (path,*path.parents)),'LINKED_CACHE_SNAPSHOT_OUTPUT')
    parent=path.parent.stat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid==os.geteuid() and not parent.st_mode&0o077,
            'PRIVATE_CACHE_SNAPSHOT_DIRECTORY_REQUIRED')
    require(not path.exists(),'CACHE_SNAPSHOT_OUTPUT_ALREADY_EXISTS')
    fd,temporary=tempfile.mkstemp(prefix='.cache-snapshot-',dir=path.parent)
    try:
        os.fchmod(fd,0o600);view=memoryview(data)
        while view:
            count=os.write(fd,view);require(count>0,'INCOMPLETE_CACHE_SNAPSHOT_WRITE');view=view[count:]
        os.fsync(fd);os.close(fd);fd=None
        # Atomic no-clobber publication; an existing snapshot is never replaced.
        os.link(temporary,path,follow_symlinks=False)
        os.unlink(temporary);temporary=None
        directory=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(directory)
        finally:os.close(directory)
    finally:
        if fd is not None:os.close(fd)
        if temporary is not None:os.unlink(temporary)


def snapshot_application_cache(contract_path,url_file_path,snapshot_path):
    """Atomic bounded read-only DB-index snapshot; no signing/site acceptance."""
    inputs=validate_inputs(contract_path,url_file_path);contract=_snapshot_contract(inputs[0]);connection=None
    try:
        connection=_connected(inputs);engine=_engine(connection)
        reply=connection.binary_command('EVAL',_SNAPSHOT_LUA,0,contract['max_keys'],contract['max_payload_bytes'],
            maximum=contract['max_payload_bytes']+contract['max_keys']*256+1024)
        require(isinstance(reply,list) and len(reply)==3,'INVALID_NATIVE_CACHE_SNAPSHOT')
        captured,total,entries=reply
        require(type(captured) is int and captured>=0 and type(total) is int and 0<=total<=contract['max_payload_bytes'] and
                isinstance(entries,list) and len(entries)<=contract['max_keys'],'INVALID_NATIVE_CACHE_SNAPSHOT')
        rows=[];seen=set();observed=0
        for item in entries:
            require(isinstance(item,list) and len(item)==5,'INVALID_NATIVE_CACHE_SNAPSHOT')
            key,dump,expiry,kind,logical=item
            require(all(isinstance(v,bytes) for v in (key,dump,kind,logical)) and key not in seen and
                    type(expiry) is int and (expiry==-1 or expiry>captured),'INVALID_NATIVE_CACHE_SNAPSHOT')
            seen.add(key);observed+=len(key)+len(dump)+len(logical)
            rows.append({'key_b64':base64.b64encode(key).decode(),'dump_b64':base64.b64encode(dump).decode(),
                'expires_at_ms':expiry,'native_type':kind.decode('ascii'),'logical_b64':base64.b64encode(logical).decode()})
        require(observed==total,'INVALID_NATIVE_CACHE_SNAPSHOT')
        rows.sort(key=lambda row:base64.b64decode(row['key_b64']))
        document={'snapshot_version':1,'format':SNAPSHOT_FORMAT,**_binding(inputs),'engine':engine,
                  'captured_at_ms':captured,'key_count':len(rows),'payload_bytes':total,'entries':rows}
        raw=json.dumps(document,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
        _output_snapshot(snapshot_path,raw)
        return {'status':'PASS','scope':'APPROVED_DATABASE_INDEX_SNAPSHOT_ONLY','snapshot_sha256':hashlib.sha256(raw).hexdigest(),
            'site':contract['site'],'database':inputs[3],'engine_image_id':contract['engine_image_id'],
            'key_count':len(rows),'payload_bytes':total,'strict_tls_hostname_validation':True,'other_database_indexes_modified':False,
            'runtime_qualification':'NOT CLAIMED'}
    except (OSError,ssl.SSLError,UnicodeError):
        raise CacheResetRefused('SCOPED_CACHE_SNAPSHOT_FAILED') from None
    finally:
        if connection is not None:connection.close()


def restore_application_cache(contract_path,url_file_path,snapshot_path,expected_snapshot_sha256):
    """Restore only an empty/exact partial approved index; never overwrite keys."""
    inputs=validate_inputs(contract_path,url_file_path);contract=_snapshot_contract(inputs[0]);connection=None
    require(contract.get('restore_approved') is True,'EXPLICIT_CACHE_RESTORE_APPROVAL_REQUIRED')
    require(isinstance(expected_snapshot_sha256,str) and _HASH.fullmatch(expected_snapshot_sha256),'PINNED_CACHE_SNAPSHOT_SHA256_REQUIRED')
    # Base64 JSON plus bounded per-entry framing; no unbounded file read.
    maximum=contract['max_payload_bytes']*2+contract['max_keys']*512+4096
    raw=protected(snapshot_path,maximum=maximum)
    require(hashlib.sha256(raw).hexdigest()==expected_snapshot_sha256,'CACHE_SNAPSHOT_SHA256_MISMATCH')
    document=_snapshot_json(raw)
    fields={'snapshot_version','format',*_binding(inputs),'engine','captured_at_ms','key_count','payload_bytes','entries'}
    require(isinstance(document,dict) and set(document)==fields and type(document['snapshot_version']) is int and
            document['snapshot_version']==1 and document['format']==SNAPSHOT_FORMAT,'CACHE_SNAPSHOT_VERSION_REQUIRED')
    require(all(document[k]==v for k,v in _binding(inputs).items()),'CACHE_SNAPSHOT_SITE_ENGINE_OR_SCOPE_MISMATCH')
    entries=document['entries'];require(isinstance(entries,list) and type(document['key_count']) is int and
        document['key_count']==len(entries)<=contract['max_keys'] and type(document['captured_at_ms']) is int and
        document['captured_at_ms']>=0 and type(document['payload_bytes']) is int and
        0<=document['payload_bytes']<=contract['max_payload_bytes'],'INVALID_CACHE_SNAPSHOT_CONTENT')
    args=[];seen=set();total=0
    for row in entries:
        require(isinstance(row,dict) and set(row)=={'key_b64','dump_b64','expires_at_ms','native_type','logical_b64'},'INVALID_CACHE_SNAPSHOT_ENTRY')
        try:
            values=[base64.b64decode(row[k],validate=True) for k in ('key_b64','dump_b64','logical_b64')]
        except (ValueError,TypeError):raise CacheResetRefused('INVALID_CACHE_SNAPSHOT_BINARY') from None
        key,dump,logical=values;expiry=row['expires_at_ms'];kind=row['native_type']
        require(key not in seen and dump and type(expiry) is int and (expiry==-1 or document['captured_at_ms']<expiry<=9007199254740991) and
            kind in ('string','list','set','hash','zset','stream'),'INVALID_CACHE_SNAPSHOT_ENTRY')
        seen.add(key);total+=sum(map(len,values));args.extend((key,dump,expiry,kind,logical))
    require(total==document['payload_bytes'],'CACHE_SNAPSHOT_PAYLOAD_BOUND_MISMATCH')
    try:
        connection=_connected(inputs);require(_engine(connection)==document['engine'],'CACHE_SNAPSHOT_NATIVE_ENGINE_MISMATCH')
        reply=connection.binary_command('EVAL',_RESTORE_LUA,0,contract['max_keys'],contract['max_payload_bytes'],len(entries),*args,maximum=1024)
        require(isinstance(reply,list) and len(reply)==5 and all(type(v) is int and v>=0 for v in reply),
                'CACHE_RESTORE_READBACK_FAILED')
        active,restored,expired,existing,_now=reply
        require(active+expired==len(entries) and restored+existing==active,'CACHE_RESTORE_READBACK_FAILED')
        return {'status':'PASS','scope':'APPROVED_DATABASE_INDEX_RESTORE_ONLY','snapshot_sha256':expected_snapshot_sha256,
            'site':contract['site'],'database':inputs[3],'engine_image_id':contract['engine_image_id'],
            'restored_keys':restored,'verified_active_keys':active,'expired_omitted':expired,
            'idempotent_verified':True,'logical_contents_verified':True,'absolute_expiry_verified':True,
            'strict_tls_hostname_validation':True,'other_database_indexes_modified':False,'runtime_qualification':'NOT CLAIMED'}
    except (OSError,ssl.SSLError,UnicodeError):raise CacheResetRefused('SCOPED_CACHE_RESTORE_FAILED') from None
    finally:
        if connection is not None:connection.close()

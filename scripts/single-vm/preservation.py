"""Versioned complete preservation comparison; never rewrites a saved baseline.

Only schema-declared unordered collections are sorted. Unknown fields are retained
and compared, not dropped to make an old snapshot pass. Volatile fields belong in
a separate observation record, not an allow-list here.
"""
import hashlib
import json

VERSION = 1
UNORDERED = {
    'containers': ('name', 'id'), 'unrelated_containers': ('id', 'name'),
    'mounts': ('Destination',), 'Mounts': ('Destination',),
    'other_databases': ('name',), 'volumes': ('Name',), 'volume_objects': ('Name',),
    'checks': ('path',), 'files': ('path',), 'dropins': ('path',),
}

class PreservationRefused(ValueError): pass

def canonical_preservation(value, field=None):
    if isinstance(value, dict):
        if not all(isinstance(key, str) for key in value):
            raise PreservationRefused('PRESERVATION_KEYS_MUST_BE_STRINGS')
        return {key: canonical_preservation(item, key) for key, item in sorted(value.items())}
    if isinstance(value, list):
        items = [canonical_preservation(item) for item in value]
        if field in UNORDERED:
            keys = UNORDERED[field]
            if all(isinstance(item, str) for item in items):
                identities = items
            elif all(isinstance(item, dict) for item in items):
                identities = [tuple(item.get(key) for key in keys) for item in items]
                if field in ('containers', 'unrelated_containers'):
                    for key in ('id', 'name'):
                        values = [item.get(key) for item in items if item.get(key) is not None]
                        if len(values) != len(set(values)):
                            raise PreservationRefused('DUPLICATE_PRESERVATION_IDENTITY:' + field + '/' + key)
                if field in ('mounts', 'Mounts') and any(not isinstance(item.get('Destination'), str) for item in items):
                    raise PreservationRefused('MOUNT_DESTINATION_REQUIRED')
            else:
                raise PreservationRefused('INVALID_UNORDERED_PRESERVATION_COLLECTION:' + str(field))
            encoded = [json.dumps(key, sort_keys=True, separators=(',', ':'), allow_nan=False) for key in identities]
            if len(set(encoded)) != len(encoded):
                raise PreservationRefused('DUPLICATE_PRESERVATION_IDENTITY:' + str(field))
            return [item for _, item in sorted(zip(encoded, items), key=lambda pair: pair[0])]
        return items
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    raise PreservationRefused('UNSUPPORTED_PRESERVATION_VALUE')

def canonical_bytes(value):
    return json.dumps(canonical_preservation(value), sort_keys=True, separators=(',', ':'), allow_nan=False).encode()

def complete_digest(value):
    return hashlib.sha256(canonical_bytes(value)).hexdigest()

def changed_paths(before, after):
    """Return structural paths only, never secret values, on a complete mismatch."""
    before, after = canonical_preservation(before), canonical_preservation(after)
    def walk(a, b, path):
        if type(a) is not type(b): return [path]
        if isinstance(a, dict):
            out = []
            for key in sorted(set(a) | set(b)):
                child = path + '/' + key.replace('~', '~0').replace('/', '~1')
                out += [child] if key not in a or key not in b else walk(a[key], b[key], child)
            return out
        if isinstance(a, list):
            if len(a) != len(b): return [path]
            return [p for i, (x, y) in enumerate(zip(a,b)) for p in walk(x,y,path+'/'+str(i))]
        return [] if a == b else [path]
    return walk(before, after, '')

def require_same(before, after):
    paths = changed_paths(before, after)
    if paths:
        raise PreservationRefused('PRESERVATION_CHANGED:' + ','.join(paths[:20]))
    # Force strict serializability even for comparisons containing NaN.
    if canonical_bytes(before) != canonical_bytes(after):
        raise PreservationRefused('PRESERVATION_CHANGED')

VOLUME_FIELDS = ('Name', 'Driver', 'Mountpoint', 'CreatedAt', 'Scope', 'Labels', 'Options')

def volume_identity(rows):
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise PreservationRefused('VOLUME_OBJECTS_REQUIRED')
    for row in rows:
        if set(row) - set(VOLUME_FIELDS) - {'Status','UsageData'}:
            raise PreservationRefused('UNSUPPORTED_VOLUME_IDENTITY_FIELDS')
        if not isinstance(row.get('CreatedAt'), str) or not row['CreatedAt']:
            raise PreservationRefused('VOLUME_CREATION_IDENTITY_REQUIRED')
        if not all(isinstance(row.get(key), str) and row[key] for key in ('Name','Driver','Mountpoint','Scope')):
            raise PreservationRefused('COMPLETE_VOLUME_IDENTITY_REQUIRED')
    return canonical_preservation({'volume_objects': [{key: row.get(key) for key in VOLUME_FIELDS} for row in rows]})['volume_objects']

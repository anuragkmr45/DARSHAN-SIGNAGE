"""Private, bounded security identity transfer across a fresh application DB.

The existing locked lifecycle owns fencing, PostgreSQL TLS/host admission,
retirement, canonical migrations, bootstrap and activation. These callable
helpers add no standalone actuator and never modify the retained source DB.
"""
from __future__ import annotations
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid

VERSION = 1
KIND = 'darshan.security-identity-transfer.v1'
TABLE_COLUMNS = {
    'roles': 'id name description permissions is_system created_at updated_at',
    'departments': 'id name description created_at updated_at',
    'users': 'id email password_hash first_name last_name role_id department_id is_active deleted_at deleted_by ext created_at updated_at',
    'user_additional_departments': 'user_id department_id assigned_by created_at',
    'sessions': 'id user_id access_jti expires_at created_at',
    'production_bootstrap_states': 'id bootstrap_version admin_user_id release_id completed_at updated_at',
    'screens': 'id name location aspect_ratio width height orientation device_info status last_heartbeat_at current_schedule_id current_media_id current_scene_id active_slots screenshot_interval_seconds screenshot_enabled created_at updated_at',
    'screen_groups': 'id name description created_at updated_at',
    'screen_group_members': 'id group_id screen_id created_at',
    'device_certificates': 'id screen_id serial certificate_pem public_key_pem auth_version is_revoked expires_at created_at revoked_at',
    'device_pairings': 'id device_id pairing_code used used_at retired_reason renewal_request_id generation expires_at width height aspect_ratio orientation model codecs device_info created_at',
    'device_pairing_sessions': 'device_id credential_hash generation revoked_at created_at',
    'device_pairing_completions': 'device_id completion_request_id pairing_id csr_public_key_sha256 credential_sha256 certificate_serial ca_certificate created_at',
    'device_auth_rollout_observations': 'screen_id last_signed_http_at last_signed_socket_at last_legacy_http_at last_legacy_socket_at updated_at',
    'playback_authority_epochs': 'singleton deployment_id generation epoch updated_at',
    'playback_authority': 'screen_id revision selection_fingerprint next_check_at last_notified_revision reconciliation_lease_until updated_at',
    'publishes': 'id schedule_id snapshot_id published_by schedule_request_id status taken_down_at taken_down_by takedown_reason published_at',
}
TABLE_COLUMNS = {name: tuple(columns.split()) for name, columns in TABLE_COLUMNS.items()}
CONTROL_TABLES = frozenset(('darshan_schema_migrations', 'darshan_deployment_runs'))
CONTEXT_FIELDS = frozenset(('site', 'environment', 'parent_transaction_id', 'transaction_id',
    'from_release', 'to_release', 'old_database_oid', 'source_schema_sha256',
    'new_role_manifest_sha256', 'ordinary_witness'))
BOUNDS_FIELDS = frozenset(('max_rows_per_table', 'max_payload_bytes',
                          'statement_timeout_ms', 'lock_timeout_ms'))
SQL_PATH = Path(__file__).with_suffix('.sql')


class TransferRefused(ValueError):
    pass


def require(ok, reason):
    if not ok:
        raise TransferRefused(reason)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True,
                      allow_nan=False).encode()


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def parse(raw):
    def unique(items):
        value = {}
        for key, item in items:
            require(key not in value, 'SECURITY_DUPLICATE_JSON_FIELD')
            value[key] = item
        return value
    try:
        value = json.loads(raw, object_pairs_hook=unique,
            parse_constant=lambda _: (_ for _ in ()).throw(TransferRefused('SECURITY_NONFINITE_JSON')))
    except (ValueError, UnicodeError) as error:
        if isinstance(error, TransferRefused):
            raise
        raise TransferRefused('SECURITY_JSON_INVALID') from None
    require(isinstance(value, dict), 'SECURITY_JSON_OBJECT_REQUIRED')
    return value


def validate_context(context):
    require(isinstance(context, dict) and set(context) == CONTEXT_FIELDS,
            'SECURITY_EXACT_CONTEXT_REQUIRED')
    for key in ('site', 'parent_transaction_id', 'transaction_id', 'from_release', 'to_release'):
        require(isinstance(context[key], str) and
                re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', context[key]),
                'SECURITY_CONTEXT_IDENTITY_INVALID')
    require(context['environment'] == 'staging' and
            context['parent_transaction_id'] != context['transaction_id'] and
            context['from_release'] != context['to_release'] and
            type(context['old_database_oid']) is int and 0 < context['old_database_oid'] <= 4294967295,
            'SECURITY_STAGING_REPLACEMENT_CONTEXT_REQUIRED')
    for key in ('source_schema_sha256', 'new_role_manifest_sha256'):
        require(isinstance(context[key], str) and re.fullmatch('[a-f0-9]{64}', context[key]),
                'SECURITY_CONTEXT_SCHEMA_PIN_REQUIRED')
    witness = context['ordinary_witness']
    require(isinstance(witness, dict) and set(witness) == {'deployment_id', 'generation', 'epoch'} and
            witness['deployment_id'] == context['site'] and isinstance(witness['generation'], str) and
            re.fullmatch(r'0|[1-9][0-9]*', witness['generation']) and
            int(witness['generation']) <= 9223372036854775807,
            'SECURITY_ORDINARY_WITNESS_REQUIRED')
    try:
        require(str(uuid.UUID(witness['epoch'])) == witness['epoch'], 'SECURITY_WITNESS_EPOCH_INVALID')
    except (ValueError, TypeError, AttributeError):
        raise TransferRefused('SECURITY_WITNESS_EPOCH_INVALID') from None
    return context


def validate_bounds(bounds):
    require(isinstance(bounds, dict) and set(bounds) == BOUNDS_FIELDS and
            all(type(value) is int and 0 < value <= 2147483647 for value in bounds.values()),
            'SECURITY_EXPLICIT_APPROVED_BOUNDS_REQUIRED')
    return bounds


def ident(value):
    require(isinstance(value, str) and re.fullmatch('[a-z][a-z0-9_]{0,62}', value),
            'SECURITY_SQL_IDENTIFIER_INVALID')
    return '"' + value + '"'


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def transaction(body, bounds, *, readonly):
    validate_bounds(bounds)
    return SQL_PATH.read_text().replace('__READ_ONLY__', 'READ ONLY' if readonly else '')\
        .replace('__STATEMENT_TIMEOUT__', str(bounds['statement_timeout_ms']))\
        .replace('__LOCK_TIMEOUT__', str(bounds['lock_timeout_ms'])).replace('__BODY__', body)


def _native_definition_hash(expression):
    # Identical to database_fingerprint._hash; the focused test binds the whole
    # routine SELECT to that existing canonical catalog implementation.
    return "encode(sha256(convert_to(coalesce(to_jsonb("+expression+")::text,'null'),'UTF8')),'hex')"


def routine_objects_sql():
    return ("SELECT 'routine'::text kind,format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))::text identity,"+
        "jsonb_build_object('kind',p.prokind,'owner',pg_get_userbyid(p.proowner),'language',(SELECT lanname FROM pg_catalog.pg_language WHERE oid=p.prolang),"+
        "'security_definer',p.prosecdef,'leakproof',p.proleakproof,'strict',p.proisstrict,'volatility',p.provolatile,'parallel',p.proparallel,"+
        "'definition_sha256',"+_native_definition_hash('pg_get_functiondef(p.oid)')+",'acl_sha256',"+
        _native_definition_hash('(SELECT jsonb_agg(x::text ORDER BY x::text COLLATE "C") FROM unnest(p.proacl) x)')+
        ") definition FROM pg_catalog.pg_proc p JOIN app_ns n ON n.oid=p.pronamespace WHERE p.prokind <> 'a'")


def routine_closure_sql():
    # Every public helper body/owner/ACL is bound, including indirect calls from
    # canonical selected-table triggers. No source routine is ever installed.
    aggregate="(SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'identity',identity,'definition',definition) ORDER BY kind COLLATE \"C\",identity COLLATE \"C\"),'[]'::jsonb) FROM routines)"
    return ("WITH app_ns AS (SELECT oid,nspname FROM pg_catalog.pg_namespace WHERE nspname='public'), routines AS ("+
        routine_objects_sql()+") SELECT "+_native_definition_hash(aggregate))


def catalog_sql():
    names = ','.join(literal(name) for name in TABLE_COLUMNS)
    return f"""SELECT jsonb_object_agg(c.relname,jsonb_build_object(
      'columns',(SELECT jsonb_agg(jsonb_build_object('name',a.attname,
        'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,
        'generated',a.attgenerated,'identity',a.attidentity) ORDER BY a.attname)
        FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
      'constraints',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',k.conname,
        'kind',k.contype,'definition',pg_get_constraintdef(k.oid),'validated',k.convalidated,
        'reference_schema',rn.nspname,'reference_table',rc.relname) ORDER BY k.conname),'[]'::jsonb)
        FROM pg_constraint k LEFT JOIN pg_class rc ON rc.oid=k.confrelid
        LEFT JOIN pg_namespace rn ON rn.oid=rc.relnamespace WHERE k.conrelid=c.oid),
      'triggers',(SELECT coalesce(jsonb_agg(pg_get_triggerdef(t.oid) ORDER BY t.tgname),'[]'::jsonb)
        FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal),
      'routine_closure_sha256',({routine_closure_sql()}),
      'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity))
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' AND c.relname IN ({names})"""


def rows_sql(bounds):
    parts = []
    for name in TABLE_COLUMNS:
        # The export includes original values; projection happens in Python and
        # target readback compares the actual rows without projecting drift away.
        parts.extend((literal(name), f"(SELECT coalesce(jsonb_agg(r ORDER BY r::text),'[]'::jsonb) "
            f"FROM (SELECT to_jsonb(t) r FROM public.{ident(name)} t "
            f"LIMIT {bounds['max_rows_per_table'] + 1}) limited)"))
    return 'jsonb_build_object(' + ','.join(parts) + ')'


def observation_body(bounds, all_tables=None, target_context=None):
    nonsecurity = 'NULL'
    if all_tables is not None:
        parts = []
        for name in all_tables:
            if name not in TABLE_COLUMNS and name not in CONTROL_TABLES:
                parts.append('(' + literal(name) + f', (SELECT count(*) FROM public.{ident(name)}))')
        # The canonical schema exceeds jsonb_build_object's 100-argument limit.
        # VALUES has no equivalent variadic limit and still names every table.
        nonsecurity = ("(SELECT jsonb_object_agg(k,v) FROM (VALUES " + ','.join(parts) +
                       ") counts(k,v))") if parts else "'{}'::jsonb"
    run = 'NULL' if target_context is None else (
        '(SELECT to_jsonb(r) FROM public.darshan_deployment_runs r WHERE release_id=' +
        literal(target_context['to_release']) + ')')
    selected = f"""SELECT jsonb_build_object('database',jsonb_build_object('name',current_database(),
      'oid',(SELECT oid::bigint FROM pg_database WHERE datname=current_database())),
      'transport',(SELECT jsonb_build_object('ssl',ssl,'version',version) FROM pg_stat_ssl WHERE pid=pg_backend_pid()),
      'other_clients',(SELECT count(*) FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database
        WHERE datname=current_database()) AND pid<>pg_backend_pid() AND backend_type='client backend'),
      'all_tables',(SELECT jsonb_agg(c.relname ORDER BY c.relname) FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'),
      'catalog',({catalog_sql()}),'rows',{rows_sql(bounds)},'nonsecurity_counts',{nonsecurity},
      'deployment_run',{run}) AS value"""
    # Bound native stdout before a caller's subprocess can capture it. This is
    # one materialized MVCC snapshot, not a size query followed by a second read.
    return ('WITH security_snapshot AS MATERIALIZED (' + selected +
        ") SELECT CASE WHEN octet_length(value::text) <= " + str(bounds['max_payload_bytes']) +
        " THEN value ELSE jsonb_build_object('security_snapshot_payload_exceeded',true) END FROM security_snapshot;")


def observe(psql, database, bounds, *, all_tables=None, target_context=None):
    ident(database)
    try:
        raw = psql(transaction(observation_body(bounds, all_tables, target_context), bounds, readonly=True), database=database)
    except Exception:
        raise TransferRefused('SECURITY_NATIVE_OBSERVATION_FAILED') from None
    require(isinstance(raw, (str, bytes)), 'SECURITY_NATIVE_JSON_OUTPUT_REQUIRED')
    raw = raw.encode() if isinstance(raw,str) else raw
    require(len(raw) <= bounds['max_payload_bytes'],
            'SECURITY_SNAPSHOT_PAYLOAD_BOUND_EXCEEDED')
    value = parse(raw)
    require(value != {'security_snapshot_payload_exceeded': True}, 'SECURITY_SNAPSHOT_PAYLOAD_BOUND_EXCEEDED')
    return value


def validate_observation(value, bounds, expected_oid):
    require(isinstance(value, dict) and set(value) == {'database', 'transport', 'other_clients', 'all_tables',
            'catalog', 'rows', 'nonsecurity_counts', 'deployment_run'}, 'SECURITY_OBSERVATION_SHAPE_INVALID')
    require(type(expected_oid) is int and value['database'].get('oid') == expected_oid and
            value['other_clients'] == 0, 'SECURITY_DATABASE_OR_QUIESCENCE_MISMATCH')
    require(isinstance(value['transport'], dict) and value['transport'].get('ssl') is True and
            value['transport'].get('version') in ('TLSv1.2', 'TLSv1.3'),
            'SECURITY_NATIVE_TLS_REQUIRED')
    require(isinstance(value['all_tables'], list) and len(set(value['all_tables'])) == len(value['all_tables']),
            'SECURITY_TABLE_INVENTORY_INVALID')
    for name in value['all_tables']:
        ident(name)
    require(set(value['catalog']) == set(value['rows']) == set(TABLE_COLUMNS),
            'SECURITY_EXACT_TABLE_CLOSURE_REQUIRED')
    for name, expected in TABLE_COLUMNS.items():
        shape = value['catalog'][name]
        require(set(shape) == {'columns', 'constraints', 'triggers', 'routine_closure_sha256', 'rls', 'force_rls'} and
                shape['rls'] is False and shape['force_rls'] is False,
                'SECURITY_UNSUPPORTED_ROW_SECURITY')
        require(isinstance(shape['routine_closure_sha256'],str) and
                re.fullmatch('[a-f0-9]{64}',shape['routine_closure_sha256']),
                'SECURITY_PUBLIC_ROUTINE_CLOSURE_REQUIRED')
        columns = shape['columns']
        require(isinstance(columns, list) and {c['name'] for c in columns} == set(expected) and
                len(columns) == len(expected) and
                all(c['generated'] == '' and c['identity'] == '' for c in columns),
                'SECURITY_EXACT_COLUMN_CONTRACT_REQUIRED:' + name)
        for constraint in shape['constraints']:
            # 0045 deliberately adds the self-reference NOT VALID to tolerate
            # historical deleted-user rows. Its exact validation state is still
            # bound to the canonical target catalog; target INSERT keeps normal
            # FK enforcement and refuses an unresolved historical reference.
            canonical_unvalidated = (name == 'users' and constraint['name'] == 'users_deleted_by_fk'
                and constraint['kind'] == 'f' and constraint['validated'] is False)
            require((constraint['validated'] is True or canonical_unvalidated) and (constraint['kind'] != 'f' or
                    constraint['reference_schema'] == 'public' and
                    constraint['reference_table'] in TABLE_COLUMNS),
                    'SECURITY_FOREIGN_KEY_OUTSIDE_PRESERVED_CLOSURE:' + name + ':' + constraint['name'])
        rows = value['rows'][name]
        require(isinstance(rows, list) and len(rows) <= bounds['max_rows_per_table'] and
                all(isinstance(row, dict) and set(row) == set(expected) for row in rows),
                'SECURITY_ROW_OR_COLUMN_BOUND_EXCEEDED')
    require(len({v['routine_closure_sha256'] for v in value['catalog'].values()}) == 1,
            'SECURITY_SINGLE_PUBLIC_ROUTINE_CLOSURE_REQUIRED')
    return value


def projected_rows(rows, context):
    result = json.loads(canonical(rows))
    for row in result['screens']:
        row.update(current_schedule_id=None, current_media_id=None, current_scene_id=None, active_slots=[])
    screens = {row['id']: row for row in result['screens']}
    groups = {row['id'] for row in result['screen_groups']}
    require(all(row['screen_id'] in screens and row['group_id'] in groups
                for row in result['screen_group_members']), 'SECURITY_SCREEN_GROUP_CLOSURE_INVALID')
    members = {row['screen_id'] for row in result['screen_group_members']}
    authority = {row['screen_id']: row for row in result['playback_authority']}
    require(len(authority) == len(result['playback_authority']), 'SECURITY_AUTHORITY_DUPLICATE_ID')
    for screen_id, screen in screens.items():
        if screen_id not in authority:
            authority[screen_id] = {'screen_id': screen_id, 'revision': 0,
                'selection_fingerprint': None, 'next_check_at': screen['updated_at'],
                'last_notified_revision': 0, 'reconciliation_lease_until': None,
                'updated_at': screen['updated_at']}
    for screen_id, row in authority.items():
        require(type(row['revision']) is int and 0 <= row['revision'] <= 9223372036854775804 and
                type(row['last_notified_revision']) is int and 0 <= row['last_notified_revision'] <= row['revision'],
                'SECURITY_AUTHORITY_REVISION_INVALID')
        # Canonical 0068 INSERT triggers bump once for Screens and once for the
        # ScreenGroupMembers statement. Preserve those bumps plus one explicit
        # reset fence. Never decrease an old externally observed revision.
        row['revision'] += int(screen_id in screens) + int(screen_id in members) + 1
        row.update(selection_fingerprint=None, reconciliation_lease_until=None,
                   next_check_at='1970-01-01T00:00:00')
    result['playback_authority'] = list(authority.values())
    result['publishes'] = [row for row in result['publishes'] if row['status'] == 'TAKEN_DOWN']
    witness = context['ordinary_witness']
    epochs = result['playback_authority_epochs']
    require(len(epochs) == 1 and epochs[0]['singleton'] is True and
            epochs[0]['deployment_id'] == witness['deployment_id'] and
            str(epochs[0]['generation']) == witness['generation'] and epochs[0]['epoch'] == witness['epoch'],
            'SECURITY_ORDINARY_DATABASE_WITNESS_MISMATCH')
    bootstrap = result['production_bootstrap_states']
    require(len(bootstrap) == 1 and bootstrap[0]['id'] == 'production',
            'SECURITY_EXISTING_BOOTSTRAP_STATE_REQUIRED')
    users = {row['id']: row for row in result['users']}
    roles = {row['id']: row for row in result['roles']}
    admin = users.get(bootstrap[0]['admin_user_id'])
    require(admin is not None and admin['is_active'] is True and admin['deleted_at'] is None and
            roles.get(admin['role_id'], {}).get('name') == 'SUPER_ADMIN',
            'SECURITY_EXISTING_BOOTSTRAP_ADMIN_INVALID')
    # Sort logical records independently of INSERT/storage order.
    return {name: sorted(values, key=lambda row: canonical(row)) for name, values in result.items()}


def _parent(path):
    path = Path(path).absolute()
    require(all(not p.is_symlink() for p in (path, *path.parents)), 'SECURITY_LINKED_PACKET_PATH')
    info = path.parent.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077,
            'SECURITY_PRIVATE_PACKET_DIRECTORY_REQUIRED')
    return path


def write_packet(path, packet, bounds):
    path = _parent(path)
    raw = canonical(packet) + b'\n'
    require(len(raw) <= bounds['max_payload_bytes'], 'SECURITY_PACKET_PAYLOAD_BOUND_EXCEEDED')
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(os.dup(fd), 'wb') as stream:
            stream.write(raw); stream.flush(); os.fsync(stream.fileno())
    finally:
        os.close(fd)
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return hashlib.sha256(raw).hexdigest()


def read_packet(path, expected_sha256, context, bounds):
    validate_context(context); validate_bounds(bounds)
    path = _parent(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and
                stat.S_IMODE(info.st_mode) == 0o600 and info.st_size <= bounds['max_payload_bytes'],
                'SECURITY_PROTECTED_PACKET_REQUIRED')
        with os.fdopen(os.dup(fd), 'rb') as stream:
            raw = stream.read(bounds['max_payload_bytes'] + 1)
    finally:
        os.close(fd)
    require(hashlib.sha256(raw).hexdigest() == expected_sha256, 'SECURITY_PACKET_SHA256_MISMATCH')
    packet = parse(raw)
    require(set(packet) == {'schema_version', 'kind', 'context', 'bounds', 'catalog', 'all_tables',
            'rows', 'source_rows_sha256', 'projected_rows_sha256'} and
            type(packet['schema_version']) is int and packet['schema_version'] == VERSION and
            packet['kind'] == KIND and packet['context'] == context and packet['bounds'] == bounds and
            digest(packet['rows']) == packet['projected_rows_sha256'], 'SECURITY_PACKET_BINDING_MISMATCH')
    validate_observation({'database': {'oid': context['old_database_oid']},
        'transport': {'ssl': True, 'version': 'TLSv1.3'}, 'other_clients': 0,
        'all_tables': packet['all_tables'], 'catalog': packet['catalog'],
        'rows': packet['rows'], 'nonsecurity_counts': None, 'deployment_run': None}, bounds, context['old_database_oid'])
    require(all(row['status'] == 'TAKEN_DOWN' for row in packet['rows']['publishes']) and
            all(row['current_schedule_id'] is None and row['current_media_id'] is None and
                row['current_scene_id'] is None and row['active_slots'] == []
                for row in packet['rows']['screens']) and
            all(row['selection_fingerprint'] is None and row['reconciliation_lease_until'] is None and
                row['next_check_at'] == '1970-01-01T00:00:00' and type(row['revision']) is int and
                row['revision'] > 0 for row in packet['rows']['playback_authority']),
            'SECURITY_POSITIVE_AUTHORITY_IN_PACKET_REFUSED')
    return packet


def export_security_identity(psql, *, database, context, bounds, output_path):
    validate_context(context); validate_bounds(bounds)
    value = validate_observation(observe(psql, database, bounds), bounds, context['old_database_oid'])
    rows = projected_rows(value['rows'], context)
    packet = {'schema_version': VERSION, 'kind': KIND, 'context': context, 'bounds': bounds,
        'catalog': value['catalog'], 'all_tables': value['all_tables'], 'rows': rows,
        'source_rows_sha256': digest(value['rows']), 'projected_rows_sha256': digest(rows)}
    sha = write_packet(output_path, packet, bounds)
    return {'status': 'PASS', 'scope': 'PRIVATE_SECURITY_EXPORT_NOT_ACTIVATION',
            'packet_sha256': sha, 'rows_sha256': packet['projected_rows_sha256'],
            'row_counts': {name: len(values) for name, values in rows.items()}}


def recheck_source_security(psql, *, database, context, bounds, packet_path, packet_sha256):
    packet = read_packet(packet_path, packet_sha256, context, bounds)
    value = validate_observation(observe(psql, database, bounds), bounds, context['old_database_oid'])
    require(value['catalog'] == packet['catalog'] and value['all_tables'] == packet['all_tables'] and
            digest(value['rows']) == packet['source_rows_sha256'], 'SECURITY_SOURCE_CHANGED_BEFORE_RETIREMENT')
    return {'status': 'PASS', 'scope': 'SECURITY_SOURCE_RECHECK_ONLY', 'packet_sha256': packet_sha256}


def insertion_order(catalog):
    pending, ordered = set(TABLE_COLUMNS), []
    while pending:
        logical = {'users': {'roles', 'departments'}, 'user_additional_departments': {'users', 'departments'},
            'sessions': {'users'}, 'production_bootstrap_states': {'users'},
            'screen_group_members': {'screens', 'screen_groups'},
            'device_certificates': {'screens'}, 'device_auth_rollout_observations': {'screens'},
            'device_pairing_completions': {'device_pairings', 'device_certificates'},
            'publishes': {'users'}}
        ready = sorted(name for name in pending if logical.get(name, set()) <= set(ordered) and all(c['kind'] != 'f' or
            c['reference_table'] == name or c['reference_table'] in ordered
            for c in catalog[name]['constraints']))
        require(ready, 'SECURITY_CROSS_TABLE_FOREIGN_KEY_CYCLE_UNSUPPORTED')
        ordered.extend(ready); pending.difference_update(ready)
    return ordered


def restore_security_identity(psql, *, database, expected_new_oid, context, bounds,
                              packet_path, packet_sha256):
    packet = read_packet(packet_path, packet_sha256, context, bounds)
    require(type(expected_new_oid) is int and expected_new_oid > 0 and
            expected_new_oid != context['old_database_oid'], 'SECURITY_DISTINCT_NEW_DATABASE_REQUIRED')
    observed = validate_observation(observe(psql, database, bounds, all_tables=packet['all_tables'],
                                           target_context=context),
                                    bounds, expected_new_oid)
    run = observed['deployment_run']
    expected_run = {'release_id': context['to_release'], 'site_name': context['site'],
        'role_manifest_sha256': context['new_role_manifest_sha256'], 'mode': 'INSTALL',
        'status': 'RUNNING', 'last_step': 'MIGRATIONS_APPLIED'}
    require(isinstance(run, dict) and all(run.get(k) == v for k, v in expected_run.items()),
            'SECURITY_CANONICAL_POST_MIGRATION_PRE_BOOTSTRAP_REQUIRED')
    require(observed['catalog'] == packet['catalog'] and observed['all_tables'] == packet['all_tables'],
            'SECURITY_TARGET_SCHEMA_OR_FOREIGN_KEY_MISMATCH')
    require(isinstance(observed['nonsecurity_counts'], dict) and
            all(count == 0 for count in observed['nonsecurity_counts'].values()),
            'SECURITY_TARGET_BUSINESS_OR_RUNTIME_STATE_NOT_EMPTY')
    actual = {name: sorted(values, key=lambda row: canonical(row)) for name, values in observed['rows'].items()}
    if actual == packet['rows']:
        return {'status': 'PASS', 'scope': 'EXACT_SECURITY_RESTORE_READBACK_ONLY',
                'packet_sha256': packet_sha256, 'idempotent': True}
    require(all(not values for values in actual.values()), 'SECURITY_TARGET_PARTIAL_OR_CONFLICTING_ROWS')
    # Repeat native shape/emptiness/quiescence inside the same write transaction.
    # No table is truncated and no existing row can be overwritten.
    statements = ['LOCK TABLE ' + ','.join('public.' + ident(name) for name in packet['all_tables']) +
        ' IN SHARE ROW EXCLUSIVE MODE;', "DO $security_guard$ DECLARE observed jsonb; BEGIN",
        observation_body(bounds, packet['all_tables'], context).replace('SELECT jsonb_build_object(',
            'SELECT jsonb_build_object(', 1).rstrip().removesuffix(';') + ' INTO observed;',
        "IF observed ? 'security_snapshot_payload_exceeded' OR observed->'catalog' IS DISTINCT FROM " + literal(json.dumps(packet['catalog'])) + "::jsonb OR "
        "observed->'all_tables' IS DISTINCT FROM " + literal(json.dumps(packet['all_tables'])) + "::jsonb OR "
        "(observed->'database'->>'oid')::bigint <> " + str(expected_new_oid) + " OR "
        "(observed->>'other_clients')::bigint <> 0 OR "
        "(observed->'transport'->>'ssl')::boolean IS NOT TRUE OR "
        "observed->'transport'->>'version' NOT IN ('TLSv1.2','TLSv1.3') "
        "THEN RAISE EXCEPTION 'SECURITY_TRANSACTION_ADMISSION_CHANGED'; END IF;",
        "IF (observed->'deployment_run' @> " + literal(json.dumps(expected_run)) +
        "::jsonb) IS NOT TRUE THEN RAISE EXCEPTION 'SECURITY_CANONICAL_MIGRATION_PHASE_CHANGED'; END IF;",
        "IF EXISTS (SELECT 1 FROM jsonb_each(observed->'rows') r WHERE jsonb_array_length(r.value)>0) OR "
        "EXISTS (SELECT 1 FROM jsonb_each(observed->'nonsecurity_counts') r WHERE r.value::text <> '0') "
        "THEN RAISE EXCEPTION 'SECURITY_TRANSACTION_TARGET_NOT_EMPTY'; END IF;", 'END $security_guard$;']
    for name in insertion_order(packet['catalog']):
        if name == 'playback_authority':
            continue
        columns = ','.join(ident(column) for column in TABLE_COLUMNS[name])
        payload = literal(json.dumps(packet['rows'][name], allow_nan=False))
        statements.append(f'INSERT INTO public.{ident(name)} ({columns}) SELECT {columns} '
                          f'FROM jsonb_populate_recordset(NULL::public.{ident(name)}, {payload}::jsonb);')
    authority_payload = literal(json.dumps(packet['rows']['playback_authority'])) + '::jsonb'
    # These rows were absent at transaction entry. Canonical triggers created
    # precisely one row per inserted Screen; validate that owned delta before
    # reconciling counters. No prior target row or unrelated state is replaced.
    statements.append("""DO $security_owned_authority$ BEGIN
      IF EXISTS (SELECT 1 FROM public.playback_authority a FULL JOIN public.screens s ON a.screen_id=s.id
        WHERE a.screen_id IS NULL OR s.id IS NULL OR a.selection_fingerprint IS NOT NULL
        OR a.reconciliation_lease_until IS NOT NULL OR a.last_notified_revision<>0
        OR a.revision <> 1 + CASE WHEN EXISTS(SELECT 1 FROM public.screen_group_members m WHERE m.screen_id=s.id) THEN 1 ELSE 0 END)
      THEN RAISE EXCEPTION 'SECURITY_UNEXPECTED_CANONICAL_TRIGGER_AUTHORITY'; END IF;
      END $security_owned_authority$;""")
    columns = ','.join(ident(column) for column in TABLE_COLUMNS['playback_authority'])
    updates = ','.join(ident(column) + '=p.' + ident(column)
                       for column in TABLE_COLUMNS['playback_authority'] if column != 'screen_id')
    statements.append('UPDATE public.playback_authority a SET ' + updates +
        ' FROM jsonb_populate_recordset(NULL::public.playback_authority,' + authority_payload +
        ') p WHERE a.screen_id=p.screen_id;')
    statements.append('INSERT INTO public.playback_authority (' + columns + ') SELECT ' +
        ','.join('p.' + ident(column) for column in TABLE_COLUMNS['playback_authority']) +
        ' FROM jsonb_populate_recordset(NULL::public.playback_authority,' + authority_payload +
        ') p WHERE NOT EXISTS(SELECT 1 FROM public.playback_authority a WHERE a.screen_id=p.screen_id);')
    checks = []
    for name in TABLE_COLUMNS:
        expected = literal(json.dumps(packet['rows'][name])) + '::jsonb'
        checks.append("(SELECT coalesce(jsonb_agg(v ORDER BY v::text),'[]'::jsonb) FROM "
            "jsonb_array_elements(actual->" + literal(name) + ") v) <> "
            "(SELECT coalesce(jsonb_agg(v ORDER BY v::text),'[]'::jsonb) FROM jsonb_array_elements(" + expected + ') v)')
    statements.extend(["DO $security_verify$ DECLARE actual jsonb; BEGIN SELECT " + rows_sql(bounds) +
        " INTO actual; IF " + ' OR '.join(checks) +
        " THEN RAISE EXCEPTION 'SECURITY_TRANSACTION_NATIVE_READBACK_MISMATCH'; END IF; END $security_verify$;",
        "SELECT jsonb_build_object('status','PASS','packet_sha256'," + literal(packet_sha256) + ');'])
    try:
        raw = psql(transaction('\n'.join(statements), bounds, readonly=False), database=database)
    except Exception:
        raise TransferRefused('SECURITY_ATOMIC_RESTORE_FAILED') from None
    result = parse(raw)
    require(result == {'status': 'PASS', 'packet_sha256': packet_sha256},
            'SECURITY_NATIVE_RESTORE_RECEIPT_REQUIRED')
    after = validate_observation(observe(psql, database, bounds, all_tables=packet['all_tables'],
                                        target_context=context),
                                 bounds, expected_new_oid)
    actual = {name: sorted(values, key=lambda row: canonical(row)) for name, values in after['rows'].items()}
    require(after['catalog'] == packet['catalog'] and actual == packet['rows'] and
            all(count == 0 for count in after['nonsecurity_counts'].values()),
            'SECURITY_POST_COMMIT_READBACK_MISMATCH')
    return {'status': 'PASS', 'scope': 'ATOMIC_SECURITY_ONLY_RESTORE_NOT_APPLICATION_ACCEPTANCE',
            'packet_sha256': packet_sha256, 'idempotent': False,
            'rows_sha256': packet['projected_rows_sha256']}

"""Read-only PG15 catalog/ledger fingerprints; no connection or lifecycle engine.

Run SQL through the existing protected, verify-full root connection adapter in a
read-only transaction, connected to the application database. No credentials or
application rows are queried. SQL uses PostgreSQL's built-in sha256(bytea), not
an extension. Definition text/defaults/options are hashed inside PostgreSQL so
embedded literal values are never returned. These hashes are not signatures.

Catalog references: https://www.postgresql.org/docs/15/catalogs.html and
https://www.postgresql.org/docs/15/functions-binarystring.html
"""
from copy import deepcopy
import datetime
import hashlib
import json
import re

COMPARISON_VERSION = 1
LEDGER_FIELDS = ('migration_id', 'checksum_sha256', 'release_id', 'applied_method',
                 'approval_ticket', 'execution_state', 'duration_ms', 'applied_at')
LEDGER_TYPES = ('character varying(255)', 'character varying(64)', 'character varying(128)',
                'character varying(16)', 'character varying(128)', 'character varying(16)',
                'integer', 'timestamp without time zone')


def _hash(expression):
    return "encode(sha256(convert_to(coalesce(to_jsonb(" + expression + ")::text,'null'),'UTF8')),'hex')"


def _object(kind, identity, definition, source):
    return ("SELECT '" + kind + "'::text kind," + identity + "::text identity," +
            "jsonb_build_object(" + definition + ") definition FROM " + source)


_NAMESPACES = "SELECT oid,nspname,nspowner,nspacl FROM pg_catalog.pg_namespace WHERE nspname <> 'information_schema' AND nspname !~ '^pg_'"
_RELATION = "pg_catalog.pg_class c JOIN app_ns n ON n.oid=c.relnamespace"
_QUALIFIED = "format('%I.%I',n.nspname,c.relname)"
_ACL = "(SELECT jsonb_agg(x::text ORDER BY x::text COLLATE \"C\") FROM unnest(c.relacl) x)"
_REL_OPTIONS = "(SELECT jsonb_agg(x ORDER BY x COLLATE \"C\") FROM unnest(c.reloptions) x)"
_OBJECTS = [
    _object('namespace', 'n.nspname', "'owner',pg_get_userbyid(n.nspowner),'acl_sha256'," + _hash("(SELECT jsonb_agg(x::text ORDER BY x::text COLLATE \"C\") FROM unnest(n.nspacl) x)"), 'app_ns n'),
    _object('relation', _QUALIFIED, "'kind',c.relkind,'owner',pg_get_userbyid(c.relowner),'persistence',c.relpersistence,'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,'replica_identity',c.relreplident,'is_partition',c.relispartition,'access_method',(SELECT amname FROM pg_catalog.pg_am WHERE oid=c.relam),'acl_sha256'," + _hash(_ACL) + ",'options_sha256'," + _hash(_REL_OPTIONS) + ",'partition_bound_sha256'," + _hash('pg_get_expr(c.relpartbound,c.oid,true)') + ",'partition_key_sha256'," + _hash('CASE WHEN c.relkind=\'p\' THEN pg_get_partkeydef(c.oid) END') + ",'view_sha256'," + _hash("CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid,true) END"), _RELATION + " WHERE c.relkind IN ('r','p','v','m','S','c','f')"),
    _object('column', "format('%I.%I:%s',n.nspname,c.relname,a.attnum)", "'position',a.attnum,'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,'dropped',a.attisdropped,'dimensions',a.attndims,'identity',a.attidentity,'generated',a.attgenerated,'storage',a.attstorage,'compression',a.attcompression,'collation',(SELECT format('%I.%I',cn.nspname,co.collname) FROM pg_catalog.pg_collation co JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace WHERE co.oid=a.attcollation),'default_sha256'," + _hash('pg_get_expr(d.adbin,d.adrelid,true)') + ",'acl_sha256'," + _hash("(SELECT jsonb_agg(x::text ORDER BY x::text COLLATE \"C\") FROM unnest(a.attacl) x)"), _RELATION + " JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE a.attnum>0 AND c.relkind IN ('r','p','v','m','c','f')"),
    _object('constraint', "format('%I.%I.%I',n.nspname,coalesce(c.relname,t.typname),k.conname)", "'type',k.contype,'deferrable',k.condeferrable,'deferred',k.condeferred,'validated',k.convalidated,'no_inherit',k.connoinherit,'definition_sha256'," + _hash('pg_get_constraintdef(k.oid,true)'), "pg_catalog.pg_constraint k JOIN app_ns n ON n.oid=k.connamespace LEFT JOIN pg_catalog.pg_class c ON c.oid=k.conrelid LEFT JOIN pg_catalog.pg_type t ON t.oid=k.contypid"),
    _object('index', "format('%I.%I',n.nspname,i.relname)", "'table'," + _QUALIFIED + ",'unique',x.indisunique,'nulls_not_distinct',x.indnullsnotdistinct,'primary',x.indisprimary,'exclusion',x.indisexclusion,'immediate',x.indimmediate,'valid',x.indisvalid,'ready',x.indisready,'live',x.indislive,'replica_identity',x.indisreplident,'definition_sha256'," + _hash('pg_get_indexdef(x.indexrelid)') + ",'options_sha256'," + _hash("(SELECT jsonb_agg(v ORDER BY v COLLATE \"C\") FROM unnest(i.reloptions) v)"), _RELATION + " JOIN pg_catalog.pg_index x ON x.indrelid=c.oid JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid"),
    _object('routine', "format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))", "'kind',p.prokind,'owner',pg_get_userbyid(p.proowner),'language',(SELECT lanname FROM pg_catalog.pg_language WHERE oid=p.prolang),'security_definer',p.prosecdef,'leakproof',p.proleakproof,'strict',p.proisstrict,'volatility',p.provolatile,'parallel',p.proparallel,'definition_sha256'," + _hash('pg_get_functiondef(p.oid)'), "pg_catalog.pg_proc p JOIN app_ns n ON n.oid=p.pronamespace WHERE p.prokind <> 'a'"),
    _object('type', "format('%I.%I',n.nspname,t.typname)", "'kind',t.typtype,'owner',pg_get_userbyid(t.typowner),'not_null',t.typnotnull,'base_type',format_type(t.typbasetype,t.typtypmod),'default_sha256'," + _hash('t.typdefault') + ",'enum_labels',(SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e WHERE e.enumtypid=t.oid)", "pg_catalog.pg_type t JOIN app_ns n ON n.oid=t.typnamespace WHERE t.typtype IN ('e','d')"),
    _object('trigger', "format('%I.%I.%I',n.nspname,c.relname,t.tgname)", "'enabled',t.tgenabled,'internal',t.tgisinternal,'definition_sha256'," + _hash('pg_get_triggerdef(t.oid,true)'), _RELATION + " JOIN pg_catalog.pg_trigger t ON t.tgrelid=c.oid"),
    _object('policy', "format('%I.%I.%I',n.nspname,c.relname,p.polname)", "'permissive',p.polpermissive,'command',p.polcmd,'roles',(SELECT jsonb_agg(CASE WHEN role=0 THEN 'PUBLIC' ELSE pg_get_userbyid(role)::text END ORDER BY role) FROM unnest(p.polroles) role),'using_sha256'," + _hash('pg_get_expr(p.polqual,p.polrelid,true)') + ",'check_sha256'," + _hash('pg_get_expr(p.polwithcheck,p.polrelid,true)'), _RELATION + " JOIN pg_catalog.pg_policy p ON p.polrelid=c.oid"),
    _object('rule', "format('%I.%I.%I',n.nspname,c.relname,r.rulename)", "'enabled',r.ev_enabled,'definition_sha256'," + _hash('pg_get_ruledef(r.oid,true)'), _RELATION + " JOIN pg_catalog.pg_rewrite r ON r.ev_class=c.oid"),
    _object('sequence', _QUALIFIED, "'type',format_type(s.seqtypid,NULL),'start',s.seqstart,'increment',s.seqincrement,'minimum',s.seqmin,'maximum',s.seqmax,'cache',s.seqcache,'cycle',s.seqcycle", _RELATION + " JOIN pg_catalog.pg_sequence s ON s.seqrelid=c.oid"),
    _object('inheritance', _QUALIFIED + "||':'||h.inhseqno", "'parent',format('%I.%I',pn.nspname,p.relname),'order',h.inhseqno,'detach_pending',h.inhdetachpending", _RELATION + " JOIN pg_catalog.pg_inherits h ON h.inhrelid=c.oid JOIN pg_catalog.pg_class p ON p.oid=h.inhparent JOIN pg_catalog.pg_namespace pn ON pn.oid=p.relnamespace"),
    _object('extension', 'e.extname', "'version',e.extversion,'schema',n.nspname,'owner',pg_get_userbyid(e.extowner),'relocatable',e.extrelocatable", "pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace"),
]
_UNSUPPORTED = ["SELECT 'aggregate:'||format('%I.%I',n.nspname,p.proname) name FROM pg_catalog.pg_proc p JOIN app_ns n ON n.oid=p.pronamespace WHERE p.prokind='a'",
    # Event triggers are database-wide, not schema-namespaced. Even a disabled
    # one is unsupported until its complete definition/authority is covered.
    "SELECT 'event-trigger:'||quote_ident(evtname) FROM pg_catalog.pg_event_trigger",
    "SELECT 'type:'||format('%I.%I',n.nspname,t.typname) FROM pg_catalog.pg_type t JOIN app_ns n ON n.oid=t.typnamespace WHERE t.typtype IN ('r','m') OR (t.typtype='b' AND t.typelem=0)",
    "SELECT 'foreign-table:'||" + _QUALIFIED + ' FROM ' + _RELATION + " WHERE c.relkind='f'"]
for _catalog, _name, _namespace in [('pg_operator','oprname','oprnamespace'), ('pg_collation','collname','collnamespace'), ('pg_conversion','conname','connamespace'), ('pg_opclass','opcname','opcnamespace'), ('pg_opfamily','opfname','opfnamespace'), ('pg_ts_config','cfgname','cfgnamespace'), ('pg_ts_dict','dictname','dictnamespace'), ('pg_ts_parser','prsname','prsnamespace'), ('pg_ts_template','tmplname','tmplnamespace')]:
    _UNSUPPORTED.append("SELECT '" + _catalog + ":'||format('%I.%I',n.nspname,o." + _name + ') FROM pg_catalog.' + _catalog + ' o JOIN app_ns n ON n.oid=o.' + _namespace)

SQL = """WITH app_ns AS (""" + _NAMESPACES + "), objects AS (" + '\nUNION ALL\n'.join(_OBJECTS) + "), unsupported AS (" + '\nUNION ALL\n'.join(_UNSUPPORTED) + """ )
SELECT jsonb_build_object(
 'comparison_version',1,
 'read_only',current_setting('transaction_read_only')='on',
 'database',(SELECT jsonb_build_object('oid',d.oid::bigint,'name',d.datname,'owner',pg_get_userbyid(d.datdba),'server_version',current_setting('server_version'),'server_version_num',current_setting('server_version_num')::int,'encoding',pg_encoding_to_char(d.encoding),'collation',d.datcollate,'ctype',d.datctype,'locale_provider',d.datlocprovider) FROM pg_catalog.pg_database d WHERE d.datname=current_database()),
 'transport',(SELECT jsonb_build_object('ssl',s.ssl,'version',s.version) FROM pg_catalog.pg_stat_ssl s WHERE s.pid=pg_backend_pid()),
 'schema',(SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'identity',identity,'definition',definition) ORDER BY kind COLLATE "C",identity COLLATE "C"),'[]'::jsonb) FROM objects),
 'ledger_shape',jsonb_build_object('columns',(SELECT jsonb_agg(jsonb_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull) ORDER BY a.attnum) FROM pg_catalog.pg_attribute a WHERE a.attrelid='public.darshan_schema_migrations'::regclass AND a.attnum>0 AND NOT a.attisdropped),'primary_key',(SELECT jsonb_agg(a.attname ORDER BY u.ordinality) FROM pg_catalog.pg_constraint k CROSS JOIN LATERAL unnest(k.conkey) WITH ORDINALITY u(attnum,ordinality) JOIN pg_catalog.pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=u.attnum WHERE k.conrelid='public.darshan_schema_migrations'::regclass AND k.contype='p')),
 'ledger',(SELECT coalesce(jsonb_agg(jsonb_build_object('migration_id',migration_id,'checksum_sha256',checksum_sha256,'release_id',release_id,'applied_method',applied_method,'approval_ticket',approval_ticket,'execution_state',execution_state,'duration_ms',duration_ms,'applied_at',to_char(applied_at,'YYYY-MM-DD"T"HH24:MI:SS.US')) ORDER BY migration_id COLLATE "C"),'[]'::jsonb) FROM public.darshan_schema_migrations),
 'unsupported_objects',(SELECT coalesce(jsonb_agg(name ORDER BY name COLLATE "C"),'[]'::jsonb) FROM unsupported)
);
"""


def readonly_sql():
    """Full wrapper for a qualified connection; SET LOCAL creates no host state."""
    return ("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET LOCAL search_path=pg_catalog;\n"
            "SET LOCAL statement_timeout='15s';\nSET LOCAL lock_timeout='3s';\nSET LOCAL TIME ZONE 'UTC';\n" + SQL + '\nCOMMIT;\n')


class DatabaseFingerprintRefused(ValueError):
    pass


def _require(value, reason):
    if not value:
        raise DatabaseFingerprintRefused(reason)


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def validate_and_fingerprint(raw, expected_database='darshan', expected_owner='postgres', expected_oid=None):
    """Validate observed facts and return stable complete metadata + SHA256s.

    Caller must enforce verify-full TLS using its protected existing connection.
    Missing table/columns or query failure must be represented as BLOCKED by the
    caller (or use capture_fingerprint). No empty-ledger/schema substitution.
    """
    try:
        _require(isinstance(raw, dict) and set(raw) == {'comparison_version','read_only','database','transport','schema','ledger_shape','ledger','unsupported_objects'}, 'COMPLETE_DATABASE_SNAPSHOT_REQUIRED')
        _require(type(raw['comparison_version']) is int and raw['comparison_version'] == COMPARISON_VERSION, 'UNKNOWN_DATABASE_COMPARISON_VERSION')
        _require(raw['read_only'] is True, 'READ_ONLY_TRANSACTION_REQUIRED')
        database = raw['database']
        _require(isinstance(database, dict) and set(database) == {'oid','name','owner','server_version','server_version_num','encoding','collation','ctype','locale_provider'}, 'COMPLETE_DATABASE_IDENTITY_REQUIRED')
        _require(type(database['oid']) is int and 0 < database['oid'] <= 4294967295 and database['name'] == expected_database and database['owner'] == expected_owner and (expected_oid is None or database['oid'] == expected_oid), 'DATABASE_OID_NAME_OR_OWNER_MISMATCH')
        _require(type(database['server_version_num']) is int and 150000 <= database['server_version_num'] < 160000 and isinstance(database['server_version'], str) and database['server_version'].startswith('15.'), 'POSTGRESQL_15_REQUIRED')
        _require(all(isinstance(database[key], str) and database[key] for key in ('encoding','collation','ctype','locale_provider')), 'DATABASE_LOCALE_IDENTITY_REQUIRED')
        transport = raw['transport']
        _require(isinstance(transport, dict) and transport.get('ssl') is True and transport.get('version') in ('TLSv1.2','TLSv1.3'), 'ENCRYPTED_POSTGRES_CONNECTION_REQUIRED')
        _require(raw['unsupported_objects'] == [], 'UNSUPPORTED_APPLICATION_SCHEMA_OBJECTS')
        schema = raw['schema']
        _require(isinstance(schema, list) and schema, 'APPLICATION_SCHEMA_REQUIRED')
        identities = set()
        for item in schema:
            _require(isinstance(item, dict) and set(item) == {'kind','identity','definition'} and
                isinstance(item['kind'], str) and item['kind'] in {'namespace','relation','column','constraint','index','routine','type','trigger','policy','rule','sequence','inheritance','extension'} and
                isinstance(item['identity'], str) and item['identity'] and isinstance(item['definition'], dict), 'INVALID_APPLICATION_SCHEMA_OBJECT')
            identity = (item['kind'], item['identity'])
            _require(identity not in identities, 'DUPLICATE_APPLICATION_SCHEMA_IDENTITY')
            identities.add(identity)
        _require(('relation','public.darshan_schema_migrations') in identities, 'MIGRATION_LEDGER_RELATION_REQUIRED')
        expected_columns = [{'name': name, 'type': kind, 'not_null': name != 'approval_ticket'} for name, kind in zip(LEDGER_FIELDS, LEDGER_TYPES)]
        _require(raw['ledger_shape'] == {'columns': expected_columns, 'primary_key': ['migration_id']}, 'AUTHORITATIVE_MIGRATION_LEDGER_SHAPE_REQUIRED')
        ledger = raw['ledger']
        _require(isinstance(ledger, list) and ledger, 'NONEMPTY_MIGRATION_LEDGER_REQUIRED')
        ids = set()
        for row in ledger:
            _require(isinstance(row, dict) and set(row) == set(LEDGER_FIELDS), 'COMPLETE_MIGRATION_LEDGER_ROW_REQUIRED')
            for name, limit in [('migration_id',255),('release_id',128)]:
                _require(isinstance(row[name], str) and 0 < len(row[name]) <= limit, 'INVALID_MIGRATION_IDENTITY')
            _require(row['migration_id'] not in ids, 'DUPLICATE_MIGRATION_IDENTITY')
            ids.add(row['migration_id'])
            _require(isinstance(row['checksum_sha256'], str) and re.fullmatch('[a-f0-9]{64}',row['checksum_sha256']), 'INVALID_MIGRATION_CHECKSUM')
            _require(row['applied_method'] in ('APPLIED','ADOPTED','BASELINED') and row['execution_state'] == 'SUCCEEDED', 'UNVERIFIED_MIGRATION_EXECUTION_STATE')
            _require(row['approval_ticket'] is None or isinstance(row['approval_ticket'], str) and len(row['approval_ticket']) <= 128, 'INVALID_MIGRATION_APPROVAL_IDENTITY')
            _require(type(row['duration_ms']) is int and row['duration_ms'] >= 0, 'INVALID_MIGRATION_DURATION')
            _require(isinstance(row['applied_at'], str), 'INVALID_MIGRATION_APPLIED_AT')
            datetime.datetime.fromisoformat(row['applied_at'])
        schema = sorted(deepcopy(schema), key=lambda item: (item['kind'],item['identity']))
        ledger = sorted(deepcopy(ledger), key=lambda row: row['migration_id'])
        stable = {'comparison_version':COMPARISON_VERSION, 'database':deepcopy(database), 'schema':schema,
                  'ledger_shape':deepcopy(raw['ledger_shape']), 'ledger':ledger}
        return {'status':'PASS', 'scope':'READ_ONLY_DATABASE_SCHEMA_LEDGER_FINGERPRINT', **stable,
                'schema_sha256':_digest({'schema':schema,'ledger_shape':stable['ledger_shape']}),
                'ledger_sha256':_digest(ledger), 'fingerprint_sha256':_digest(stable),
                'schema_objects':len(schema), 'ledger_entries':len(ledger), 'runtime_operations_performed':False}
    except (DatabaseFingerprintRefused, ValueError, TypeError, KeyError, OverflowError) as error:
        return {'status':'BLOCKED', 'comparison_version':COMPARISON_VERSION,
                'reason':str(error) if isinstance(error,DatabaseFingerprintRefused) else 'INVALID_DATABASE_SNAPSHOT',
                'runtime_operations_performed':False}


def capture_fingerprint(query, **expected):
    """Inject the existing qualified read-only connection; never connect here."""
    try:
        raw = query(SQL)
    except Exception:
        return {'status':'BLOCKED','comparison_version':COMPARISON_VERSION,
                'reason':'DATABASE_SCHEMA_OR_LEDGER_QUERY_FAILED','runtime_operations_performed':False}
    return validate_and_fingerprint(raw, **expected)

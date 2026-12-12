"""Fixed-site replacement actuators. No independent CLI or discovery authority.

Used only after signed admission by LinuxReplacementHost. All destructive actions
require the lifecycle lock and actual pinned container/database identities. SQL
retains both database objects; no volume, bucket, certificate or identity reset.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import time
import uuid
from urllib.parse import urlsplit, urlunsplit
from preservation import canonical_preservation, volume_identity, require_same

SITE = 'pxe-drdo-single'
ROLES = ('data', 'valkey', 'backend', 'cms', 'media', 'observability')
STORAGE = {'data-postgres', 'data-minio', 'valkey-valkey'}


class ReplacementActuation:
    site = SITE
    def _bound(self):
        self._required(self.package is not None and self.state is not None, 'VERIFIED_TRANSACTION_REQUIRED')
        value = json.loads(self._read_protected(self.state / 'preservation.json', private=True))
        self._required(isinstance(value, dict) and value.get('site') == self.site and
                       value.get('from_release') == self.model['from_release'] and value.get('release') == self.model['release'], 'BOUND_PRESERVATION_REQUIRED')
        self.bindings = value
        return value

    def _locked_effect(self):
        self._required(self.held, 'GLOBAL_LOCK_REQUIRED')
        fence = Path('/var/lib/darshan/single-vm') / self.site / 'update-maintenance.json'
        marker=json.loads(self._read_protected(fence, private=True))
        self._required(marker=={'site':self.site,'transaction_id':self.contract['transaction_id']},'OTHER_MAINTENANCE_FENCE')
        return self._bound()

    def _authenticate_role(self, root, role):
        self._required(role in ROLES and Path(root) in (self.old,self.new),'EXACT_AUTHENTICATED_ROLE_REQUIRED')
        directory=Path(root)/role
        manifest=self._read_protected(directory/'ROLE_MANIFEST.sha256')
        self._read_protected(directory/'ROLE_MANIFEST.sig')
        # Cache only within this process and manifest identity, in protected
        # root-owned role trees. No signed runtime helper runs before this gate.
        info=directory.stat(follow_symlinks=False)
        self._required(info.st_uid==0 and not info.st_mode&0o022 and not directory.is_symlink(),'PROTECTED_ROLE_DIRECTORY_REQUIRED')
        key=(str(directory),hashlib.sha256(manifest).hexdigest())
        cache=getattr(self,'_authenticated_roles',set())
        if key not in cache:
            self.command(['openssl','dgst','-sha256','-verify','/etc/darshan/trust/release-signing.pem',
                          '-signature',directory/'ROLE_MANIFEST.sig',directory/'ROLE_MANIFEST.sha256'])
            self.command(['bash','-ec','cd "$1"; exec sha256sum -c ROLE_MANIFEST.sha256',
                          'authenticate-installed-role',directory])
            cache.add(key);self._authenticated_roles=cache

    def _role(self, root, role, *args):
        self._required(role in ROLES and Path(root) in (self.old, self.new), 'EXACT_ROLE_ROOT_REQUIRED')
        self._authenticate_role(root,role)
        env = dict(os.environ, DARSHAN_UPDATE_RESTART_POLICY='no')
        # Fixed signed role scripts, with explicit cwd; no shell command text.
        return self.command(['bash', '-c', 'cd "$1"; shift; exec "$@"',
                             'replacement-role', str(Path(root) / role), *args], env=env)

    def _inspect(self, cid):
        self._required(isinstance(cid, str) and re.fullmatch(r'[a-f0-9]{64}', cid), 'PINNED_CONTAINER_REQUIRED')
        value = json.loads(self.command(['docker', 'inspect', cid]))
        self._required(isinstance(value, list) and len(value) == 1 and value[0]['Id'] == cid,
                       'ACTUAL_CONTAINER_ID_CHANGED')
        return value[0]

    def _check_old_container(self, item):
        value = self._inspect(item['id'])
        self._required(value['Name'].lstrip('/') == item['name'] and value['Image'] == item['image_id'],
                       'OLD_CONTAINER_IMAGE_OR_NAME_CHANGED')
        require_same({'mounts': value['Mounts']}, {'mounts': item['mounts']})
        return value

    def revalidate_prepared(self):
        self._required(self.held, 'GLOBAL_LOCK_REQUIRED')
        before = self._bound()
        # Obtain independent live proof again while holding the lifecycle lock.
        # This method is read-only and must not replace the immutable snapshot.
        self._verify_unit()
        self._actual_admission()
        current = self.capture_preservation()
        self._required(current['preservation_sha256'] == before['preservation_sha256'], 'PRESERVATION_CHANGED_SINCE_PREPARE')
        self._required(self.verify_original_database_untouched(before['old_database_oid']), 'DATABASE_CHANGED_SINCE_PREPARE')
        return True

    def verify_pre_fence_no_effects(self):
        self._required(self.held, 'GLOBAL_LOCK_REQUIRED')
        fence = Path('/var/lib/darshan/single-vm') / self.site / 'update-maintenance.json'
        self._required(not fence.exists() and not fence.is_symlink(), 'PRE_FENCE_MAINTENANCE_ALREADY_EXISTS')
        # Complete original snapshot comparison includes container IDs/states,
        # restart policies, unit/drop-ins, mounts, identities and file metadata.
        self._required(self.revalidate_prepared() is True, 'PRE_FENCE_BASELINE_CHANGED')
        return True

    def capture_and_disable_old_restart_policies(self):
        b = self._locked_effect()
        # Verify the entire exact cohort before changing the first policy.
        for item in b['containers']:
            actual = self._check_old_container(item)
            self._required(actual['HostConfig']['RestartPolicy'] == item['restart_policy'], 'RESTART_POLICY_CHANGED_SINCE_PREPARE')
        for item in b['containers']:
            self.command(['docker', 'update', '--restart=no', item['id']])
        for item in b['containers']:
            self._required(self._check_old_container(item)['HostConfig']['RestartPolicy']['Name'] == 'no',
                           'OLD_RESTART_POLICY_NOT_FENCED')
        return {'all_exact_owned_restart_no': True}

    def stop_owned_nonstorage(self, *, skip_ended_media):
        b = self._locked_effect()
        self._required(skip_ended_media is True, 'ENDED_MEDIA_MUST_NOT_RESTART')
        prefix = 'darshan-' + self.site + '-'
        ended = self.contract['expected_ended_media']['container_id']
        # Actual old Media is already dead and acknowledged. Never start it or
        # run a generic systemd stop that can obscure this exact-instance proof.
        for item in b['containers']:
            short = item['name'][len(prefix):].rsplit('-', 1)[0]
            actual = self._check_old_container(item)
            if short in STORAGE:
                self._required(actual['State']['Running'], 'STORAGE_REQUIRED_FOR_LOGICAL_RETIREMENT')
                continue
            if item['id'] == ended:
                self._required(not actual['State']['Running'], 'ENDED_MEDIA_UNEXPECTEDLY_RUNNING')
                continue
            if actual['State']['Running']:
                self.command(['docker', 'stop', '--time', '30', item['id']])
            self._required(not self._inspect(item['id'])['State']['Running'], 'OLD_APPLICATION_NOT_STOPPED')
        return {'ended_media_restarted': False, 'all_old_nonstorage_stopped': True}

    def _psql(self, sql, *, database='postgres', variables=None):
        b = self._bound()
        original = next((x for x in b['containers'] if x['id'] == b['postgres_container_id']), None)
        self._required(original is not None, 'PINNED_POSTGRES_BINDING_REQUIRED')
        # A canonical same-engine Data start can replace the container ID. Pin
        # engine image, exact Compose identity and persistent storage instead.
        current = json.loads(self.command(['docker', 'inspect', original['name']]))
        self._required(len(current) == 1, 'EXACT_POSTGRES_REQUIRED')
        current = current[0]; cid = current['Id']
        self._required(re.fullmatch(r'[a-f0-9]{64}', cid) and current['Image'] == original['image_id'] and
                       current['Config']['Labels'].get('com.docker.compose.project') == 'darshan-'+self.site+'-data' and
                       current['Config']['Labels'].get('com.docker.compose.service') == 'postgres' and
                       current['State']['Running'], 'POSTGRES_ENGINE_OR_PROJECT_CHANGED')
        volume = 'darshan-'+self.site+'-postgres-data'
        mounts = [m for m in current['Mounts'] if m.get('Name') == volume]
        self._required(len(mounts) == 1 and mounts[0]['Source'] == self.contract['expected_volume_sources'][volume] and
                       mounts[0]['Destination'] == '/var/lib/postgresql/data', 'POSTGRES_VOLUME_CHANGED')
        self._required(re.fullmatch(r'[a-z][a-z0-9_]{0,62}', database), 'DATABASE_NAME_REQUIRED')
        script = ('set -eu; export PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")"; '
                  'export PGSSLMODE=verify-full PGSSLROOTCERT=/run/darshan-tls/postgres-ca.crt; '
                  'exec psql -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$POSTGRES_USER" "$@"')
        args = ['docker', 'exec', '--user', '0', '-i', cid, 'sh', '-ec', script, 'replacement-psql', '-d', database]
        for key, value in (variables or {}).items():
            self._required(re.fullmatch(r'[a-z_]+', key) and re.fullmatch(r'[a-z0-9_]+', str(value)),
                           'TYPED_SQL_VARIABLE_REQUIRED')
            args += ['-v', key + '=' + str(value)]
        return self.command(args, stdin=sql.encode())

    def _databases(self):
        out = self._psql("SELECT json_build_object('oid',oid::bigint,'name',datname,'owner',pg_get_userbyid(datdba),'allow',datallowconn) FROM pg_database ORDER BY oid;")
        return {row['name']: row for row in (json.loads(line) for line in out.splitlines() if line.startswith('{'))}

    def reinitialize_application_database(self):
        b = self._locked_effect()
        self._required(self.verify_original_database_untouched(b['old_database_oid']), 'ORIGINAL_DATABASE_IDENTITY_CHANGED')
        # The adapter's persistent stopped-container receipts and live state must
        # agree before SQL; this method cannot be called as a standalone reset.
        for item in b['containers']:
            short = item['name'].removeprefix('darshan-' + self.site + '-').rsplit('-', 1)[0]
            if short not in STORAGE:
                self._required(not self._check_old_container(item)['State']['Running'], 'APPLICATION_STILL_RUNNING')
        if getattr(self, 'security_identity_required', lambda: False)():
            self._required(self.recheck_pairing_security_before_retirement() is True,
                           'PAIRING_SECURITY_SOURCE_CHANGED_BEFORE_RETIREMENT')
        text = self._psql(self._read_protected(self.package / 'reinitialize-application-database.sql').decode(), variables={
            'app_db': self.contract['application_database'], 'retired_db': self.contract['retired_database'],
            'expected_old_oid': b['old_database_oid'], 'expected_owner': self.contract['expected_database_owner']})
        rows = [json.loads(line) for line in text.splitlines() if line.startswith('{')]
        self._required(len(rows) == 1 and rows[0].get('status') == 'PASS', 'SQL_RETIREMENT_RECEIPT_REQUIRED')
        receipt = rows[0]
        split = {'old_oid': receipt['retired_oid'], 'new_oid': receipt['new_oid'],
                 'retired_database': receipt['retired_database'], 'new_database': receipt['new_database']}
        self._required(split['old_oid'] == b['old_database_oid'] and self.verify_database_split(split), 'DATABASE_SPLIT_NOT_VERIFIED')
        self._save_protected(self.state / 'database-split.json', (json.dumps(split, sort_keys=True)+'\n').encode())
        return split

    def verify_database_split(self, split):
        self._bound()
        dbs = self._databases()
        old = dbs.get(self.contract['retired_database'], {})
        new = dbs.get(self.contract['application_database'], {})
        if not (old.get('oid') == split['old_oid'] and old.get('allow') is False and
                new.get('oid') == split['new_oid'] and new.get('allow') is True and
                old.get('owner') == new.get('owner') == self.contract['expected_database_owner']):
            return False
        result = self._psql("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema';",
                             database=self.contract['application_database']).strip()
        return result == '0'

    def verify_original_database_untouched(self, oid):
        db = self._databases().get(self.contract['application_database'], {})
        return db.get('oid') == oid and db.get('owner') == self.contract['expected_database_owner'] and db.get('allow') is True

    def reset_approved_valkey(self):
        b = self._locked_effect()
        self._required(self.contract['authorization']['dedicated_valkey_application_cache_reset'] is True, 'CACHE_RESET_NOT_APPROVED')
        raw = self._read_protected(b['valkey_url_file'], private=True).decode().strip()
        parsed = urlsplit(raw)
        # Existing native application client uses database 0 for an empty path;
        # capture_preservation binds that exact protected source and index first.
        if parsed.path in ('', '/'):
            self._required(b['valkey_db_index'] == 0, 'IMPLICIT_INDEX_BINDING_CHANGED')
            raw = urlunsplit(parsed._replace(path='/0'))
        url_file = self.state / 'valkey-reset-url'
        self._save_protected(url_file, raw.encode())
        contract = {'reset_approved': True, 'expected_host': b['valkey_host'], 'expected_port': b['valkey_port'],
                    'expected_ip': b['valkey_ip'], 'approved_db_index': b['valkey_db_index'],
                    'ca_file': b['valkey_ca_file'], 'ca_sha256': b['valkey_ca_sha256']}
        preserve_security = getattr(self, 'security_identity_required', lambda: False)()
        if preserve_security:
            old_environment = self._environment('backend')
            new_environment = self._environment('backend', self.new)
            namespace = self.contract.get('preserve_socket_auth_namespace')
            maximum = self.contract.get('security_cache_max_keys')
            self._required(isinstance(namespace, str) and namespace and
                old_environment.get('VALKEY_NAMESPACE') == new_environment.get('VALKEY_NAMESPACE') == namespace and
                type(maximum) is int and maximum > 0, 'APPROVED_EXISTING_SOCKET_AUTH_CACHE_SCOPE_REQUIRED')
            contract.update(preserve_socket_auth_namespace=namespace, security_cache_max_keys=maximum)
        path = self.state / 'valkey-reset-contract.json'
        self._save_protected(path, json.dumps(contract).encode())
        module = self._load_module('replacement_cache_reset', 'reset-application-valkey.py')
        if preserve_security:
            return module.reset_application_cache_preserving_socket_auth(path, url_file)
        return module.reset_application_cache(path, url_file)

    def bootstrap_fresh_roles(self):
        b = self._locked_effect()
        split = json.loads(self._read_protected(self.state / 'database-split.json', private=True))
        self._required(self.verify_database_split(split), 'FRESH_EMPTY_DATABASE_REQUIRED_BEFORE_FIRST_BOOTSTRAP')
        ordinary = {key: b['ordinary_authority'][key] for key in ('version', 'deployment_id', 'generation', 'epoch')}
        self._save_protected(self.state / 'ordinary-authority.json', json.dumps(ordinary).encode())
        admission = {'transaction_id': self.contract['transaction_id'], 'site': self.site, 'release': self.model['release'],
                     'old_oid': split['old_oid'], 'new_oid': split['new_oid'],
                     'live_authority': b['live_authority'], 'manifest_sha256': self.expected_manifest_sha256}
        self._save_protected(self.state / 'bootstrap-admission.json', json.dumps(admission).encode())
        for role in ROLES:
            self._role(self.new, role, './prepare-host.sh')
        self.command(['bash', str(self.package / 'activate-replacement-database.sh'), str(self.state)],
                     env=dict(os.environ, DARSHAN_UPDATE_RESTART_POLICY='no'))

    def _current_site_containers(self):
        # Compose's fixed per-role project labels, not prefix-based broad stops.
        result = []
        for role in ROLES:
            ids = self.command(['docker', 'ps', '-aq', '--no-trunc', '--filter', 'label=com.docker.compose.project=darshan-'+self.site+'-'+role]).split()
            for cid in ids:
                item = self._inspect(cid)
                self._required(item['Config']['Labels'].get('com.docker.compose.project') == 'darshan-'+self.site+'-'+role,
                               'ACTUAL_PROJECT_LABEL_CHANGED')
                result.append((role, item))
        self._required(len({item['Id'] for _, item in result}) == len(result), 'DUPLICATE_CURRENT_CONTAINER')
        return result

    def _preserved(self):
        b = self._bound()
        for path, expected in b['preservation_file_hashes'].items():
            info = Path(path).stat(follow_symlinks=False)
            expected_meta = b['preservation_file_metadata'][path]
            self._required({'uid':info.st_uid,'gid':info.st_gid,'mode':info.st_mode&0o7777,'links':info.st_nlink} == expected_meta,
                           'PRESERVED_FILE_OWNER_OR_MODE_CHANGED')
            raw = self._read_protected(path, owner=expected_meta['uid'])
            self._required(hashlib.sha256(raw).hexdigest() == expected, 'PRESERVED_FILE_BYTES_CHANGED')
        self._required('volume_objects' in b, 'COMPLETE_VOLUME_BASELINE_REQUIRED')
        observed_volumes = []
        for name, source in self.contract['expected_volume_sources'].items():
            value = json.loads(self.command(['docker', 'volume', 'inspect', name]))
            self._required(len(value) == 1 and value[0]['Name'] == name and value[0]['Mountpoint'] == source,
                           'PRESERVED_VOLUME_IDENTITY_CHANGED')
            observed_volumes += value
        require_same({'volume_objects': b['volume_objects']}, {'volume_objects': volume_identity(observed_volumes)})
        return b

    def _healthy(self, root):
        b = self._preserved()
        cohort=self._current_site_containers()
        maintenance=Path('/var/lib/darshan/single-vm/'+self.site+'/update-maintenance.json')
        fenced=maintenance.exists() or maintenance.is_symlink()
        if fenced:
            self._locked_effect()
            self._required(all(item['HostConfig']['RestartPolicy']['Name']=='no' for _,item in cohort),
                           'ACTUAL_COHORT_RESTART_FENCE_NOT_NO')
        expected={item['name'] for item in b['containers']}
        self._required({item['Name'].lstrip('/') for _,item in cohort}==expected and len(cohort)==len(expected),
                       'COHERENT_EXACT_SIX_ROLE_CONTAINER_SET_REQUIRED')
        image_models={}
        for role in ROLES:
            command=['docker','compose','--env-file',root/role/'.env.production','-f',root/role/'docker-compose.yml']
            if role=='backend':command+=['-f',root/role/'docker-compose.live.yml']
            image_models[role]=json.loads(self.command(command+['config','--format','json']))['services']
        for role,item in cohort:
            labels=item['Config']['Labels'];service=labels.get('com.docker.compose.service')
            self._required(labels.get('com.docker.compose.project.working_dir')==str(root/role) and
                           service in image_models[role] and item['State']['Running'], 'COHORT_ROLE_PATH_OR_STATE_CHANGED')
            expected_image=self.command(['docker','image','inspect',image_models[role][service]['image'],'--format','{{.Id}}']).strip()
            self._required(item['Image']==expected_image,'COHORT_SERVICE_IMAGE_BYTES_CHANGED')
        databases=self._databases()
        for original in b['postgres_before']['other_databases']:
            self._required(databases.get(original['name'],{}).get('oid')==original['oid'],'UNRELATED_DATABASE_OID_CHANGED')
        for role in ROLES:
            self._role(root, role, './health-check.sh')
        active = self._read_protected('/etc/darshan/sites/'+self.site+'/live/host/active.env', private=True).decode()
        values = dict(line.split('=', 1) for line in active.splitlines() if '=' in line)
        instance = values.get('DARSHAN_MEDIA_NODE_INSTANCE_ID')
        self._required(instance and instance != b['old_media_instance'] and values.get('DARSHAN_ACTIVE_MEDIA_RELEASE') == root.name,
                       'FRESH_MANAGED_MEDIA_IDENTITY_REQUIRED')
        self._required(self._inspect(values['DARSHAN_MEDIA_CONTAINER_ID'])['State']['Running'], 'FRESH_MEDIA_NOT_RUNNING')
        return {'status': 'PASS', 'all_six_roles_healthy': True, 'preserved_identities': True,
                'media_objects_retained': True, 'preservation_sha256': b['preservation_sha256'],
                'managed_media_instance': instance}

    def verify_health_and_preservation(self):
        return self._healthy(self.new)

    def verify_original_health_and_preservation(self):
        return self._healthy(self.old)

    def _restore_policy(self, cid, policy):
        name = policy['Name']
        self._required(name in ('no', 'always', 'unless-stopped', 'on-failure'), 'INVALID_RETAINED_RESTART_POLICY')
        retries = policy.get('MaximumRetryCount', 0)
        self._required(type(retries) is int and retries >= 0, 'INVALID_RESTART_RETRY_COUNT')
        value = name + (':'+str(retries) if name == 'on-failure' and retries else '')
        self.command(['docker', 'update', '--restart='+value, cid])
        self._required(self._inspect(cid)['HostConfig']['RestartPolicy'] == policy, 'RESTORED_POLICY_READBACK_FAILED')

    def _restore_cohort_policies(self):
        b = self._bound()
        originals = {item['name']: item for item in b['containers']}
        for role, item in self._current_site_containers():
            name = item['Name'].lstrip('/')
            self._required(name in originals, 'NEW_UNKNOWN_SERVICE_REFUSED')
            # Media must always remain no-restart, including the new generation.
            policy = {'Name': 'no', 'MaximumRetryCount': 0} if role == 'media' and name.endswith('-media-1') else originals[name]['restart_policy']
            self._restore_policy(item['Id'], policy)

    def restore_new_restart_policies(self):
        self._required(self.held, 'GLOBAL_LOCK_REQUIRED')
        return self._restore_cohort_policies()

    def restore_original_restart_policies(self):
        self._required(self.held, 'GLOBAL_LOCK_REQUIRED')
        return self._restore_cohort_policies()

    def _prove_active_media_retired(self, instance):
        self._required(str(uuid.UUID(instance)) == instance, 'MEDIA_UUID_REQUIRED')
        root = Path('/etc/darshan/sites') / self.site / 'live/host/witness-outbox'
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            proof_path, ack_path = root / (instance+'.json'), root / (instance+'.ack')
            if proof_path.exists() and ack_path.exists():
                raw = self._read_protected(proof_path, private=True)
                proof = json.loads(raw)
                ack = json.loads(self._read_protected(ack_path, private=True))
                self._required(proof.get('managed_instance_id') == instance and
                               proof.get('authority_epoch') == self.bindings['live_authority']['epoch_id'] and
                               ack == {'witness_id': proof.get('witness_id'), 'body_sha256': hashlib.sha256(raw).hexdigest()},
                               'CURRENT_MEDIA_ACK_BINDING_FAILED')
                witness, node = proof.get('witness_id'), proof.get('node_instance_id')
                self._required(str(uuid.UUID(witness)) == witness and str(uuid.UUID(node)) == node, 'WITNESS_NODE_UUID_REQUIRED')
                sql = """SELECT json_build_object('node',n.id,'epoch',n.authority_epoch,'witness',n.death_witness_id,
                    'dead',n.observed_dead_at IS NOT NULL,'accepting',n.accepting_new_runs,
                    'runs',(SELECT count(*) FROM live_runs r WHERE r.node_instance_id=n.id AND r.teardown_confirmed_at IS NULL),
                    'admissions',(SELECT count(*) FROM live_admissions a JOIN live_runs r ON r.id=a.run_id
                      WHERE r.node_instance_id=n.id AND a.teardown_confirmed_at IS NULL))
                    FROM live_media_nodes n WHERE n.managed_instance_id='%s';""" % instance
                rows = [json.loads(x) for x in self._psql(sql, database=self.contract['application_database']).splitlines() if x.startswith('{')]
                if len(rows) == 1:
                    row = rows[0]
                    if (row['node'] == node and row['epoch'] == proof['authority_epoch'] and row['witness'] == witness and
                            row['dead'] is True and row['accepting'] is False and row['runs'] == row['admissions'] == 0):
                        return True
            time.sleep(1)
        self._required(False, 'MEDIA_RETIREMENT_ACK_OR_LEDGER_NOT_CONFIRMED')

    def fence_new_cohort_for_recovery(self):
        b = self._locked_effect()
        cohort = self._current_site_containers()
        allowed = {item['name'] for item in b['containers']}
        # Do not let a prefix/label collision authorize an unknown service.
        for role, item in cohort:
            self._required(item['Name'].lstrip('/') in allowed, 'UNEXPECTED_RECOVERY_SERVICE')
            self.command(['docker', 'update', '--restart=no', item['Id']])
            self._required(self._inspect(item['Id'])['HostConfig']['RestartPolicy']['Name'] == 'no', 'RECOVERY_RESTART_FENCE_FAILED')
        active_path = Path('/etc/darshan/sites') / self.site / 'live/host/active.env'
        active = dict(line.split('=', 1) for line in self._read_protected(active_path, private=True).decode().splitlines() if '=' in line)
        instance = active.get('DARSHAN_MEDIA_NODE_INSTANCE_ID')
        if instance != b['old_media_instance']:
            active_release=active.get('DARSHAN_ACTIVE_MEDIA_RELEASE')
            self._required(active_release in (self.old.name,self.new.name), 'UNKNOWN_RECOVERY_MEDIA_RELEASE')
            if active_release==self.old.name:
                journal=json.loads(self._read_protected(getattr(self,'active_journal_path',self.state/'journal.json'),private=True))
                receipt=journal.get('database_recovery_receipt')
                self._required(isinstance(receipt,dict) and self.verify_original_database_restoration(receipt),
                               'OLD_RECOVERY_MEDIA_REQUIRES_RESTORED_DATABASE_PROOF')
            self._role(self.old if active_release==self.old.name else self.new, 'media', './stop.sh')
            # Keep Backend Live enabled until its acknowledgement is durable.
            self._required(self._prove_active_media_retired(instance), 'NEW_MEDIA_RETIREMENT_NOT_CONFIRMED')
        else:
            self._required(not self._inspect(self.contract['expected_ended_media']['container_id'])['State']['Running'],
                           'OLD_ENDED_MEDIA_RUNNING')
        prefix = 'darshan-'+self.site+'-'
        for role, item in cohort:
            short = item['Name'].lstrip('/').removeprefix(prefix).rsplit('-', 1)[0]
            if short not in STORAGE and self._inspect(item['Id'])['State']['Running']:
                self.command(['docker', 'stop', '--time', '30', item['Id']])
                self._required(not self._inspect(item['Id'])['State']['Running'], 'RECOVERY_APPLICATION_STILL_RUNNING')
        return True

    def restore_original_database(self, split):
        self._locked_effect()
        output = self._psql(self._read_protected(self.package / 'restore-retired-application-database.sql').decode(), variables={
            'app_db': self.contract['application_database'], 'retired_db': self.contract['retired_database'],
            'failed_db': self.contract['failed_database'], 'expected_old_oid': split['old_oid'],
            'expected_new_oid': split['new_oid'], 'expected_owner': self.contract['expected_database_owner']})
        rows = [json.loads(line) for line in output.splitlines() if line.startswith('{')]
        self._required(len(rows) == 1 and rows[0].get('status') == 'PASS', 'SQL_RECOVERY_RECEIPT_REQUIRED')
        receipt = {'scope': 'REPLACEMENT_IDENTITY_RECOVERY_ONLY', 'old_original_never_migrated': True,
                   'schema_downgrade_performed': False, 'restored_oid': split['old_oid'],
                   'retained_failed_oid': split['new_oid'],
                   'restoration_proof_sha256': hashlib.sha256(output.encode()).hexdigest()}
        self._required(self.verify_original_database_restoration(receipt), 'SQL_RECOVERY_READBACK_FAILED')
        return receipt

    def verify_original_database_restoration(self, receipt):
        dbs = self._databases()
        old = dbs.get(self.contract['application_database'], {})
        failed = dbs.get(self.contract['failed_database'], {})
        return old.get('oid') == receipt['restored_oid'] and old.get('allow') is True and failed.get('oid') == receipt['retained_failed_oid'] and failed.get('allow') is False

    def _rollback_entry(self, role, filename, *args):
        self._required(role in ROLES and filename in ('start.sh','live-runtime.sh'), 'EXACT_OLD_ENTRY_REQUIRED')
        directory=self.old/role
        # Verify original signed bytes before reading/rendering. No signed file
        # is edited or copied back over the installed release.
        self._authenticate_role(self.old,role)
        self._role(self.old,role,'./verify-role.sh')
        compose=['docker','compose','--env-file',directory/'.env.production','-f',directory/'docker-compose.yml']
        if filename=='live-runtime.sh':compose+=['-f',directory/'docker-compose.live.yml']
        config=json.loads(self.command(compose+['config','--format','json']))
        services=config.get('services')
        self._required(isinstance(services,dict) and services and all(re.fullmatch(r'[a-z][a-z0-9-]*',name) for name in services),
                       'CANONICAL_ROLLBACK_SERVICES_REQUIRED')
        target=self.state/'rollback-entry'/role
        override=target/'restart-no.json'
        self._save_protected(override,(json.dumps({'services':{name:{'restart':'no'} for name in services}},sort_keys=True)+'\n').encode())
        expanded=json.loads(self.command(compose+['-f',override,'config','--format','json']))
        self._required(set(expanded['services'])==set(services) and all(value.get('restart')=='no' for value in expanded['services'].values()),
                       'ROLLBACK_RESTART_AT_CREATION_NOT_FENCED')
        # Apart from restart, expanded service models must be byte-equivalent.
        before=json.loads(json.dumps(config));after=json.loads(json.dumps(expanded))
        for model in (before,after):
            for service in model['services'].values():service.pop('restart',None)
        self._required(before==after,'ROLLBACK_OVERRIDE_CHANGED_OTHER_CONFIGURATION')
        original=self._read_protected(directory/filename)
        renderer=self._load_module('replacement_rollback_renderer','render-rollback-entry.py')
        adapted=renderer.render(original.decode(),directory,override).encode()
        entry=target/filename
        self._save_protected(entry,adapted,0o700)
        self._save_protected(target/(filename+'.provenance.json'),json.dumps({
            'source_sha256':hashlib.sha256(original).hexdigest(),'adapter_sha256':hashlib.sha256(adapted).hexdigest(),
            'override_sha256':hashlib.sha256(self._read_protected(override)).hexdigest(),
            'original_source_unchanged':True,'scope':'Compose restart=no at creation only; original guards retained'},sort_keys=True).encode())
        output=self._role(self.old,role,'bash',str(entry),*args)
        for current_role,item in self._current_site_containers():
            if current_role==role:
                self._required(item['HostConfig']['RestartPolicy']['Name']=='no','ROLLBACK_CREATED_CONTAINER_NOT_FENCED')
        return output

    def start_original_roles_fresh_media(self):
        self._locked_effect()
        for role in ROLES:
            self._role(self.old, role, './prepare-host.sh')
        for role in ('data', 'valkey', 'backend', 'cms'):
            self._rollback_entry(role, 'start.sh')
        # Signed Media start.sh creates a new managed UUID if the old is ended.
        self._rollback_entry('media', 'start.sh')
        self._rollback_entry('backend', 'live-runtime.sh', 'enable')
        self._rollback_entry('observability', 'start.sh')

    def finalize_service_without_held_global_lock(self):
        self._required(not self.held, 'SYSTEMD_START_UNDER_GLOBAL_LOCK_REFUSED')
        self._required(not Path('/var/lib/darshan/single-vm/'+self.site+'/update-maintenance.json').exists(), 'MAINTENANCE_FENCE_STILL_ARMED')
        self.command(['systemctl', 'reset-failed', 'darshan-single-vm-'+self.site+'.service'])
        self.command(['systemctl', 'start', 'darshan-single-vm-'+self.site+'.service'])
        self.command(['systemctl', 'is-active', '--quiet', 'darshan-single-vm-'+self.site+'.service'])
        marker=self._read_protected('/var/lib/darshan/single-vm/'+self.site+'/release').decode().strip()
        self._required(marker in (self.old.name,self.new.name),'FINAL_COHORT_RELEASE_UNKNOWN')
        self._healthy(self.old if marker==self.old.name else self.new)

#!/usr/bin/env python3
"""Signed fixed-site staging replacement coordinator. No production mode.

prepare stages immutable inputs and requests the initial administrator password
locally. apply uses the recorded exact preservation binding. rollback retains
both databases and requires typed recovery proof. No archive/volume removal.
"""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sys

# Sibling modules must be covered by the independently verified package manifest.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import replacement_host as host_module
from replacement_transaction import ReplacementTransaction
from update_metadata import StatePublisher
from single_vm_update import verify_package
from legacy_import import CHILD_NAME, EXTENSION_NAME, import_continuation, load_extension


def open_controller(package, manifest, *, resolve_active=True):
    host_module.staging_identity()
    package = Path(package).absolute()
    verify_package(package, manifest)
    model = json.loads((package/'SINGLE_VM.json').read_bytes())
    contract = json.loads((package/'REPLACEMENT.json').read_bytes())
    host_module.require(model.get('site') == contract.get('site') == host_module.SITE and
                        model.get('address') == contract.get('address') == host_module.ADDRESS and
                        model.get('environment') == contract.get('environment') == 'staging' and
                        model.get('installation_scope') == 'fresh-replacement' and
                        model.get('from_release') == contract.get('from_release') == host_module.OLD_RELEASE,
                        'FIXED_SIGNED_REPLACEMENT_CONTRACT_REQUIRED')
    tx, release = contract.get('transaction_id'), model.get('release')
    host_module.require(isinstance(tx,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}',tx) and
                        isinstance(release,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',release) and
                        release != host_module.OLD_RELEASE, 'DISTINCT_RELEASE_TRANSACTION_REQUIRED')
    state = Path('/var/lib/darshan/single-vm')/host_module.SITE/'replacement-transactions'/tx
    state.mkdir(parents=True, mode=0o700, exist_ok=True)
    for p in (state,*state.parents):
        host_module.require(not p.is_symlink() and p.stat().st_uid==0 and not p.stat().st_mode&0o022,
                            'PROTECTED_STATE_ANCESTORS_REQUIRED')
    host_module.require(not state.stat().st_mode&0o077, 'PRIVATE_TRANSACTION_STATE_REQUIRED')
    if (state/'package').exists():
        legacy=state/'package'
        host_module.require((legacy/'SINGLE_VM.json').read_bytes()==(package/'SINGLE_VM.json').read_bytes() and
                            (legacy/'REPLACEMENT.json').read_bytes()==(package/'REPLACEMENT.json').read_bytes(),
                            'CORRECTION_MUST_PRESERVE_TRANSACTION_CONTRACT')
        host_module.require(not (state/'journal.json').exists() or (state/('package-'+manifest)).exists(),
                            'JOURNALLED_TRANSACTION_REQUIRES_ORIGINAL_PACKAGE_RECOVERY')
    adapter = host_module.LinuxReplacementHost(package, manifest)
    adapter.state,adapter.model,adapter.contract=(state,model,contract)
    adapter.new=Path('/opt/darshan')/release
    if (state/('package-'+manifest)).exists():
        sealed=state/('package-'+manifest)
        verify_package(sealed,manifest)
        host_module.require((sealed/'SINGLE_VM.json').read_bytes()==(package/'SINGLE_VM.json').read_bytes() and
                            (sealed/'REPLACEMENT.json').read_bytes()==(package/'REPLACEMENT.json').read_bytes(),
                            'SEALED_PACKAGE_BINDING_CHANGED')
        adapter.package=sealed
        adapter.signed_names={line.split('  ',1)[1] for line in (sealed/'checksums/PACKAGE_SHA256SUMS.txt').read_text().splitlines()}
    identity={'transaction_id':tx,'site':host_module.SITE,'from_release':host_module.OLD_RELEASE,
              'to_release':release,'contract_sha256':hashlib.sha256((package/'REPLACEMENT.json').read_bytes()).hexdigest()}
    engine=ReplacementTransaction(state/'journal.json',identity,adapter,StatePublisher(Path('/'),tx))
    if not resolve_active:
        # Used only by the signed cross-release supersession adapter. The raw
        # failed parent is inspected/locked, never selected for runtime effects.
        adapter.active_journal_path = engine.path
        return engine, adapter
    return active_controller(engine),adapter


def active_controller(parent):
    """Resolve only the canonical admitted child, keeping the original read-only."""
    marker=parent._continuation_file()
    if not marker.exists() and not marker.is_symlink():
        parent.host.active_journal_path=parent.path
        return parent
    with parent._locked():
        original=parent._load()
        authority=parent._read_continuation(marker)
        child_path=parent.path.parent/CHILD_NAME
        host_module.require(set(authority)=={'schema_version','identity','parent_sha256','child_path'} and
                            type(authority['schema_version']) is int and authority['schema_version']==1 and
                            authority['child_path']==str(child_path) and
                            authority['parent_sha256']==hashlib.sha256(parent.path.read_bytes()).hexdigest(),
                            'CANONICAL_ACTIVE_CONTINUATION_REQUIRED')
        child=ReplacementTransaction(child_path,parent.identity,parent.host,parent.publisher)
        # Read-only selection must work while apply holds the child lock:
        # the bootstrap subprocess reads its atomic journal during that effect.
        record=child._load()
        origin=record.get('continuation_parent',{})
        host_module.require(origin=={'path':str(parent.path),'sha256':authority['parent_sha256'],
            'phase':'FAILED_PRE_DATABASE','identity':dict(parent.identity),'canonical_preservation_version':1} and
            original['phase']=='FAILED_PRE_DATABASE','ACTIVE_CONTINUATION_PARENT_CHANGED')
        child._require_effect_authority(record)
        binding=record.get('legacy_import')
        baseline=host_module.json_file(parent.path.parent/'preservation.json',private=True)
        if binding is not None:
            load_extension(binding,state=parent.path.parent,identity=parent.identity,package=parent.host.package)
            parent.host.legacy_import_binding=binding
        else:
            host_module.require(baseline.get('preservation_schema_version')==1 and
                'volume_objects' in baseline and 'database_fingerprint' in baseline,
                'LEGACY_CHILD_REQUIRES_AUTHENTICATED_IMPORT')
        parent.host.active_journal_path=child.path
        return child


def approval_current(contract):
    raw=contract.get('staging_approval_valid_through')
    try:
        end=datetime.datetime.fromisoformat(raw)
        host_module.require(end.tzinfo is not None and datetime.datetime.now(datetime.timezone.utc)<=end,
                            'STAGING_APPROVAL_EXPIRED')
    except (ValueError,TypeError):
        raise host_module.HostRefused('DATED_STAGING_APPROVAL_REQUIRED') from None


def validate_bootstrap_admission(state, package):
    """Recompute admission from protected journal and live DB, never a boolean."""
    host_module.staging_identity()
    state,package=Path(state).absolute(),Path(package).absolute()
    raw=host_module.json_file(state/'bootstrap-admission.json',private=True)
    engine,adapter=open_controller(package,raw['manifest_sha256'])
    host_module.require(adapter.state==state and adapter.package==package and
                        package==state/('package-'+raw['manifest_sha256']),'CANONICAL_SEALED_BOOTSTRAP_REQUIRED')
    record=engine._load()
    engine._require_effect_authority(record)
    host_module.require(record['phase']=='BOOTSTRAP_FRESH_ROLES_STARTED' and
                        record['database_mutation_started'] is True and
                        record['database_split']=={'old_oid':raw['old_oid'],'new_oid':raw['new_oid']} and
                        raw['transaction_id']==engine.identity['transaction_id'] and
                        raw['site']==engine.site and raw['release']==engine.identity['to_release'],
                        'BOOTSTRAP_JOURNAL_BINDING_REQUIRED')
    fence=host_module.json_file(Path('/var/lib/darshan/single-vm')/engine.site/'update-maintenance.json',private=True)
    host_module.require(fence=={'site':engine.site,'transaction_id':engine.identity['transaction_id']},'BOOTSTRAP_FENCE_BINDING_REQUIRED')
    b=adapter._bound()
    cohort=adapter._current_site_containers()
    host_module.require({item['Name'].lstrip('/') for _,item in cohort}=={item['name'] for item in b['containers']} and
                        all(item['HostConfig']['RestartPolicy']['Name']=='no' for _,item in cohort),
                        'ACTUAL_BOOTSTRAP_RESTART_FENCE_NOT_NO')
    host_module.require(b['live_authority']==raw['live_authority'] and
                        adapter.verify_database_split(record['database_split']),'ACTUAL_FRESH_BOOTSTRAP_DATABASE_REQUIRED')
    ordinary=host_module.json_file(state/'ordinary-authority.json',private=True)
    host_module.require(ordinary=={key:b['ordinary_authority'][key] for key in ('version','deployment_id','generation','epoch')},
                        'PRESERVED_ORDINARY_AUTHORITY_REQUIRED')
    return {'status':'PASS','scope':'Fresh database bootstrap admission only; activation not yet qualified'}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['prepare','apply','status','rollback','resume-publication','import-legacy','reconcile'])
    parser.add_argument('--package',default=str(Path(__file__).resolve().parent))
    parser.add_argument('--manifest-sha256',required=True)
    parser.add_argument('--original-manifest-sha256')
    parser.add_argument('--import-policy')
    parser.add_argument('--import-signature')
    parser.add_argument('--import-public-key')
    parser.add_argument('--import-policy-sha256')
    parser.add_argument('--import-authority-sha256')
    parser.add_argument('--original-package-authority-sha256')
    args=parser.parse_args()
    try:
        if args.original_manifest_sha256:
            # The outer delivery authenticates current controller source. The
            # original sealed payload remains the historical transaction input.
            verify_package(args.package,args.manifest_sha256)
            current_model=host_module.json_file(Path(args.package)/'SINGLE_VM.json')
            current_contract=host_module.json_file(Path(args.package)/'REPLACEMENT.json')
            tx=current_contract.get('transaction_id')
            host_module.require(current_model.get('site')==host_module.SITE and isinstance(tx,str) and
                re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}',tx) and
                re.fullmatch(r'[a-f0-9]{64}',args.original_manifest_sha256), 'EXACT_ORIGINAL_PACKAGE_SELECTOR_REQUIRED')
            original=Path('/var/lib/darshan/single-vm')/host_module.SITE/'replacement-transactions'/tx/('package-'+args.original_manifest_sha256)
            host_module.require((original/'SINGLE_VM.json').read_bytes()==(Path(args.package)/'SINGLE_VM.json').read_bytes() and
                (original/'REPLACEMENT.json').read_bytes()==(Path(args.package)/'REPLACEMENT.json').read_bytes(),
                'OUTER_CONTROLLER_MUST_PRESERVE_ORIGINAL_CONTRACT')
            engine,host=open_controller(original,args.original_manifest_sha256)
        else:
            host_module.require(args.command!='import-legacy','EXPLICIT_ORIGINAL_MANIFEST_REQUIRED_FOR_IMPORT')
            engine,host=open_controller(args.package,args.manifest_sha256)
        host.controller_manifest_sha256=args.manifest_sha256
        if args.command in ('prepare','apply','resume-publication','import-legacy'):approval_current(host.contract)
        if args.command=='prepare':result=engine.prepare()
        elif args.command=='apply':
            if not engine.path.exists():engine.prepare()
            host_module.require(host.package is not None,'SEALED_PACKAGE_REQUIRED')
            result=engine.apply()
        elif args.command=='import-legacy':
            host_module.require(all((args.import_policy,args.import_signature,args.import_public_key,
                args.import_policy_sha256,args.import_authority_sha256,args.original_package_authority_sha256)),
                'EXPLICIT_INDEPENDENT_IMPORT_POLICY_PINS_REQUIRED')
            engine=import_continuation(engine,policy_raw=host_module.read(args.import_policy),
                policy_signature=host_module.read(args.import_signature),external_public_key=host_module.read(args.import_public_key),
                expected_policy_hash=args.import_policy_sha256,expected_key_fingerprint=args.import_authority_sha256,
                expected_package_key_fingerprint=args.original_package_authority_sha256)
            host.active_journal_path=engine.path
            result=engine.status()
        elif args.command=='rollback':result=engine.rollback()
        elif args.command=='resume-publication':result=engine.resume_publication_after_health()
        elif args.command=='reconcile':result=engine.reconcile()
        else:result=engine.status()
        # Never print credentials, full live inputs or caller-controlled errors.
        print(json.dumps({'status':'PASS','phase':result['phase'],'identity':result['identity'],
                          'target_acceptance':'NOT RUN','visible_player_acceptance':'NOT RUN'},indent=2))
    except Exception as error:
        print(json.dumps({'status':'BLOCKED','error_class':type(error).__name__,
                          'reason':str(error) if isinstance(error,host_module.HostRefused) else 'Inspect protected transaction journal; do not retry effects blindly',
                          'production_activation':False},indent=2))
        return 2
    return 0

if __name__=='__main__':raise SystemExit(main())

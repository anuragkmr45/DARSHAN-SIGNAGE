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


def open_controller(package, manifest):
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
    return ReplacementTransaction(state/'journal.json',identity,adapter,StatePublisher(Path('/'),tx)),adapter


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
    parser.add_argument('command',choices=['prepare','apply','status','rollback','resume-publication'])
    parser.add_argument('--package',default=str(Path(__file__).resolve().parent))
    parser.add_argument('--manifest-sha256',required=True)
    args=parser.parse_args()
    try:
        engine,host=open_controller(args.package,args.manifest_sha256)
        if args.command in ('prepare','apply','resume-publication'):approval_current(host.contract)
        if args.command=='prepare':result=engine.prepare()
        elif args.command=='apply':
            if not engine.path.exists():engine.prepare()
            host_module.require(host.package is not None,'SEALED_PACKAGE_REQUIRED')
            result=engine.apply()
        elif args.command=='rollback':result=engine.rollback()
        elif args.command=='resume-publication':result=engine.resume_publication_after_health()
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

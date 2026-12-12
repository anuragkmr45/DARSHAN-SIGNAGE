"""Signed read-only image-checker dependency correction for one pre-effect R2.

Runs the original authenticated lifecycle unchanged with a declared, separately
signed inspector dependency. Never changes a sealed package, import extension,
transaction identity or recorded implementation. Not a general code overlay.
"""
import argparse
import base64
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
sys.dont_write_bytecode = True

PIN='7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c'
OUTER='b99f0e1d6d79d97e06dfa58660d0882bd55234c664a111f501ca546fb696cc95'
TX='replacement-20261212-580acf7-r2-successor'
KIND='darshan.signed-image-checker-correction.v1'

class CorrectionRefused(ValueError): pass

def require(ok,reason):
    if not ok:raise CorrectionRefused(reason)
def sha(data):return hashlib.sha256(data).hexdigest()
def raw(path,maximum=4*1024*1024):
    p=Path(path).absolute()
    require(all(not x.is_symlink() for x in (p,*p.parents)),'LINKED_CORRECTION_INPUT')
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(f.fileno());require(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_size<=maximum and not s.st_mode&0o022,'UNSAFE_CORRECTION_INPUT:'+str(p))
        data=f.read(maximum+1);require(len(data)==s.st_size,'CORRECTION_INPUT_CHANGED');return data

def parse(data):
    def pairs(items):
        out={}
        for k,v in items:require(k not in out,'DUPLICATE_CORRECTION_FIELD');out[k]=v
        return out
    return json.loads(data,object_pairs_hook=pairs)

def crypto(args):
    r=subprocess.run(args,capture_output=True);require(r.returncode==0,'CORRECTION_SIGNATURE_REFUSED');return r.stdout

def verify_correction(root,expected,key):
    root=Path(root).absolute();key=Path(key).absolute()
    require(sha(crypto(['openssl','pkey','-pubin','-in',str(key),'-outform','DER']))==PIN,'INDEPENDENT_CORRECTION_TRUST_REQUIRED')
    manifest=raw(root/'CORRECTION_SHA256SUMS.txt');require(sha(manifest)==expected,'CORRECTION_MANIFEST_MISMATCH')
    crypto(['openssl','dgst','-sha256','-verify',str(key),'-signature',str(root/'CORRECTION_SHA256SUMS.sig'),str(root/'CORRECTION_SHA256SUMS.txt')])
    entries={}
    for line in manifest.decode().splitlines():
        m=re.fullmatch(r'([a-f0-9]{64})  ([A-Za-z0-9_.-]+)',line)
        require(m is not None and m[2] not in entries,'INVALID_CORRECTION_MANIFEST');entries[m[2]]=m[1]
        require(sha(raw(root/m[2]))==m[1],'CORRECTION_BYTES_CHANGED')
    require(set(entries)=={'checker_correction.py','image_archive.py','POLICY.json','Apply-Image-Checker.sh','README.md'},'EXACT_CORRECTION_CLOSURE_REQUIRED')
    require({p.name for p in root.iterdir()}==set(entries)|{'CORRECTION_SHA256SUMS.txt','CORRECTION_SHA256SUMS.sig'},'EXTRA_CORRECTION_INPUT')
    policy_bytes=raw(root/'POLICY.json');require(sha(policy_bytes)==entries['POLICY.json'],'CORRECTION_POLICY_CHANGED')
    policy=parse(policy_bytes)
    required={'kind','original_outer_manifest_sha256','transaction_id','site','environment','address',
        'allowed_phase','corrected_checker_sha256','original_checker_sha256','original_nested_manifest_sha256',
        'original_records_modified','changed_dependency','allowed_operation','database_mutation_started',
        'metadata_committed','last_effect','authorization_ref','valid_until'}
    require(isinstance(policy,dict) and set(policy)==required,'VERSIONED_CORRECTION_POLICY_REQUIRED')
    require(policy['authorization_ref']=='operator-chat:staging-image-checker-20261212' and
        policy['valid_until']=='2026-12-18T23:59:59+05:30' and
        datetime.datetime.now(datetime.timezone.utc)<=datetime.datetime.fromisoformat(policy['valid_until']),
        'STAGING_CORRECTION_APPROVAL_EXPIRED_OR_CHANGED')
    require(policy['kind']==KIND and policy['original_outer_manifest_sha256']==OUTER and policy['transaction_id']==TX and
        policy['site']=='pxe-drdo-single' and policy['environment']=='staging' and policy['address']=='192.168.128.74' and
        policy['allowed_phase']=='SUPERSESSION_PREPARING' and policy['corrected_checker_sha256']==entries['image_archive.py'] and
        policy['original_records_modified'] is False and policy['changed_dependency']=='deployment/image_archive.py',
        'CORRECTION_POLICY_SCOPE_REFUSED')
    for k in ('original_checker_sha256','original_nested_manifest_sha256','corrected_checker_sha256'):
        require(re.fullmatch('[a-f0-9]{64}',policy[k]) is not None,'CORRECTION_PIN_REQUIRED')
    require(policy['allowed_operation']=='resume-existing-r2-only' and policy['database_mutation_started'] is False and
        policy['metadata_committed'] is False and policy['last_effect'] is None,'NO_EFFECT_CORRECTION_REQUIRED')
    return policy,sha(policy_bytes)

def require_preparing(record):
    require(record.get('phase')=='SUPERSESSION_PREPARING' and record.get('database_mutation_started') is False and
        record.get('metadata_committed') is False and record.get('last_effect') is None and
        record.get('database_split') is None and not record.get('effect_receipts'),
        'CHECKER_CORRECTION_REQUIRES_UNCHANGED_PRE_EFFECT_STATE')

def require_no_effect_sidecars(state):
    for name in ('database-split.json','valkey-reset-url','valkey-reset-contract.json',
                 'bootstrap-admission.json','ordinary-authority.json','rollback-entry'):
        path=Path(state)/name
        require(not path.exists() and not path.is_symlink(),'UNCERTAIN_CHILD_EFFECT_SIDECAR:'+str(path))

def corrected_host(original,engine,policy,policy_sha,checker_bytes,legacy):
    """Explicit dependency adapter: authenticate the old dependency before substitution.

    No mutation of the original class/module/function or sealed source. Other
    modules and all lifecycle/collision/ownership checks remain inherited.
    """
    require(engine.identity['transaction_id']==policy['transaction_id'],'CORRECTION_TRANSACTION_MISMATCH')
    require(sha(checker_bytes)==policy['corrected_checker_sha256'],'CORRECTED_CHECKER_BYTES_CHANGED')
    class SignedCheckerHost(type(original)):
        def _sealed_module(self,name,filename):
            if filename!='deployment/image_archive.py':return super()._sealed_module(name,filename)
            require(self.expected_manifest_sha256==policy['original_nested_manifest_sha256'] and
                sha(raw(self.package/filename))==policy['original_checker_sha256'],'ORIGINAL_CHECKER_DEPENDENCY_CHANGED')
            super()._sealed_module(name,filename) # Retains original signed-membership/read validation.
            namespace={'__name__':'signed_corrected_image_archive','__file__':'<signed-checker:'+policy['corrected_checker_sha256']+'>'}
            exec(compile(checker_bytes,namespace['__file__'],'exec'),namespace)
            import types
            return types.SimpleNamespace(inspect_image_archive=namespace['inspect_image_archive'])
        def verify_inputs(self):
            require(self.held,'CHECKER_CORRECTION_GLOBAL_LOCK_REQUIRED')
            record=engine._load();require_preparing(record)
            require_no_effect_sidecars(self.state)
            others=list(self.state.glob('image-checker-correction-*.json'))
            require(all(p.name=='image-checker-correction-'+policy_sha+'.json' for p in others),
                'ANOTHER_CHECKER_CORRECTION_REQUIRES_REVIEW')
            journal=legacy.protected_read(engine.path)
            evidence={'schema_version':1,'kind':KIND,'policy_sha256':policy_sha,
                'identity':dict(engine.identity),'original_manifest_sha256':OUTER,
                'original_nested_manifest_sha256':policy['original_nested_manifest_sha256'],
                'original_checker_sha256':policy['original_checker_sha256'],
                'executed_checker_sha256':policy['corrected_checker_sha256'],
                'preparation_journal_sha256':sha(journal),'preparation_journal_base64':base64.b64encode(journal).decode(),
                'old_signed_inputs_modified':False,'scope':'READ_ONLY_ARCHIVE_INSPECTOR_DEPENDENCY_ONLY'}
            legacy.immutable_record(self.state/('image-checker-correction-'+policy_sha+'.json'),evidence)
            return super().verify_inputs()
    adapted=object.__new__(SignedCheckerHost);adapted.__dict__.update(original.__dict__)
    engine.host=adapted
    return adapted

def load_original(package):
    require(not any(n=='deployment' or n.startswith('deployment.') or n in
        ('replacement_control','replacement_host','replacement_transaction','legacy_import','preservation','update_metadata','database_fingerprint')
        for n in sys.modules),'ISOLATED_SIGNED_CORRECTION_ENTRYPOINT_REQUIRED')
    # Authenticate original bytes using the old frozen trust module only after
    # its source is authenticated directly against the independently pinned manifest.
    package=Path(package).absolute();manifest=raw(package/'checksums/PACKAGE_SHA256SUMS.txt')
    require(sha(manifest)==OUTER,'ORIGINAL_PACKAGE_REQUIRED')
    key='/etc/darshan/trust/release-signing.pem'
    crypto(['openssl','dgst','-sha256','-verify',key,'-signature',str(package/'checksums/PACKAGE_SHA256SUMS.sig'),str(package/'checksums/PACKAGE_SHA256SUMS.txt')])
    names={}
    for line in manifest.decode().splitlines():
        h,n=line.split('  ',1);require(n not in names,'DUPLICATE_ORIGINAL_INPUT');names[n]=h
    # Verify all Python source bytes before import; complete payload closure is
    # then checked by the original public loader, including images and archives.
    for n,h in names.items():
        if n.startswith('runtime/') and n.endswith('.py'):require(sha(raw(package/n))==h,'ORIGINAL_RUNTIME_CHANGED')
    sys.path.insert(0,str(package/'runtime'))
    from deployment.staging_candidate import load_candidate
    from deployment.r2_supersession import supersession_binding
    from deployment.continuation import control
    import legacy_import as legacy
    descriptor,contract,trust=load_candidate(package,expected_manifest_sha256=OUTER,trust_anchor_path=key,trust_anchor_sha256=PIN)
    intent={'schema_version':1,'action':'resume',**{n:descriptor[n] for n in ('site','environment','release')},
        'transaction_id':TX,'from_release':'2026-12-02-3e8604b-single-vm',
        'authorization_ref':'staging/20261212/r2-580acf7-security-preserving-supersession'}
    config,values,policy_sha=supersession_binding(package,intent,descriptor,trust)
    return control,legacy,config,values,policy_sha

def inspect_state(parent,successor,config,legacy,parent_policy_sha):
    # Called under the same parent/host/child locks, never treats caller booleans
    # or a successful inspection as activation authority.
    record=successor._load();require_preparing(record)
    require_no_effect_sidecars(successor.path.parent)
    require(sha(legacy.protected_read(parent.path))==config['original_hashes']['journal'] and
        sha(legacy.protected_read(parent.path.parent/'preservation.json'))==config['original_hashes']['preservation'],
        'ORIGINAL_R2_RECORD_CHANGED')
    binding={'path':str(parent.path.parent/legacy.EXTENSION_NAME),
        'sha256':sha(legacy.protected_read(parent.path.parent/legacy.EXTENSION_NAME))}
    legacy.load_extension(binding,state=parent.path.parent,identity=parent.identity,package=parent.host.package)
    require(record.get('supersession_parent')=={'path':str(parent.path),'sha256':config['original_hashes']['journal'],
        'identity':dict(parent.identity),'policy_sha256':parent_policy_sha} and
        record.get('supersession_readmission')==binding,'EXACT_EXISTING_CHILD_BINDING_REQUIRED')
    parent.host.legacy_import_binding=binding
    metadata=parent.publisher.status(parent.site)
    require(metadata['phase']=='PREPARED' and not metadata.get('fenced'),'PRE_FENCE_METADATA_REQUIRED')
    require(not parent._continuation_file().exists() and not parent._continuation_file().is_symlink(),
        'EXISTING_CONTINUATION_AUTHORITY_REQUIRES_REVIEW')
    require(parent.host.verify_pre_fence_no_effects() is True,'ACTUAL_NO_EFFECTS_PROOF_REQUIRED')
    return record

def verify_archives(package,checker_bytes):
    namespace={'__name__':'signed_image_checker_verification'}
    exec(compile(checker_bytes,'<verified-image-checker>','exec'),namespace)
    manifest=raw(package/'checksums/PACKAGE_SHA256SUMS.txt')
    pins={n:h for h,n in (line.split('  ',1) for line in manifest.decode().splitlines())}
    seen={};occurrences=0
    for role in ('data','valkey','backend','cms','media','observability','recovery'):
        images=package/'runtime/bundle/production'/role/'images'
        rows=raw(images/'IMAGE_MANIFEST.tsv').decode().splitlines()
        require(bool(rows),'SIGNED_IMAGE_ROWS_REQUIRED')
        for row in rows:
            fields=row.split('\t');require(len(fields)==6 and Path(fields[0]).name==fields[0] and fields[3:5]==['amd64','linux'],'SIGNED_IMAGE_ROW_INVALID')
            path=images/fields[0];pin=pins.get(path.relative_to(package).as_posix())
            require(pin is not None,'SIGNED_ARCHIVE_REQUIRED')
            key=(fields[1],fields[2],fields[5],pin)
            if key not in seen:
                mapping=namespace['inspect_image_archive'](path,fields[1],fields[5],expected_native_id=fields[2])
                require(mapping.get(fields[1])==fields[2],'IMAGE_IDENTITY_CHANGED')
                seen[key]=mapping
            occurrences+=1
    require(len(seen)>=10 and occurrences>=len(seen),'COMPLETE_OFFLINE_IMAGE_SET_REQUIRED')
    return {'unique_archives':len(seen),'signed_role_occurrences':occurrences,'status':'PASS','images_loaded':False}

def execute(root,package,policy,policy_sha,operation):
    require(os.geteuid()==0,'LOCAL_SUDO_REQUIRED')
    control,legacy,config,values,parent_policy_sha=load_original(package)
    require(config['new_manifest_sha256']==policy['original_nested_manifest_sha256'] and
        sha(raw(Path(package)/config['new_package_path']/'deployment/image_archive.py'))==policy['original_checker_sha256'],
        'ORIGINAL_NESTED_BINDING_REQUIRED')
    control.host_module.staging_identity()
    state=Path('/var/lib/darshan/single-vm/pxe-drdo-single/replacement-transactions/replacement-20261211-f3ceb27-r2')
    # Read-only mode must not create transaction directories via open_controller.
    legacy.protected_read(state/'journal.json')
    legacy.protected_read(state.parent/TX/'journal.json')
    parent,old_host=control.open_controller(state/('package-'+config['original_hashes']['package_manifest']),config['original_hashes']['package_manifest'],resolve_active=False)
    successor,host=control.open_controller(Path(package)/config['new_package_path'],config['new_manifest_sha256'],resolve_active=False)
    old_host.controller_manifest_sha256=host.controller_manifest_sha256=OUTER
    with parent._locked(),old_host.global_lock(),successor.host.borrow_global_lock(old_host),successor._locked():
        record=inspect_state(parent,successor,config,legacy,parent_policy_sha)
    if operation=='verify':
        images=verify_archives(Path(package),raw(Path(root)/'image_archive.py'))
        return {'status':'PASS','scope':'SIGNED_CHECKER_AND_LOCKED_PRE_EFFECT_STATE_ONLY','phase':record['phase'],'images':images,'effects_performed':False,'next':'apply revalidates under the original lifecycle locks; no activation authority from this result'}
    checker=raw(Path(root)/'image_archive.py')
    host=corrected_host(host,successor,policy,policy_sha,checker,legacy)
    p=config['import_policy']
    def admit():
        return legacy.locked_readmission(parent,policy_raw=values['path'],policy_signature=values['signature_path'],external_public_key=values['public_key_path'],expected_policy_hash=p['sha256'],expected_key_fingerprint=p['authority_sha256'],expected_package_key_fingerprint=PIN)
    # Exact existing same-transaction engine path, not fresh/reset fallback.
    successor=parent.fork_pre_fence_supersession(successor,policy_sha256=parent_policy_sha,admission=admit)
    host.active_journal_path=successor.path
    result=successor.apply()
    return {'status':'PASS','phase':result['phase'],'transaction_id':TX,'original_records_preserved':True,'checker_correction_policy_sha256':policy_sha,'stagingAcceptance':'NOT RUN','production_activation':False}

def main():
    p=argparse.ArgumentParser();p.add_argument('--package',required=True);p.add_argument('--expected-manifest-sha256',required=True);p.add_argument('--operation',choices=['verify','apply'],required=True)
    a=p.parse_args();root=Path(__file__).absolute().parent
    policy,policy_sha=verify_correction(root,a.expected_manifest_sha256,'/etc/darshan/trust/release-signing.pem')
    print(json.dumps(execute(root,a.package,policy,policy_sha,a.operation),indent=2))
if __name__=='__main__':
    try:main()
    except Exception as error:
        print(json.dumps({'status':'BLOCKED','reason':str(error),'no_blind_retry':True}),file=sys.stderr);sys.exit(2)

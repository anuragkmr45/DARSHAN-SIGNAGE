"""Mode-aware recovery evidence admission. This module grants no actuation authority.

The caller must derive context and expected policy from its independently verified
site descriptor and explicit operation while holding its lifecycle lock. A request
is input to validation, never a signed policy or an authorization in its own right.
"""
import argparse
import datetime
import json
from pathlib import Path
import re
import subprocess
import sys

from .crypto import EvidenceRefused, HASH, canonical_hash, file_hash, parse, read, require
from .evidence import verify_evidence

CONTRACT = 'DARSHAN_RECOVERY_PREFLIGHT_V1'
CONTEXT_FIELDS = {'site','environment','operation','data_mode','release','descriptor_sha256'}


def _exact(value, fields, optional=(), reason='RECOVERY_PREFLIGHT_REQUEST_FIELDS_INVALID'):
    require(isinstance(value, dict) and set(fields) <= set(value) and
            set(value) <= set(fields) | set(optional), reason)


def _path(value, directory=False):
    require(isinstance(value, str) and value.startswith('/') and '\x00' not in value,
            'ABSOLUTE_RECOVERY_PREFLIGHT_PATH_REQUIRED')
    path=Path(value)
    require(str(path)==value and '..' not in path.parts and all(not p.is_symlink() for p in (path,*path.parents)),
            'CANONICAL_RECOVERY_PREFLIGHT_PATH_REQUIRED')
    require(path.is_dir() if directory else path.is_file(), 'RECOVERY_PREFLIGHT_INPUT_UNAVAILABLE')
    return path


def _context(value):
    _exact(value,CONTEXT_FIELDS,reason='INDEPENDENT_SITE_OPERATION_CONTEXT_REQUIRED')
    require(isinstance(value['site'],str) and re.fullmatch('[a-z0-9][a-z0-9-]{0,62}',value['site']) and
            value['environment'] in ('qa','staging','production') and
            isinstance(value['release'],str) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,127}',value['release']) and
            isinstance(value['descriptor_sha256'],str) and HASH.fullmatch(value['descriptor_sha256']),
            'INDEPENDENT_SITE_OPERATION_CONTEXT_INVALID')
    modes={'keep-data':('update','verify'),'reset':('reset','verify'),'full-recovery':('recover','verify')}
    require(value['data_mode'] in modes and value['operation'] in modes[value['data_mode']],
            'RECOVERY_OPERATION_MODE_MISMATCH')


def _application_verifier(configuration, evidence, key, context):
    """Call the released TypeScript validator with its existing v2 policy inputs."""
    backend=_path(configuration['backend_root'],directory=True)
    env=configuration['env_file']
    require(env in ('.env.production','.env.qa'), 'CANONICAL_BACKEND_ENVIRONMENT_REQUIRED')
    _path(str(backend/env)); _path(str(backend/'docker-compose.yml'))
    result=subprocess.run(['docker','compose','--env-file',env,'-f','docker-compose.yml','run','--rm','--no-deps',
        '--volume',str(evidence)+':/run/darshan-input-evidence/evidence.json:ro',
        '--volume',str(key)+':/run/darshan-input-evidence/recovery-attestation.pem:ro','api',
        'npm','run','--silent','production:verify-restore-evidence','--',
        '--evidence','/run/darshan-evidence/evidence.json','--public-key','/run/darshan-evidence/recovery-attestation.pem',
        '--destination',configuration['destination'],'--endpoint',configuration['endpoint'],
        '--interval-hours',str(configuration['interval_hours']),'--retention-days',str(configuration['retention_days']),
        '--site',context['site']],cwd=backend,capture_output=True,timeout=180)
    require(result.returncode==0,'APPLICATION_OFFHOST_RESTORE_EVIDENCE_REJECTED')
    # The existing CLI emits its result last; container/tool diagnostics are not
    # accepted as admission and are not copied into safe JSON output.
    lines=result.stdout.splitlines()
    require(lines and parse(lines[-1]).get('status')=='valid','APPLICATION_OFFHOST_VERIFIER_DID_NOT_ADMIT')


def verify_recovery_preflight(request, *, now=None, application_verifier=None):
    """Revalidate raw recovery inputs at both gates; PASS is evidence admission only.

    `application_verifier` is a trusted caller/test adapter, never a request field.
    Production callers normally omit it and use the released fixed CLI above.
    A final gate requires the checkpoint from its earlier successful gate and
    refuses changed recovery inputs as well as evidence that expired meanwhile.
    """
    try:
        _exact(request,('schema_version','backup_mode','context','phase','evidence_path','recovery_key'),
               ('external_sidecar','application_offhost','prior_checkpoint'))
        require(type(request['schema_version']) is int and request['schema_version']==1,
                'UNKNOWN_RECOVERY_PREFLIGHT_SCHEMA')
        mode=request['backup_mode']; context=request['context']; _context(context)
        require(mode in ('APPLICATION_OFFHOST','EXTERNAL_SIDECAR'),'EXPLICIT_BACKUP_MODE_REQUIRED')
        require(request['phase'] in ('before-interruption','before-mutation'),'EXPLICIT_RECOVERY_PREFLIGHT_PHASE_REQUIRED')
        branch='external_sidecar' if mode=='EXTERNAL_SIDECAR' else 'application_offhost'
        require(branch in request and ({'external_sidecar','application_offhost'} & set(request))=={branch},
                'EXACT_MODE_RECOVERY_INPUTS_REQUIRED')
        evidence=_path(request['evidence_path']);key=_path(request['recovery_key'])
        document=parse(read(evidence)); read(key,protected=True)
        require(isinstance(document,dict),'SIGNED_RECOVERY_EVIDENCE_OBJECT_REQUIRED')
        binding={'contract':CONTRACT,'backup_mode':mode,'context':context,
                 'evidence_path':str(evidence),'evidence_file_sha256':file_hash(evidence),
                 'recovery_key':str(key),'recovery_key_file_sha256':file_hash(key)}
        config=request[branch]
        if mode=='EXTERNAL_SIDECAR':
            _exact(config,('policy_path','artifact_root','backup_root','release_key','release_pin','policy_sha256'),('observer_key',))
            policy_path=_path(config['policy_path']);artifact=_path(config['artifact_root'],True)
            backup=_path(config['backup_root'],True);release=_path(config['release_key'])
            observer=str(_path(config['observer_key'])) if config.get('observer_key') else None
            result=verify_evidence(document,parse(read(policy_path)),artifact,backup,release,
                config['release_pin'],config['policy_sha256'],observer_key=observer,recovery_key=key,
                now=now,expected_context=context)
            require(result['status']=='PASS',result.get('reason','SIDECAR_RESTORE_EVIDENCE_REJECTED'))
            binding.update(configuration=config,policy_file_sha256=file_hash(policy_path),
                release_key_file_sha256=file_hash(release),
                observer_key_file_sha256=file_hash(observer) if observer else None,
                restore_receipt_sha256=file_hash(artifact/'restore-receipt.json'),
                backup_manifest_sha256=file_hash(backup/'SHA256SUMS'),
                evidence_sha256=result['evidence_sha256'],recovery_point_at=document['recovery_point_at'])
        else:
            _exact(config,('backend_root','env_file','destination','endpoint','interval_hours','retention_days'))
            require(all(isinstance(config[k],str) and config[k] for k in ('destination','endpoint')) and
                all(type(config[k]) is int and config[k]>=1 for k in ('interval_hours','retention_days')),
                'APPLICATION_OFFHOST_POLICY_INPUTS_REQUIRED')
            require(document.get('evidence_version')==2 and document.get('backup_mode','APPLICATION_OFFHOST')=='APPLICATION_OFFHOST',
                    'APPLICATION_OFFHOST_VERSION_2_EVIDENCE_REQUIRED')
            (application_verifier or _application_verifier)(config,evidence,key,context)
            binding.update(configuration=config,recovery_point_at=document.get('recovery_point_at'),
                restored_from_run_id=document.get('restored_from_run_id'),manifest_sha256=document.get('manifest_sha256'))
        checkpoint={'schema_version':1,'contract':CONTRACT,'binding_sha256':canonical_hash(binding)}
        if request['phase']=='before-mutation':
            require(request.get('prior_checkpoint')==checkpoint,'FINAL_RECOVERY_POINT_CHANGED_OR_CHECKPOINT_MISSING')
        else:
            require('prior_checkpoint' not in request,'PRIOR_CHECKPOINT_ONLY_AT_FINAL_GATE')
        checked=now or datetime.datetime.now(datetime.timezone.utc)
        require(isinstance(checked,datetime.datetime) and checked.tzinfo is not None,'RECOVERY_VALIDATION_CLOCK_REQUIRED')
        return {'status':'PASS','scope':'RECOVERY_EVIDENCE_ADMISSION_ONLY','contract':CONTRACT,
                'backup_mode':mode,'context':context,'phase':request['phase'],'checkpoint':checkpoint,
                'validated_at':checked.isoformat(),'runtime_actions_enabled':False}
    except (EvidenceRefused,OSError,ValueError,TypeError,KeyError,AttributeError,UnicodeError,subprocess.SubprocessError) as error:
        return {'status':'BLOCKED','reason':str(error) if isinstance(error,EvidenceRefused) else
                'INVALID_OR_UNAVAILABLE_RECOVERY_PREFLIGHT_INPUT','runtime_actions_enabled':False}


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--request',required=True)
    for name in ('site','environment','release','operation','data-mode','descriptor-sha256','backup-mode'):
        parser.add_argument('--expect-'+name)
    parser.add_argument('--phase',choices=('before-interruption','before-mutation'))
    parser.add_argument('--checkpoint',help='Earlier gate JSON output, required when overriding phase to before-mutation')
    parser.add_argument('--checkpoint-json',help='Earlier gate JSON output supplied by the locked parent process')
    args=parser.parse_args(argv)
    try:
        request=parse(read(args.request))
        for name in ('site','environment','release','operation','data_mode','descriptor_sha256'):
            expected=getattr(args,'expect_'+name)
            if expected is not None:
                require(request.get('context',{}).get(name)==expected,'CURRENT_SITE_OPERATION_CONTEXT_MISMATCH')
        if args.expect_backup_mode:
            require(request.get('backup_mode')==args.expect_backup_mode,'CURRENT_BACKUP_MODE_MISMATCH')
        if args.phase:request['phase']=args.phase
        require(not (args.checkpoint and args.checkpoint_json),'EXACTLY_ONE_PRIOR_CHECKPOINT_INPUT')
        if args.checkpoint or args.checkpoint_json:
            prior=parse(read(args.checkpoint) if args.checkpoint else args.checkpoint_json.encode())
            require(prior.get('status')=='PASS' and prior.get('phase')=='before-interruption','SUCCESSFUL_EARLIER_RECOVERY_GATE_REQUIRED')
            request['prior_checkpoint']=prior.get('checkpoint')
        result=verify_recovery_preflight(request)
    except (EvidenceRefused,OSError,TypeError,ValueError,AttributeError) as error:
        result={'status':'BLOCKED','reason':str(error) if isinstance(error,EvidenceRefused) else
                'RECOVERY_PREFLIGHT_REQUEST_UNAVAILABLE','runtime_actions_enabled':False}
    print(json.dumps(result,separators=(',',':')))
    return 0 if result['status']=='PASS' else 2


if __name__=='__main__':
    sys.dont_write_bytecode=True
    raise SystemExit(main())

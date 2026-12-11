#!/usr/bin/env python3
"""Serial cached-image data tests with ephemeral TLS; no target or site approval."""
import datetime
import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT));sys.path.insert(0,str(ROOT/'scripts/single-vm'));sys.dont_write_bytecode=True
OUTPUT=ROOT/'outputs/unified-deployment-20261211/recovery-native'


def load(path,name):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module);return module


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--only',action='append',choices=('migration','postgres','valkey','objects'))
    selected=set(parser.parse_args().only or ('migration','postgres','valkey','objects'))
    OUTPUT.mkdir(parents=True,exist_ok=True)
    summary={'schema_version':1,'scope':'Bounded isolated data fixtures; only selected_checks were run','selected_checks':sorted(selected),
        'target_actions':'NOT RUN','approved_observer_qualification':'NOT CLAIMED','full_site_recovery_attestation':'NOT CLAIMED','status':'FAIL','checks':{}}
    try:
        # These short-lived self-signed certificates and passwords have no use
        # outside disposable fixtures. No existing deployment key is read/copied.
        with tempfile.TemporaryDirectory(prefix='darshan-native-recovery-',dir='/dev/shm') as tmp:
            private=Path(tmp);private.chmod(0o700);tls=private/'tls';tls.mkdir(mode=0o700)
            subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(tls/'server.key'),
                '-out',str(tls/'server.crt'),'-days','1','-subj','/CN=localhost',
                '-addext','subjectAltName=DNS:localhost','-addext','basicConstraints=critical,CA:TRUE'],check=True,capture_output=True)
            (tls/'server.key').chmod(0o600)
            for source,dest in [('server.crt','ca.crt'),('server.crt','postgres.crt'),('server.crt','postgres-ca.crt'),('server.key','postgres.key')]:
                shutil.copyfile(tls/source,tls/dest);(tls/dest).chmod(0o600)
            if 'migration' in selected:
                migration=load(Path(__file__).with_name('native_migration.py'),'native_migration')
                migration.DATA_TLS=tls;migration.OUTPUT=OUTPUT
                summary['checks']['canonical_migration_dump_restore']='PASS' if migration.main()==0 else 'FAIL'
            for choice,filename,classname in [('postgres','reinitialize-database.test.py','NativeRetirement'),('valkey','reset-valkey.test.py','ActualTLSReset')]:
                if choice not in selected:continue
                module=load(ROOT/'scripts/single-vm'/filename,filename.replace('.','_'));module.TLS=tls;module.OUTPUT=OUTPUT
                original=module.command
                def cached_command(args,*a,_original=original,**kw):
                    if args[:2]==['docker','run']:args=[*args[:2],'--pull=never',*args[2:]]
                    return _original(args,*a,**kw)
                module.command=cached_command
                suite=unittest.defaultTestLoader.loadTestsFromTestCase(getattr(module,classname))
                outcome=unittest.TextTestRunner(verbosity=2).run(suite)
                value=getattr(module,classname).result
                value.update(status='PASS' if outcome.wasSuccessful() else 'FAIL',tests_run=outcome.testsRun,
                    fixture_tls='EPHEMERAL_LOCALHOST_ONLY; no existing production TLS key read')
                (OUTPUT/(module.RUN+'-commands.json')).write_text(json.dumps(module.EVENTS,indent=2)+'\n')
                (OUTPUT/(module.RUN+'-result.json')).write_text(json.dumps(value,indent=2)+'\n')
                summary['checks'][classname]=value['status']
            if 'objects' in selected:
                from deployment.recovery.tests.native_objects import run
                summary['checks']['actual_local_object_restore']=run(tls,private,OUTPUT)['status']
            summary['status']='PASS' if all(v=='PASS' for v in summary['checks'].values()) else 'FAIL'
    except Exception as error:summary['error']=str(error)
    summary['completed_utc']=datetime.datetime.now(datetime.timezone.utc).isoformat()
    stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    (OUTPUT/('native-data-summary-'+stamp+'.json')).write_text(json.dumps(summary,indent=2)+'\n')
    print(json.dumps(summary,indent=2));return 0 if summary['status']=='PASS' else 1


if __name__=='__main__':raise SystemExit(main())

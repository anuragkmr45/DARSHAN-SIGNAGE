#!/usr/bin/env python3
"""Generated-script regressions. Root-only cases use unique owned fixture paths."""
import hashlib
import http.server
import importlib.util
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import threading
import unittest
import uuid

ROOT=Path(__file__).resolve().parents[2]
ASSEMBLER=(ROOT/'scripts/bundle/assemble-runtime-bundle.sh').read_text()
INSTALLER=(ROOT/'scripts/single-vm/install-single-vm.sh').read_text()

def run(args,**kwargs):
    return subprocess.run(args,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,**kwargs)

def generated_script(name,destination):
    start=ASSEMBLER.index('  cat > "$target_dir/'+name+'" <<EOF\n')
    end=ASSEMBLER.index('\nEOF',start)+4
    result=run(['bash','-c','set -eu; target_dir="$1"; env_file=.env.production;\n'+ASSEMBLER[start:end],'generator',str(destination)])
    if result.returncode: raise AssertionError(result.stderr)
    (destination/name).chmod(0o750)

def script(path,text):
    path.write_text('#!/usr/bin/env bash\nset -euo pipefail\n'+text+'\n');path.chmod(0o750)

class GeneratedGatewayTests(unittest.TestCase):
    def test_rendered_prometheus_uses_all_five_role_ports(self):
        with tempfile.TemporaryDirectory(prefix='darshan-prometheus-review-') as name:
            root=Path(name)
            function=ASSEMBLER[ASSEMBLER.index('render_prometheus_config() {'):ASSEMBLER.index('\nrender_grafana_datasource() {')]
            env={**os.environ,'PLATFORM_ROOT':str(ROOT),'TMPDIR':str(root),'TEMP_WORK_DIR':str(root)}
            for n,role in enumerate(['DATA','VALKEY','BACKEND','CMS','MEDIA']):env[role+'_METRICS_GATEWAY_HOST_PORT']=str(9443+n)
            args=[str(root/'prometheus.yml'),'fixture','production','192.168.128.74','192.168.128.74','192.168.128.74','alertmanager','9093','15s','15s','prometheus:9090','same-vm','192.168.128.74:3000','grafana:3000','observability','same-vm','https','/ca.crt','https','192.168.128.74:9000','/metrics-token','192.168.128.74','9100','9187','9113','192.168.128.74','https','9443','https','192.168.128.74','node-exporter:9100','http','/players.targets.json','','192.168.128.74']
            result=run(['bash','-c','set -eu;\n'+function+'\nrender_prometheus_config "$@"','generator',*args],env=env)
            self.assertEqual(result.returncode,0,result.stderr)
            text=(root/'prometheus.yml').read_text()
            import re
            jobs={m.group(1):m.group(2) for m in re.finditer(r'  - job_name: (\S+)\n(.*?)(?=\n  - job_name:|\Z)',text,re.S)}
            for job,port in [('vm1-node',9443),('vm1-postgres',9443),('vm-valkey-node',9444),('vm2-node',9445),('vm3-node',9446),('vm3-nginx',9446),('vm-media-node',9447)]:
                self.assertIn('"192.168.128.74:'+str(port)+'"',jobs[job],job)

    def test_real_https_probes_select_each_peer_port(self):
        with tempfile.TemporaryDirectory(prefix='darshan-gateway-review-') as name:
            root=Path(name);(root/'certs').mkdir()
            result=run(['openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout',str(root/'key'),'-out',str(root/'certs/transport-ca.crt'),'-days','2','-subj','/CN=fixture','-addext','subjectAltName=IP:127.0.0.1'])
            self.assertEqual(result.returncode,0,result.stderr)
            observed=[];servers=[];threads=[];ports={}
            context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(root/'certs/transport-ca.crt',root/'key')
            for role in ['data','valkey','backend','cms']:
                def handler_for(expected):
                    class Handler(http.server.BaseHTTPRequestHandler):
                        def do_GET(self):
                            observed.append((expected,self.server.server_port,self.path))
                            body=json.dumps({'site':'fixture','role':expected,'compatibility_generation':1}).encode()
                            self.send_response(200);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
                        def log_message(self,*_args): pass
                    return Handler
                server=http.server.ThreadingHTTPServer(('127.0.0.1',0),handler_for(role));server.socket=context.wrap_socket(server.socket,server_side=True)
                ports[role]=server.server_port;servers.append(server)
                thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start();threads.append(thread)
            try:
                env={'SITE_NAME':'fixture','DARSHAN_COMPATIBILITY_GENERATION':'1','METRICS_GATEWAY_HOST_PORT':str(ports['backend'])}
                for role,port in ports.items():
                    env[role.upper()+'_METRICS_GATEWAY_HOST_PORT']=str(port)
                    env[role.upper()+'_BIND_ADDRESS']='127.0.0.1'
                    env[role.upper()+('_PUBLIC_HOST' if role=='cms' else '_PRIVATE_HOST')]='127.0.0.1'
                (root/'.env.production').write_text(''.join(k+'='+v+'\n' for k,v in env.items()))
                function=ASSEMBLER[ASSEMBLER.index('write_compatibility_check() {'):ASSEMBLER.index('\ncopy_tree_contents() {')]
                result=run(['bash','-c',function+'\nwrite_compatibility_check "$1" observability','generator',str(root/'probe.sh')])
                self.assertEqual(result.returncode,0,result.stderr)
                result=run(['bash','probe.sh'],cwd=root,env={**os.environ,'NO_PROXY':'127.0.0.1','no_proxy':'127.0.0.1'})
                self.assertEqual(result.returncode,0,result.stderr)
                self.assertEqual(observed,[(r,ports[r],'/darshan/compatibility') for r in ports])
            finally:
                for server in servers: server.shutdown();server.server_close()
                for thread in threads: thread.join()

    def test_actual_generated_player_live_and_tls(self):
        with tempfile.TemporaryDirectory(prefix='darshan-player-config-review-') as name:
            root=Path(name)
            start=ASSEMBLER.index('  write_player_config() {')
            end=ASSEMBLER.index('\n  write_player_config "$bundle_dir/config.json"',start)
            function=ASSEMBLER[start:end]
            env={**os.environ,'runtime_mode':'production','SITE_NAME':'pxe-drdo-single','DARSHAN_RELEASE_ID':'fixture','PLAYER_SOURCE_COMMIT':'a'*40,'DARSHAN_COMPATIBILITY_GENERATION':'1','endpoint_scheme':'https','socket_scheme':'wss','backend_host':'192.168.128.74','endpoint_port':'3000','transport_enabled':'true','INCLUDE_LIVE_MEDIA':'true'}
            result=run(['bash','-c',function+'\nwrite_player_config "$1" \'C:\\\\ProgramData\\\\DARSHAN\\\\transport-ca.crt\'','generator',str(root/'config.json')],env=env)
            self.assertEqual(result.returncode,0,result.stderr)
            p=json.loads((root/'config.json').read_text())['player']
            self.assertTrue(p['livePlayback']['enabled']);self.assertTrue(p['transportTls']['strictCertificateValidation'])
            self.assertEqual(p['backend'],{'baseUrl':'https://192.168.128.74:3000','socketIoUrl':'wss://192.168.128.74:3000'})
            self.assertEqual(p['transportTls']['caPath'],r'C:\ProgramData\DARSHAN\transport-ca.crt')

class ImageReuseTests(unittest.TestCase):
    def test_retry_reuses_only_exact_verified_images(self):
        with tempfile.TemporaryDirectory(prefix='darshan-image-retry-') as name:
            root=Path(name)
            (root/'transfer').mkdir()
            import tarfile
            for role in ['data','valkey','backend','cms','observability','media']:
                (root/role).mkdir();(root/role/'ROLE_MANIFEST.sha256').write_text(role+' signed fixture\n')
                with tarfile.open(root/'transfer'/('fixture-r1-'+role+'.tgz'),'w:gz') as archive:
                    archive.add(root/role/'ROLE_MANIFEST.sha256',arcname=role+'/ROLE_MANIFEST.sha256')
            start=INSTALLER.index('for role in data valkey backend cms observability media; do')
            end=INSTALLER.index('source ./prepare-admin-input.sh',start)
            body=INSTALLER[start:end]
            function='run_role(){ echo "$*" >> "$TRACE"; if [[ "$1" == media && "$2" == ./load-images.sh && "${3:-}" == --verify-loaded ]]; then return 1; fi; };\n'
            result=run(['bash','-c','set -eu; '+function+body],cwd=root,env={**os.environ,'site':'fixture','release':'r1','release_root':str(root),'TRACE':str(root/'trace')})
            self.assertEqual(result.returncode,0,result.stderr)
            calls=(root/'trace').read_text().splitlines()
            self.assertEqual([x for x in calls if x.endswith('./load-images.sh')],['media ./load-images.sh'])
            self.assertEqual(len([x for x in calls if x.endswith('--verify-loaded')]),6)
            (root/'data/ROLE_MANIFEST.sha256').write_text('different trusted candidate\n')
            changed=run(['bash','-c','set -eu; '+function+body],cwd=root,env={**os.environ,'site':'fixture','release':'r1','release_root':str(root),'TRACE':str(root/'trace')})
            self.assertNotEqual(changed.returncode,0)
            self.assertIn('Staged data differs',changed.stderr)

class FinalizationRetryTests(unittest.TestCase):
    def test_failure_after_completion_before_wrapper_marker(self):
        with tempfile.TemporaryDirectory(prefix='darshan-finalize-review-') as name:
            root=Path(name);(root/'bootstrap-secrets').mkdir()
            (root/'.env.production').write_text('SITE_NAME=fixture\nDARSHAN_RELEASE_ID=fixture-r1\n')
            (root/'ROLE_MANIFEST.sha256').write_text('fixture signed manifest\n')
            manifest=hashlib.sha256((root/'ROLE_MANIFEST.sha256').read_bytes()).hexdigest()
            state={'run':{'mode':'INSTALL','status':'RUNNING','last_step':'BACKEND_ACCEPTED','release_id':'fixture-r1','site_name':'fixture','role_manifest_sha256':manifest}}
            (root/'state.json').write_text(json.dumps(state))
            (root/'deployment-control.sh').write_text('acquire_deployment_lock(){ :; }; require_prepared_host(){ :; }\n')
            script(root/'deployment-state.sh','if [[ "$1" == status ]]; then cat state.json; else jq \'.run.status="COMPLETE" | .run.last_step="FULL_ACCEPTANCE_COMPLETE"\' state.json > next.json; mv next.json state.json; fi')
            script(root/'acceptance-check.sh','echo acceptance >> calls')
            script(root/'health-check.sh','echo health >> calls')
            secret=root/'bootstrap-secrets/admin-password';secret.write_text('Fixture-Password-1!');secret.chmod(0o600)
            generated_script('finalize-install.sh',root)
            first=run(['bash','-c','./finalize-install.sh; exit 99'],cwd=root)
            self.assertEqual(first.returncode,99,first.stderr)
            self.assertFalse(secret.exists())
            retry=run(['bash','./finalize-install.sh'],cwd=root)
            self.assertEqual(retry.returncode,0,retry.stderr)
            self.assertEqual((root/'calls').read_text().splitlines(),['acceptance','health'])
            state['run']['status']='COMPLETE';state['run']['last_step']='FULL_ACCEPTANCE_COMPLETE';state['run']['role_manifest_sha256']='b'*64
            (root/'state.json').write_text(json.dumps(state))
            self.assertNotEqual(run(['bash','./finalize-install.sh'],cwd=root).returncode,0)

class InputTests(unittest.TestCase):
    def test_bad_input_prevents_old_cms_stop_and_can_be_corrected(self):
        with tempfile.TemporaryDirectory(prefix='darshan-input-review-') as name:
            root=Path(name);state=root/'state';state.mkdir();release=root/'release';(release/'backend/bootstrap-secrets').mkdir(parents=True)
            (release/'backend/.env.production').write_text('PASSWORD_MIN_LENGTH=12\n')
            password=root/'input';password.write_text('weakpassword');password.chmod(0o600)
            env={**os.environ,'state':str(state),'release_root':str(release),'package_root':str(ROOT/'scripts/single-vm'),'password_file':str(password)}
            command='set -euo pipefail; source "$package_root/prepare-admin-input.sh"; echo OLD_CMS_STOPPED'
            for mode,value in [(0o644,'Valid-Password1!'),(0o600,'weakpassword'),(0o600,'Valid-Password1!\nsecond')]:
                password.write_text(value);password.chmod(mode)
                failed=run(['bash','-c',command],env=env)
                self.assertNotEqual(failed.returncode,0);self.assertNotIn('OLD_CMS_STOPPED',failed.stdout)
            password.write_text('Valid-Password1!');password.chmod(0o600)
            good=run(['bash','-c',command],env=env);self.assertEqual(good.returncode,0,good.stderr)
            self.assertIn('OLD_CMS_STOPPED',good.stdout)
            self.assertEqual((release/'backend/bootstrap-secrets/admin-password').read_bytes(),password.read_bytes())
            self.assertLess(INSTALLER.index('source ./prepare-admin-input.sh'),INSTALLER.index('docker stop "${containers[@]}"'))

class ShutdownTests(unittest.TestCase):
    def test_stop_attempts_every_role_after_backend_failure(self):
        with tempfile.TemporaryDirectory(prefix='darshan-stop-review-') as name:
            root=Path(name);(root/'bin').mkdir();(root/'SINGLE_VM.json').write_text('{"site":"fixture","release":"r1"}')
            script(root/'bin/id','echo 0')
            roles=root/'roles'
            for role in ['data','valkey','backend','cms','media','observability']:
                d=roles/role;d.mkdir(parents=True)
                script(d/'stop.sh','echo '+role+' >> "$TRACE"')
            script(roles/'backend/live-runtime.sh','echo live-disable >> "$TRACE"; exit 55')
            source=(ROOT/'scripts/single-vm/manage-single-vm.sh').read_text().replace('release_root="/opt/darshan/$release"','release_root="'+str(roles)+'"').replace('/var/lock/darshan-single-vm-$site.lock',str(root/'lock'))
            (root/'manager.sh').write_text(source)
            result=run(['bash',str(root/'manager.sh'),'stop'],env={**os.environ,'PATH':str(root/'bin')+':'+os.environ['PATH'],'TRACE':str(root/'calls')})
            self.assertNotEqual(result.returncode,0)
            self.assertEqual((root/'calls').read_text().splitlines(),['observability','live-disable','media','cms','backend','valkey','data'])

    def test_fenced_media_stop_and_completed_stop_retry(self):
        for running,witness,expected in [('true','yes',0),('true','no',1),('false','no',0)]:
            with self.subTest(running=running,witness=witness),tempfile.TemporaryDirectory(prefix='darshan-media-stop-') as name:
                root=Path(name);(root/'bin').mkdir();(root/'private/host').mkdir(parents=True)
                (root/'.env.production').write_text('PRIVATE_ROOT="'+str(root/'private')+'"\nSITE_NAME=fixture\nDARSHAN_RELEASE_ID=r1\n')
                (root/'private/host/active.env').write_text('DARSHAN_ACTIVE_MEDIA_RELEASE=r1\nDARSHAN_MEDIA_CONTAINER_ID=fixture-exact-container\nDARSHAN_MEDIA_IMAGE_ID=fixture-image\nDARSHAN_MEDIA_NODE_INSTANCE_ID=fixture-instance\n')
                (root/'running').write_text(running)
                script(root/'bin/id','echo 0')
                script(root/'bin/docker','''echo "docker $*" >> "$TRACE"
case "$1" in
 inspect) if [[ "$3" == *State.Running* ]]; then cat "$FIXTURE/running"; else echo fixture-image; fi ;;
 stop) [[ "${@: -1}" == fixture-exact-container ]]; echo false > "$FIXTURE/running" ;;
 compose) [[ "$*" == *"stop node-exporter metrics-gateway" ]] ;;
 *) exit 88 ;;
esac''')
                script(root/'bin/systemctl','echo "systemctl $*" >> "$TRACE"; [[ "$1" != is-active || "$WITNESS" == yes ]]')
                shutil.copyfile(ROOT/'deploy/production/media/stop.sh',root/'stop.sh')
                result=run(['bash',str(root/'stop.sh')],env={**os.environ,'PATH':str(root/'bin')+':'+os.environ['PATH'],'TRACE':str(root/'calls'),'FIXTURE':str(root),'WITNESS':witness})
                self.assertEqual(result.returncode,expected,result.stderr)
                calls=(root/'calls').read_text()
                if expected:
                    self.assertNotIn('docker stop ',calls)
                else:
                    self.assertIn('stop node-exporter metrics-gateway',calls)
                    self.assertNotIn('systemctl stop darshan-media-witness',calls)
                    self.assertEqual((root/'running').read_text().strip(),'false')

@unittest.skipUnless(os.geteuid()==0,'Root-only owned extraction/authority fixture')
class RootIntegrationTests(unittest.TestCase):
    def test_signed_installer_preserves_modes_for_both_caller_umasks(self):
        with tempfile.TemporaryDirectory(prefix='darshan-tar-review-') as name:
            root=Path(name);role=root/'data';(role/'secrets').mkdir(parents=True)
            secret=role/'secrets/value';secret.write_text('owned fixture');secret.chmod(0o640)
            script(role/'verify-role.sh','[[ "$(stat -c %a secrets/value)" == 640 ]]')
            self.assertEqual(run(['tar','-czf',str(root/'data.tgz'),'-C',str(root),'data']).returncode,0)
            (root/'TRANSFER_MANIFEST.sha256').write_text(hashlib.sha256((root/'data.tgz').read_bytes()).hexdigest()+'  data.tgz\n')
            for args in [ ['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out',str(root/'key')],['pkey','-in',str(root/'key'),'-pubout','-out',str(root/'public.pem')],['dgst','-sha256','-sign',str(root/'key'),'-out',str(root/'TRANSFER_MANIFEST.sig'),str(root/'TRANSFER_MANIFEST.sha256')]]:
                self.assertEqual(run(['openssl',*args]).returncode,0)
            (root/'public.pem').chmod(0o644)
            for mask in ['0022','0077']:
                output=Path('/opt/darshan')/('qa-umask-'+uuid.uuid4().hex)
                self.assertFalse(output.exists())
                try:
                    result=run(['bash','-c','umask "$1"; shift; exec bash "$@"','fixture',mask,str(ROOT/'scripts/bundle/install-signed-role.sh'),'--archive',str(root/'data.tgz'),'--role','data','--release-root',str(output)],env={**os.environ,'DARSHAN_RELEASE_TRUST_KEY':str(root/'public.pem')})
                    self.assertEqual(result.returncode,0,result.stderr)
                    self.assertEqual((output/'data/secrets/value').stat().st_mode&0o777,0o640)
                finally:
                    if output.exists(): shutil.rmtree(output)

    def test_retry_after_backend_started_does_not_rewrite_witness(self):
        with tempfile.TemporaryDirectory(prefix='darshan-authority-retry-') as name:
            root=Path(name);state=root/'state';state.mkdir();authority=root/'authority';authority.mkdir()
            release=root/'release';(release/'backend').mkdir(parents=True)
            identity={'version':1,'deployment_id':'fixture','generation':'1','epoch':str(uuid.uuid4())}
            (state/'ordinary-authority.json').write_text(json.dumps(identity));witness=authority/'ordinary-witness.json';witness.write_text(json.dumps(identity));witness.chmod(0o644)
            (release/'backend/ROLE_MANIFEST.sha256').write_text('fixture')
            manifest=hashlib.sha256(b'fixture').hexdigest()
            db={'run':{'mode':'INSTALL','status':'RUNNING','last_step':'BACKEND_ACCEPTED','release_id':'fixture-r1','site_name':'fixture','role_manifest_sha256':manifest}}
            (root/'db.json').write_text(json.dumps(db))
            begin=INSTALLER.index('if [[ ! -f "$state/ordinary-authority.json"')
            end=INSTALLER.index('\nprivate="/etc/darshan/sites/',begin)
            segment=INSTALLER[begin:end].replace('/etc/darshan/sites/$site/ordinary-authority',str(authority))
            functions='''run_role(){
              echo "$*" >> "$fixture/calls"
              if [[ "$2" == ./deployment-state.sh ]]; then cat "$fixture/db.json"; fi
              if [[ "$2" == ./authority-maintenance.sh && "$3" == write ]]; then echo "API already running" >&2; return 91; fi
            }
'''
            env={**os.environ,'fixture':str(root),'state':str(state),'release_root':str(release),'site':'fixture','release':'fixture-r1'}
            first=run(['bash','-c','set -euo pipefail;\n'+functions+segment+'\nexit 99'],env=env)
            self.assertEqual(first.returncode,99,first.stderr)
            # Model lost wrapper markers after completed Backend acceptance.
            (state/'backend-installed').unlink();(state/'install-finalized').unlink()
            retry=run(['bash','-c','set -euo pipefail;\n'+functions+segment],env=env)
            self.assertEqual(retry.returncode,0,retry.stderr)
            self.assertNotIn('authority-maintenance.sh write',(root/'calls').read_text())
            self.assertEqual(json.loads(witness.read_text()),identity)
            self.assertTrue((state/'backend-installed').exists())

if __name__=='__main__': unittest.main(verbosity=2)

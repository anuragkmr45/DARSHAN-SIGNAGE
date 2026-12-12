import importlib.util,json,os,pty,subprocess
from pathlib import Path
root=Path('/owned/recovery')
spec=importlib.util.spec_from_file_location('recovery_probe',root/'bootstrap_recovery.py')
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
pin='92edf5f6dcf594c9a63856169b1e87ce0ace9f984d6dcf86811af54ce060eade'
c,policy,digest=r.authenticate(root,pin)
checks=['actual-root-owned-signed-packet-authentication']
def refused(expected):
 try:r.authenticate(root,expected)
 except Exception:return
 raise AssertionError('tampered packet accepted')
refused('0'*64);checks.append('wrong-manifest-rejected')
p=root/'README.md';old=p.read_bytes();p.write_bytes(old+b'tamper');refused(pin);p.write_bytes(old);checks.append('tampered-payload-rejected')
p=root/'extra';p.write_text('extra');refused(pin);p.unlink();checks.append('extra-file-rejected')
p=root/'RECOVERY_SHA256SUMS.sig';old=p.read_bytes();p.write_bytes(b'x'*len(old));refused(pin);p.write_bytes(old);checks.append('tampered-signature-rejected')
p=root/'README.md';p.chmod(0o666);refused(pin);p.chmod(0o600);checks.append('world-writable-file-rejected')
s=(root/'Recover-Staging.sh').read_text().replace('HERE="$(cd -- "$(dirname -- "$0")" && pwd -P)"','HERE='+str(root))
s=s.replace("exec(compile(data,str(p),'exec'),{'__name__':'__main__','__file__':str(p)})","assert os.isatty(0), 'STDIN_NOT_TERMINAL'; print('TTY_PASS')")
m,slave=pty.openpty();probe=subprocess.run(['bash','-c',s],stdin=slave,capture_output=True,text=True);os.close(slave);os.close(m)
assert probe.returncode==0 and 'TTY_PASS' in probe.stdout,(probe.stdout,probe.stderr)
checks.append('authenticated-bootstrap-keeps-tty-stdin')
result=subprocess.run(['bash',str(root/'Recover-Staging.sh'),'--package','/nonexistent-no-target-access','--expected-manifest-sha256',pin,'--operation','verify'],capture_output=True,text=True)
assert result.returncode==2 and json.loads(result.stdout)['error_class']=='FileNotFoundError',result
checks.append('real-public-command-authenticates-then-stops-on-missing-input')
print(json.dumps({'status':'PASS','checks':checks,'scope':'actual signed packet/public bootstrap in root container; no target lifecycle/SQL effects','target_acceptance':'NOT RUN'},indent=2))

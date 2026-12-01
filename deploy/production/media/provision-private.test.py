#!/usr/bin/env python3
"""Exercise real OpenSSL validation of prepared offline Media identities."""
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('provision_private', Path(__file__).with_name('provision-private.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class TransportIdentityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='darshan-media-tls-test-')
        cls.root = Path(cls.temp.name)
        def ssl(*args):
            subprocess.run(['openssl', *args], cwd=cls.root, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for name in ['ca', 'other-ca']:
            ssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout',name+'.key','-out',name+'.crt','-days','3','-subj','/CN='+name,'-addext','basicConstraints=critical,CA:TRUE')
        ssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout','media.key','-out','media.csr','-subj','/CN=media.test')
        (cls.root/'extensions').write_text('basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:media.test,IP:192.168.128.74\n')
        for name,days in [('media',2),('short',1)]:
            ssl('x509','-req','-in','media.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-out',name+'.crt','-days',str(days),'-extfile','extensions')
        ssl('genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out','other.key')

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def validate(self, host='192.168.128.74', cert='media.crt', key='media.key', ca='ca.crt'):
        return module.validate_transport_identity(self.root/cert, self.root/key, self.root/ca, host)

    def test_approved_ip(self): self.validate()
    def test_approved_dns(self): self.validate(host='media.test')
    def test_wrong_ip(self):
        with self.assertRaises(subprocess.CalledProcessError): self.validate(host='192.168.128.76')
    def test_wrong_dns(self):
        with self.assertRaises(subprocess.CalledProcessError): self.validate(host='other.test')
    def test_untrusted_ca(self):
        with self.assertRaises(subprocess.CalledProcessError): self.validate(ca='other-ca.crt')
    def test_wrong_private_key(self):
        with self.assertRaisesRegex(ValueError, 'MEDIA_TLS_KEY_MISMATCH'): self.validate(key='other.key')
    def test_expiring_certificate(self):
        with self.assertRaises(subprocess.CalledProcessError): self.validate(cert='short.crt')

if __name__ == '__main__': unittest.main()

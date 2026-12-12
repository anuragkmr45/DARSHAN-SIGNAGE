"""Lossless signed transport deduplication; never changes deployment policy/payloads.

Expand into ordinary independent files before invoking existing signed tools.
The original package signatures and release identity remain authoritative.
"""
from __future__ import annotations
import argparse, hashlib, json, os, re, shutil, subprocess, tempfile
from pathlib import Path
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

KIND = 'darshan.compact-offline-transport.v1'
ORIGINAL_MANIFEST = 'checksums/PACKAGE_SHA256SUMS.txt'
PIN = '7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c'

def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def safe(name):
    if not isinstance(name, str) or not name or len(name) > 200 or name.startswith('/'):
        raise ValueError('UNSAFE_PATH')
    for part in name.split('/'):
        if not re.fullmatch(r'[A-Za-z0-9_@.-]+', part) or part in ('.', '..') or part.endswith(('.', ' ')):
            raise ValueError('UNSAFE_PATH')
        if part.split('.')[0].upper() in {'CON','PRN','AUX','NUL', *('COM'+str(i) for i in range(1,10)), *('LPT'+str(i) for i in range(1,10))}:
            raise ValueError('RESERVED_WINDOWS_PATH')
    return name

def files(root):
    result = {}
    root = Path(root)
    if root.is_symlink() or not root.is_dir(): raise ValueError('REGULAR_ROOT_REQUIRED')
    for path in root.rglob('*'):
        if path.is_symlink(): raise ValueError('LINK_FORBIDDEN')
        if path.is_file():
            if path.stat().st_nlink != 1: raise ValueError('HARDLINK_FORBIDDEN')
            name = safe(path.relative_to(root).as_posix())
            if name.casefold() in {n.casefold() for n in result}: raise ValueError('PATH_COLLISION')
            result[name] = path
    return dict(sorted(result.items()))

def run(args): subprocess.run([str(x) for x in args], check=True, stdout=subprocess.DEVNULL)
def public_pin(key):
    public=serialization.load_pem_public_key(Path(key).read_bytes())
    return hashlib.sha256(public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).hexdigest()
def signature(data, sig, key): run(['openssl','dgst','-sha256','-verify',key,'-signature',sig,data])
def sums(root, name):
    result={}
    for line in (root/name).read_text().splitlines():
        sha, relative=line.split(None,1); relative=safe(relative.lstrip('*'))
        if not re.fullmatch('[a-f0-9]{64}',sha) or relative in result: raise ValueError('BAD_MANIFEST')
        result[relative]=sha
    return result

def validate_mapping(mapping):
    if mapping.get('kind') != KIND: raise ValueError('UNSUPPORTED_TRANSPORT')
    safe(mapping['expandedDirectory'])
    if '/' in mapping['expandedDirectory']: raise ValueError('DIRECTORY_LEAF_REQUIRED')
    names=set(); parents=set()
    for row in mapping['files']:
        name=safe(row['path'])
        if name.casefold() in names: raise ValueError('PATH_COLLISION')
        names.add(name.casefold())
        parents.update('/'.join(name.split('/')[:i]).casefold() for i in range(1,len(name.split('/'))))
        if not re.fullmatch('[a-f0-9]{64}',row['sha256']) or type(row['bytes']) is not int or row['bytes']<0: raise ValueError('BAD_BLOB')
        if type(row['mode']) is not int or row['mode'] < 0 or row['mode'] > 0o777: raise ValueError('BAD_MODE')
    if names & parents: raise ValueError('FILE_DIRECTORY_COLLISION')

def build(source, output, key, expected):
    source=Path(source).resolve(); output=Path(output).absolute()
    if output.exists() or output.is_symlink(): raise ValueError('OUTPUT_EXISTS')
    source_files=files(source); pub=source/'trust/release-signing.pem'
    if public_pin(pub)!=PIN or digest(source/ORIGINAL_MANIFEST)!=expected: raise ValueError('ORIGINAL_TRUST_MISMATCH')
    signature(source/ORIGINAL_MANIFEST, source/'checksums/PACKAGE_SHA256SUMS.sig', pub)
    original=sums(source,ORIGINAL_MANIFEST)
    if set(source_files)!=set(original)|{ORIGINAL_MANIFEST,'checksums/PACKAGE_SHA256SUMS.sig'}: raise ValueError('ORIGINAL_CLOSURE_MISMATCH')
    with tempfile.TemporaryDirectory(prefix='.compact-preparation-', dir=output.parent) as temp:
        work=Path(temp); (work/'blobs').mkdir(); rows=[]
        for name,path in source_files.items():
            sha=digest(path)
            if name in original and original[name]!=sha: raise ValueError('ORIGINAL_BYTES_CHANGED: '+name)
            target=work/'blobs'/sha
            if not target.exists(): shutil.copyfile(path,target)
            rows.append(dict(path=name,sha256=sha,bytes=path.stat().st_size,mode=path.stat().st_mode&0o777))
        mapping=dict(kind=KIND,expandedDirectory=source.name,originalManifestSHA256=expected,
            releaseTrustDER_SHA256=PIN,files=rows,totalExpandedBytes=sum(r['bytes'] for r in rows),
            targetAcceptance='NOT RUN',deploymentPolicyChanged=False)
        validate_mapping(mapping)
        (work/'COMPACT-MAP.json').write_text(json.dumps(mapping,indent=2)+'\n')
        shutil.copyfile(pub,work/'release-signing.pem')
        public=serialization.load_pem_public_key(pub.read_bytes()).public_numbers()
        import base64
        b64=lambda n:base64.b64encode(n.to_bytes((n.bit_length()+7)//8,'big')).decode()
        xml='<RSAKeyValue><Modulus>'+b64(public.n)+'</Modulus><Exponent>'+b64(public.e)+'</Exponent></RSAKeyValue>'
        script=Path(__file__).with_name('Expand-Compact.ps1').read_text().replace('@RELEASE_PUBLIC_XML@',xml)
        (work/'Expand-Compact.ps1').write_text(script)
        (work/'START-HERE.txt').write_text(
            'SIGNED LOSSLESS OFFLINE TRANSFER FOLDER — NOT AN ALTERNATE DEPLOYMENT ENGINE\n'
            'Store this folder at C:\\DARSHAN-Transfer. Keep the independently supplied bootstrap receipt.\n'
            'In normal Windows PowerShell, compare Expand-Compact.ps1 SHA256 with the receipt first.\n'
            'If Windows marks the verified script downloaded, use Unblock-File on that script only.\n'
            'Do not change organization execution policy; stop if scripts are prohibited.\n'
            'Run: .\\Expand-Compact.ps1 -ExpectedManifestSHA256 <hash-from-receipt> -DestinationParent C:\\DARSHAN-Transfer\n'
            'This verifies the signed content and reconstructs every original file before deployment.\n'
            'It requires about 8 GiB ADDITIONAL free disk space, in addition to this compact folder.\n'
            'No downloads, installer, server or Player operations are run by expansion.\n'
            'Existing/partial destination directories STOP without overwrite; preserve them for inspection.\n'
            'After PASS open FDE-R2-SUPERSESSION.md in the expanded folder and follow it unchanged.\n'
            'Transfer the expanded folder to the VM, not this compact blob store.\n'
            'All original staging limits and acceptance gaps remain unchanged.\n')
        inventory=files(work)
        (work/'COMPACT_SHA256SUMS.txt').write_text(''.join(digest(path)+'  '+name+'\n' for name,path in inventory.items()))
        run(['openssl','dgst','-sha256','-sign',key,'-out',work/'COMPACT_SHA256SUMS.sig',work/'COMPACT_SHA256SUMS.txt'])
        # Verify before publication, including signer's public identity.
        verify(work,digest(work/'COMPACT_SHA256SUMS.txt'))
        os.rename(work,output)
    return dict(kind=KIND,folder=str(output),manifestSHA256=digest(output/'COMPACT_SHA256SUMS.txt'),
        expandScriptSHA256=digest(output/'Expand-Compact.ps1'),expandedManifestSHA256=expected,
        compactBytes=sum(p.stat().st_size for p in files(output).values()),expandedBytes=mapping['totalExpandedBytes'],
        originalPreserved=True,targetAcceptance='NOT RUN')

def verify(root,expected):
    root=Path(root)
    if digest(root/'COMPACT_SHA256SUMS.txt')!=expected or public_pin(root/'release-signing.pem')!=PIN: raise ValueError('COMPACT_TRUST_MISMATCH')
    signature(root/'COMPACT_SHA256SUMS.txt',root/'COMPACT_SHA256SUMS.sig',root/'release-signing.pem')
    inventory=files(root); manifest=sums(root,'COMPACT_SHA256SUMS.txt')
    if set(inventory)!=set(manifest)|{'COMPACT_SHA256SUMS.txt','COMPACT_SHA256SUMS.sig'}: raise ValueError('COMPACT_CLOSURE_MISMATCH')
    for name,sha in manifest.items():
        if digest(inventory[name])!=sha: raise ValueError('COMPACT_BYTES_MISMATCH: '+name)
    mapping=json.loads((root/'COMPACT-MAP.json').read_text()); validate_mapping(mapping)
    blobs={'blobs/'+r['sha256'] for r in mapping['files']}
    if blobs != {n for n in inventory if n.startswith('blobs/')}: raise ValueError('BLOB_CLOSURE_MISMATCH')
    for row in mapping['files']:
        if (root/'blobs'/row['sha256']).stat().st_size!=row['bytes']: raise ValueError('BLOB_SIZE_MISMATCH')
    return mapping

def expand(root,parent,expected):
    root=Path(root); parent=Path(parent).resolve(); mapping=verify(root,expected)
    final=parent/mapping['expandedDirectory']; partial=parent/(mapping['expandedDirectory']+'.expanding')
    if final.exists() or partial.exists(): raise ValueError('DESTINATION_EXISTS')
    partial.mkdir(mode=0o700)
    for row in mapping['files']:
        target=partial/row['path']; target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(root/'blobs'/row['sha256'],target); target.chmod(row['mode'])
        if digest(target)!=row['sha256']: raise ValueError('EXPANDED_BYTES_MISMATCH')
    if digest(partial/ORIGINAL_MANIFEST)!=mapping['originalManifestSHA256']: raise ValueError('EXPANDED_MANIFEST_MISMATCH')
    signature(partial/ORIGINAL_MANIFEST,partial/'checksums/PACKAGE_SHA256SUMS.sig',root/'release-signing.pem')
    os.rename(partial,final)
    return final

def main():
    p=argparse.ArgumentParser(); p.add_argument('operation',choices=['build','verify','expand']); p.add_argument('--source',required=True); p.add_argument('--expected-manifest',required=True); p.add_argument('--output'); p.add_argument('--signing-key'); args=p.parse_args()
    if args.operation=='build': result=build(args.source,args.output,args.signing_key,args.expected_manifest)
    elif args.operation=='verify': result={'status':'PASS','kind':verify(args.source,args.expected_manifest)['kind']}
    else: result={'status':'PASS','expanded':str(expand(args.source,args.output,args.expected_manifest))}
    print(json.dumps(result,indent=2))
if __name__=='__main__': main()

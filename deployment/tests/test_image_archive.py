"""Synthetic classic Docker-save tar parsing only; Docker/loads never invoked."""
from copy import deepcopy
import hashlib
import io
import json
from pathlib import Path
import tarfile
import gzip
import base64
import tempfile
import unittest

from deployment.image_archive import inspect_image_archive,ImageArchiveRefused


class ImageArchive(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'image.tar';self.reference='registry.invalid/owned:fixture'
        self.layer=b'owned synthetic layer bytes, never loaded'
        self.layer_name='1'*64+'/layer.tar'
        self.config=json.dumps({'architecture':'amd64','os':'linux','rootfs':{'type':'layers',
            'diff_ids':['sha256:'+hashlib.sha256(self.layer).hexdigest()]}},separators=(',',':')).encode()
        self.image_id='sha256:'+hashlib.sha256(self.config).hexdigest();self.config_name=self.image_id[7:]+'.json'
        self.manifest=[{'Config':self.config_name,'RepoTags':[self.reference],'Layers':[self.layer_name]}]

    def write(self,manifest=None,extras=None,config=None,layer=None,duplicate=None):
        items=[(self.config_name,self.config if config is None else config),(self.layer_name,self.layer if layer is None else layer),
            ('manifest.json',json.dumps(self.manifest if manifest is None else manifest).encode()),*(extras or [])]
        if duplicate:items.append(duplicate)
        with tarfile.open(self.path,'w') as archive:
            for name,data in items:
                member=tarfile.TarInfo(name);member.size=len(data);archive.addfile(member,io.BytesIO(data))
        self.path.chmod(0o600)

    def inspect(self):return inspect_image_archive(self.path,self.reference,self.image_id)

    def test_exact_classic_archive_and_legacy_metadata_admitted(self):
        self.write(extras=[('repositories',json.dumps({'registry.invalid/owned':{'fixture':'1'*64}}).encode()),
            ('1'*64+'/VERSION',b'1.0'),('1'*64+'/json',json.dumps({'id':'1'*64}).encode())])
        self.assertEqual(self.inspect(),{self.reference:self.image_id})

    def test_hidden_secondary_tag_or_image_refused(self):
        manifest=deepcopy(self.manifest);manifest[0]['RepoTags'].append('unrelated:existing')
        self.write(manifest);self.assertRaisesRegex(ImageArchiveRefused,'TAG_CLOSURE',self.inspect)
        self.write([*self.manifest,*self.manifest]);self.assertRaisesRegex(ImageArchiveRefused,'EXACTLY_ONE',self.inspect)

    def test_hidden_legacy_repository_refused(self):
        self.write(extras=[('repositories',json.dumps({'registry.invalid/owned':{'fixture':'1'*64},
            'unrelated':{'existing':'1'*64}}).encode())])
        self.assertRaisesRegex(ImageArchiveRefused,'REFERENCE_CLOSURE',self.inspect)

    def test_config_and_layer_bytes_must_match_exact_pin(self):
        self.write(config=self.config+b' ');self.assertRaisesRegex(ImageArchiveRefused,'CONFIG_ID_MISMATCH',self.inspect)
        self.write(layer=self.layer+b'changed');self.assertRaisesRegex(ImageArchiveRefused,'DIFF_ID_MISMATCH',self.inspect)

    def test_extra_config_layer_or_unlisted_member_refused(self):
        for extra in [('2'*64+'.json',b'{}'),('2'*64+'/layer.tar',b'other'),('unrelated.txt',b'data')]:
            self.write(extras=[extra])
            with self.subTest(name=extra[0]):self.assertRaises(ImageArchiveRefused,self.inspect)

    def test_duplicate_metadata_key_member_and_oci_refused(self):
        self.write(duplicate=('manifest.json',b'[]'));self.assertRaisesRegex(ImageArchiveRefused,'DUPLICATE',self.inspect)
        self.write(extras=[('repositories',b'{"repo":{},"repo":{}}')]);self.assertRaisesRegex(ImageArchiveRefused,'DUPLICATE',self.inspect)
        for name in ('index.json','oci-layout','blobs/sha256/'+'2'*64):
            self.write(extras=[(name,b'{}')]);self.assertRaises(ImageArchiveRefused,self.inspect)

    def test_link_special_path_traversal_and_symlink_archive_refused(self):
        self.write(extras=[('../outside',b'data')]);self.assertRaisesRegex(ImageArchiveRefused,'UNSAFE',self.inspect)
        with tarfile.open(self.path,'w') as archive:
            member=tarfile.TarInfo('manifest.json');member.type=tarfile.SYMTYPE;member.linkname='elsewhere';archive.addfile(member)
        self.assertRaisesRegex(ImageArchiveRefused,'LINK_OR_SPECIAL',self.inspect)
        self.path.unlink();self.path.symlink_to(Path(self.temp.name)/'absent')
        self.assertRaisesRegex(ImageArchiveRefused,'LINKED',self.inspect)

    def test_metadata_bound_and_nonzero_trailing_payload_refused(self):
        self.write(extras=[('repositories',b' '*(4*1024*1024+1))]);self.assertRaisesRegex(ImageArchiveRefused,'BOUND',self.inspect)
        self.write()
        with self.path.open('ab') as stream:stream.write(b'not tar padding')
        self.assertRaisesRegex(ImageArchiveRefused,'TRAILING',self.inspect)


class OciImageArchive(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'oci.tar';self.ref='owned/fixture:release'
        self.data={};self.layer=b'owned OCI layer fixture, never loaded'
        self.raw=lambda v:json.dumps(v,separators=(',',':')).encode()
        def blob(data,media):
            digest='sha256:'+hashlib.sha256(data).hexdigest();self.data['blobs/sha256/'+digest[7:]]=data
            return {'mediaType':media,'digest':digest,'size':len(data)}
        self.blob=blob
        self.layer_desc=blob(gzip.compress(self.layer,mtime=0),'application/vnd.oci.image.layer.v1.tar+gzip')
        config={'os':'linux','architecture':'amd64','rootfs':{'type':'layers','diff_ids':['sha256:'+hashlib.sha256(self.layer).hexdigest()]}}
        self.config_desc=blob(self.raw(config),'application/vnd.oci.image.config.v1+json');self.config_id=self.config_desc['digest']
        self.manifest_doc={'schemaVersion':2,'mediaType':'application/vnd.oci.image.manifest.v1+json',
            'config':self.config_desc,'layers':[self.layer_desc]}
        self.manifest_desc=blob(self.raw(self.manifest_doc),self.manifest_doc['mediaType'])
        self.native_doc={'schemaVersion':2,'mediaType':'application/vnd.oci.image.index.v1+json','manifests':[
            {**self.manifest_desc,'platform':{'os':'linux','architecture':'amd64'}},
            {'mediaType':self.manifest_doc['mediaType'],'digest':'sha256:'+'a'*64,'size':123,
                'platform':{'os':'linux','architecture':'arm64'}}]}
        self.set_index()

    def set_index(self):
        self.native_desc=self.blob(self.raw(self.native_doc),self.native_doc['mediaType']);self.native_id=self.native_desc['digest']
        self.root={'schemaVersion':2,'mediaType':'application/vnd.oci.image.index.v1+json','manifests':[
            {**self.native_desc,'annotations':{'io.containerd.image.name':'docker.io/'+self.ref,
                'org.opencontainers.image.ref.name':'release'}}]}

    def write(self,extras=None):
        reachable=dict(self.data)
        # Old versions of the root index from a deliberately changed fixture are
        # not part of that fixture's selected closure.
        for name,data in list(reachable.items()):
            try:v=json.loads(data)
            except Exception:continue
            if isinstance(v,dict) and v.get('mediaType')=='application/vnd.oci.image.index.v1+json' and name!='blobs/sha256/'+self.native_id[7:]:del reachable[name]
        compatibility=[{'Config':'blobs/sha256/'+self.config_id[7:],'RepoTags':[self.ref],
            'Layers':['blobs/sha256/'+self.layer_desc['digest'][7:]]}]
        items=[('manifest.json',self.raw(compatibility)),('index.json',self.raw(self.root)),('oci-layout',self.raw({'imageLayoutVersion':'1.0.0'})),
            *reachable.items(),*(extras or [])]
        with tarfile.open(self.path,'w') as archive:
            for name,data in items:
                member=tarfile.TarInfo(name);member.size=len(data);archive.addfile(member,io.BytesIO(data))
        self.path.chmod(0o600)

    def inspect(self):return inspect_image_archive(self.path,self.ref,self.config_id,expected_native_id=self.native_id)

    def test_observed_multi_platform_index_present_amd64_missing_arm64_and_all_refs_bound(self):
        self.write();self.assertEqual(self.inspect(),{self.ref:self.native_id,'docker.io/'+self.ref:self.native_id})
        with self.assertRaisesRegex(ImageArchiveRefused,'PINNED_OCI_NATIVE'):
            inspect_image_archive(self.path,self.ref,self.config_id)

    def test_observed_buildkit_attestation_inline_empty_config_bound_to_manifest(self):
        empty=b'{}';att_layer=self.blob(self.raw({'_type':'https://in-toto.io/Statement/v1'}),'application/vnd.in-toto+json')
        att={'schemaVersion':2,'mediaType':self.manifest_doc['mediaType'],
            'artifactType':'application/vnd.docker.attestation.manifest.v1+json',
            'config':{'mediaType':'application/vnd.oci.empty.v1+json','digest':'sha256:'+hashlib.sha256(empty).hexdigest(),
                'size':2,'data':base64.b64encode(empty).decode()},'layers':[att_layer],'subject':self.manifest_desc}
        desc=self.blob(self.raw(att),att['mediaType']);self.native_doc['manifests'].append({**desc,
            'platform':{'os':'unknown','architecture':'unknown'},'annotations':{'vnd.docker.reference.type':'attestation-manifest',
                'vnd.docker.reference.digest':self.manifest_desc['digest']}})
        self.set_index();self.write();self.assertEqual(self.inspect()[self.ref],self.native_id)

    def test_hidden_root_or_nested_reference_and_extra_blob_refused(self):
        self.root['manifests'][0]['annotations']['io.containerd.image.name']='unrelated:existing';self.write()
        self.assertRaisesRegex(ImageArchiveRefused,'HIDDEN_OCI_IMAGE_NAME',self.inspect)
        self.set_index();self.native_doc['manifests'][0]['annotations']={'org.opencontainers.image.ref.name':'hidden'}
        self.set_index();self.write();self.assertRaisesRegex(ImageArchiveRefused,'NESTED_OCI_IMAGE',self.inspect)
        del self.native_doc['manifests'][0]['annotations'];self.set_index();extra=b'{}'
        self.write(extras=[('blobs/sha256/'+hashlib.sha256(extra).hexdigest(),extra)])
        self.assertRaisesRegex(ImageArchiveRefused,'EXACT_OCI_ARCHIVE',self.inspect)

    def test_missing_native_or_unknown_descriptor_wrong_size_digest_and_external_urls_refused(self):
        self.native_doc['manifests'][1]['platform']={'os':'linux','architecture':'amd64'};self.set_index();self.write()
        self.assertRaisesRegex(ImageArchiveRefused,'MISSING_NATIVE',self.inspect)
        self.native_doc['manifests'][1]['platform']={'os':'linux','architecture':'arm64'};self.set_index()
        self.root['manifests'][0]['size']+=1;self.write();self.assertRaisesRegex(ImageArchiveRefused,'SIZE_MISMATCH',self.inspect)
        self.set_index();self.root['manifests'][0]['urls']=['https://external.invalid/image'];self.write()
        self.assertRaisesRegex(ImageArchiveRefused,'EXTERNAL',self.inspect)
        self.set_index();self.write(extras=[('blobs/sha256/'+'b'*64,b'not matching digest')])
        self.assertRaisesRegex(ImageArchiveRefused,'DIGEST_MISMATCH',self.inspect)


if __name__=='__main__':unittest.main()

class OciObservedMetadata(OciImageArchive):
    def legacy_attestation(self, target=None, platform=None):
        target = target or self.manifest_desc['digest']
        layer=self.blob(self.raw({'_type':'https://in-toto.io/Statement/v0.1','subject':[{'name':'fixture','digest':{'sha256':target[7:]}}]}),'application/vnd.in-toto+json')
        cfg=self.blob(self.raw({'architecture':'unknown','os':'unknown','config':{},'rootfs':{'type':'layers','diff_ids':[layer['digest']]}}),'application/vnd.oci.image.config.v1+json')
        doc={'schemaVersion':2,'mediaType':self.manifest_doc['mediaType'],'config':cfg,'layers':[layer]}
        desc=self.blob(self.raw(doc),doc['mediaType'])
        self.native_doc['manifests'].append({**desc,'platform':platform or {'architecture':'unknown','os':'unknown'},'annotations':{'vnd.docker.reference.type':'attestation-manifest','vnd.docker.reference.digest':target}})
        self.set_index()

    def test_retagged_distribution_provenance_is_not_loaded_reference(self):
        self.root['manifests'][0]['annotations']['containerd.io/distribution.source.docker.io']='library/postgres,library/upstream'
        self.write(); observed=self.inspect()
        self.assertEqual(set(observed),{self.ref,'docker.io/'+self.ref})
        self.root['manifests'][0]['annotations']['containerd.io/distribution.source.docker.io']='unrelated:tag'
        self.write();self.assertRaisesRegex(ImageArchiveRefused,'INVALID_OCI_DISTRIBUTION',self.inspect)

    def test_legacy_buildkit_attestation_checked_as_metadata(self):
        self.legacy_attestation();self.write();self.assertEqual(self.inspect()[self.ref],self.native_id)

    def test_missing_attestation_allowed_only_for_missing_foreign_sibling(self):
        self.native_doc['manifests'].append({'mediaType':self.manifest_doc['mediaType'],'digest':'sha256:'+'b'*64,'size':123,
            'platform':{'architecture':'unknown','os':'unknown'},'annotations':{'vnd.docker.reference.type':'attestation-manifest','vnd.docker.reference.digest':'sha256:'+'a'*64}})
        self.set_index();self.write();self.assertEqual(self.inspect()[self.ref],self.native_id)
        self.native_doc['manifests'][-1]['annotations']['vnd.docker.reference.digest']=self.manifest_desc['digest']
        self.set_index();self.write();self.assertRaisesRegex(ImageArchiveRefused,'MISSING_NATIVE_ATTESTATION',self.inspect)

    def test_attestation_wrong_subject_and_runnable_platform_refused(self):
        self.legacy_attestation(target='sha256:'+'c'*64);self.write()
        self.assertRaisesRegex(ImageArchiveRefused,'SUBJECT_MISMATCH',self.inspect)
        self.native_doc['manifests'][-1]['annotations']['vnd.docker.reference.digest']=self.manifest_desc['digest']
        self.native_doc['manifests'][-1]['platform']={'architecture':'amd64','os':'linux'}
        self.set_index();self.write();self.assertRaisesRegex(ImageArchiveRefused,'ATTESTATION_DESCRIPTOR_INVALID',self.inspect)

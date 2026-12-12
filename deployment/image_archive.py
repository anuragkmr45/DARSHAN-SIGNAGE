"""Read-only, bounded Docker-save/OCI closure admission. Never loads images.

Only one exact tagged linux/amd64 image/index is supported. Available OCI
descriptor/config/layer/attestation blobs are fully enumerated and pinned. Missing
non-native platform manifests referenced by a pinned multi-platform index are
allowed; missing native/unknown-platform descriptors are refused. Uncompressed
and gzip layers use only stdlib; zstd/foreign/external layers remain unsupported.
The caller authenticates the archive file against the signed role manifest first.
"""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import tarfile
import base64
import zlib

_HASH=re.compile(r'sha256:[a-f0-9]{64}')
_HEX=r'[a-f0-9]{64}'
_MAX_METADATA_BYTES=4*1024*1024
_MAX_TOTAL_METADATA_BYTES=16*1024*1024
_MAX_MEMBERS=10000


class ImageArchiveRefused(ValueError):
    pass


def _require(value,reason):
    if not value:raise ImageArchiveRefused(reason)


def _json(raw):
    def pairs(items):
        result={}
        for key,value in items:
            _require(key not in result,'DUPLICATE_IMAGE_ARCHIVE_METADATA_KEY');result[key]=value
        return result
    def constant(_):raise ImageArchiveRefused('NONFINITE_IMAGE_ARCHIVE_METADATA')
    try:return json.loads(raw,object_pairs_hook=pairs,parse_constant=constant)
    except (ValueError,UnicodeError,RecursionError) as error:
        if isinstance(error,ImageArchiveRefused):raise
        raise ImageArchiveRefused('INVALID_IMAGE_ARCHIVE_METADATA') from None


def _name(member):
    name=member.name.rstrip('/') if member.isdir() else member.name
    _require(isinstance(name,str) and name and '\\' not in name and
        not any(ord(c)<32 or ord(c)==127 for c in name),'UNSAFE_IMAGE_ARCHIVE_MEMBER')
    path=PurePosixPath(name)
    _require(not path.is_absolute() and str(path)==name and not any(p in ('.','..') for p in path.parts),
        'UNSAFE_IMAGE_ARCHIVE_MEMBER')
    _require(member.isdir() or member.isfile(),'IMAGE_ARCHIVE_LINK_OR_SPECIAL_MEMBER_REFUSED')
    return name


def inspect_image_archive(path,expected_reference,expected_config_id,*,expected_native_id=None):
    """Return the complete {reference: native image-ID} mapping without extraction.

    `expected_config_id` is the Docker config SHA-256 (signed TSV config-ID column).
    `expected_native_id` is additionally required for OCI/containerd and pins the
    signed TSV native image/index ID. These identities are never equated. Layer
    bytes are streamed and hashed against pinned descriptors/config diff IDs;
    all outer members, repositories tags and manifest tags must be accounted for.
    """
    expected_image_id=expected_config_id
    _require(isinstance(expected_image_id,str) and _HASH.fullmatch(expected_image_id),
        'PINNED_DOCKER_CONFIG_ID_REQUIRED')
    _require(isinstance(expected_reference,str) and len(expected_reference)<=512 and '@' not in expected_reference and
        re.fullmatch(r'[a-z0-9][a-z0-9._:/-]*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}',expected_reference) and
        expected_reference.rfind(':')>expected_reference.rfind('/') and '//' not in expected_reference,
        'EXPLICIT_CANONICAL_DOCKER_TAG_REQUIRED')
    path=Path(path).absolute()
    _require(all(not p.is_symlink() for p in (path,*path.parents)),'LINKED_IMAGE_ARCHIVE_REFUSED')
    fd=None
    try:
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        before=os.fstat(fd)
        _require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and before.st_uid in (0,os.geteuid()) and
            not before.st_mode&0o022,'PROTECTED_REGULAR_IMAGE_ARCHIVE_REQUIRED')
        metadata={};layers={};directories=set();seen=set();total_metadata=0;blobs={}
        with os.fdopen(os.dup(fd),'rb') as stream:
            with tarfile.open(fileobj=stream,mode='r|') as archive:
                for member in archive:
                    _require(len(seen)<_MAX_MEMBERS,'IMAGE_ARCHIVE_MEMBER_BOUND_EXCEEDED')
                    name=_name(member)
                    _require(name not in seen,'DUPLICATE_IMAGE_ARCHIVE_MEMBER');seen.add(name)
                    if member.isdir():
                        _require(name in ('blobs','blobs/sha256') or re.fullmatch(_HEX,name),
                            'UNDECLARED_IMAGE_ARCHIVE_DIRECTORY');directories.add(name);continue
                    is_layer=re.fullmatch(_HEX+r'/layer\.tar',name) is not None
                    is_blob=re.fullmatch('blobs/sha256/'+_HEX,name) is not None
                    is_metadata=name in ('manifest.json','repositories','index.json','oci-layout') or re.fullmatch(_HEX+r'\.json',name) or re.fullmatch(_HEX+r'/(json|VERSION)',name)
                    _require(is_layer or is_metadata or is_blob,'UNDECLARED_IMAGE_ARCHIVE_MEMBER')
                    source=archive.extractfile(member)
                    _require(source is not None and member.size>=0,'REGULAR_IMAGE_ARCHIVE_PAYLOAD_REQUIRED')
                    if is_layer or is_blob:
                        digest=hashlib.sha256();plain=hashlib.sha256();count=0;decoder=None;first=True;small=[];capture=False
                        for block in iter(lambda:source.read(1024*1024),b''):
                            if first:
                                first=False;decoder=zlib.decompressobj(16+zlib.MAX_WBITS) if block.startswith(b'\x1f\x8b') else None
                                capture=is_blob and member.size<=_MAX_METADATA_BYTES and block.lstrip()[:1] in (b'{',b'[')
                            count+=len(block);digest.update(block)
                            if capture:small.append(block)
                            if decoder:
                                remaining=block
                                while True:
                                    expanded=decoder.decompress(remaining,1024*1024);plain.update(expanded)
                                    remaining=decoder.unconsumed_tail
                                    if not remaining and len(expanded)<1024*1024:break
                                _require(not decoder.unused_data,'CONCATENATED_GZIP_LAYER_UNSUPPORTED')
                            else:plain.update(block)
                        _require(count==member.size,'TRUNCATED_IMAGE_ARCHIVE_LAYER')
                        _require(decoder is None or decoder.eof,'TRUNCATED_GZIP_IMAGE_LAYER')
                        raw_hash='sha256:'+digest.hexdigest()
                        if is_layer:layers[name]=raw_hash
                        else:
                            _require(raw_hash=='sha256:'+name.rsplit('/',1)[1],'OCI_BLOB_DIGEST_MISMATCH')
                            blobs[name]={'sha256':raw_hash,'size':count,'diff_id':'sha256:'+plain.hexdigest(),'gzip':decoder is not None}
                            if capture:
                                _require(total_metadata+count<=_MAX_TOTAL_METADATA_BYTES,'IMAGE_ARCHIVE_METADATA_BOUND_EXCEEDED')
                                total_metadata+=count;metadata[name]=b''.join(small)
                    else:
                        _require(member.size<=_MAX_METADATA_BYTES and total_metadata+member.size<=_MAX_TOTAL_METADATA_BYTES,
                            'IMAGE_ARCHIVE_METADATA_BOUND_EXCEEDED')
                        raw=source.read(_MAX_METADATA_BYTES+1)
                        _require(len(raw)==member.size,'TRUNCATED_IMAGE_ARCHIVE_METADATA')
                        total_metadata+=len(raw);metadata[name]=raw
                # Tar readers normally stop at the end marker and ignore a
                # concatenated archive. A later load must not see hidden payload.
                _require(all(byte==0 for chunk in iter(lambda:archive.fileobj.read(1024*1024),b'') for byte in chunk),
                    'TRAILING_IMAGE_ARCHIVE_PAYLOAD_REFUSED')
        if 'index.json' in metadata or 'oci-layout' in metadata or blobs:
            result=_inspect_oci(metadata,blobs,directories,seen,expected_reference,expected_image_id,expected_native_id)
            after=os.fstat(fd)
            _require((before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns,before.st_nlink)==
                (after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns,after.st_nlink),'IMAGE_ARCHIVE_CHANGED_DURING_INSPECTION')
            return result
        _require(expected_native_id in (None,expected_image_id),'CLASSIC_NATIVE_CONFIG_ID_MISMATCH')
        _require('manifest.json' in metadata,'DOCKER_SAVE_MANIFEST_REQUIRED')
        manifest=_json(metadata['manifest.json'])
        _require(isinstance(manifest,list) and len(manifest)==1 and isinstance(manifest[0],dict),
            'EXACTLY_ONE_DOCKER_IMAGE_REQUIRED')
        image=manifest[0]
        _require(set(image)=={'Config','RepoTags','Layers'} and image['RepoTags']==[expected_reference],
            'EXACT_DOCKER_IMAGE_TAG_CLOSURE_REQUIRED')
        config_name=expected_image_id[7:]+'.json'
        _require(image['Config']==config_name and config_name in metadata and
            hashlib.sha256(metadata[config_name]).hexdigest()==expected_image_id[7:],
            'DOCKER_IMAGE_CONFIG_ID_MISMATCH')
        selected=image['Layers']
        _require(isinstance(selected,list) and all(isinstance(v,str) and re.fullmatch(_HEX+r'/layer\.tar',v) for v in selected) and
            len(selected)==len(set(selected)) and set(selected)==set(layers),'EXACT_DOCKER_LAYER_CLOSURE_REQUIRED')
        config=_json(metadata[config_name]);rootfs=config.get('rootfs') if isinstance(config,dict) else None
        _require(isinstance(rootfs,dict) and rootfs.get('type')=='layers' and
            rootfs.get('diff_ids')==[layers[name] for name in selected],'DOCKER_LAYER_CONTENT_DIFF_ID_MISMATCH')
        allowed={'manifest.json',config_name,*selected}
        layer_dirs={name.split('/')[0] for name in selected}
        _require(directories<=layer_dirs,'UNDECLARED_IMAGE_ARCHIVE_DIRECTORY')
        for name,raw in metadata.items():
            if name in ('manifest.json',config_name,'repositories'):continue
            parent,leaf=name.split('/',1) if '/' in name else ('',name)
            _require(parent in layer_dirs and leaf in ('json','VERSION'),'UNDECLARED_IMAGE_ARCHIVE_METADATA')
            if leaf=='VERSION':_require(raw.strip()==b'1.0','UNSUPPORTED_LEGACY_DOCKER_LAYER_VERSION')
            else:
                legacy=_json(raw)
                _require(isinstance(legacy,dict) and legacy.get('id',parent)==parent,'LEGACY_DOCKER_LAYER_ID_MISMATCH')
            allowed.add(name)
        if 'repositories' in metadata:
            repositories=_json(metadata['repositories']);repository,tag=expected_reference.rsplit(':',1)
            expected_target=selected[-1].split('/')[0] if selected else expected_image_id[7:]
            _require(repositories=={repository:{tag:expected_target}},'EXACT_LEGACY_DOCKER_REFERENCE_CLOSURE_REQUIRED')
            allowed.add('repositories')
        _require(seen==allowed|directories,'EXACT_DOCKER_ARCHIVE_CLOSURE_REQUIRED')
        after=os.fstat(fd)
        _require((before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns,before.st_nlink)==
            (after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns,after.st_nlink),
            'IMAGE_ARCHIVE_CHANGED_DURING_INSPECTION')
        return {expected_reference:expected_image_id}
    except (OSError,tarfile.TarError,EOFError,zlib.error) as error:
        raise ImageArchiveRefused('UNREADABLE_OR_INVALID_IMAGE_ARCHIVE') from None
    finally:
        if fd is not None:os.close(fd)


_OCI_INDEX={'application/vnd.oci.image.index.v1+json','application/vnd.docker.distribution.manifest.list.v2+json'}
_OCI_MANIFEST={'application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json'}
_OCI_CONFIG={'application/vnd.oci.image.config.v1+json','application/vnd.docker.container.image.v1+json'}
_OCI_TAR={'application/vnd.oci.image.layer.v1.tar','application/vnd.docker.image.rootfs.diff.tar'}
_OCI_GZIP={'application/vnd.oci.image.layer.v1.tar+gzip','application/vnd.docker.image.rootfs.diff.tar.gzip'}
_ATTESTATION='application/vnd.docker.attestation.manifest.v1+json'


def _inspect_oci(metadata,blobs,directories,seen,reference,config_id,native_id):
    _require(isinstance(native_id,str) and _HASH.fullmatch(native_id),'PINNED_OCI_NATIVE_IMAGE_ID_REQUIRED')
    _require({'index.json','oci-layout','manifest.json'}<=set(metadata),'COMPLETE_DOCKER_OCI_LAYOUT_REQUIRED')
    _require(_json(metadata['oci-layout'])=={'imageLayoutVersion':'1.0.0'},'OCI_LAYOUT_VERSION_UNSUPPORTED')
    root=_json(metadata['index.json'])
    _require(isinstance(root,dict) and set(root)<= {'schemaVersion','mediaType','manifests','annotations'} and
        type(root.get('schemaVersion')) is int and root['schemaVersion']==2 and root.get('mediaType') in _OCI_INDEX and
        isinstance(root.get('manifests'),list),'OCI_ROOT_INDEX_REQUIRED')
    repository,tag=reference.rsplit(':',1);first=repository.split('/')[0]
    canonical=reference if '.' in first or ':' in first or first=='localhost' else 'docker.io/'+('library/' if '/' not in repository else '')+reference
    refs={reference:native_id};used=set();documents=set();runnable=[];subjects=[];visiting=set()
    def annotations(value,top=False):
        _require(isinstance(value,dict) and all(isinstance(k,str) and isinstance(v,str) and len(k)<=512 and len(v)<=8192
            and not any(ord(c)<32 for c in k+v) for k,v in value.items()),'OCI_ANNOTATIONS_INVALID')
        for name in ('org.opencontainers.image.ref.name','io.containerd.image.name'):
            if name not in value:continue
            _require(top,'NESTED_OCI_IMAGE_REFERENCE_REFUSED')
            if name=='org.opencontainers.image.ref.name':_require(value[name]==tag,'HIDDEN_OCI_TAG_REFUSED')
            else:
                _require(value[name] in (reference,canonical),'HIDDEN_OCI_IMAGE_NAME_REFUSED');refs[value[name]]=native_id
        for name,value in value.items():
            if name.startswith('containerd.io/distribution.source.'):
                # Containerd's source label is blob-distribution provenance,
                # not a loaded tag. Retagging preserves upstream repositories.
                registry=name[len('containerd.io/distribution.source.'):]
                _require(re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?',registry) and
                    all(re.fullmatch(r'[a-z0-9]+(?:[._-][a-z0-9]+)*(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*)*',repo)
                        for repo in value.split(',')) and len(value.split(','))<=64,
                    'INVALID_OCI_DISTRIBUTION_SOURCE')
    annotations(root.get('annotations',{}))
    def descriptor(value,top=False):
        _require(isinstance(value,dict) and {'mediaType','digest','size'}<=set(value) and
            set(value)<= {'mediaType','digest','size','annotations','platform','artifactType','data'} and
            isinstance(value['mediaType'],str) and isinstance(value['digest'],str) and _HASH.fullmatch(value['digest']) and
            type(value['size']) is int and 0<=value['size']<=9007199254740991,'OCI_DESCRIPTOR_INVALID_OR_EXTERNAL')
        annotations(value.get('annotations',{}),top)
        platform=value.get('platform',{})
        _require(isinstance(platform,dict) and set(platform)<= {'architecture','os','variant','os.version','os.features','features'},
            'OCI_PLATFORM_UNSUPPORTED')
        _require(all(isinstance(v,str) and v for k,v in platform.items() if k not in ('os.features','features')) and
            all(isinstance(v,list) and all(isinstance(x,str) for x in v) for k,v in platform.items() if k in ('os.features','features')),
            'OCI_PLATFORM_UNSUPPORTED')
        return value
    def content(value):
        value=descriptor(value);name='blobs/sha256/'+value['digest'][7:]
        inline=None
        if 'data' in value:
            try:inline=base64.b64decode(value['data'],validate=True)
            except (ValueError,TypeError):raise ImageArchiveRefused('OCI_INLINE_DESCRIPTOR_INVALID') from None
            _require(len(inline)<=_MAX_METADATA_BYTES and len(inline)==value['size'] and
                'sha256:'+hashlib.sha256(inline).hexdigest()==value['digest'],'OCI_INLINE_DESCRIPTOR_DIGEST_MISMATCH')
        if name in blobs:
            _require(blobs[name]['size']==value['size'],'OCI_DESCRIPTOR_SIZE_MISMATCH');used.add(name)
            return name,metadata.get(name),blobs[name]
        _require(inline is not None,'MISSING_OCI_DESCRIPTOR_BLOB')
        return name,inline,{'size':len(inline),'sha256':value['digest'],'diff_id':value['digest'],'gzip':False}
    def attestation_target(value):
        ann=value.get('annotations',{})
        marker=ann.get('vnd.docker.reference.type')
        target=ann.get('vnd.docker.reference.digest')
        if marker is None and target is None:return None
        _require(marker=='attestation-manifest' and isinstance(target,str) and _HASH.fullmatch(target) and
            value.get('mediaType') in _OCI_MANIFEST and
            value.get('platform')=={'architecture':'unknown','os':'unknown'},'OCI_ATTESTATION_DESCRIPTOR_INVALID')
        return target
    def walk(value,depth=0,top=False,siblings=None):
        _require(depth<=16,'OCI_DESCRIPTOR_DEPTH_EXCEEDED');value=descriptor(value,top)
        name='blobs/sha256/'+value['digest'][7:]
        target=attestation_target(value)
        if target is not None:
            target_descriptor=(siblings or {}).get(target)
            _require(target_descriptor is not None and attestation_target(target_descriptor) is None and
                target_descriptor['mediaType'] in _OCI_MANIFEST,'OCI_ATTESTATION_SUBJECT_MISMATCH')
        if name not in blobs and 'data' not in value:
            platform=value.get('platform',{})
            if target is not None:
                # A pinned index may omit attestations only for omitted,
                # explicitly non-native sibling images; never the selected one.
                p=target_descriptor.get('platform',{})
                _require(p.get('architecture') not in (None,'unknown') and p.get('os') not in (None,'unknown') and
                    (p['architecture']!='amd64' or p['os']!='linux') and
                    'blobs/sha256/'+target[7:] not in blobs and 'data' not in target_descriptor,
                    'MISSING_NATIVE_ATTESTATION_MANIFEST')
                return
            # Docker save preserves a pinned multi-platform index while copying
            # only the selected platform. Missing native or unspecified blobs
            # could hide runnable content and are always refused.
            _require(platform.get('architecture') not in (None,'unknown') and platform.get('os') not in (None,'unknown') and
                (platform['architecture']!='amd64' or platform['os']!='linux') and value['mediaType'] in _OCI_MANIFEST,
                'MISSING_NATIVE_OR_UNKNOWN_OCI_MANIFEST')
            return
        _require(value['digest'] not in visiting,'CYCLIC_OCI_DESCRIPTOR_GRAPH');visiting.add(value['digest'])
        # Top descriptor's ref annotations were checked above; content validates
        # only the digest/size without interpreting those names a second time.
        stripped={k:v for k,v in value.items() if k!='annotations'}
        name,raw,observed=content(stripped)
        _require(raw is not None,'OCI_METADATA_BOUND_EXCEEDED')
        document=_json(raw);documents.add(name)
        _require(isinstance(document,dict) and type(document.get('schemaVersion')) is int and document['schemaVersion']==2 and
            document.get('mediaType')==value['mediaType'],'OCI_DESCRIPTOR_DOCUMENT_MISMATCH')
        annotations(document.get('annotations',{}))
        if value['mediaType'] in _OCI_INDEX:
            _require(set(document)<= {'schemaVersion','mediaType','manifests','annotations'} and
                isinstance(document.get('manifests'),list) and document['manifests'],'OCI_INDEX_FIELDS_INVALID')
            children=[descriptor(child) for child in document['manifests']]
            peers={child['digest']:child for child in children}
            _require(len(peers)==len(children),'DUPLICATE_OCI_INDEX_DESCRIPTOR')
            for child in children:walk(child,depth+1,siblings=peers)
        else:
            _require(value['mediaType'] in _OCI_MANIFEST and {'config','layers'}<=set(document) and
                set(document)<= {'schemaVersion','mediaType','config','layers','annotations','artifactType','subject'} and
                isinstance(document['layers'],list),'OCI_MANIFEST_FIELDS_INVALID')
            artifact=document.get('artifactType')
            if artifact is not None:
                _require(artifact==_ATTESTATION and 'subject' in document,'UNSUPPORTED_OCI_ARTIFACT')
                subject=descriptor(document['subject']);_require(subject['mediaType'] in _OCI_MANIFEST,'OCI_ATTESTATION_SUBJECT_MISMATCH')
                _require(target is None or target==subject['digest'],'OCI_ATTESTATION_SUBJECT_MISMATCH')
                content(subject);subjects.append(subject['digest'])
                cfg=descriptor(document['config']);_require(cfg['mediaType']=='application/vnd.oci.empty.v1+json','OCI_ATTESTATION_CONFIG_UNSUPPORTED')
                _,body,_=content(cfg);_require(body==b'{}','OCI_ATTESTATION_EMPTY_CONFIG_REQUIRED')
                for layer in document['layers']:
                    layer=descriptor(layer);_require(layer['mediaType']=='application/vnd.in-toto+json','OCI_ATTESTATION_LAYER_UNSUPPORTED')
                    _,body,_=content(layer);_require(body is not None,'OCI_METADATA_BOUND_EXCEEDED');_json(body)
            elif target is not None:
                _require('subject' not in document,'UNSUPPORTED_LEGACY_ATTESTATION_SUBJECT')
                cfg=descriptor(document['config']);_require(cfg['mediaType'] in _OCI_CONFIG,'OCI_ATTESTATION_CONFIG_UNSUPPORTED')
                _,body,_=content(cfg);_require(body is not None,'OCI_METADATA_BOUND_EXCEEDED');config=_json(body)
                _require(isinstance(config,dict) and config.get('architecture')=='unknown' and config.get('os')=='unknown' and
                    config.get('config')=={} and isinstance(config.get('rootfs'),dict) and config['rootfs'].get('type')=='layers',
                    'OCI_LEGACY_ATTESTATION_CONFIG_INVALID')
                ids=[]
                for layer in document['layers']:
                    layer=descriptor(layer);_require(layer['mediaType']=='application/vnd.in-toto+json','OCI_ATTESTATION_LAYER_UNSUPPORTED')
                    _,body,_=content(layer);_require(body is not None,'OCI_METADATA_BOUND_EXCEEDED');statement=_json(body)
                    _require(isinstance(statement,dict),'OCI_ATTESTATION_STATEMENT_INVALID')
                    ids.append(layer['digest'])
                _require(config['rootfs'].get('diff_ids')==ids,'OCI_ATTESTATION_DIFF_ID_MISMATCH')
                subjects.append(target)
            else:
                _require('subject' not in document,'UNSUPPORTED_RUNNABLE_OCI_SUBJECT')
                cfg=descriptor(document['config']);_require(cfg['mediaType'] in _OCI_CONFIG,'OCI_CONFIG_MEDIA_TYPE_UNSUPPORTED')
                config_name,body,_=content(cfg);_require(body is not None,'OCI_METADATA_BOUND_EXCEEDED');config=_json(body)
                _require(isinstance(config,dict) and isinstance(config.get('rootfs'),dict) and config['rootfs'].get('type')=='layers' and
                    isinstance(config['rootfs'].get('diff_ids'),list),'OCI_CONFIG_ROOTFS_REQUIRED')
                _require(all(config.get(k)==v for k,v in value.get('platform',{}).items() if k in ('architecture','os')),
                    'OCI_DESCRIPTOR_PLATFORM_CONFIG_MISMATCH')
                layer_names=[];diff_ids=[]
                for layer in document['layers']:
                    layer=descriptor(layer);_require(layer['mediaType'] in _OCI_TAR|_OCI_GZIP,'UNSUPPORTED_OCI_LAYER_COMPRESSION_OR_FOREIGN_LAYER')
                    layer_name,_,data=content(layer)
                    _require(data['gzip']==(layer['mediaType'] in _OCI_GZIP),'OCI_LAYER_COMPRESSION_MISMATCH')
                    layer_names.append(layer_name);diff_ids.append(data['diff_id'])
                _require(config['rootfs']['diff_ids']==diff_ids,'OCI_LAYER_DIFF_ID_MISMATCH')
                runnable.append({'digest':value['digest'],'config':cfg['digest'],'config_path':config_name,'layers':layer_names,
                    'architecture':config.get('architecture'),'os':config.get('os')})
        visiting.remove(value['digest'])
    images=[item for item in root['manifests'] if isinstance(item,dict) and 'artifactType' not in item]
    artifacts=[item for item in root['manifests'] if isinstance(item,dict) and 'artifactType' in item]
    _require(len(images)==1 and len(images)+len(artifacts)==len(root['manifests']) and images[0].get('digest')==native_id and
        images[0].get('mediaType') in _OCI_INDEX|_OCI_MANIFEST and all(v.get('artifactType')==_ATTESTATION for v in artifacts),
        'EXACT_PINNED_OCI_ROOT_IMAGE_REQUIRED')
    walk(images[0],top=True)
    for artifact in artifacts:walk(artifact)
    selected=[item for item in runnable if item['architecture']=='amd64' and item['os']=='linux']
    _require(len(selected)==1 and selected[0]['config']==config_id,'EXACT_PINNED_NATIVE_OCI_CONFIG_REQUIRED')
    _require(all(subject in {item['digest'] for item in runnable} for subject in subjects),'OCI_ATTESTATION_SUBJECT_MISMATCH')
    compatibility=_json(metadata['manifest.json']);native=selected[0]
    _require(isinstance(compatibility,list) and len(compatibility)==1 and compatibility[0]=={
        'Config':native['config_path'],'RepoTags':[reference],'Layers':native['layers']},'EXACT_DOCKER_OCI_COMPATIBILITY_CLOSURE_REQUIRED')
    _require(directories<= {'blobs','blobs/sha256'} and set(blobs)==used and
        seen=={'index.json','oci-layout','manifest.json'}|set(blobs)|directories,'EXACT_OCI_ARCHIVE_CLOSURE_REQUIRED')
    return refs

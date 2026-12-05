# CMS-Origin Object Storage Gateway

Browser uploads and operator previews use signed URLs whose origin is the CMS
public origin, never the internal MinIO address. In the default shared-gateway
layout, set `MINIO_PUBLIC_ENDPOINT` to that exact origin, including a non-default
port when one is used. Both CMS and device URLs keep this existing default.

When operators and players deliberately use different recipient gateways, set
the optional `MINIO_CMS_PUBLIC_ENDPOINT` to the browser's exact CMS origin.
The equivalent non-secret backend file-config field is
`media.cmsPublicEndpoint`. Only explicit `cms` signing uses this override;
`device` signing retains `MINIO_PUBLIC_ENDPOINT`, and internal S3 operations
retain `MINIO_ENDPOINT`, `MINIO_PORT` and `MINIO_USE_SSL`. Removing the override
restores the shared-gateway behavior. This does not change media records,
player identity, certificates, object keys or their immutable descriptors.

The CMS override must be an HTTP(S) origin only: no credentials, path (including
dot-segment paths), query or fragment. Production requires HTTPS. Nonproduction
may use HTTP only for literal loopback/localhost QA, matching an already-local
HTTP CMS; it is not a production HTTP option or a way to disable storage TLS.
For example, an isolated local CMS may use `http://localhost:5185` while its
existing device recipient remains `https://127.0.0.1:19000` and the gateway's
storage upstream continues certificate-verified HTTPS. Runtime file/environment
configuration must be updated through the ordinary deployment procedure; this
field does not mutate a running service by itself.

CMS Nginx proxies only the approved path-style buckets to MinIO. It preserves
the request path, query string, and `Host` header, because they are covered by
AWS SigV4. It disables proxy buffering for uploads and gateway access logging
so signed query strings are not recorded. The proxy accepts only `GET`, `HEAD`,
and `PUT`; signed URL expiry and method binding remain the authorization layer.

Player/device endpoints explicitly request the `device` URL audience and retain
their device-accessible object endpoint. CMS/operator API paths use the `cms`
audience. A deployment must not make MinIO's API port browser reachable as an
alternative path.

URLs are signed for the chosen audience origin from the outset. Replacing a
presigned URL's host after signing invalidates its host-bound signature. Do not
rewrite API responses or turn the gateway into an arbitrary URL fetcher. The
same-origin gateway forwards only the existing approved bucket namespaces;
current media authorization/deleted-record rules, signed method/expiry and
MinIO signature verification remain in force. No new unauthenticated preview
or byte-stream endpoint is introduced. The browser does not need the private
object-store CA because the gateway, rather than the browser, verifies that
upstream connection using its configured trust.

PDF preview also needs the normal PDF.js module worker served as JavaScript.
The shared and production Nginx templates explicitly map `.mjs` assets to
`application/javascript`. Any local static gateway used for qualification must
preserve this behavior; `application/octet-stream` is not a valid module-worker
response. Correct worker delivery and correct object-byte delivery are separate
checks, and neither can be assumed from the other.

Enforce that boundary in the network as well as in the application: expose the
CMS HTTPS origin to operator workstations, but permit the Data VM's MinIO API
port only from the Backend VM and the approved player network segments. Do not
allow the operator/workstation subnet to reach port `9000`. The MinIO console
port is administration-only and must have a separate, tightly restricted rule.

For all uploads, the browser receives an upload-session URL for
`media-staging`. The backend validates exact size and a streamed SHA-256,
copies the result to its immutable `media-source` key, then finalizes the media
record. Staging objects are not exposed as ready media and expiry cleanup aborts
unfinished multipart uploads before removing their staged objects.

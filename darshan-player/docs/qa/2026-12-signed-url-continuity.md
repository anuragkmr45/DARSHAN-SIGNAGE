# Cached media continuity during storage URL renewal

An ordinary paired Windows three-slot PDF/image/video scene delivered two real
`media-change` events at 07:36:15.161 and 07:36:45.470 UTC on 2026-12-05.
The normalized playlist changed only in the three items' `meta.source_url`:
storage signing dates and signatures rotated. The content hashes, sizes,
local cache paths, geometry, scene, publication, snapshot, selection and content
epoch stayed the same. The engine nevertheless stopped and rebuilt the scene.
This establishes that mechanism; it does not establish the changed historical
fields behind the earlier single unready sample at 07:08:03.220 UTC.

Playlist comparison now recognizes cached image, video and PDF items only when
they carry a SHA-256 digest, a positive integral expected size and a local cache
path. For those items, `source_url` comparison ignores the recognized SigV4
credential fields only when both signing date and signature fields are present.
The recognized names are algorithm, credential, date, expires, signed headers,
signature and security token, under the `X-Amz-` prefix, ignoring case.

Object paths and all non-authentication query parameters remain significant.
Webpage URL queries and unknown or incomplete media descriptors remain
significant. Content identities, geometry, cache paths, publication/snapshot
identity and scheduling metadata retain their existing comparisons.

This changes comparison only. Requests and stored URLs remain unchanged. Cache
verification, pins, renderer receipts, revocation, Take Down, independent
monotonic deadlines and cleanup keep their existing authority requirements.
An equivalent playlist notification grants no new authority or extended lease.

Validate through the real engine listener, including storage credential renewal
and meaningful media, URL, geometry and ownership changes. Run the canonical
build, unit and integration gates plus the authority fault checks. Qualify the
matching Windows artifact through an ordinary future CMS publication with
sufficient prefetch lead, decoded video progress and PDF pixels, followed by
Take Down before natural expiry and automatic default restoration. Native
evidence does not qualify fleet capacity or a physical display panel.

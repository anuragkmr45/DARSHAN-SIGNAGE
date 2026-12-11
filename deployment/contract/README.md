# Contract API v1

The normative decisions are in [../CONTRACT.md](../CONTRACT.md). This package
validates desired site configuration separately from the locally selected action.
It does not choose an action, install trust or invoke a lifecycle engine.

`validate_site_descriptor(model)` and `validate_operation_intent(intent, model)`
return deep copies or raise `ContractError` with a stable reason code. Unknown
fields and schema versions fail closed. `load_json(bytes)` rejects duplicate keys
and nonfinite JSON numbers.

The descriptor requires `schema_version: 1`, `site`, `environment` (`qa`, `staging`
or `production`), `release`, `hosts`, `endpoints`, `ports`, `tls`, `compatibility`,
six exact `volumes`, and `policy`. Hosts bind an ID, `linux`/`windows` platform and
addresses. HTTPS endpoints `cms`, `api`, `media`, `object_store` each match their
explicit port and a declared host address and TLS server name. Optional `live`
binds a WSS endpoint and port. TLS uses `verify-full`, a CA SHA-256, minimum TLS
version and `server_names`. Compatibility binds family, API contract and inclusive
database schema range.

Policy binds `allowed_actions`, timezone-aware `valid_from`/`valid_until` and
`authorization_refs` by action. It may permit reset without selecting it. A reset
policy names exact database and cache database index, preserving volumes and
authority. Reset intent separately requires `reset_confirmation` equal to
`RESET <site> <environment>` and `reset_scope_sha256` equal to
`canonical_sha256(policy.reset_scope)`. Every mutation intent supplies the matching
signed `authorization_ref`. Resume/recover bind `transaction_id`; update/reset
bind a distinct `from_release`. See [tests/fixtures.py](tests/fixtures.py) for a
complete test-only example.

`verify_inputs(package_root, descriptor_path, manifest_sha256, trust_anchor_path,
trust_anchor_sha256, *, manifest_path='checksums/PACKAGE_SHA256SUMS.txt',
signature_path='checksums/PACKAGE_SHA256SUMS.sig')` returns `(descriptor, receipt)`.
The manifest hash and DER public-key fingerprint must be independently supplied;
the external anchor cannot reside within the package and must have protected
ownership/mode. The verifier checks a snapshot of the signature/manifest and hashes
every signed payload file, streaming large images. Every package file except the
manifest/signature must be covered. Links, special files, traversal and duplicates
are refused. No delivered Python/helper code is executed by verification.

The trusted bootstrap must verify its own bytes before executing or importing
these delivered modules. Set `PYTHONDONTWRITEBYTECODE=1` before delivered imports
so Python does not create unsigned files inside the immutable package. Existing
protected installed trust agreement and sealing of verified bytes are controller
obligations; a returned receipt is a point-in-time observation, not a durable
activation authorization.

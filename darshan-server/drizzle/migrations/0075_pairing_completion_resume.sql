-- Server-written one-time pairing completion receipts; OTPs remain consumed.
CREATE TABLE device_pairing_completions (
 device_id uuid NOT NULL,
 completion_request_id uuid NOT NULL,
 pairing_id uuid NOT NULL UNIQUE,
 csr_public_key_sha256 text NOT NULL CHECK(csr_public_key_sha256 ~ '^[a-f0-9]{64}$'),
 credential_sha256 text NOT NULL CHECK(credential_sha256 ~ '^[a-f0-9]{64}$'),
 certificate_serial text NOT NULL,
 ca_certificate text NOT NULL,
 created_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
 PRIMARY KEY(device_id,completion_request_id)
);

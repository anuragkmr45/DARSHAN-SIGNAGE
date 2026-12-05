import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import forge from 'node-forge';
import { createTestServer, closeTestServer } from '@/test/helpers';
import { HTTP_STATUS } from '@/http-status-codes';
import { getDatabase, schema } from '@/db';
import { eq } from 'drizzle-orm';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import { DevicePairingRepository } from '@/db/repositories/device-pairing';
import { ScreenRepository } from '@/db/repositories/screen';
import { testUser } from '@/test/helpers';
import { recordDeviceIdentitySession } from '@/services/device-identity-session-service';

function buildCsr(options: { deviceId?: string; bits?: number } = {}) {
  const keyPair = forge.pki.rsa.generateKeyPair(options.bits ?? 2048);
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = keyPair.publicKey;
  if (options.deviceId) {
    csr.setSubject([{ name: 'commonName', value: options.deviceId }]);
  } else {
    csr.setSubject([]);
  }
  csr.sign(keyPair.privateKey, forge.md.sha256.create());
  return forge.pki.certificationRequestToPem(csr);
}

function buildCsrWithDeviceId(deviceId: string) {
  return buildCsr({ deviceId });
}

function verifyIssuedCertificate(certificatePem: string, caCertificatePem: string) {
  const issued = new X509Certificate(certificatePem);
  const ca = new X509Certificate(caCertificatePem);
  expect(issued.issuer).toBe(ca.subject);
  expect(issued.verify(ca.publicKey)).toBe(true);
  return issued;
}

describe('Device Pairing Routes', () => {
  let server: FastifyInstance;
  let adminToken: string;

  async function issueAdminToken() {
    const db = getDatabase();
    const [adminRole] = await db.select().from(schema.roles).where(eq(schema.roles.name, 'ADMIN')).limit(1);
    if (!adminRole) {
      throw new Error('ADMIN role is required for device pairing tests');
    }

    const currentPermissions =
      adminRole.permissions && typeof adminRole.permissions === 'object'
        ? (adminRole.permissions as { grants?: Array<{ action: string; subject: string }> })
        : {};
    const mergedGrants = [...(currentPermissions.grants || [])];
    for (const grant of [
      { action: 'create', subject: 'DevicePairing' },
      { action: 'read', subject: 'DevicePairing' },
      { action: 'manage', subject: 'DevicePairing' },
      { action: 'create', subject: 'Screen' },
    ]) {
      if (!mergedGrants.some((current) => current.action === grant.action && current.subject === grant.subject)) {
        mergedGrants.push(grant);
      }
    }

    await db
      .update(schema.roles)
      .set({ permissions: { grants: mergedGrants } })
      .where(eq(schema.roles.id, adminRole.id));

    const token = await generateAccessToken(testUser.id, testUser.email, adminRole.id, adminRole.name);
    await createSessionRepository().create({
      user_id: testUser.id,
      access_jti: token.jti,
      expires_at: token.expiresAt,
    });
    return token.token;
  }

  beforeAll(async () => {
    server = await createTestServer();
    adminToken = await issueAdminToken();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeTestServer(server);
  });

  it('retries device-request pairing when the generated active code collides', async () => {
    const originalCreate = DevicePairingRepository.prototype.create;
    const createSpy = vi.spyOn(DevicePairingRepository.prototype, 'create');
    createSpy.mockImplementationOnce(async () => {
      const error = new Error('duplicate pairing code') as Error & { code?: string; constraint?: string };
      error.code = '23505';
      error.constraint = 'device_pairings_active_code_idx';
      throw error;
    });
    createSpy.mockImplementation(function (this: DevicePairingRepository, ...args: Parameters<DevicePairingRepository['create']>) {
      return originalCreate.apply(this, args);
    });

    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Colliding Device', expires_in: 600 },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.CREATED);
    const body = JSON.parse(response.body);
    expect(body.pairing_code).toMatch(/^\d{6}$/);
    expect(createSpy).toHaveBeenCalledTimes(2);
  });

  it('retries recovery pairing generation when the active code collides', async () => {
    const deviceId = randomUUID();
    const db = getDatabase();
    await db.insert(schema.screens).values({
      id: deviceId,
      name: 'Recovery Retry Screen',
      status: 'OFFLINE',
    });

    const originalCreate = DevicePairingRepository.prototype.createIfAvailable;
    const createSpy = vi.spyOn(DevicePairingRepository.prototype, 'createIfAvailable');
    createSpy.mockImplementationOnce(async () => null);
    createSpy.mockImplementation(function (this: DevicePairingRepository, ...args: Parameters<DevicePairingRepository['createIfAvailable']>) {
      return originalCreate.apply(this, args);
    });

    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/generate',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        device_id: deviceId,
        expires_in: 600,
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.CREATED);
    const body = JSON.parse(response.body);
    expect(body.pairing_code).toMatch(/^[A-F0-9]{6}$/);
    expect(createSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps a protected device ID stable and immediately supersedes its old OTP', async () => {
    const credential = randomBytes(32).toString('hex');
    const initialPayload = { pairing_credential: credential, device_label: 'Protected test player' };
    const firstResponse = await server.inject({ method: 'POST', url: '/api/v1/device-pairing/request', payload: initialPayload });
    expect(firstResponse.statusCode).toBe(HTTP_STATUS.CREATED);
    const first = JSON.parse(firstResponse.body);
    expect(Date.parse(first.expires_at) - Date.parse(first.server_time)).toBeGreaterThan(598_000);
    expect(first.generation).toBe(1);

    const duplicateResponse = await server.inject({ method: 'POST', url: '/api/v1/device-pairing/request', payload: initialPayload });
    const duplicate = JSON.parse(duplicateResponse.body);
    expect(duplicate.device_id).toBe(first.device_id);
    expect(duplicate.pairing_code).toBe(first.pairing_code);

    const requestId = randomUUID();
    const renewalPayload = {
      device_id: first.device_id,
      pairing_credential: credential,
      renewal_request_id: requestId,
    };
    const renewedResponse = await server.inject({ method: 'POST', url: '/api/v1/device-pairing/renew', payload: renewalPayload });
    expect(renewedResponse.statusCode).toBe(HTTP_STATUS.CREATED);
    const renewed = JSON.parse(renewedResponse.body);
    expect(renewed.device_id).toBe(first.device_id);
    expect(renewed.pairing_code).not.toBe(first.pairing_code);
    expect(renewed.generation).toBe(2);

    const repeatRenewal = await server.inject({ method: 'POST', url: '/api/v1/device-pairing/renew', payload: renewalPayload });
    expect(JSON.parse(repeatRenewal.body).pairing_code).toBe(renewed.pairing_code);

    const oldApproval = await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/confirm',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { pairing_code: first.pairing_code, name: 'Old approval' },
    });
    expect(oldApproval.statusCode).toBe(HTTP_STATUS.CONFLICT);
    const oldCompletion = await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/complete',
      payload: { pairing_code: first.pairing_code, csr: 'invalid' },
    });
    expect(oldCompletion.statusCode).toBe(HTTP_STATUS.NOT_FOUND);

    const activeResponse = await server.inject({
      method: 'GET', url: '/api/v1/device-pairing?status=active&limit=100',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const active = JSON.parse(activeResponse.body).items.filter((item: any) => item.device_id === first.device_id);
    expect(active).toHaveLength(1);
    expect(active[0].pairing_code).toBe(renewed.pairing_code);
    const historyResponse = await server.inject({
      method: 'GET', url: '/api/v1/device-pairing?status=history&limit=100',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const history = JSON.parse(historyResponse.body).items.filter((item: any) => item.device_id === first.device_id);
    expect(history.some((item: any) => item.pairing_code === first.pairing_code && item.status === 'SUPERSEDED')).toBe(true);
    expect(JSON.stringify(activeResponse.body)).not.toContain(credential);
  });

  it('rejects unauthorized renewal and serializes concurrent rotations', async () => {
    const credential = randomBytes(32).toString('hex');
    const initial = JSON.parse((await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/request', payload: { pairing_credential: credential },
    })).body);
    const wrongCredential = await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/renew',
      payload: { device_id: initial.device_id, pairing_credential: randomBytes(32).toString('hex'), renewal_request_id: randomUUID() },
    });
    expect(wrongCredential.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);

    const [a, b] = await Promise.all([randomUUID(), randomUUID()].map((renewal_request_id) =>
      server.inject({
        method: 'POST', url: '/api/v1/device-pairing/renew',
        payload: { device_id: initial.device_id, pairing_credential: credential, renewal_request_id },
      })
    ));
    expect(a.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(b.statusCode).toBe(HTTP_STATUS.CREATED);
    const generations = [JSON.parse(a.body).generation, JSON.parse(b.body).generation].sort();
    expect(generations).toEqual([2, 3]);
    const rows = await getDatabase().select().from(schema.devicePairings)
      .where(eq(schema.devicePairings.device_id, initial.device_id));
    expect(rows.filter((row) => !row.used)).toHaveLength(1);
    expect(rows.find((row) => !row.used)?.generation).toBe(3);
  });

  it('cancels an uncompleted approval on renewal and revokes renewal after pairing completes', async () => {
    const credential = randomBytes(32).toString('hex');
    const first = JSON.parse((await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/request', payload: { pairing_credential: credential },
    })).body);
    const approval = await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/confirm',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { pairing_code: first.pairing_code, name: 'Protected screen' },
    });
    expect(approval.statusCode).toBe(HTTP_STATUS.OK);
    const renewalPayload = {
      device_id: first.device_id, pairing_credential: credential, renewal_request_id: randomUUID(),
    };
    const renewed = JSON.parse((await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/renew', payload: renewalPayload,
    })).body);
    expect(renewed.pairing_code).not.toBe(first.pairing_code);
    const state = JSON.parse((await server.inject({
      method: 'GET', url: `/api/v1/device-pairing/status?device_id=${first.device_id}`, headers: { 'x-darshan-pairing-credential': credential },
    })).body);
    expect(state.active_pairing.pairing_code).toBe(renewed.pairing_code);
    expect(state.active_pairing.confirmed).toBe(false);

    const newApproval = await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/confirm',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { pairing_code: renewed.pairing_code, name: 'Protected screen' },
    });
    expect(newApproval.statusCode).toBe(HTTP_STATUS.OK);
    const completion = await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/complete',
      headers: { 'x-darshan-pairing-credential': credential },
      payload: { pairing_code: renewed.pairing_code, csr: buildCsrWithDeviceId(first.device_id) },
    });
    expect(completion.statusCode).toBe(HTTP_STATUS.CREATED);
    const afterCompletion = await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/renew',
      payload: { ...renewalPayload, renewal_request_id: randomUUID() },
    });
    expect(afterCompletion.statusCode).toBe(HTTP_STATUS.CONFLICT);
  });

  it('keeps approval and renewal ordered when they arrive concurrently', async () => {
    const credential = randomBytes(32).toString('hex');
    const first = JSON.parse((await server.inject({
      method: 'POST', url: '/api/v1/device-pairing/request', payload: { pairing_credential: credential },
    })).body);
    const [approval, renewal] = await Promise.all([
      server.inject({
        method: 'POST', url: '/api/v1/device-pairing/confirm',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { pairing_code: first.pairing_code, name: 'Racing screen' },
      }),
      server.inject({
        method: 'POST', url: '/api/v1/device-pairing/renew',
        payload: { device_id: first.device_id, pairing_credential: credential, renewal_request_id: randomUUID() },
      }),
    ]);
    expect([HTTP_STATUS.OK, HTTP_STATUS.CONFLICT]).toContain(approval.statusCode);
    expect(renewal.statusCode).toBe(HTTP_STATUS.CREATED);
    const latest = JSON.parse((await server.inject({
      method: 'GET', url: `/api/v1/device-pairing/status?device_id=${first.device_id}`, headers: { 'x-darshan-pairing-credential': credential },
    })).body);
    expect(latest.active_pairing.pairing_code).toBe(JSON.parse(renewal.body).pairing_code);
    expect(latest.active_pairing.confirmed).toBe(false);
  });

  it('keeps a genuine first pairing pending until completion without hiding an issued missing-screen identity', async () => {
    const db = getDatabase();
    const request = await server.inject({ method: 'POST', url: '/api/v1/device-pairing/request',
      payload: { pairing_credential: randomBytes(32).toString('hex'), device_label: 'Pending lifecycle fixture' } });
    expect(request.statusCode).toBe(HTTP_STATUS.CREATED);
    const pairing = JSON.parse(request.body);
    const report = async () => {
      const response = await server.inject({ method: 'GET', url: '/api/v1/device-pairing/orphans?limit=100',
        headers: { authorization: `Bearer ${adminToken}` } });
      expect(response.statusCode).toBe(HTTP_STATUS.OK);
      return JSON.parse(response.body);
    };
    const includesDevice = (body: any) => body.orphans.device_pairings.some((row: any) => row.device_id === pairing.device_id);
    try {
      expect(await db.select().from(schema.screens).where(eq(schema.screens.id, pairing.device_id))).toHaveLength(0);
      expect(includesDevice(await report())).toBe(false);
      const confirmed = await server.inject({ method: 'POST', url: '/api/v1/device-pairing/confirm',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { pairing_code: pairing.pairing_code, name: 'Pending lifecycle fixture' } });
      expect(confirmed.statusCode).toBe(HTTP_STATUS.OK);
      expect(includesDevice(await report())).toBe(false);

      // Retain the existing stale-expired-request contract in this narrow fix.
      await db.update(schema.devicePairings).set({ expires_at: new Date(Date.now() - 1000) })
        .where(eq(schema.devicePairings.id, pairing.id));
      expect(includesDevice(await report())).toBe(true);
      await db.update(schema.devicePairings).set({ expires_at: new Date(Date.now() + 600_000) })
        .where(eq(schema.devicePairings.id, pairing.id));
      // Canonical consumed history, not client device_info, makes a missing
      // Screen anomalous even when a newer unconsumed OTP is still live.
      await db.insert(schema.devicePairings).values({ device_id: pairing.device_id,
        pairing_code: `USED${randomUUID().replace(/-/g, '')}`, used: true,
        used_at: new Date(), retired_reason: 'CONSUMED', expires_at: new Date(Date.now() - 1000) });
      const orphan = await report();
      expect(orphan.orphans.device_pairings.some((row: any) => row.id === pairing.id)).toBe(true);
      expect(orphan.counts.device_pairings).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(orphan)).not.toContain(pairing.pairing_code);
    } finally {
      await db.delete(schema.devicePairings).where(eq(schema.devicePairings.device_id, pairing.device_id));
      await db.delete(schema.devicePairingSessions).where(eq(schema.devicePairingSessions.device_id, pairing.device_id));
    }
  });

  it('lists orphan device pairing state without exposing full credential material', async () => {
    const db = getDatabase();
    const orphanDeviceId = randomUUID();
    const serial = `orphan-sensitive-serial-${randomUUID()}`;

    await db.insert(schema.deviceCertificates).values({
      screen_id: orphanDeviceId,
      serial,
      certificate_pem: 'orphan-cert-pem-should-not-leak',
      expires_at: new Date(Date.now() + 60_000),
    });

    await db.insert(schema.devicePairings).values({
      device_id: orphanDeviceId,
      pairing_code: `ORPH${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
      expires_at: new Date(Date.now() + 60_000),
      used: false,
    });

    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/device-pairing/orphans?limit=10',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
    const body = JSON.parse(response.body);
    expect(body.counts.device_certificates).toBeGreaterThanOrEqual(1);
    expect(body.counts.device_pairings).toBeGreaterThanOrEqual(1);
    // Current telemetry triggers prevent inserting heartbeat/command rows for
    // an absent screen, so this fixture covers the reachable orphan types.

    const orphanCert = body.orphans.device_certificates.find((row: any) => row.screen_id === orphanDeviceId);
    expect(orphanCert).toBeTruthy();
    expect(orphanCert.reason).toBe('ORPHANED_CERTIFICATE');
    expect(orphanCert.serial_suffix).toBe(serial.slice(-6));
    expect(body.server_identity).toEqual(
      expect.objectContaining({
        environment: expect.any(String),
        deploymentId: expect.any(String),
        serverId: expect.any(String),
      })
    );
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(serial);
    expect(serialized).not.toContain('orphan-cert-pem-should-not-leak');
  });

  it('includes duplicate identity conflicts in the pairing health report without exposing raw session ids', async () => {
    const db = getDatabase();
    const deviceId = randomUUID();
    const base = new Date(Date.now() - 180_000);

    await db.insert(schema.screens).values({
      id: deviceId,
      name: 'Duplicate Identity CMS Screen',
      status: 'ACTIVE',
    });

    await recordDeviceIdentitySession({
      deviceId,
      source: 'heartbeat',
      installInstanceId: 'copied-install-sensitive',
      runtimeSessionId: 'runtime-sensitive-a',
      playerVersion: '1.0.0',
      ipAddress: '192.168.0.10',
      machineObservation: 'host-a|eth0',
      now: base,
    });
    await recordDeviceIdentitySession({
      deviceId,
      source: 'heartbeat',
      installInstanceId: 'copied-install-sensitive',
      runtimeSessionId: 'runtime-sensitive-b',
      playerVersion: '1.0.0',
      ipAddress: '192.168.0.11',
      machineObservation: 'host-b|eth0',
      now: new Date(base.getTime() + 60_000),
    });
    await recordDeviceIdentitySession({
      deviceId,
      source: 'heartbeat',
      installInstanceId: 'copied-install-sensitive',
      runtimeSessionId: 'runtime-sensitive-b',
      playerVersion: '1.0.0',
      ipAddress: '192.168.0.11',
      machineObservation: 'host-b|eth0',
      now: new Date(base.getTime() + 180_000),
    });

    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/device-pairing/orphans?limit=10',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
    const body = JSON.parse(response.body);
    expect(body.counts.duplicate_identity_conflicts).toBeGreaterThanOrEqual(1);
    const conflict = body.duplicate_identity.conflicts.find((item: any) => item.deviceId === deviceId);
    expect(conflict).toBeTruthy();
    expect(conflict.activeSessionCount).toBe(2);
    expect(conflict.severity).toBe('WARN');
    const serialized = JSON.stringify(conflict);
    expect(serialized).not.toContain('copied-install-sensitive');
    expect(serialized).not.toContain('runtime-sensitive-a');
    expect(serialized).not.toContain('runtime-sensitive-b');
    expect(serialized).not.toContain('192.168.0.10');
  });

  it('revokes pairing credentials without deleting the screen or exposing credential material', async () => {
    const db = getDatabase();
    const deviceId = randomUUID();
    const serial = `revoke-sensitive-serial-${randomUUID()}`;

    await db.insert(schema.screens).values({
      id: deviceId,
      name: 'Revocable Screen',
      status: 'OFFLINE',
    });

    await db.insert(schema.deviceCertificates).values({
      screen_id: deviceId,
      serial,
      certificate_pem: 'revoke-cert-pem-should-not-leak',
      expires_at: new Date(Date.now() + 60_000),
    });

    await db.insert(schema.devicePairings).values({
      device_id: deviceId,
      pairing_code: `REV${randomUUID().replace(/-/g, '').slice(0, 9).toUpperCase()}`,
      expires_at: new Date(Date.now() + 60_000),
      used: false,
    });

    const response = await server.inject({
      method: 'POST',
      url: `/api/v1/device-pairing/${deviceId}/revoke`,
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        reason: 'admin_revoked_stale_pairing',
        note: 'Operator requested re-pair',
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
    const body = JSON.parse(response.body);
    expect(body).toEqual(
      expect.objectContaining({
        device_id: deviceId,
        status: 'PAIRING_REVOKED',
        revoked_certificates: 1,
        invalidated_pairings: 1,
        recommended_action: 'PAIR_AGAIN',
      })
    );
    expect(body.screen).toEqual(expect.objectContaining({ id: deviceId, name: 'Revocable Screen' }));
    expect(body.server_identity).toEqual(
      expect.objectContaining({
        environment: expect.any(String),
        deploymentId: expect.any(String),
        serverId: expect.any(String),
      })
    );
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(serial);
    expect(serialized).not.toContain('revoke-cert-pem-should-not-leak');

    const [screen] = await db.select().from(schema.screens).where(eq(schema.screens.id, deviceId));
    expect(screen).toBeTruthy();

    const [certificate] = await db
      .select()
      .from(schema.deviceCertificates)
      .where(eq(schema.deviceCertificates.screen_id, deviceId));
    expect(certificate?.is_revoked).toBe(true);
    expect(certificate?.revoked_at).toBeTruthy();

    const [pairing] = await db
      .select()
      .from(schema.devicePairings)
      .where(eq(schema.devicePairings.device_id, deviceId));
    expect(pairing?.used).toBe(true);
    expect(pairing?.used_at).toBeTruthy();
    const historyResponse = await server.inject({
      method: 'GET',
      url: '/api/v1/device-pairing?status=history&limit=100',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(historyResponse.statusCode).toBe(HTTP_STATUS.OK);
    expect(JSON.parse(historyResponse.body).items.find((item: any) => item.device_id === deviceId)?.status)
      .toBe('REVOKED');

    const statusResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/device/${deviceId}/pairing-status`,
      headers: {
        'x-device-serial': serial,
      },
    });
    expect(statusResponse.statusCode).toBe(HTTP_STATUS.GONE);
    expect(JSON.parse(statusResponse.body).error.code).toBe('PAIRING_REVOKED');
  });

  it('should return 404 for invalid pairing code', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: '000000',
        csr: buildCsrWithDeviceId('00000000-0000-0000-0000-000000000099'),
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('should return 400 for invalid CSR format', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Test Device', expires_in: 600 },
    });
    const requestBody = JSON.parse(requestRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: requestBody.pairing_code,
        name: 'Test Screen',
      },
    });
    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: requestBody.pairing_code,
        csr: 'invalid-csr',
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('BAD_REQUEST');
  });

  it('should return 409 when CSR deviceId does not match pairing deviceId', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Test Device', expires_in: 600 },
    });
    const requestBody = JSON.parse(requestRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: requestBody.pairing_code,
        name: 'Test Screen',
      },
    });
    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const mismatchedId = '00000000-0000-0000-0000-000000000099';
    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: requestBody.pairing_code,
        csr: buildCsrWithDeviceId(mismatchedId),
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.CONFLICT);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('CONFLICT');
    expect(body.error.message).toBe('CSR deviceId does not match pairing deviceId');
  });

  it('should return 400 when CSR commonName is missing', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Missing CN Device', expires_in: 600 },
    });
    const requestBody = JSON.parse(requestRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: requestBody.pairing_code,
        name: 'Missing CN Screen',
      },
    });
    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: requestBody.pairing_code,
        csr: buildCsr(),
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    const body = JSON.parse(response.body);
    expect(body.error.message).toBe('CSR subject commonName is required');
  });

  it('should return 400 when CSR RSA key is too weak', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Weak Key Device', expires_in: 600 },
    });
    const requestBody = JSON.parse(requestRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: requestBody.pairing_code,
        name: 'Weak Key Screen',
      },
    });
    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: requestBody.pairing_code,
        csr: buildCsr({ deviceId: requestBody.device_id, bits: 1024 }),
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    const body = JSON.parse(response.body);
    expect(body.error.message).toBe('CSR RSA public key must be at least 2048 bits');
  });

  it('issues a real CA-signed X509 certificate for a confirmed pairing', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Happy Path Device', expires_in: 600 },
    });
    const requestBody = JSON.parse(requestRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: requestBody.pairing_code,
        name: 'Happy Path Screen',
      },
    });
    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const completeRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: requestBody.pairing_code,
        csr: buildCsrWithDeviceId(requestBody.device_id),
      },
    });

    expect(completeRes.statusCode).toBe(HTTP_STATUS.CREATED);
    const body = JSON.parse(completeRes.body);
    const x509 = verifyIssuedCertificate(body.certificate, body.ca_certificate);

    expect(body.device_id).toBe(requestBody.device_id);
    expect(body.fingerprint).toBe(x509.serialNumber);
    expect(x509.subject).toContain(requestBody.device_id);

    const db = getDatabase();
    const certRows = await db
      .select()
      .from(schema.deviceCertificates)
      .where(eq(schema.deviceCertificates.screen_id, requestBody.device_id));
    expect(certRows).toHaveLength(1);
    expect(certRows[0]?.serial).toBe(x509.serialNumber);
    expect(certRows[0]?.certificate_pem).toContain('BEGIN CERTIFICATE');
  });

  it('should return 404 when a pairing code expires before device completion', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Expired Device', expires_in: 600 },
    });
    const requestBody = JSON.parse(requestRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: requestBody.pairing_code,
        name: 'Expired Screen',
      },
    });
    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const db = getDatabase();
    await db
      .update(schema.devicePairings)
      .set({ expires_at: new Date(Date.now() - 60_000) })
      .where(eq(schema.devicePairings.id, requestBody.id));

    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: requestBody.pairing_code,
        csr: buildCsrWithDeviceId(requestBody.device_id),
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.message).toBe('Invalid or expired pairing code');
  });

  it('returns active pairing metadata for a confirmed recovery pairing on the same device id', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Recovery Device', expires_in: 600 },
    });
    const requested = JSON.parse(requestRes.body);

    const db = getDatabase();
    await db.insert(schema.screens).values({
      id: requested.device_id,
      name: 'Existing Screen',
      status: 'OFFLINE',
    });

    const generateRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/generate',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        device_id: requested.device_id,
        expires_in: 600,
      },
    });
    const generated = JSON.parse(generateRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: generated.pairing_code,
        name: 'Existing Screen',
        location: 'Lobby',
      },
    });

    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const statusRes = await server.inject({
      method: 'GET',
      url: `/api/v1/device-pairing/status?device_id=${requested.device_id}`,
    });

    expect(statusRes.statusCode).toBe(HTTP_STATUS.OK);
    const statusBody = JSON.parse(statusRes.body);
    expect(statusBody.device_id).toBe(requested.device_id);
    expect(statusBody.confirmed).toBe(true);
    expect(statusBody.screen.id).toBe(requested.device_id);
    expect(statusBody.active_pairing).toBeTruthy();
    expect(statusBody.active_pairing.confirmed).toBe(true);
    expect(statusBody.active_pairing.mode).toBe('RECOVERY');
    expect(statusBody.active_pairing).not.toHaveProperty('pairing_code');
    const protectedStatus = await server.inject({method:'GET',url:`/api/v1/device-pairing/recovery/${requested.device_id}`,headers:{authorization:`Bearer ${adminToken}`}});
    expect(protectedStatus.statusCode).toBe(HTTP_STATUS.OK);
    expect(protectedStatus.json().active_pairing.pairing_code).toBe(generated.pairing_code);
  });

  it('rejects superseded recovery codes and keeps only the latest active code per device', async () => {
    const deviceId = randomUUID();
    const db = getDatabase();

    await db.insert(schema.screens).values({
      id: deviceId,
      name: 'Superseded Recovery Screen',
      status: 'OFFLINE',
    });

    const firstGenerateRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/generate',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        device_id: deviceId,
        expires_in: 600,
      },
    });
    expect(firstGenerateRes.statusCode).toBe(HTTP_STATUS.CREATED);
    const firstGenerated = JSON.parse(firstGenerateRes.body);

    const secondGenerateRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/generate',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        device_id: deviceId,
        expires_in: 600,
      },
    });
    expect(secondGenerateRes.statusCode).toBe(HTTP_STATUS.CREATED);
    const secondGenerated = JSON.parse(secondGenerateRes.body);

    expect(secondGenerated.pairing_code).not.toBe(firstGenerated.pairing_code);

    const staleConfirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: firstGenerated.pairing_code,
        name: 'Superseded Recovery Screen',
      },
    });

    expect(staleConfirmRes.statusCode).toBe(HTTP_STATUS.CONFLICT);
    const staleConfirmBody = JSON.parse(staleConfirmRes.body);
    expect(staleConfirmBody.error.message).toBe(
      'This recovery code has been superseded. Generate or use the latest recovery code.'
    );

    const latestConfirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: secondGenerated.pairing_code,
        name: 'Superseded Recovery Screen',
        location: 'Lobby',
      },
    });

    expect(latestConfirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const statusRes = await server.inject({
      method: 'GET',
      url: `/api/v1/device-pairing/status?device_id=${deviceId}`,
    });

    expect(statusRes.statusCode).toBe(HTTP_STATUS.OK);
    const statusBody = JSON.parse(statusRes.body);
    expect(statusBody.active_pairing).not.toHaveProperty('pairing_code');
    const protectedStatus = await server.inject({method:'GET',url:`/api/v1/device-pairing/recovery/${deviceId}`,headers:{authorization:`Bearer ${adminToken}`}});
    expect(protectedStatus.statusCode).toBe(HTTP_STATUS.OK);
    expect(protectedStatus.json().active_pairing.pairing_code).toBe(secondGenerated.pairing_code);
    expect(statusBody.active_pairing?.mode).toBe('RECOVERY');
  });

  it('returns structured recovery diagnostics for an expired device certificate', async () => {
    const deviceId = randomUUID();
    const serial = `expired-cert-${randomUUID()}`;
    const db = getDatabase();

    await db.insert(schema.screens).values({
      id: deviceId,
      name: 'Expired Diagnostics Screen',
      status: 'ACTIVE',
    });

    await db.insert(schema.deviceCertificates).values({
      screen_id: deviceId,
      serial,
      certificate_pem: 'expired-cert',
      expires_at: new Date(Date.now() - 60_000),
    });

    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/device-pairing/recovery/${deviceId}`,
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
    const body = JSON.parse(response.body);
    expect(body.device_id).toBe(deviceId);
    expect(body.screen.id).toBe(deviceId);
    expect(body.certificate.serial).toBe(serial);
    expect(body.recovery.auth_state).toBe('EXPIRED_CERTIFICATE');
    expect(body.recovery.reason).toContain('expired');
    expect(body.recovery.recommended_action).toBe('RECOVER_IN_PLACE');
  });

  it('rolls back pairing completion if screen creation fails after certificate work starts', async () => {
    const requestRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/request',
      payload: { device_label: 'Rollback Device', expires_in: 600 },
    });
    const requestBody = JSON.parse(requestRes.body);

    const confirmRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/confirm',
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
      payload: {
        pairing_code: requestBody.pairing_code,
        name: 'Rollback Screen',
      },
    });
    expect(confirmRes.statusCode).toBe(HTTP_STATUS.OK);

    const originalCreate = ScreenRepository.prototype.create;
    const createSpy = vi.spyOn(ScreenRepository.prototype, 'create');
    createSpy.mockImplementationOnce(async () => {
      throw new Error('screen create failed');
    });
    createSpy.mockImplementation(function (this: ScreenRepository, ...args: Parameters<ScreenRepository['create']>) {
      return originalCreate.apply(this, args);
    });

    const completeRes = await server.inject({
      method: 'POST',
      url: '/api/v1/device-pairing/complete',
      payload: {
        pairing_code: requestBody.pairing_code,
        csr: buildCsrWithDeviceId(requestBody.device_id),
      },
    });

    expect(completeRes.statusCode).toBe(500);

    const db = getDatabase();
    const certRows = await db
      .select()
      .from(schema.deviceCertificates)
      .where(eq(schema.deviceCertificates.screen_id, requestBody.device_id));
    expect(certRows).toHaveLength(0);

    const [pairingRow] = await db
      .select()
      .from(schema.devicePairings)
      .where(eq(schema.devicePairings.id, requestBody.id));
    expect(pairingRow?.used).toBe(false);
  });
});

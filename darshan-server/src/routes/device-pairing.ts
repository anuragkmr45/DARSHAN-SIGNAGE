import { assertDatabaseTimeHealthy,getRuntimeTimeHealth } from '@/services/database-time-health';
import { assertCertificateTimeCertain,assertSiteTimeHealthy } from '@/services/site-time-health';
import { findPairingCompletion, savePairingCompletion } from '@/services/pairing-completion';
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { createHash, createPublicKey, timingSafeEqual, randomBytes, randomInt, randomUUID, X509Certificate } from 'crypto';
import { readFile } from 'fs/promises';
import { and, desc, eq, sql } from 'drizzle-orm';
import { config } from '@/config';
import { createDevicePairingRepository } from '@/db/repositories/device-pairing';
import { createDeviceCertificateRepository } from '@/db/repositories/device-certificate';
import { createScreenRepository } from '@/db/repositories/screen';
import { authenticateDeviceOrThrow } from '@/middleware/device-auth';
import { extractTokenFromHeader, verifyAccessToken } from '@/auth/jwt';
import { defineAbilityFor } from '@/rbac';
import { createLogger } from '@/utils/logger';
import { apiEndpoints } from '@/config/apiEndpoints';
import { HTTP_STATUS } from '@/http-status-codes';
import { respondWithError } from '@/utils/errors';
import { AppError } from '@/utils/app-error';
import { getDatabase, schema, type DbExecutor } from '@/db';
import { extractDeviceAuthPublicKeyFromCsr, issueDeviceCertificateFromCsr } from '@/utils/device-request-auth';
import { recordPairingCodeAllocation, recordPairingCsrValidation } from '@/observability/metrics';
import { detectDevicePairingOrphans } from '@/services/device-pairing-orphan-service';
import { recordDisplayProfile } from '@/services/screen-display-state-service';
import { displayProfileV1Schema } from '@/utils/display-profile';

const logger = createLogger('device-pairing-routes');
const { CREATED, OK } = HTTP_STATUS;
const ACTIVE_PAIRING_CODE_MAX_ATTEMPTS = 8;
const pairingCredentialSchema = z.string().regex(/^[a-f0-9]{64}$/);

async function lockPairingDevice(tx: DbExecutor, deviceId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(25165, hashtext(${deviceId}))`);
}

async function lockPairingCredential(tx: DbExecutor, credentialHash: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(25166, hashtext(${credentialHash}))`);
}

type PairingCreateInput = {
  device_id?: string | null;
  expires_at: Date;
  width?: number | null;
  height?: number | null;
  aspect_ratio?: string | null;
  orientation?: string | null;
  model?: string | null;
  codecs?: string[] | null;
  device_info?: Record<string, any> | null;
  renewal_request_id?: string | null;
  generation?: number | null;
};

function looksBase64(value: string) {
  return /^[A-Za-z0-9+/=\\r\\n]+$/.test(value);
}

function isActivePairingCodeConflict(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const pgError = error as { code?: string; constraint?: string };
  return pgError.code === '23505' && pgError.constraint === 'device_pairings_active_code_idx';
}

function classifyPairingCsrValidationFailure(error: unknown) {
  if (!(error instanceof AppError)) {
    return 'unknown' as const;
  }

  switch (error.message) {
    case 'Invalid CSR format':
      return 'invalid_format' as const;
    case 'CSR verification failed':
      return 'verification_failed' as const;
    case 'CSR is missing a public key':
      return 'missing_public_key' as const;
    case 'CSR subject commonName is required':
      return 'missing_common_name' as const;
    case 'CSR RSA public key must be at least 2048 bits':
      return 'weak_rsa_key' as const;
    case 'CSR deviceId does not match pairing deviceId':
      return 'device_mismatch' as const;
    default:
      return 'unknown' as const;
  }
}

function redactOperationalIdentifier(value: string) {
  return {
    suffix: value.slice(-6),
    sha256_12: createHash('sha256').update(value).digest('hex').slice(0, 12),
  };
}

function getServerIdentity() {
  return {
    environment: config.SIGNHEX_ENVIRONMENT_NAME,
    deploymentId: config.SIGNHEX_DEPLOYMENT_ID,
    serverId: config.SIGNHEX_SERVER_ID,
    serverTime: new Date().toISOString(),
  };
}

const generatePairingCodeSchema = z.object({
  device_id: z.string().min(1),
  expires_in: z.number().int().positive().default(3600), // 1 hour
});

const completePairingSchema = z.object({
  pairing_code: z.string().min(1),
  csr: z.string().min(1), // Certificate Signing Request
  device_id:z.string().uuid().optional(),completion_request_id:z.string().uuid().optional(),pairing_credential:pairingCredentialSchema.optional(),
}).superRefine((value,ctx)=>{const count=[value.device_id,value.completion_request_id,value.pairing_credential].filter(Boolean).length;if(count!==0&&count!==3)ctx.addIssue({code:'custom',message:'Completion resume requires device_id, completion_request_id and pairing_credential together'});});

const requestPairingSchema = z.object({
  device_label: z.string().optional(),
  expires_in: z.number().int().positive().default(600), // 10 minutes
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  aspect_ratio: z.string().optional(),
  orientation: z.enum(['portrait', 'landscape']).optional(),
  model: z.string().optional(),
  codecs: z.array(z.string()).optional(),
  // Approval is exclusively written by the authenticated CMS confirmation path.
  // Device facts remain extensible, but may never seed server-owned pairing state.
  device_info: z.record(z.any()).transform(value => { const facts = { ...value }; delete facts.pairing; return facts; }).optional(),
  display_profile_v1: displayProfileV1Schema.optional(),
  pairing_credential: pairingCredentialSchema.optional(),
  pairing_protocol_version: z.literal(2).optional(),
});

const renewPairingSchema = requestPairingSchema.omit({ expires_in: true }).extend({
  device_id: z.string().uuid(),
  pairing_credential: pairingCredentialSchema,
  renewal_request_id: z.string().uuid(),
});

const pairingStatusQuerySchema = z.object({
  device_id: z.string().uuid(),
});

const pairingListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['all', 'active', 'history']).default('all'),
});

const confirmPairingSchema = z.object({
  pairing_code: z.string().min(1),
  name: z.string().min(1).max(255),
  location: z.string().optional(),
});

const revokePairingSchema = z.object({
  reason: z.string().trim().min(1).max(120).default('admin_revoked_stale_pairing'),
  note: z.string().trim().max(500).optional(),
});

export async function devicePairingRoutes(fastify: FastifyInstance) {
  const timeSensitive=new Set([apiEndpoints.devicePairing.request,apiEndpoints.devicePairing.generate,apiEndpoints.devicePairing.renew,apiEndpoints.devicePairing.confirm,apiEndpoints.devicePairing.complete,apiEndpoints.devicePairing.startRecovery]);
  fastify.addHook('preHandler',async request=>{if(request.method==='POST'&&timeSensitive.has(request.routeOptions.url ?? '')){assertSiteTimeHealthy();await assertDatabaseTimeHealthy();}});
  const db = getDatabase();
  const credentialFrom = (request: FastifyRequest) => pairingCredentialSchema.safeParse(request.headers['x-darshan-pairing-credential']);
  const credentialMatches = (credential: string, hash: string) => {
    const actual = createHash('sha256').update(credential, 'hex').digest('hex');
    return actual.length === hash.length && timingSafeEqual(Buffer.from(actual), Buffer.from(hash));
  };
  const publicKeyDigest = (pem: string) => createHash('sha256').update(createPublicKey(pem).export({type:'spki',format:'der'})).digest('hex');
  const pairingRepo = createDevicePairingRepository();
  const certificateRepo = createDeviceCertificateRepository();
  const screenRepo = createScreenRepository();

  const createPairingWithRetries = async (
    data: PairingCreateInput,
    codeFactory: () => string,
    context: { mode: 'device_request' | 'recovery'; deviceId?: string | null },
    executor?: DbExecutor
  ) => {
    if (!executor) await pairingRepo.retireExpired();

    let lastError: unknown = null;
    for (let attempt = 1; attempt <= ACTIVE_PAIRING_CODE_MAX_ATTEMPTS; attempt += 1) {
      const pairingCode = codeFactory();
      try {
        const payload = {
          ...data,
          pairing_code: pairingCode,
        };
        const pairing = executor
          ? await pairingRepo.createIfAvailable(payload, executor)
          : await pairingRepo.create(payload);
        if (!pairing) {
          recordPairingCodeAllocation(context.mode, 'collision_retry');
          continue;
        }
        recordPairingCodeAllocation(context.mode, 'success');
        return { pairing, pairingCode };
      } catch (error) {
        if (!isActivePairingCodeConflict(error)) {
          throw error;
        }

        lastError = error;
        recordPairingCodeAllocation(context.mode, 'collision_retry');
        logger.warn(
          {
            attempt,
            mode: context.mode,
            deviceId: context.deviceId ?? null,
          },
          'Pairing code collision detected; retrying'
        );
        if (!executor) await pairingRepo.retireExpired();
      }
    }

    logger.error(
      {
        mode: context.mode,
        deviceId: context.deviceId ?? null,
        attempts: ACTIVE_PAIRING_CODE_MAX_ATTEMPTS,
        error: lastError,
      },
      'Failed to allocate a unique active pairing code'
    );
    recordPairingCodeAllocation(context.mode, 'exhausted');
    throw AppError.conflict('Unable to generate a fresh pairing code. Please try again.');
  };

  const issueCredentialPairing = async (
    data: Omit<z.infer<typeof requestPairingSchema>, 'expires_in'>,
    credential: string,
    renewalRequestId?: string,
    expectedDeviceId?: string
  ) => {
    const credentialHash = createHash('sha256').update(credential, 'hex').digest('hex');
    return db.transaction(async (tx) => {
      await lockPairingCredential(tx, credentialHash);
      const [existingSession] = await tx
        .select()
        .from(schema.devicePairingSessions)
        .where(eq(schema.devicePairingSessions.credential_hash, credentialHash))
        .limit(1);

      if (!existingSession && renewalRequestId) {
        throw AppError.unauthorized('Pairing renewal credential is not valid');
      }
      if (existingSession?.revoked_at) {
        throw new AppError({ statusCode: 409, code: 'PAIRING_SESSION_REVOKED',
          message: 'This pairing session was completed or revoked. Check device status before resetting pairing.' });
      }

      const deviceId = existingSession?.device_id ?? randomUUID();
      if (expectedDeviceId && expectedDeviceId !== deviceId) {
        throw AppError.unauthorized('Pairing renewal credential does not match this device');
      }
      await lockPairingDevice(tx, deviceId);

      if (await screenRepo.findById(deviceId, tx)) {
        throw new AppError({ statusCode: 409, code: 'PAIRING_ALREADY_PAIRED',
          message: 'Device is already paired. Check device status before recovery.' });
      }
      if (!existingSession) {
        await tx.insert(schema.devicePairingSessions).values({ device_id: deviceId, credential_hash: credentialHash });
      }

      let currentPairing = await pairingRepo.findActiveByDeviceId(deviceId, tx);
      const [historical] = await tx.select({device_info:schema.devicePairings.device_info}).from(schema.devicePairings)
        .where(eq(schema.devicePairings.device_id,deviceId)).orderBy(desc(schema.devicePairings.created_at)).limit(1);
      const storedProtocol = (currentPairing?.device_info as any)?.pairing?.protocol_version ?? (historical?.device_info as any)?.pairing?.protocol_version;
      // Only a fresh request can negotiate legacy. Unknown existing approvals
      // remain protected; retries/renewals can upgrade, never downgrade v2.
      const protocolVersion = data.pairing_protocol_version === 2 || storedProtocol === 2 ? 2
        : !existingSession || storedProtocol === 1 ? 1 : 2;
      if (currentPairing && (currentPairing.device_info as any)?.pairing?.protocol_version !== protocolVersion) {
        const next = {...(currentPairing.device_info as any ?? {}),pairing:{...((currentPairing.device_info as any)?.pairing ?? {}),protocol_version:protocolVersion}};
        await pairingRepo.updateDeviceInfo(currentPairing.id,next,tx);
        currentPairing = {...currentPairing,device_info:next};
      }
      if (renewalRequestId) {
        const [previousRequest] = await tx
          .select({ id: schema.devicePairings.id })
          .from(schema.devicePairings)
          .where(and(
            eq(schema.devicePairings.device_id, deviceId),
            eq(schema.devicePairings.renewal_request_id, renewalRequestId)
          ))
          .limit(1);
        if (previousRequest) {
          if (currentPairing) return { deviceId, pairing: currentPairing };
          throw new AppError({ statusCode: 409, code: 'PAIRING_RENEWAL_EXPIRED',
            message: 'This renewal completed and its code expired. Retry with a new request ID.' });
        }
      } else if (currentPairing) {
        // An initial request retry must recover the same ID and code after a lost response.
        return { deviceId, pairing: currentPairing };
      }

      await pairingRepo.retireActiveByDeviceId(deviceId, null, tx);
      const generation = (existingSession?.generation ?? 0) + 1;
      const expiresAt = new Date(Date.now() + 600_000);
      const priorCode = currentPairing?.pairing_code;
      const { pairing } = await createPairingWithRetries(
        {
          device_id: deviceId,
          expires_at: expiresAt,
          width: data.width,
          height: data.height,
          aspect_ratio: data.aspect_ratio,
          orientation: data.orientation,
          model: data.model,
          codecs: data.codecs,
          device_info: {
            ...(data.device_info ?? {}),
            ...(data.display_profile_v1 ? { display_profile_v1: data.display_profile_v1 } : {}),
            pairing: { protocol_version: protocolVersion },
          },
          renewal_request_id: renewalRequestId ?? null,
          generation,
        },
        () => {
          let code: string;
          do { code = randomInt(100000, 1000000).toString(); } while (code === priorCode);
          return code;
        },
        { mode: 'device_request', deviceId },
        tx
      );
      await tx.update(schema.devicePairingSessions)
        .set({ generation })
        .where(eq(schema.devicePairingSessions.device_id, deviceId));
      return { deviceId, pairing };
    });
  };

  const devicePairingResponse = (
    pairing: typeof schema.devicePairings.$inferSelect,
    deviceId: string,
    observedIp: string
  ) => ({
    id: pairing.id,
    device_id: deviceId,
    pairing_code: pairing.pairing_code,
    expires_at: pairing.expires_at.toISOString(),
    expires_in: 600,
    generation: pairing.generation ?? undefined,
    server_time: new Date().toISOString(),
    connected: true,
    observed_ip: observedIp,
    specs: {
      width: pairing.width ?? null,
      height: pairing.height ?? null,
      aspect_ratio: pairing.aspect_ratio ?? null,
      orientation: pairing.orientation ?? null,
      model: pairing.model ?? null,
      codecs: pairing.codecs ?? null,
      device_info: pairing.device_info ?? null,
    },
  });

  const buildScreenDeviceInfo = (
    pairing: typeof schema.devicePairings.$inferSelect,
    pairingInfo: Record<string, any>
  ) => {
    const screenDeviceInfo: Record<string, any> = { ...(pairingInfo || {}) };
    delete screenDeviceInfo.pairing;
    if (pairing.model && screenDeviceInfo.model == null) screenDeviceInfo.model = pairing.model;
    if (pairing.codecs && screenDeviceInfo.codecs == null) screenDeviceInfo.codecs = pairing.codecs;
    return Object.keys(screenDeviceInfo).length > 0 ? screenDeviceInfo : null;
  };

  const validateConfirmedPairing = (pairing: typeof schema.devicePairings.$inferSelect) => {
    if (!pairing.device_id) {
      throw AppError.badRequest('Pairing is missing a device id');
    }

    const pairingInfo = (pairing.device_info || {}) as Record<string, any>;
    const pairingMeta = (pairingInfo?.pairing || {}) as Record<string, any>;
    const confirmed = pairingMeta.confirmed === true;
    const screenName =
      typeof pairingMeta.screen_name === 'string' && pairingMeta.screen_name.trim()
        ? pairingMeta.screen_name.trim()
        : null;
    const screenLocation =
      typeof pairingMeta.screen_location === 'string' && pairingMeta.screen_location.trim()
        ? pairingMeta.screen_location.trim()
        : null;

    if (!confirmed || !screenName) {
      throw AppError.conflict('Pairing not confirmed');
    }

    return {
      deviceId: pairing.device_id,
      pairingInfo,
      screenName,
      screenLocation,
    };
  };

  const findConfirmablePairing = async (pairingCode: string) => {
    const activePairing = await pairingRepo.findByCode(pairingCode);
    if (activePairing) {
      return activePairing;
    }

    const historicalPairing = await pairingRepo.findAnyByCode(pairingCode);
    if (!historicalPairing) {
      throw AppError.notFound('Invalid or expired pairing code');
    }
    if (!historicalPairing.device_id) {
      throw AppError.badRequest('Pairing missing device reference');
    }

    const latestActivePairing = await pairingRepo.findActiveByDeviceId(historicalPairing.device_id);
    if (latestActivePairing && latestActivePairing.id !== historicalPairing.id) {
      throw AppError.conflict('This recovery code has been superseded. Generate or use the latest recovery code.');
    }
    if (historicalPairing.used) {
      throw AppError.conflict('This pairing code is no longer active. Generate a fresh recovery code and try again.');
    }

    throw AppError.notFound('Invalid or expired pairing code');
  };

  const buildPairingState = (pairing: any | null) => {
    if (!pairing) return null;
    const pairingInfo = (pairing.device_info || {}) as Record<string, any>;
    const pairingMeta = (pairingInfo?.pairing || {}) as Record<string, any>;
    const confirmed = pairingMeta.confirmed === true;
    const mode =
      typeof pairingMeta.mode === 'string' && pairingMeta.mode.trim().length > 0
        ? pairingMeta.mode.trim()
        : null;

    return {
      id: pairing.id,
      pairing_code:
        typeof pairing.pairing_code === 'string' && pairing.pairing_code.trim().length > 0
          ? pairing.pairing_code.trim()
          : null,
      created_at: pairing.created_at?.toISOString?.() ?? pairing.created_at,
      expires_at: pairing.expires_at?.toISOString?.() ?? pairing.expires_at,
      generation: pairing.generation ?? null,
      confirmed,
      mode,
      confirmed_at:
        typeof pairingMeta.confirmed_at === 'string' && pairingMeta.confirmed_at.trim().length > 0
          ? pairingMeta.confirmed_at
          : null,
      screen_name:
        typeof pairingMeta.screen_name === 'string' && pairingMeta.screen_name.trim().length > 0
          ? pairingMeta.screen_name.trim()
          : null,
      screen_location:
        typeof pairingMeta.screen_location === 'string' && pairingMeta.screen_location.trim().length > 0
          ? pairingMeta.screen_location.trim()
          : null,
    };
  };

  const buildRecoveryDiagnostics = async (deviceId: string) => {
    const screen = await screenRepo.findById(deviceId);
    const activePairing = await pairingRepo.findActiveByDeviceId(deviceId);
    const latestCertificate = await certificateRepo.findLatestByDeviceId(deviceId);
    const now = Date.now();

    let authState:
      | 'VALID'
      | 'MISSING_CERTIFICATE'
      | 'EXPIRED_CERTIFICATE'
      | 'REVOKED_CERTIFICATE'
      | 'SCREEN_NOT_REGISTERED' = 'VALID';
    let authReason = 'Device credentials are valid.';

    if (!screen) {
      authState = 'SCREEN_NOT_REGISTERED';
      authReason = 'The screen row does not exist for this device.';
    } else if (!latestCertificate) {
      authState = 'MISSING_CERTIFICATE';
      authReason = 'No device certificate exists for this screen.';
    } else if (latestCertificate.is_revoked || latestCertificate.revoked_at) {
      authState = 'REVOKED_CERTIFICATE';
      authReason = 'The latest device certificate has been revoked.';
    } else if (latestCertificate.expires_at && latestCertificate.expires_at.getTime() <= now) {
      authState = 'EXPIRED_CERTIFICATE';
      authReason = 'The latest device certificate has expired.';
    }

    const activePairingState = buildPairingState(activePairing);
    const recommendedAction =
      authState === 'SCREEN_NOT_REGISTERED'
        ? 'FRESH_PAIRING_REQUIRED'
        : activePairingState?.mode === 'RECOVERY'
        ? 'COMPLETE_RECOVERY'
        : authState === 'VALID'
        ? 'NO_ACTION_REQUIRED'
        : 'RECOVER_IN_PLACE';

    return {
      device_id: deviceId,
      screen: screen
        ? {
            id: screen.id,
            name: screen.name,
            status: screen.status,
          }
        : null,
      active_pairing: activePairingState,
      certificate: latestCertificate
        ? {
            id: latestCertificate.id,
            serial: latestCertificate.serial,
            expires_at: latestCertificate.expires_at?.toISOString?.() ?? latestCertificate.expires_at,
            revoked_at: latestCertificate.revoked_at?.toISOString?.() ?? latestCertificate.revoked_at ?? null,
            is_revoked: latestCertificate.is_revoked,
          }
        : null,
      recovery: {
        auth_state: authState,
        reason: authReason,
        recommended_action: recommendedAction,
      },
    };
  };

  const issuePairingCode = async (deviceId: string, expiresIn: number) => {
    return db.transaction(async (tx) => {
      await lockPairingDevice(tx, deviceId);
      const existingScreen = await screenRepo.findById(deviceId, tx);
      const [prior] = await tx.select({device_info:schema.devicePairings.device_info}).from(schema.devicePairings).where(eq(schema.devicePairings.device_id,deviceId)).orderBy(desc(schema.devicePairings.created_at)).limit(1);
      const [boundReceipt] = await tx.select({device_id:schema.devicePairingCompletions.device_id}).from(schema.devicePairingCompletions).where(eq(schema.devicePairingCompletions.device_id,deviceId)).limit(1);
      const priorProtocol = (prior?.device_info as any)?.pairing?.protocol_version;
      const protocolVersion = boundReceipt || priorProtocol === 2 ? 2 : priorProtocol === 1 || existingScreen ? 1 : 2;
      const priorCode = (await pairingRepo.findActiveByDeviceId(deviceId, tx))?.pairing_code;
      const retiredPairings = await pairingRepo.retireActiveByDeviceId(deviceId, null, tx);
      const [session] = await tx.select().from(schema.devicePairingSessions)
        .where(eq(schema.devicePairingSessions.device_id, deviceId)).limit(1);
      const generation = session && !session.revoked_at ? session.generation + 1 : null;
      const expiresAt = new Date(Date.now() + expiresIn * 1000);
      const { pairing, pairingCode } = await createPairingWithRetries(
        { device_id: deviceId, expires_at: expiresAt, generation, device_info:{pairing:{protocol_version:protocolVersion}} },
        () => {
          let code: string;
          do { code = randomBytes(3).toString('hex').toUpperCase(); } while (code === priorCode);
          return code;
        },
        { mode: 'recovery', deviceId },
        tx
      );
      if (generation !== null) {
        await tx.update(schema.devicePairingSessions).set({ generation })
          .where(eq(schema.devicePairingSessions.device_id, deviceId));
      }
      return {
        pairing,
        retired_pairing_count: retiredPairings.length,
        pairing_code: pairingCode,
        expires_at: expiresAt.toISOString(),
        expires_in: expiresIn,
        recovery: {
          mode: existingScreen ? 'RECOVERY' : 'PAIRING',
          recommended_action: existingScreen ? 'CONFIRM_RECOVERY' : 'CONFIRM_PAIRING',
        },
      };
    });
  };

  // Generate pairing code
  fastify.post<{ Body: typeof generatePairingCodeSchema._type }>(
    apiEndpoints.devicePairing.generate,
    {
      schema: {
        description: 'Generate pairing code for device (admin only)',
        tags: ['Device Pairing'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);

        if (!ability.can('create', 'DevicePairing')) {
          throw AppError.forbidden('Forbidden');
        }

        const data = generatePairingCodeSchema.parse(request.body);
        const responseBody = await issuePairingCode(data.device_id, data.expires_in);

        logger.info(
          {
            deviceId: data.device_id,
            expiresAt: responseBody.expires_at,
            retiredPairingCount: responseBody.retired_pairing_count,
          },
          'Pairing code generated'
        );

        return reply.status(CREATED).send({
          id: responseBody.pairing.id,
          pairing_code: responseBody.pairing_code,
          expires_at: responseBody.expires_at,
          expires_in: responseBody.expires_in,
          recovery: responseBody.recovery,
        });
      } catch (error) {
        logger.error(error, 'Generate pairing code error');
        return respondWithError(reply, error);
      }
    }
  );

  // Check device pairing status (no auth)
  fastify.get<{ Querystring: typeof pairingStatusQuerySchema._type }>(
    apiEndpoints.devicePairing.status,
    {
      schema: {
        description: 'Check if a device is already paired',
        tags: ['Device Pairing'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const query = pairingStatusQuerySchema.parse(request.query);
        const diagnostics = await buildRecoveryDiagnostics(query.device_id);
        const confirmed = diagnostics.active_pairing?.confirmed === true;
        const credential = credentialFrom(request);
        const [session] = await db.select().from(schema.devicePairingSessions).where(eq(schema.devicePairingSessions.device_id,query.device_id)).limit(1);
        let mayReadCode = credential.success && Boolean(session && credentialMatches(credential.data,session.credential_hash));
        if (!mayReadCode && (request.headers['x-device-serial'] || request.headers['x-device-signature'])) {
          await authenticateDeviceOrThrow(request,query.device_id,{requireSignature:true,allowUserToken:false});
          mayReadCode = true;
        }
        // A UUID is an identifier, never the secret needed to discover an OTP.
        // Public diagnostics remain usable without disclosing the approval code.
        const activePairing = diagnostics.active_pairing ? {...diagnostics.active_pairing} : null;
        if (activePairing && !mayReadCode) delete (activePairing as Partial<typeof activePairing>).pairing_code;

        return reply.send({
          device_id: query.device_id,
          time_health:await getRuntimeTimeHealth(),
          paired: Boolean(diagnostics.screen) || confirmed,
          confirmed,
          active_pairing: activePairing,
          screen: diagnostics.screen,
          diagnostics: diagnostics.recovery,
          certificate: diagnostics.certificate,
          server_time: new Date().toISOString(),
        });
      } catch (error) {
        logger.error(error, 'Device pairing status error');
        return respondWithError(reply, error);
      }
    }
  );

  // Device-initiated pairing request (no auth)
  fastify.post<{ Body: typeof requestPairingSchema._type }>(
    apiEndpoints.devicePairing.request,
    {
      schema: {
        description: 'Request a pairing code from device after connectivity check',
        tags: ['Device Pairing'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        // Reaching this endpoint over LAN implies connectivity; record observed IP for debugging
        const data = requestPairingSchema.parse(request.body);
        if (data.pairing_credential) {
          const { deviceId, pairing } = await issueCredentialPairing(data, data.pairing_credential);
          logger.info({ deviceId, pairingId: pairing.id, ip: request.ip }, 'Device pairing session requested');
          return reply.status(CREATED).send(devicePairingResponse(pairing, deviceId, request.ip));
        }
        const deviceId = randomUUID();
        const expiresAt = new Date(Date.now() + data.expires_in * 1000);

        const { pairing, pairingCode } = await createPairingWithRetries(
          {
            device_id: deviceId,
            expires_at: expiresAt,
            width: data.width,
            height: data.height,
            aspect_ratio: data.aspect_ratio,
            orientation: data.orientation,
            model: data.model,
            codecs: data.codecs,
            device_info: {
              ...(data.device_info ?? {}),
              ...(data.display_profile_v1 ? { display_profile_v1: data.display_profile_v1 } : {}),
            },
          },
          () => randomInt(100000, 1000000).toString(),
          {
            mode: 'device_request',
            deviceId,
          }
        );

        logger.info(
          { deviceId, pairingId: pairing.id, expiresAt, ip: request.ip, label: data.device_label },
          'Device pairing requested'
        );

        return reply.status(CREATED).send({
          id: pairing.id,
          device_id: deviceId,
          pairing_code: pairingCode,
          expires_at: expiresAt.toISOString(),
          expires_in: data.expires_in,
          server_time: new Date().toISOString(),
          connected: true,
          observed_ip: request.ip,
          specs: {
            width: pairing.width ?? null,
            height: pairing.height ?? null,
            aspect_ratio: pairing.aspect_ratio ?? null,
            orientation: pairing.orientation ?? null,
            model: pairing.model ?? null,
            codecs: pairing.codecs ?? null,
            device_info: pairing.device_info ?? null,
          },
        });
      } catch (error) {
        logger.error(error, 'Device pairing request error');
        return respondWithError(reply, error);
      }
    }
  );

  fastify.post<{ Body: z.infer<typeof renewPairingSchema> }>(
    apiEndpoints.devicePairing.renew,
    { schema: { description: 'Renew an unpaired device code without changing device identity', tags: ['Device Pairing'] } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const data = renewPairingSchema.parse(request.body);
        const { deviceId, pairing } = await issueCredentialPairing(
          data,
          data.pairing_credential,
          data.renewal_request_id,
          data.device_id
        );
        logger.info({ deviceId, pairingId: pairing.id, generation: pairing.generation }, 'Device pairing code renewed');
        return reply.status(CREATED).send(devicePairingResponse(pairing, deviceId, request.ip));
      } catch (error) {
        logger.error(error, 'Device pairing renewal error');
        return respondWithError(reply, error);
      }
    }
  );

  // Complete pairing (device endpoint - no auth required)
  fastify.post<{ Body: typeof completePairingSchema._type }>(
    apiEndpoints.devicePairing.complete,
    {
      schema: {
        description: 'Complete device pairing with CSR',
        tags: ['Device Pairing'],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        if (config.NODE_ENV === 'development' && request.body && typeof request.body === 'object') {
          const rawBody = request.body as Record<string, unknown>;
          if ('pairingCode' in rawBody && !('pairing_code' in rawBody)) {
            logger.warn({ keys: Object.keys(rawBody) }, 'Possible schema mismatch: pairingCode used instead of pairing_code');
          }
          if (typeof rawBody.csr === 'string') {
            const trimmed = rawBody.csr.trim();
            if (!trimmed.startsWith('-----BEGIN CERTIFICATE REQUEST-----') && looksBase64(trimmed)) {
              logger.warn('CSR appears to be base64 without PEM header/footer');
            }
          }
        }
        const data = completePairingSchema.parse(request.body);

        const resume=data.device_id&&data.completion_request_id&&data.pairing_credential?{deviceId:data.device_id,requestId:data.completion_request_id,credential:data.pairing_credential,csr:data.csr}:undefined;
        if(resume){const prior=await db.transaction(async tx=>{await lockPairingDevice(tx,resume.deviceId);return findPairingCompletion(tx,resume);});if(prior)return reply.status(CREATED).send(prior);}
        // Find the original approval only for the first completion. A replay
        // is addressed by the bound receipt above, never by reusable OTP state.
        const pairing = await pairingRepo.findByCode(data.pairing_code);
        if (!pairing) {
          throw AppError.notFound('Invalid or expired pairing code',resume?{reason:'PAIRING_COMPLETION_UNAVAILABLE'}:undefined);
        }
        const { deviceId } = validateConfirmedPairing(pairing);
        if(resume&&resume.deviceId!==deviceId)throw AppError.conflict('Completion device identity mismatch',{reason:'PAIRING_COMPLETION_CONFLICT'});

        const csr = data.csr.trim();
        if (!csr.startsWith('-----BEGIN CERTIFICATE REQUEST-----') || !csr.endsWith('-----END CERTIFICATE REQUEST-----')) {
          throw AppError.badRequest('Invalid CSR format');
        }
        let csrDetails: ReturnType<typeof extractDeviceAuthPublicKeyFromCsr>;
        try {
          csrDetails = extractDeviceAuthPublicKeyFromCsr(csr);
          if (csrDetails.subjectCommonName.toLowerCase() !== deviceId.toLowerCase()) {
            throw AppError.conflict('CSR deviceId does not match pairing deviceId');
          }
          recordPairingCsrValidation('accepted', 'valid');
        } catch (error) {
          recordPairingCsrValidation('rejected', classifyPairingCsrValidationFailure(error));
          throw error;
        }

        let caCert: string;
        let caKey: string;
        try {
          caCert = await readFile(config.CA_CERT_PATH, 'utf8');
        } catch (err: any) {
          if (err?.code === 'ENOENT') {
            throw AppError.caCertMissing(`CA certificate not found at ${config.CA_CERT_PATH}`);
          }
          throw err;
        }
        try {
          caKey = await readFile(config.CA_KEY_PATH, 'utf8');
        } catch (err: any) {
          if (err?.code === 'ENOENT') {
            throw AppError.caKeyMissing(`CA private key not found at ${config.CA_KEY_PATH}`);
          }
          throw err;
        }
        const issuer=new X509Certificate(caCert),issuerTimeError=Date.parse(issuer.validFrom)>Date.now()?'pairing_ca_not_yet_valid':Date.parse(issuer.validTo)<=Date.now()?'pairing_ca_expired':null;
        if(issuerTimeError){assertCertificateTimeCertain(issuerTimeError);throw new AppError({statusCode:503,code:'CA_CERTIFICATE_TIME_INVALID',message:'The device issuing CA is outside its verified validity window.'});}
        const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
        const issuedCertificate = issueDeviceCertificateFromCsr({
          csrPem: csr,
          caCertPem: caCert,
          caKeyPem: caKey,
          notAfter: expiresAt,
        });
        const certificatePem = issuedCertificate.certificatePem;
        const deviceSerial = issuedCertificate.serialNumber;

        const racedCompletion=await db.transaction(async (tx) => {
          await lockPairingDevice(tx, deviceId);
          assertSiteTimeHealthy();await assertDatabaseTimeHealthy(tx);
          if(resume){const prior=await findPairingCompletion(tx,resume);if(prior)return prior;}
          const currentPairing = await pairingRepo.findActiveById(pairing.id, tx);
          if (!currentPairing) {
            throw AppError.conflict('This pairing code is no longer active. Generate a fresh pairing code and try again.');
          }

          const { deviceId: currentDeviceId, pairingInfo, screenName, screenLocation } =
            validateConfirmedPairing(currentPairing);

          const [session] = await tx.select().from(schema.devicePairingSessions).where(eq(schema.devicePairingSessions.device_id,currentDeviceId)).limit(1);
          const headerCredential = credentialFrom(request);
          const credential = resume?.credential ?? (headerCredential.success ? headerCredential.data : undefined);
          if (resume && headerCredential.success && headerCredential.data !== resume.credential) throw AppError.forbidden('Pairing credential mismatch',{reason:'PAIRING_CREDENTIAL_INVALID'});
          const bound = Boolean(session && credential && credentialMatches(credential,session.credential_hash));
          const protocolVersion = (pairingInfo.pairing as any)?.protocol_version;
          const legacyOneShot = protocolVersion === 1 && (pairingInfo.pairing as any)?.mode === 'PAIRING' && !resume && !headerCredential.success;
          let legacyKeyRecovery = false;
          if (!bound && !resume && !headerCredential.success && protocolVersion === 1 && (pairingInfo.pairing as any)?.mode === 'RECOVERY') {
            // Legacy valid-key recovery cannot create a new binder or replace
            // the key: authenticate its current serial and require the same CSR key.
            await authenticateDeviceOrThrow(request,currentDeviceId,{requireSignature:true,allowUserToken:false});
            const certificateId=request.device?.certificateId;
            const [certificate]=certificateId ? await tx.select().from(schema.deviceCertificates).where(eq(schema.deviceCertificates.id,certificateId)).limit(1) : [];
            if (!certificate?.public_key_pem || certificate.is_revoked || certificate.revoked_at || certificate.expires_at.getTime()<=Date.now() || publicKeyDigest(certificate.public_key_pem)!==publicKeyDigest(csrDetails.publicKeyPem)) throw AppError.forbidden('Legacy recovery requires the existing valid device key',{reason:'PAIRING_RECOVERY_PROOF_INVALID'});
            legacyKeyRecovery = true;
          }
          if (session && protocolVersion !== 1 && !resume) throw AppError.forbidden('Bound completion protocol required',{reason:'PAIRING_COMPLETION_PROTOCOL_REQUIRED'});
          if (!bound && !legacyOneShot && !legacyKeyRecovery && (session || (pairingInfo.pairing as any)?.mode === 'RECOVERY')) {
            // Legacy migration may establish a fresh binder only under a new
            // approved recovery, the current valid key, and a request-bound CSR.
            if (!resume || (pairingInfo.pairing as any)?.mode !== 'RECOVERY') throw AppError.forbidden('Protected pairing credential required',{reason:'PAIRING_CREDENTIAL_INVALID'});
            await authenticateDeviceOrThrow(request,currentDeviceId,{requireSignature:true,allowUserToken:false});
            const certificateId = request.device?.certificateId;
            if (!certificateId) throw AppError.unauthorized('Existing signed device identity required');
            const [certificate] = await tx.select().from(schema.deviceCertificates).where(eq(schema.deviceCertificates.id,certificateId)).limit(1);
            const keyHash = publicKeyDigest(csrDetails.publicKeyPem);
            const expectedBinding = createHash('sha256').update(JSON.stringify([currentDeviceId,resume.requestId,createHash('sha256').update(resume.credential).digest('hex'),keyHash])).digest('hex');
            const suppliedBinding = (request.query as Record<string,unknown>)?.recovery_binding;
            if (!certificate?.public_key_pem || certificate.is_revoked || certificate.revoked_at || !certificate.expires_at || certificate.expires_at.getTime()<=Date.now() || publicKeyDigest(certificate.public_key_pem)!==keyHash || suppliedBinding!==expectedBinding) throw AppError.forbidden('Recovery must bind the current device key and exact completion request',{reason:'PAIRING_RECOVERY_PROOF_INVALID'});
            const hash = createHash('sha256').update(resume.credential,'hex').digest('hex');
            if (session) await tx.update(schema.devicePairingSessions).set({credential_hash:hash}).where(eq(schema.devicePairingSessions.device_id,currentDeviceId));
            else await tx.insert(schema.devicePairingSessions).values({device_id:currentDeviceId,credential_hash:hash});
          }

          const consumedPairing = await pairingRepo.markAsUsedIfActive(currentPairing.id, tx);
          if (!consumedPairing) {
            throw AppError.conflict('This pairing code is no longer active. Generate a fresh pairing code and try again.');
          }
          await tx.update(schema.devicePairingSessions)
            .set({ revoked_at: new Date() })
            .where(eq(schema.devicePairingSessions.device_id, currentDeviceId));

          await certificateRepo.revokeByDeviceId(currentDeviceId, tx);
          await certificateRepo.create(
            {
              device_id: currentDeviceId,
              certificate: certificatePem,
              private_key: '',
              serial: deviceSerial,
              expires_at: expiresAt,
              public_key_pem: csrDetails.publicKeyPem,
              auth_version: 'signature_v1',
            },
            tx
          );

          const existingScreen = await screenRepo.findById(currentDeviceId, tx);
          const screenDeviceInfo = buildScreenDeviceInfo(currentPairing, pairingInfo);
          if (!existingScreen) {
            await screenRepo.create(
              {
                id: currentDeviceId,
                name: screenName,
                location: screenLocation ?? undefined,
                aspect_ratio: currentPairing.aspect_ratio ?? null,
                width: currentPairing.width ?? null,
                height: currentPairing.height ?? null,
                orientation: currentPairing.orientation ?? null,
                device_info: screenDeviceInfo,
              },
              tx
            );
          } else {
            await screenRepo.update(
              currentDeviceId,
              {
                name: screenName,
                location: screenLocation ?? existingScreen.location ?? undefined,
                aspect_ratio: currentPairing.aspect_ratio ?? existingScreen.aspect_ratio ?? null,
                width: currentPairing.width ?? existingScreen.width ?? null,
                height: currentPairing.height ?? existingScreen.height ?? null,
                orientation: currentPairing.orientation ?? existingScreen.orientation ?? null,
                device_info:
                  screenDeviceInfo != null
                    ? {
                        ...((existingScreen.device_info as Record<string, any> | null) ?? {}),
                        ...screenDeviceInfo,
                      }
                    : existingScreen.device_info ?? null,
              },
              tx
            );
          }
          if(resume)await savePairingCompletion(tx,resume,{pairingId:pairing.id,serial:deviceSerial,caCertificate:caCert});
          return null;
        });
        if(racedCompletion)return reply.status(CREATED).send(racedCompletion);

        const pairingProfile = (pairing.device_info as Record<string, unknown> | null)?.display_profile_v1;
        const parsedPairingProfile = displayProfileV1Schema.safeParse(pairingProfile);
        if (parsedPairingProfile.success) {
          await recordDisplayProfile(deviceId, parsedPairingProfile.data).catch(error=>logger.warn({error,deviceId},'Pairing committed; display profile reporting will retry on heartbeat'));
        }

        logger.info(
          {
            deviceId,
            pairingId: pairing.id,
            certificateSerial: redactOperationalIdentifier(deviceSerial),
          },
          'Device pairing completed'
        );

        return reply.status(CREATED).send({
          success: true,
          ...(resume?{completion_request_id:resume.requestId}:{}),
          message: 'Device pairing completed. Certificate issued.',
          device_id: deviceId,
          certificate: certificatePem,
          ca_certificate: caCert,
          fingerprint: deviceSerial,
          expires_at: expiresAt.toISOString(),
        });
      } catch (error) {
        logger.error(error, 'Complete pairing error');
        return respondWithError(reply, error);
      }
    }
  );

  // Confirm pairing (admin)
  fastify.post<{ Body: typeof confirmPairingSchema._type }>(
    apiEndpoints.devicePairing.confirm,
    {
      schema: {
        description: 'Confirm pairing code (admin only)',
        tags: ['Device Pairing'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);

        if (!ability.can('create', 'Screen')) {
          throw AppError.forbidden('Forbidden');
        }

        const data = confirmPairingSchema.parse(request.body);

        const pairing = await findConfirmablePairing(data.pairing_code);
        if (!pairing.device_id) {
          throw AppError.badRequest('Pairing missing device reference');
        }
        const updatedInfo = await db.transaction(async (tx) => {
          await lockPairingDevice(tx, pairing.device_id!);
          const current = await pairingRepo.findActiveById(pairing.id, tx);
          const latest = await pairingRepo.findActiveByDeviceId(pairing.device_id!, tx);
          if (!current || !latest || latest.id !== pairing.id) {
            throw AppError.conflict('This pairing code has been superseded or expired. Use the latest code.');
          }
          const existing = await screenRepo.findById(pairing.device_id!, tx);
          const pairingInfo = (current.device_info || {}) as Record<string, any>;
          const nextInfo = {
            ...pairingInfo,
            pairing: {
              ...(pairingInfo as any)?.pairing,
              confirmed: true,
              confirmed_at: new Date().toISOString(),
              mode: existing ? 'RECOVERY' : 'PAIRING',
              screen_name: data.name,
              screen_location: data.location ?? null,
            },
          };
          await pairingRepo.updateDeviceInfo(current.id, nextInfo, tx);
          return nextInfo;
        });

        logger.info({ pairingId: pairing.id, deviceId: pairing.device_id }, 'Pairing confirmed; awaiting device completion');

        return reply.status(OK).send({
          message: 'Pairing confirmed. Awaiting device completion.',
          pairing: {
            id: pairing.id,
            device_id: pairing.device_id,
            pairing_code: pairing.pairing_code,
            expires_at: pairing.expires_at?.toISOString?.() ?? pairing.expires_at,
            confirmed_at: (updatedInfo as any).pairing?.confirmed_at,
          },
          recovery: {
            mode: (updatedInfo as any).pairing?.mode,
            recommended_action:
              (updatedInfo as any).pairing?.mode === 'RECOVERY' ? 'WAIT_FOR_DEVICE_RECOVERY_COMPLETE' : 'WAIT_FOR_DEVICE_COMPLETE',
          },
        });
      } catch (error) {
        logger.error(error, 'Confirm pairing error');
        return respondWithError(reply, error);
      }
    }
  );

  fastify.get<{ Params: { deviceId: string } }>(
    apiEndpoints.devicePairing.recovery,
    {
      schema: {
        description: 'Get recovery diagnostics for an existing device/screen (admin only)',
        tags: ['Device Pairing'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);

        if (!ability.can('read', 'Screen')) {
          throw AppError.forbidden('Forbidden');
        }

        const deviceId = z.string().uuid().parse((request.params as any).deviceId);
        const diagnostics = await buildRecoveryDiagnostics(deviceId);
        return reply.send(diagnostics);
      } catch (error) {
        logger.error(error, 'Get device recovery diagnostics error');
        return respondWithError(reply, error);
      }
    }
  );

  fastify.post<{ Params: { deviceId: string }; Body: { expires_in?: number } }>(
    apiEndpoints.devicePairing.startRecovery,
    {
      schema: {
        description: 'Start credential recovery for an existing screen/device (admin only)',
        tags: ['Device Pairing'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);

        if (!ability.can('create', 'DevicePairing')) {
          throw AppError.forbidden('Forbidden');
        }

        const deviceId = z.string().uuid().parse((request.params as any).deviceId);
        const screen = await screenRepo.findById(deviceId);
        if (!screen) {
          throw AppError.notFound('Screen not found');
        }

        const expiresIn = z
          .object({ expires_in: z.number().int().positive().default(900) })
          .parse(request.body ?? {}).expires_in;

        const responseBody = await issuePairingCode(deviceId, expiresIn);
        const diagnostics = await buildRecoveryDiagnostics(deviceId);

        logger.info({ deviceId, pairingId: responseBody.pairing.id }, 'Recovery pairing code generated');

        return reply.status(CREATED).send({
          id: responseBody.pairing.id,
          pairing_code: responseBody.pairing_code,
          expires_at: responseBody.expires_at,
          expires_in: responseBody.expires_in,
          recovery: {
            ...responseBody.recovery,
            device_id: deviceId,
            screen: diagnostics.screen,
          },
          diagnostics: diagnostics.recovery,
          certificate: diagnostics.certificate,
        });
      } catch (error) {
        logger.error(error, 'Start device recovery error');
        return respondWithError(reply, error);
      }
    }
  );

  fastify.get<{ Querystring: { limit?: number } }>(
    apiEndpoints.devicePairing.orphans,
    {
      schema: {
        description: 'Detect device pairing records that reference missing screen rows (admin only)',
        tags: ['Device Pairing'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);
        if (!ability.can('read', 'DevicePairing')) {
          throw AppError.forbidden('Forbidden');
        }

        const limit = (request.query as any).limit ? Number.parseInt((request.query as any).limit as string, 10) : undefined;
        const report = await detectDevicePairingOrphans({ limit });
        return reply.send({
          ...report,
          server_identity: getServerIdentity(),
        });
      } catch (error) {
        logger.error(error, 'List device pairing orphans error');
        return respondWithError(reply, error);
      }
    }
  );

  fastify.post<{ Params: { deviceId: string }; Body: { reason?: string; note?: string } }>(
    apiEndpoints.devicePairing.revoke,
    {
      schema: {
        description: 'Revoke active pairing credentials for an existing screen/device (admin only)',
        tags: ['Device Pairing'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);
        if (
          !ability.can('manage', 'DevicePairing') &&
          !ability.can('delete', 'Screen') &&
          !ability.can('manage', 'all')
        ) {
          throw AppError.forbidden('Forbidden');
        }

        const deviceId = z.string().uuid().parse((request.params as any).deviceId);
        const body = revokePairingSchema.parse(request.body ?? {});
        const { screen, revokedCertificates, invalidatedPairings } = await db.transaction(async (tx) => {
          await lockPairingDevice(tx, deviceId);
          const now = new Date();
          const [screen] = await tx
            .select({ id: schema.screens.id, name: schema.screens.name })
            .from(schema.screens)
            .where(eq(schema.screens.id, deviceId))
            .limit(1);
          const revokedCertificates = await tx
            .update(schema.deviceCertificates)
            .set({ is_revoked: true, revoked_at: now })
            .where(and(
              eq(schema.deviceCertificates.screen_id, deviceId),
              eq(schema.deviceCertificates.is_revoked, false)
            ))
            .returning({ id: schema.deviceCertificates.id });
          const invalidatedPairings = await tx
            .update(schema.devicePairings)
            .set({ used: true, used_at: now, expires_at: now, retired_reason: 'REVOKED' })
            .where(and(
              eq(schema.devicePairings.device_id, deviceId),
              eq(schema.devicePairings.used, false)
            ))
            .returning({ id: schema.devicePairings.id });
          await tx.update(schema.devicePairingSessions)
            .set({ revoked_at: now })
            .where(eq(schema.devicePairingSessions.device_id, deviceId));
          await tx.insert(schema.auditLogs).values({
            user_id: payload.sub,
            action: 'DEVICE_PAIRING_REVOKE',
            entity_type: 'DEVICE_PAIRING',
            entity_id: deviceId,
            ip_address: request.ip,
          });
          return { screen, revokedCertificates, invalidatedPairings };
        });

        logger.warn(
          {
            deviceId,
            reason: body.reason,
            noteProvided: Boolean(body.note),
            revokedCertificates: revokedCertificates.length,
            invalidatedPairings: invalidatedPairings.length,
          },
          'Device pairing revoked by admin'
        );

        return reply.status(OK).send({
          device_id: deviceId,
          screen: screen ? { id: screen.id, name: screen.name } : null,
          status: revokedCertificates.length > 0 ? 'PAIRING_REVOKED' : 'NO_ACTIVE_CREDENTIAL',
          revoked_certificates: revokedCertificates.length,
          invalidated_pairings: invalidatedPairings.length,
          recommended_action: 'PAIR_AGAIN',
          server_identity: getServerIdentity(),
        });
      } catch (error) {
        logger.error(error, 'Revoke device pairing error');
        return respondWithError(reply, error);
      }
    }
  );

  // List pairings
  fastify.get<{ Querystring: { page?: number; limit?: number } }>(
    apiEndpoints.devicePairing.list,
    {
      schema: {
        description: 'List device pairings (admin only)',
        tags: ['Device Pairing'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);

        if (!ability.can('read', 'DevicePairing')) {
          throw AppError.forbidden('Forbidden');
        }

        const { page, limit, status } = pairingListQuerySchema.parse(request.query);
        const result = await pairingRepo.list({ page, limit, status });
        const now = new Date();

        return reply.send({
          items: result.items.map((p) => ({
            recovery: (() => {
              const info = (p.device_info || {}) as Record<string, any>;
              const pairingMeta = (info?.pairing || {}) as Record<string, any>;
              return {
                mode:
                  typeof pairingMeta.mode === 'string' && pairingMeta.mode.trim().length > 0
                    ? pairingMeta.mode.trim()
                    : null,
                recommended_action:
                  typeof pairingMeta.mode === 'string' && pairingMeta.mode.trim() === 'RECOVERY'
                    ? 'WAIT_FOR_DEVICE_RECOVERY_COMPLETE'
                    : 'WAIT_FOR_DEVICE_COMPLETE',
              };
            })(),
            id: p.id,
            device_id: p.device_id,
            pairing_code: p.pairing_code,
            used: p.used,
            // Keep the legacy booleans for existing clients, while giving the
            // operator a deterministic state that does not require each UI to
            // infer expiry differently.
            status: p.retired_reason === 'SUPERSEDED' || p.retired_reason === 'MIGRATION_SUPERSEDED'
              ? 'SUPERSEDED'
              : p.retired_reason === 'REVOKED'
                ? 'REVOKED'
                : p.retired_reason === 'EXPIRED' || (!p.used && p.expires_at.getTime() <= now.getTime())
                  ? 'EXPIRED'
                  : p.used ? 'USED' : 'PENDING',
            retired_reason: p.retired_reason,
            used_at: p.used_at?.toISOString() || null,
            expires_at: p.expires_at.toISOString(),
            created_at: p.created_at.toISOString(),
            specs: {
              width: (p as any).width ?? null,
              height: (p as any).height ?? null,
              aspect_ratio: (p as any).aspect_ratio ?? null,
              orientation: (p as any).orientation ?? null,
              model: (p as any).model ?? null,
              codecs: (p as any).codecs ?? null,
              device_info: (p as any).device_info ?? null,
            },
          })),
          pagination: {
            page: result.page,
            limit: result.limit,
            total: result.total,
          },
        });
      } catch (error) {
        logger.error(error, 'List pairings error');
        return respondWithError(reply, error);
      }
    }
  );
}

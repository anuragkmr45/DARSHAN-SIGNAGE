import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';

vi.mock('@/db', async () => ({
  schema: await vi.importActual('@/db/schema'),
  getDatabase: () => ({}),
}));
vi.mock('@/services/site-time-health', () => { throw new Error('Unexpected site-time dependency'); });
vi.mock('@/services/database-time-health', () => { throw new Error('Unexpected DB clock gate'); });

import { devicePairingRoutes } from './device-pairing';
import { toAppError } from '@/utils/errors';
import { formatErrorResponse } from '@/utils/app-error';

describe('pairing routes validate requests without protected time configuration', () => {
  it.each([
    '/api/v1/device-pairing/request',
    '/api/v1/device-pairing/generate',
    '/api/v1/device-pairing/renew',
    '/api/v1/device-pairing/confirm',
    '/api/v1/device-pairing/complete',
    '/api/v1/device-pairing/recovery/11111111-1111-4111-8111-111111111111',
  ])('keeps input/auth validation without invoking a time gate: %s', async url => {
    const server = Fastify();
    server.setErrorHandler((error, _request, reply) => {
      const safe = toAppError(error);
      reply.code(safe.statusCode).send(formatErrorResponse(safe));
    });
    await server.register(devicePairingRoutes);
    try {
      const payload = url.endsWith('/request') ? { width: 0 } : {};
      const response = await server.inject({ method: 'POST', url, payload });
      expect(response.statusCode, response.body).toBeGreaterThanOrEqual(400);
      expect(response.statusCode, response.body).toBeLessThan(500);
      expect(response.json().error.code).not.toBe('TIME_SYNC_REQUIRED');
    } finally {
      await server.close();
    }
  });
});

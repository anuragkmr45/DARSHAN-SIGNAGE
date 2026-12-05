import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ can: vi.fn(), verify: vi.fn(), policy: vi.fn(), rows: [] as any[][],
  actor: { userId: 'actor', roleName: 'ADMIN', departmentId: 'department-a' } }));
vi.mock('@/auth/jwt', () => ({ extractTokenFromHeader: (s?: string) => s?.replace('Bearer ', ''), verifyAccessToken: mocks.verify }));
vi.mock('@/auth/mutation-authorization', () => ({ withCurrentMutationAuthorization: async (_payload: unknown, execute: (context: any) => unknown) => execute({
  actor: mocks.actor, ability: { can: mocks.can }, executor: { select: () => ({ from: () => ({ where: async () => mocks.rows.shift() ?? [] }) }) },
}) }));
vi.mock('@/db', async () => ({ schema: await import('@/db/schema'), getDatabase: vi.fn() }));
vi.mock('@/utils/settings', () => ({ getPasswordPolicy: mocks.policy }));
import { registerUserPasswordPolicy } from './user-password-policy';
describe('authorized account password policy route', () => {
  beforeEach(() => {
    mocks.can.mockReturnValue(true);
    mocks.verify.mockResolvedValue({ role_id: 'role', sub: 'user' });
    mocks.rows = [];
    mocks.actor = { userId: 'actor', roleName: 'ADMIN', departmentId: 'department-a' };
    mocks.policy.mockReturnValue({ min_length: 16, require_special: false, require_number: false, require_uppercase: true, require_lowercase: true });
  });
  it('requires authentication and create User permission', async () => {
    const app = Fastify(); registerUserPasswordPolicy(app);
    expect((await app.inject({ url: '/api/v1/users/password-policy' })).statusCode).toBe(401);
    mocks.can.mockReturnValue(false);
    expect((await app.inject({ url: '/api/v1/users/password-policy', headers: { authorization: 'Bearer test' } })).statusCode).toBe(403);
    await app.close();
  });
  it('returns effective password requirements only, without general security settings', async () => {
    const app = Fastify(); registerUserPasswordPolicy(app);
    const response = await app.inject({ url: '/api/v1/users/password-policy', headers: { authorization: 'Bearer test' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(mocks.policy());
    expect(response.headers['cache-control']).toBe('no-store');
    expect(mocks.can).toHaveBeenCalledWith('create', 'User');
    await app.close();
  });
  it('allows exact-target update-only reset managers without granting the create-only route', async () => {
    const app = Fastify(); registerUserPasswordPolicy(app);
    const target = { id: '10000000-0000-4000-8000-000000000001', role_id: 'operator', department_id: 'department-a', deleted_at: null };
    mocks.can.mockImplementation((action: string, record: unknown) => action === 'update' && typeof record === 'object');
    mocks.rows = [[target], [{ name: 'OPERATOR', is_system: true }]];
    const response = await app.inject({ url: `/api/v1/users/password-policy?target_user_id=${target.id}`, headers: { authorization: 'Bearer test' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(mocks.policy());
    expect((await app.inject({ url: '/api/v1/users/password-policy', headers: { authorization: 'Bearer test' } })).statusCode).toBe(403);
    await app.close();
  });
  it('rejects read-only callers and a target outside the existing reset hierarchy', async () => {
    const app = Fastify(); registerUserPasswordPolicy(app);
    const target = { id: '10000000-0000-4000-8000-000000000001', role_id: 'admin', department_id: 'department-a', deleted_at: null };
    mocks.can.mockImplementation((action: string) => action === 'read'); mocks.rows = [[target]];
    expect((await app.inject({ url: `/api/v1/users/password-policy?target_user_id=${target.id}`, headers: { authorization: 'Bearer test' } })).statusCode).toBe(403);
    mocks.can.mockImplementation((action: string) => action === 'update'); mocks.rows = [[target], [{ name: 'SUPER_ADMIN', is_system: true }]];
    expect((await app.inject({ url: `/api/v1/users/password-policy?target_user_id=${target.id}`, headers: { authorization: 'Bearer test' } })).statusCode).toBe(403);
    await app.close();
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, schema } from '@/db';
import { createServer } from '@/server';
import { generateAccessToken } from '@/auth/jwt';
import { hashPassword, verifyPassword } from '@/auth/password';
import { createSessionRepository } from '@/db/repositories/session';
import { getPasswordPolicy } from '@/utils/settings';

/** Real API and PostgreSQL, only newly minted UUID accounts/roles. No fixture
 * reseeding, reset, global policy edit, external account, or credential output. */
describe('Administrator-chosen replacement password', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let operatorRole: typeof schema.roles.$inferSelect;
  let superRole: typeof schema.roles.$inferSelect;
  const password = () => `Aa2!${randomBytes(80).toString('hex')}`.slice(0, Math.max(32, getPasswordPolicy().min_length));
  const headers = (token: string) => ({ authorization: `Bearer ${token}` });

  async function account(role: typeof schema.roles.$inferSelect, departmentId?: string) {
    const id = randomUUID(), secret = password();
    const [user] = await getDatabase().insert(schema.users).values({ id, email: `${id}@example.invalid`,
      first_name: 'Password regression', last_name: 'Disposable fixture', role_id: role.id,
      department_id: departmentId, password_hash: await hashPassword(secret), is_active: true }).returning();
    return { user, secret };
  }
  async function session(user: typeof schema.users.$inferSelect, role: typeof schema.roles.$inferSelect) {
    const auth = await generateAccessToken(user.id, user.email, role.id, role.name, user.department_id);
    await createSessionRepository().create({ user_id: user.id, access_jti: auth.jti, expires_at: auth.expiresAt });
    return auth.token;
  }
  const reset = (id: string, token: string, body: unknown) => app.inject({ method: 'POST',
    url: `/api/v1/users/${id}/reset-password`, headers: headers(token), payload: body });
  async function retained(id: string, previousHash: string, previousSessionCount: number) {
    const [row] = await getDatabase().select().from(schema.users).where(eq(schema.users.id, id));
    expect(row.password_hash === previousHash).toBe(true);
    expect((await getDatabase().select().from(schema.sessions).where(eq(schema.sessions.user_id, id))).length).toBe(previousSessionCount);
  }

  beforeAll(async () => {
    await initializeDatabase();
    app = await createServer({ startOutboxDispatcher: false, startAvailabilityMonitor: false, startAuthorityReconciliation: false });
    const roles = await getDatabase().select().from(schema.roles);
    superRole = roles.find(r => r.name === 'SUPER_ADMIN')!;
    operatorRole = roles.find(r => r.name === 'OPERATOR')!;
    if (!superRole || !operatorRole) throw Error('Existing test system roles required; no reseed permitted');
    const admin = await account(superRole);
    adminToken = await session(admin.user, superRole);
  });
  afterAll(async () => { if (app) await app.close(); await closeDatabase(); });

  it('rejects explicit empty, weak and wrong-current values without changing credentials or sessions', async () => {
    const target = await account(operatorRole);
    const oldSession = await session(target.user, operatorRole);
    const policy = getPasswordPolicy();
    const weak = policy.require_uppercase || policy.require_number || policy.require_special
      ? 'a'.repeat(Math.max(8, policy.min_length)) : 'x'.repeat(policy.min_length - 1);
    for (const body of [{ new_password: '' }, { new_password: weak }]) {
      expect((await reset(target.user.id, adminToken, body)).statusCode).toBe(422);
      await retained(target.user.id, target.user.password_hash, 1);
    }
    expect((await reset(target.user.id, adminToken, { current_password: password(), new_password: password() })).statusCode).toBe(400);
    await retained(target.user.id, target.user.password_hash, 1);
    expect((await app.inject({ url: '/api/v1/auth/me', headers: headers(oldSession) })).statusCode).toBe(200);
  });

  it('uses the chosen password, returns no credential, revokes every prior session, and rejects the old password', async () => {
    const target = await account(operatorRole);
    const priorTokens = [await session(target.user, operatorRole), await session(target.user, operatorRole)];
    const chosen = password();
    const response = await reset(target.user.id, adminToken, { new_password: chosen });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: target.user.id, email: target.user.email, message: 'Password updated successfully' });
    const [row] = await getDatabase().select().from(schema.users).where(eq(schema.users.id, target.user.id));
    expect(await verifyPassword(chosen, row.password_hash)).toBe(true);
    expect(await verifyPassword(target.secret, row.password_hash)).toBe(false);
    expect((await getDatabase().select().from(schema.sessions).where(eq(schema.sessions.user_id, target.user.id))).length).toBe(0);
    for (const token of priorTokens) expect((await app.inject({ url: '/api/v1/auth/me', headers: headers(token) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: target.user.email, password: target.secret } })).statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: target.user.email, password: chosen } });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.id).toBe(target.user.id);
  });

  it('allows an exact-target scoped update-only manager to read policy and reset without granting create or directory access', async () => {
    const db = getDatabase();
    const [department] = await db.insert(schema.departments).values({ name: `Password scope ${randomUUID()}` }).returning();
    const [otherDepartment] = await db.insert(schema.departments).values({ name: `Other password scope ${randomUUID()}` }).returning();
    const [role] = await db.insert(schema.roles).values({ id: randomUUID(), name: `RESET_QA_${randomUUID()}`, is_system: false,
      permissions: { grants: [{ action: 'update', subject: 'User', conditions: { department_id: '$user.department_id' } }] } }).returning();
    const manager = await account(role, department.id), token = await session(manager.user, role);
    const target = await account(operatorRole, department.id), outside = await account(operatorRole, otherDepartment.id);
    expect((await app.inject({ url: `/api/v1/users/password-policy?target_user_id=${target.user.id}`, headers: headers(token) })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/users/password-policy', headers: headers(token) })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/v1/users', headers: headers(token) })).statusCode).toBe(403);
    expect((await app.inject({ url: `/api/v1/users/password-policy?target_user_id=${outside.user.id}`, headers: headers(token) })).statusCode).toBe(403);
    expect((await reset(outside.user.id, token, { new_password: password() })).statusCode).toBe(403);
    await retained(outside.user.id, outside.user.password_hash, 0);
    expect((await reset(target.user.id, token, { new_password: password() })).statusCode).toBe(200);
    const protectedTarget = await account(superRole, department.id);
    expect((await app.inject({ url: `/api/v1/users/password-policy?target_user_id=${protectedTarget.user.id}`, headers: headers(token) })).statusCode).toBe(403);
    expect((await reset(protectedTarget.user.id, token, { new_password: password() })).statusCode).toBe(403);
    await retained(protectedTarget.user.id, protectedTarget.user.password_hash, 0);
  });

  it('denies read-only actors and preserves the legacy no-body backend contract', async () => {
    const [role] = await getDatabase().insert(schema.roles).values({ id: randomUUID(), name: `READ_QA_${randomUUID()}`,
      permissions: { grants: [{ action: 'read', subject: 'User' }] }, is_system: false }).returning();
    const reader = await account(role), token = await session(reader.user, role), target = await account(operatorRole);
    expect((await app.inject({ url: `/api/v1/users/password-policy?target_user_id=${target.user.id}`, headers: headers(token) })).statusCode).toBe(403);
    expect((await reset(target.user.id, token, { new_password: password() })).statusCode).toBe(403);
    await retained(target.user.id, target.user.password_hash, 0);
    const legacy = await reset(target.user.id, adminToken, undefined);
    expect(legacy.statusCode).toBe(200);
    // Retained only for old API callers; the new CMS never invokes generation.
    expect(typeof legacy.json().temp_password === 'string').toBe(true);
    const [row] = await getDatabase().select().from(schema.users).where(eq(schema.users.id, target.user.id));
    expect(await verifyPassword(legacy.json().temp_password, row.password_hash)).toBe(true);
  });
});

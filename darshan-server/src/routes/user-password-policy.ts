import type { FastifyInstance } from 'fastify';
import { subject } from '@casl/ability';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { extractTokenFromHeader, verifyAccessToken } from '@/auth/jwt';
import { withCurrentMutationAuthorization } from '@/auth/mutation-authorization';
import { schema } from '@/db';
import { canManageUserRecord } from '@/rbac/policy';
import { getPasswordPolicy } from '@/utils/settings';
import { AppError } from '@/utils/app-error';
import { respondWithError } from '@/utils/errors';
import { apiEndpoints } from '@/config/apiEndpoints';

const policyQuery = z.object({ target_user_id: z.string().uuid().optional() }).strict();

/** Expose only password requirements to account creators or an exact target's
 * currently authorized password-reset manager. This grants no directory or
 * reset permission by itself. */
export function registerUserPasswordPolicy(server: FastifyInstance) {
  server.get(apiEndpoints.users.passwordPolicy, async (request, reply) => {
    try {
      const token = extractTokenFromHeader(request.headers.authorization);
      if (!token) throw AppError.unauthorized();
      const payload = await verifyAccessToken(token);
      const query = policyQuery.parse(request.query);
      const policy = await withCurrentMutationAuthorization(payload, async ({ actor, ability, executor }) => {
        if (!query.target_user_id) {
          if (!ability.can('create', 'User')) throw AppError.forbidden();
        } else {
          const [target] = await executor.select().from(schema.users).where(eq(schema.users.id, query.target_user_id));
          if (!target || target.deleted_at) throw AppError.notFound('User not found');
          if (!ability.can('update', subject('User', target) as never)) throw AppError.forbidden();
          const [role] = await executor.select().from(schema.roles).where(eq(schema.roles.id, target.role_id));
          const global = ability.can('manage', 'User');
          // Match the existing reset-password target hierarchy exactly.
          if (!canManageUserRecord(actor, { id: target.id, roleName: role?.name ?? '', departmentId: target.department_id }) &&
            !((!role?.is_system || role?.name === 'OPERATOR') && (global || target.department_id === (actor.departmentId ?? undefined)))) {
            throw AppError.forbidden();
          }
        }
        return getPasswordPolicy();
      }, { userLock: 'share', sessionLock: 'share', additionalUserIdsToLock: query.target_user_id ? [query.target_user_id] : [] });
      reply.header('Cache-Control', 'no-store');
      return reply.send(policy);
    } catch (error) {
      return respondWithError(reply, error);
    }
  });
}

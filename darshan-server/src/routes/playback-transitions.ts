import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MutationAuthorizationContext } from '@/auth/mutation-authorization';
import { AppError } from '@/utils/app-error';
import { respondWithError } from '@/utils/errors';
import { listPlaybackTransitions, readPlaybackTransition, reconcilePlaybackTransition, type TransitionParent } from '@/services/playback-transition-operations';
import { notifyCommittedPlaybackWithdrawal } from '@/services/playback-refresh-dispatch';

type Context = MutationAuthorizationContext & { parent: TransitionParent; canReconcile: boolean };
type Authorize = (request: FastifyRequest, action: 'read' | 'reconcile', run: (context: Context) => Promise<unknown>) => Promise<unknown>;
const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().max(100).optional() });
export function registerPlaybackTransitionRoutes(fastify: FastifyInstance, base: string, authorize: Authorize) {
  const path = (request: FastifyRequest, operationId?: string) => base.replace(':id', (request.params as any).id) + (operationId ? `/${operationId}` : '');
  fastify.get(base, async (request, reply) => {
    try {
      const query = querySchema.parse(request.query);
      const cursor = query.cursor ? z.string().uuid().parse(query.cursor) : undefined;
      const result = await authorize(request, 'read', async context => {
        const result = await listPlaybackTransitions(context.executor, context.parent, query.limit, cursor);
        return { ...result, items: result.items.map(item => ({ ...item, status_resource: path(request, item.operation_id),
          allowed_actions: { reconcile: context.canReconcile ? `${path(request, item.operation_id)}/reconcile` : null } })) };
      });
      return reply.send(result);
    } catch (error) { return respondWithError(reply, error); }
  });
  fastify.get(`${base}/:operationId`, async (request, reply) => {
    try {
      const operationId = z.string().uuid().parse((request.params as any).operationId), query = querySchema.parse(request.query);
      const parsed = query.cursor ? /^g(\d+):o(\d+)$/.exec(query.cursor) : null;
      if (query.cursor && !parsed) throw AppError.badRequest('Invalid target cursor.');
      const offset = parsed ? Number(parsed[2]) : 0;
      if (!Number.isSafeInteger(offset) || offset > 1_000_000) throw AppError.badRequest('Target cursor exceeds its bounded range.');
      const result = await authorize(request, 'read', async context => {
        const result = await readPlaybackTransition(context.executor, context.parent, operationId, context.ability, query.limit, offset);
        if (parsed && Number(parsed[1]) !== result.delivery_generation) throw AppError.conflict('Delivery generation changed; refresh the first page.');
        return { ...result, allowed_actions: { reconcile: context.canReconcile ? `${path(request, operationId)}/reconcile` : null } };
      });
      return reply.send(result);
    } catch (error) { return respondWithError(reply, error); }
  });
  fastify.post(`${base}/:operationId/reconcile`, async (request, reply) => {
    try {
      const operationId = z.string().uuid().parse((request.params as any).operationId);
      const key = request.headers['idempotency-key'];
      if (typeof key !== 'string') throw AppError.badRequest('Idempotency-Key is required for delivery repair.');
      const result = await authorize(request, 'reconcile', async context => {
        if (!context.canReconcile) throw AppError.forbidden();
        return reconcilePlaybackTransition(context.executor, context.parent, operationId, key, context.actor.userId);
      });
      notifyCommittedPlaybackWithdrawal(fastify, [], operationId);
      return reply.send(result);
    } catch (error) { return respondWithError(reply, error); }
  });
}

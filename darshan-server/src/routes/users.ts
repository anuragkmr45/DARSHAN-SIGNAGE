import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { registerUserPasswordPolicy } from './user-password-policy';
import { createUserSchema, updateUserSchema, listUsersQuerySchema } from '@/schemas/user';
import { createUserRepository } from '@/db/repositories/user';
import { hashPassword } from '@/auth/password';
import { extractTokenFromHeader, verifyAccessToken } from '@/auth/jwt';
import { defineAbilityFor } from '@/rbac';
import { createLogger } from '@/utils/logger';
import { apiEndpoints } from '@/config/apiEndpoints';
import { HTTP_STATUS } from '@/http-status-codes';
import { respondWithError } from '@/utils/errors';
import { AppError } from '@/utils/app-error';
import { createRoleRepository } from '@/db/repositories/role';
import { canManageUserRecord, canManageUserRoleTarget, canReadUserRecord } from '@/rbac/policy';
import { randomBytes } from 'node:crypto';
import { abortMultipartUpload, deleteObject } from '@/s3';
import { createMediaUploadSessionRepository } from '@/db/repositories/media-upload-session';
import { createMediaRepository } from '@/db/repositories/media';
import { broadcastSessionInvalidation } from '@/realtime/session-invalidation';
import { subject } from '@casl/ability';
import { getUserDepartmentMetadataBatch } from '@/db/repositories/user-departments';

const logger = createLogger('user-routes');
const { CREATED, OK } = HTTP_STATUS;

export async function userRoutes(fastify: FastifyInstance) {
  registerUserPasswordPolicy(fastify);
  const userRepo = createUserRepository();
  const roleRepo = createRoleRepository();
  const uploadSessionRepo = createMediaUploadSessionRepository();
  const mediaRepo = createMediaRepository();
  // Create user (admin only)
  fastify.post<{ Body: typeof createUserSchema._type }>(
    apiEndpoints.users.create,
    {
      schema: {
        description: 'Create a new user (admin only)',
        tags: ['Users'],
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

        if (!ability.can('create', 'User')) {
          throw AppError.forbidden('Forbidden');
        }

        const data = createUserSchema.parse(request.body);
        const passwordHash = await hashPassword(data.password);

        const role = await roleRepo.findById(data.role_id);
        if (!role) {
          throw AppError.notFound('Role not found');
        }
        const hasGlobalUserManagement = ability.can('manage', 'User');
        if (!hasGlobalUserManagement && data.additional_department_ids !== undefined) {
          throw AppError.forbidden('Only a global User manager may assign additional departments.');
        }
        if (
          !canManageUserRoleTarget(payload.role, role.name) &&
          !((!role.is_system || role.name === 'OPERATOR') &&
            (hasGlobalUserManagement || data.department_id === payload.department_id))
        ) {
          throw AppError.forbidden('Forbidden');
        }
        if (!hasGlobalUserManagement && data.department_id !== payload.department_id) {
          throw AppError.forbidden('Department users can only manage operators in their own department.');
        }

        const user = await userRepo.create({
          email: data.email,
          password_hash: passwordHash,
          first_name: data.first_name,
          last_name: data.last_name,
          role_id: data.role_id,
          department_id: data.department_id,
          additional_department_ids: data.additional_department_ids,
          assigned_by: payload.sub,
        });

        const membership = (await getUserDepartmentMetadataBatch([user.id])).get(user.id);

        return reply.status(CREATED).send({
          id: user.id,
          email: user.email,
          first_name: user.first_name,
          last_name: user.last_name,
          role: role.name,
          role_id: user.role_id,
          department_id: user.department_id,
          ...membership,
          is_active: user.is_active,
          created_at: user.created_at.toISOString(),
          updated_at: user.updated_at.toISOString(),
        });
      } catch (error) {
        logger.error(error, 'Create user error');
        return respondWithError(reply, error);
      }
    }
  );

  // List users
  fastify.get<{ Querystring: typeof listUsersQuerySchema._type }>(
    apiEndpoints.users.list,
    {
      schema: {
        description: 'List users with pagination and filtering',
        tags: ['Users'],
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
          !ability.can('read', 'User') &&
          !(ability as any).can('read', subject('User', {
            id: payload.sub,
            department_id: payload.department_id,
            is_active: true,
          }))
        ) {
          throw AppError.forbidden('Forbidden');
        }

        const query = listUsersQuerySchema.parse(request.query);
        const result = await userRepo.list({
          page: query.page,
          limit: query.limit,
          role: query.role,
          role_id: query.role_id,
          department_id: query.department_id,
          is_active: query.is_active === 'true' ? true : query.is_active === 'false' ? false : undefined,
          search: query.search,
          visibility: {
            actorUserId: payload.sub,
            actorDepartmentId: payload.department_id,
            actorDepartmentIds: payload.department_ids,
            global: ability.can('manage', 'User'),
          },
        });

        const memberships = await getUserDepartmentMetadataBatch(result.items.map((user) => user.id));

        return reply.send({
          items: result.items.map((user) => ({
            id: user.id,
            email: user.email,
            first_name: user.first_name,
            last_name: user.last_name,
            role: (user as any).role ?? null,
            role_id: user.role_id,
            department_id: user.department_id,
            ...memberships.get(user.id),
            is_active: user.is_active,
            created_at: user.created_at.toISOString(),
            updated_at: user.updated_at.toISOString(),
          })),
          pagination: {
            page: result.page,
            limit: result.limit,
            total: result.total,
          },
        });
      } catch (error) {
        logger.error(error, 'List users error');
        return respondWithError(reply, error);
      }
    }
  );

  // Get user by ID
  fastify.get<{ Params: { id: string } }>(
    apiEndpoints.users.get,
    {
      schema: {
        description: 'Get user by ID',
        tags: ['Users'],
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
        const user = await userRepo.findById((request.params as any).id);
        if (!user || user.deleted_at || (!ability.can('manage', 'User') && !user.is_active)) {
          throw AppError.notFound('User not found');
        }

        const role = await roleRepo.findById(user.role_id);
        const membership = (await getUserDepartmentMetadataBatch([user.id])).get(user.id);
        if (!(ability as any).can('read', subject('User', user))) {
          throw AppError.notFound('User not found');
        }
        if (
          !canReadUserRecord(
            { userId: payload.sub, roleName: payload.role, departmentId: payload.department_id,
              departmentIds: payload.department_ids },
            { id: user.id, roleName: role?.name ?? '', departmentId: user.department_id,
              departmentIds: membership?.department_ids },
            { global: ability.can('manage', 'User') }
          )
        ) {
          throw AppError.notFound('User not found');
        }

        return reply.send({
          id: user.id,
          email: user.email,
          first_name: user.first_name,
          last_name: user.last_name,
          role: role?.name ?? null,
          role_id: user.role_id,
          department_id: user.department_id,
          ...membership,
          is_active: user.is_active,
          created_at: user.created_at.toISOString(),
          updated_at: user.updated_at.toISOString(),
        });
      } catch (error) {
        logger.error(error, 'Get user error');
        return respondWithError(reply, error);
      }
    }
  );

  // Update user
  fastify.patch<{ Params: { id: string }; Body: typeof updateUserSchema._type }>(
    apiEndpoints.users.update,
    {
      schema: {
        description: 'Update user (admin only)',
        tags: ['Users'],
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

        const data = updateUserSchema.parse(request.body);
        const existingUser = await userRepo.findById((request.params as any).id);
        if (!existingUser || existingUser.deleted_at) {
          throw AppError.notFound('User not found');
        }
        if (!(ability as any).can('update', subject('User', existingUser))) {
          throw AppError.forbidden('Forbidden');
        }
        const hasGlobalUserManagement = ability.can('manage', 'User');
        if (!hasGlobalUserManagement && data.additional_department_ids !== undefined) {
          throw AppError.forbidden('Only a global User manager may assign additional departments.');
        }
        if (data.role_id) {
          const role = await roleRepo.findById(data.role_id);
          if (!role) {
            throw AppError.notFound('Role not found');
          }
          if (
            !canManageUserRoleTarget(payload.role, role.name) &&
            !((!role.is_system || role.name === 'OPERATOR') &&
              (hasGlobalUserManagement || existingUser.department_id === payload.department_id))
          ) {
            throw AppError.forbidden('Forbidden');
          }
          if (!hasGlobalUserManagement && data.department_id !== undefined && data.department_id !== payload.department_id) {
            throw AppError.forbidden('Department users can only manage operators in their own department.');
          }
        }
        if (
          !hasGlobalUserManagement &&
          Object.prototype.hasOwnProperty.call(data, 'department_id') &&
          data.department_id !== payload.department_id
        ) {
          throw AppError.forbidden('Department users can only manage operators in their own department.');
        }
        const existingRole = await roleRepo.findById(existingUser.role_id);
        if (
          !canManageUserRecord(
            { userId: payload.sub, roleName: payload.role, departmentId: payload.department_id },
            {
              id: existingUser.id,
              roleName: existingRole?.name ?? '',
              departmentId: existingUser.department_id,
            }
          ) &&
          !((!existingRole?.is_system || existingRole?.name === 'OPERATOR') && (
            hasGlobalUserManagement || existingUser.department_id === payload.department_id
          ))
        ) {
          throw AppError.forbidden('Forbidden');
        }
        const { additional_department_ids, ...userData } = data;
        const user = await userRepo.update((request.params as any).id, userData, {
          additionalDepartmentIds: additional_department_ids,
          assignedBy: payload.sub,
        });

        if (!user) {
          throw AppError.notFound('User not found');
        }
        await broadcastSessionInvalidation([user.id]);

        const role = await roleRepo.findById(user.role_id);
        const membership = (await getUserDepartmentMetadataBatch([user.id])).get(user.id);

        return reply.send({
          id: user.id,
          email: user.email,
          first_name: user.first_name,
          last_name: user.last_name,
          role: role?.name ?? null,
          role_id: user.role_id,
          department_id: user.department_id,
          ...membership,
          is_active: user.is_active,
          created_at: user.created_at.toISOString(),
          updated_at: user.updated_at.toISOString(),
        });
      } catch (error) {
        logger.error(error, 'Update user error');
        return respondWithError(reply, error);
      }
    }
  );

  // Delete user (admin only)
  fastify.delete<{ Params: { id: string } }>(
    apiEndpoints.users.delete,
    {
      schema: {
        description: 'Delete user (admin only)',
        tags: ['Users'],
        security: [{ bearerAuth: [] }],
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      let user: {
        first_name?: string | null;
        last_name?: string | null;
        email?: string | null;
        role_id?: string;
        department_id?: string | null;
        deleted_at?: Date | null;
      } | null = null;

      try {
        const token = extractTokenFromHeader(request.headers.authorization);
        if (!token) {
          throw AppError.unauthorized('Missing authorization header');
        }

        const payload = await verifyAccessToken(token);
        const ability = await defineAbilityFor(payload.role_id, payload.sub, payload.department_id);

        const userId = (request.params as any).id;
        user = await userRepo.findById(userId);
        if (!user) {
          throw AppError.notFound('User not found');
        }
        const targetRole = user.role_id ? await roleRepo.findById(user.role_id) : null;
        if (!(ability as any).can('delete', subject('User', user))) {
          throw AppError.forbidden('Forbidden');
        }
        const hasGlobalUserManagement = ability.can('manage', 'User');
        if (
          !canManageUserRecord(
            { userId: payload.sub, roleName: payload.role, departmentId: payload.department_id },
            {
              id: userId,
              roleName: targetRole?.name ?? '',
              departmentId: (user as any).department_id,
            }
          ) &&
          !((!targetRole?.is_system || targetRole?.name === 'OPERATOR') && (
            hasGlobalUserManagement || (user as any).department_id === payload.department_id
          ))
        ) {
          throw AppError.forbidden('Forbidden');
        }

        const invalidPasswordHash = await hashPassword(`${randomBytes(32).toString('hex')}A!`);
        const result = await userRepo.tombstone(userId, payload.sub, invalidPasswordHash);
        if (!result) throw AppError.notFound('User not found');

        let cleanedUploads = 0;
        for (const upload of result.abortedUploads) {
          try {
            if (upload.strategy === 'multipart' && upload.multipart_upload_id) {
              await abortMultipartUpload(
                upload.staging_bucket,
                upload.staging_object_key,
                upload.multipart_upload_id
              ).catch((cleanupError) => {
                logger.warn({ cleanupError, uploadSessionId: upload.id }, 'Multipart upload was already closed or could not be aborted');
              });
            }
            await deleteObject(upload.staging_bucket, upload.staging_object_key);
            await deleteObject(upload.canonical_bucket, upload.canonical_object_key);
            await uploadSessionRepo.update(upload.id, { failure_reason: 'USER_DELETED_UPLOAD_ABORTED' });
            await mediaRepo.update(upload.media_id, {
              status: 'FAILED',
              status_reason: 'USER_DELETED_UPLOAD_ABORTED',
            });
            cleanedUploads += 1;
          } catch (cleanupError) {
            logger.warn({ cleanupError, uploadSessionId: upload.id }, 'Deleted-user upload cleanup will be retried');
          }
        }

        const uploadMediaIds = new Set(result.abortedUploads.map((upload) => upload.media_id));
        for (const media of result.failedMedia) {
          if (uploadMediaIds.has(media.id) || !media.source_bucket || !media.source_object_key) continue;
          // This source belongs to an accepted media record, not an incomplete
          // upload session. Keep it recoverable after the creator is tombstoned.
          await mediaRepo.update(media.id, {
            status_reason: 'USER_DELETED_UPLOAD_ABORTED_RETAINED',
          });
        }

        await broadcastSessionInvalidation([userId]);
        return reply.status(OK).send({
          message: result.alreadyDeleted ? 'User was already deleted' : 'User deleted successfully',
          id: userId,
          deleted_at: result.user.deleted_at?.toISOString() ?? null,
          already_deleted: result.alreadyDeleted,
          aborted_uploads: result.abortedUploads.length,
          cleaned_uploads: cleanedUploads,
        });
      } catch (error) {
        logger.error(error, 'Delete user error');
        return respondWithError(reply, error);
      }
    }
  );
}

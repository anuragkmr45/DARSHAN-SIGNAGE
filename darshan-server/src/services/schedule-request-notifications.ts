import { and, eq, inArray, isNull } from 'drizzle-orm';
import { subject } from '@casl/ability';
import { getDatabase, schema, type DbExecutor } from '@/db';
import { defineAbilityFor } from '@/rbac';
import { getUserDepartmentsBatch } from '@/db/repositories/user-departments';
import { createNotificationRepository } from '@/db/repositories/notification';
import { canReadScheduleRecord, canReadScheduleRequestRecord } from '@/rbac/schedule-read-authorization';

type Schedule = typeof schema.schedules.$inferSelect;
type Request = typeof schema.scheduleRequests.$inferSelect;
export type ScheduleNotificationEvent = 'SUBMITTED' | 'APPROVED' | 'REJECTED';

/** Snapshot candidates before authorization; the caller locks these identities
 * in the existing ordered set BEFORE locking schedule/request records. */
export async function scheduleNotificationCandidateIds() {
  return (await getDatabase().select({ id: schema.users.id }).from(schema.users)
    .where(and(eq(schema.users.is_active, true), isNull(schema.users.deleted_at))))
    .map(row => row.id);
}

export async function persistScheduleRequestNotifications(input: {
  executor: DbExecutor; event: ScheduleNotificationEvent; actorId: string;
  schedule: Schedule; request: Request; candidateIds: string[];
}) {
  const { executor, event, actorId, schedule, request } = input;
  const ids = [...new Set(input.candidateIds)].filter(id => id !== actorId).sort();
  if (!ids.length) return [];
  const users = await executor.select({ id: schema.users.id, role_id: schema.users.role_id,
    department_id: schema.users.department_id, role_name: schema.roles.name }).from(schema.users)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.users.role_id))
    .where(and(inArray(schema.users.id, ids), eq(schema.users.is_active, true), isNull(schema.users.deleted_at)));
  const memberships = await getUserDepartmentsBatch(users.map(user => user.id), executor);
  const notified: string[] = [];
  for (const user of users.sort((a, b) => a.id.localeCompare(b.id))) {
    const ability = await defineAbilityFor(user.role_id, user.id, user.department_id ?? undefined, executor);
    const actor = { userId: user.id, roleName: user.role_name, departmentId: user.department_id,
      departmentIds: memberships.get(user.id)?.departmentIds ?? [] };
    if (!canReadScheduleRecord(actor, schedule, ability) || !canReadScheduleRequestRecord(request, ability)) continue;
    if (event === 'SUBMITTED') {
      if (!ability.can('approve', subject('ScheduleRequest', request) as never)) continue;
    } else if (user.id !== request.requested_by) continue;
    await createNotificationRepository().createForLockedRecipient({
      user_id: user.id, type: `SCHEDULE_REQUEST_${event}`,
      title: event === 'SUBMITTED' ? 'Schedule awaiting approval' : event === 'APPROVED' ? 'Schedule approved' : 'Schedule rejected',
      message: event === 'SUBMITTED' ? 'A schedule request is ready for your review.'
        : event === 'APPROVED' ? 'Your schedule request has been approved.' : 'Your schedule request has been rejected.',
      data: { schedule_request_id: request.id, schedule_id: schedule.id, status: request.status },
    }, executor);
    notified.push(user.id);
  }
  return notified;
}

import { createMongoAbility } from '@casl/ability';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ ability: vi.fn(), memberships: vi.fn(), write: vi.fn(), database: vi.fn() }));
vi.mock('@/db', async () => ({ schema: await import('@/db/schema'), getDatabase: mocks.database }));
vi.mock('@/rbac', () => ({ defineAbilityFor: mocks.ability }));
vi.mock('@/db/repositories/user-departments', () => ({ getUserDepartmentsBatch: mocks.memberships }));
vi.mock('@/db/repositories/notification', () => ({ createNotificationRepository: () => ({ createForLockedRecipient: mocks.write }) }));
import { persistScheduleRequestNotifications } from './schedule-request-notifications';

type Input = Parameters<typeof persistScheduleRequestNotifications>[0];
const schedule = { id: 'schedule', owner_scope: 'DEPARTMENT', owner_department_id: 'department-a' } as Input['schedule'];
const request = { id: 'request', schedule_id: 'schedule', requested_by: 'requester', status: 'PENDING' } as Input['request'];
const grants = (approve = true) => createMongoAbility([
  { action: 'read', subject: 'Schedule' },
  { action: 'read', subject: 'ScheduleRequest' },
  ...(approve ? [{ action: 'approve', subject: 'ScheduleRequest' }] : []),
] as any);
const user = (id: string, department_id = 'department-a') => ({ id, role_id: `role-${id}`, role_name: 'OPERATOR', department_id });
function fixture(users: ReturnType<typeof user>[]) {
  const where = vi.fn().mockResolvedValue(users.filter(user => user.id !== 'submitter'));
  const tx = { select: vi.fn(() => ({ from: vi.fn(() => ({ innerJoin: vi.fn(() => ({ where })) })) })) } as unknown as Input['executor'];
  const input: Input = { executor: tx, event: 'SUBMITTED', actorId: 'submitter', schedule, request, candidateIds: users.map(u => u.id) };
  return { tx, input };
}

describe('schedule notification recipient selection (mocked transaction; actual CASL/read predicates)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ability.mockImplementation(async () => grants());
    mocks.memberships.mockImplementation(async (ids: string[]) => new Map(ids.map(id => [id, { departmentIds: ['department-a'] }])));
    mocks.write.mockResolvedValue({ id: 'notice' });
  });

  it('excludes the acting user and writes eligible recipients in stable identity order on the same executor', async () => {
    const { tx, input } = fixture([user('z'), user('submitter'), user('a')]);
    input.candidateIds.push('a');
    expect(await persistScheduleRequestNotifications(input)).toEqual(['a', 'z']);
    expect(mocks.write.mock.calls.map(([row]) => row.user_id)).toEqual(['a', 'z']);
    expect(mocks.write.mock.calls.every(([, executor]) => executor === tx)).toBe(true);
    expect(mocks.ability.mock.calls.every(([, , , executor]) => executor === tx)).toBe(true);
    expect(mocks.memberships).toHaveBeenCalledWith(expect.any(Array), tx);
    expect(mocks.write.mock.calls[0][0]).toMatchObject({ type: 'SCHEDULE_REQUEST_SUBMITTED', data: { schedule_request_id: 'request', schedule_id: 'schedule', status: 'PENDING' } });
  });

  it('does not disclose a department schedule to an otherwise-capable approver outside its audience', async () => {
    const { input } = fixture([user('other', 'department-b')]);
    mocks.memberships.mockResolvedValue(new Map([['other', { departmentIds: ['department-b'] }]]));
    expect(await persistScheduleRequestNotifications(input)).toEqual([]);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('requires approval capability on submission, in addition to read access', async () => {
    const { input } = fixture([user('reader')]);
    mocks.ability.mockResolvedValue(grants(false));
    expect(await persistScheduleRequestNotifications(input)).toEqual([]);
  });

  it('retains conditional ScheduleRequest read restrictions', async () => {
    const { input } = fixture([user('approver')]);
    mocks.ability.mockResolvedValue(createMongoAbility([
      { action: 'read', subject: 'Schedule' },
      { action: 'read', subject: 'ScheduleRequest', conditions: { requested_by: 'someone-else' } },
      { action: 'approve', subject: 'ScheduleRequest' },
    ] as any));
    expect(await persistScheduleRequestNotifications(input)).toEqual([]);
  });

  it('uses additional department membership for the actual schedule audience', async () => {
    const { input } = fixture([user('member', 'department-b')]);
    mocks.memberships.mockResolvedValue(new Map([['member', { departmentIds: ['department-b', 'department-a'] }]]));
    expect(await persistScheduleRequestNotifications(input)).toEqual(['member']);
  });

  it.each(['APPROVED', 'REJECTED'] as const)('%s notifies only the readable requester, who need not be an approver', async (event) => {
    const { input } = fixture([user('requester'), user('bystander')]);
    input.event = event;
    input.request = { ...request, status: event };
    mocks.ability.mockResolvedValue(grants(false));
    expect(await persistScheduleRequestNotifications(input)).toEqual(['requester']);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.write.mock.calls[0][0].type).toBe(`SCHEDULE_REQUEST_${event}`);
  });

  it('does not mark an unreadable requester as notified', async () => {
    const { input } = fixture([user('requester')]); input.event = 'APPROVED';
    mocks.ability.mockResolvedValue(createMongoAbility([]));
    expect(await persistScheduleRequestNotifications(input)).toEqual([]);
  });

  it('propagates persistence failure to the owning transaction rather than claiming delivery', async () => {
    const { input } = fixture([user('approver')]);
    mocks.write.mockRejectedValue(new Error('persistence failed'));
    await expect(persistScheduleRequestNotifications(input)).rejects.toThrow('persistence failed');
  });

  it('does no recipient work when only the acting user is in the audience', async () => {
    const { tx, input } = fixture([user('submitter')]);
    expect(await persistScheduleRequestNotifications(input)).toEqual([]);
    expect(tx.select).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
const mocks = vi.hoisted(() => ({
  access: vi.fn(), conversation: vi.fn(), moderation: vi.fn(), identities: vi.fn(), authenticated: true, send: vi.fn(), select: vi.fn(), inbox: vi.fn(), markRead: vi.fn(),
}));
vi.mock('@/db', async () => ({ schema: await vi.importActual('@/db/schema'), getDatabase: () => ({ select: () => ({ from: () => ({ where: mocks.select }) }) }) }));
vi.mock('@/auth/request-auth', async () => {
  const { AppError } = await vi.importActual<typeof import('@/utils/app-error')>('@/utils/app-error');
  return { chatAuthPreHandler: async () => { if (!mocks.authenticated) throw AppError.unauthorized('Unauthorized'); },
    getRequestAuthContext: () => ({ payload: { sub: 'operator', role: 'OPERATOR' }, ability: { can: () => true } }) };
});
vi.mock('@/db/repositories/chat', () => ({ createChatRepository: () => ({
  getConversationById: mocks.conversation, canAccessConversation: mocks.access,
  getModeration: mocks.moderation, listParticipantIdentities: mocks.identities, sendMessageTx: mocks.send, markRead: mocks.markRead, listMembers: async () => [{ user_id: "admin" }],
}) }));
vi.mock('@/realtime/chat-namespace', () => ({ setupChatNamespace: async () => {}, emitChatEvent: vi.fn(), emitChatInboxChanged: mocks.inbox, evictChatUserFromConversation: vi.fn() }));
vi.mock('@/realtime/notifications-namespace', () => ({ emitNotificationCountEvent: vi.fn() }));
vi.mock('@/db/repositories/audit-log', () => ({ createAuditLogRepository: () => ({ create: async () => ({}) }) }));
vi.mock('@/chat/notify', () => ({ notifyMessageEvent: async () => {} }));
import { chatRoutes } from './chat';

describe('conversation-scoped participant identity endpoint', () => {
  beforeEach(() => { mocks.authenticated = true; mocks.access.mockResolvedValue(true);
    mocks.conversation.mockResolvedValue({ id: 'room', state: 'ACTIVE' }); mocks.moderation.mockResolvedValue(null);
    mocks.select.mockResolvedValue([]); mocks.send.mockReset(); mocks.inbox.mockReset();
    mocks.send.mockResolvedValue({ message: { id: 'message', seq: 1, body_text: 'hello' } });
    mocks.identities.mockReset(); mocks.identities.mockResolvedValue([{ id: 'admin', first_name: 'Site', last_name: 'Admin', email: 'admin@example.invalid' }]); });
  async function get() { const app = Fastify(); await app.register(chatRoutes);
    try { return await app.inject({ method: 'GET', url: '/api/v1/chat/conversations/room/participants' }); }
    finally { await app.close(); } }
  it('returns readable names for an authorized operator without User-management permission', async () => {
    const response = await get(); expect(response.statusCode, response.body).toBe(200);
    expect(response.json().items[0].first_name).toBe('Site');
    expect(mocks.identities).toHaveBeenCalledWith('room');
  });
  it('does not expose identities to a non-reader', async () => {
    mocks.access.mockResolvedValue(false); expect((await get()).statusCode).toBe(403);
    expect(mocks.identities).not.toHaveBeenCalled();
  });
  it('does not expose identities after a conversation ban', async () => {
    mocks.moderation.mockResolvedValue({ banned_until: new Date(Date.now() + 60000) });
    expect((await get()).statusCode).toBe(403); expect(mocks.identities).not.toHaveBeenCalled();
  });
  it('requires authentication and preserves deleted-conversation denial', async () => {
    mocks.authenticated = false; expect((await get()).statusCode).toBe(401);
    mocks.authenticated = true; mocks.conversation.mockResolvedValue({ state: 'DELETED' });
    expect((await get()).statusCode).toBe(404); expect(mocks.identities).not.toHaveBeenCalled();
  });
  it('accepts a mention of an existing administrator and emits a private inbox wake after saving', async () => {
    const admin = '55555555-5555-4555-8555-555555555555';
    mocks.identities.mockResolvedValue([{ id: admin }]);
    const app = Fastify(); await app.register(chatRoutes);
    try {
      const response = await app.inject({ method: 'POST', url: '/api/v1/chat/conversations/room/messages', payload: { text: `Hello @${admin}` } });
      expect(response.statusCode, response.body).toBe(200);
      expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ bodyRich: { mentions: [admin] } }));
      expect(mocks.inbox.mock.calls.map(call => call.slice(1))).toContainEqual([['admin'], 'room']);
    } finally { await app.close(); }
  });
  it('does not admit arbitrary inaccessible users merely because a conversation is readable', async () => {
    const app = Fastify(); await app.register(chatRoutes);
    try {
      const response = await app.inject({ method: 'POST', url: '/api/v1/chat/conversations/room/messages', payload: { text: 'Hello @77777777-7777-4777-8777-777777777777' } });
      expect(response.statusCode, response.body).toBe(404); expect(mocks.send).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('preserves the saved read receipt when a postcommit inbox wake fails', async () => {
    mocks.markRead.mockResolvedValue({ last_read_seq: 12 });
    mocks.inbox.mockImplementationOnce(() => { throw new Error('injected socket failure'); });
    const app = Fastify(); await app.register(chatRoutes);
    try {
      const response = await app.inject({ method: 'POST', url: '/api/v1/chat/conversations/room/read', payload: { lastReadSeq: 12 } });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ receipt: { last_read_seq: 12 } });
      expect(mocks.markRead).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

});

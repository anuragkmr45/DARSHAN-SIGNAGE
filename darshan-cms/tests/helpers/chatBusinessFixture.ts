import type { Page } from '@playwright/test';
import { ADMIN_TEST_ROLE_ID, testAuthorization } from './selfAuthorization';

/** Match the existing updateConversationSchema string/null contract. */
export function chatSettingsValidationError(body: Record<string, unknown>): string | undefined {
  for (const [key, minimum, maximum] of [['title', 1, 255], ['topic', 0, 2000], ['purpose', 0, 2000]] as const) {
    const value = body[key];
    if (value !== undefined && (typeof value !== 'string' || value.length < minimum || value.length > maximum)) {
      return `${key} must be a string between ${minimum} and ${maximum} characters`;
    }
  }
  return undefined;
}

/** Stateful HTTP contract fixture. No test assertion calls a mutation hook directly. */
export async function installChatBusinessFixture(page: Page, options: { holdDelete?: boolean; otherRoom?: boolean } = {}) {
  const origin = 'http://127.0.0.1:5173';
  const actor = { id: '33333333-3333-4333-8333-333333333333', role_id: ADMIN_TEST_ROLE_ID, role: 'ADMIN', email: 'chat.admin@example.invalid', first_name: 'Chat', last_name: 'Admin', department_id: null, is_active: true };
  const peer = { ...actor, id: '44444444-4444-4444-8444-444444444444', email: 'peer@example.invalid', first_name: 'Room', last_name: 'Peer' };
  const stamp = '2026-11-28T10:00:00Z';
  const room = { id: 'room-business', title: 'Business room', type: 'GROUP_CLOSED', state: 'ACTIVE', last_seq: 1, unread_count: 0, viewer_is_member: true, viewer_role: 'OWNER', invite_policy: 'ANY_MEMBER_CAN_INVITE', topic: '', purpose: '' };
  const rooms: any[] = [room];
  if (options.otherRoom) rooms.push({ ...room, id: 'room-other', title: 'Other business room' });
  let deleteStarted = false;
  let releaseDelete: (() => void) | undefined;
  const messages: any[] = [{ id: 'message-business', conversation_id: room.id, seq: 1, sender_id: actor.id, body_text: 'Canonical business message', created_at: stamp, attachments: [], reactions: [] }];
  const pins: any[] = [], bookmarks: any[] = [];
  const members: any[] = [{ user_id: actor.id, role: 'OWNER', email: actor.email, first_name: 'Chat', last_name: 'Admin', is_active: true }];
  const deletedRooms: any[] = [], deletedMessages: any[] = [];
  const writes: Array<{ method: string; path: string; body: any }> = [];
  await page.context().addCookies([{ name: 'access_token', value: 'chat-business-session', url: origin, httpOnly: true, sameSite: 'Lax' }, { name: 'csrf_token', value: 'chat-business-csrf', url: origin, sameSite: 'Lax' }]);
  await page.route('**/config/app-config.json', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ cms: { environment: { name: 'development', deploymentId: 'chat-business-test', cmsId: 'test' }, api: { baseUrl: origin }, realtime: { socketBaseUrl: origin, socketTransports: ['websocket'] } } }) }));
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname, method = route.request().method();
    const body = route.request().postData() ? route.request().postDataJSON() : {};
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (method !== 'GET') writes.push({ method, path, body });
    if (path === '/api/v1/auth/me') return json(actor);
    if (path === '/api/v1/auth/authorization') return json(testAuthorization(actor, [...['read', 'create', 'update', 'delete', 'manage'].map(action => ({ action, subject: 'Conversation' })), { action: 'read', subject: 'User' }]));
    if (path === '/api/v1/users') return json({ items: [actor, peer], page: 1, limit: 100, total: 2 });
    if (path === '/api/v1/notifications/unread-count') return json({ unread_total: 0 });
    if (path === '/api/v1/chat/deleted/conversations') return json({ items: deletedRooms });
    if (path === '/api/v1/chat/deleted/messages') return json({ items: deletedMessages });
    if (path === '/api/v1/chat/dm' || path === '/api/v1/chat/conversations' && method === 'POST') {
      const created = { ...room, ...body, id: path.endsWith('/dm') ? 'room-dm-created' : 'room-group-created', title: path.endsWith('/dm') ? 'Direct Room Peer' : body.title, type: path.endsWith('/dm') ? 'DM' : body.type };
      rooms.push(created); return json({ conversation: created }, 201);
    }
    if (path === '/api/v1/chat/conversations') return json({ items: rooms.filter(item => !item.deleted_at) });
    const roomId = path.match(/^\/api\/v1\/chat\/conversations\/([^/]+)/)?.[1];
    const current = rooms.find(item => item.id === roomId);
    if (path.endsWith('/restore') && roomId) { if (current) delete current.deleted_at; deletedRooms.splice(0); return json({ conversationId: roomId, already_restored: false }); }
    if (path.endsWith('/share-link') && method === 'POST') return json({ path: `/chat/${roomId}` });
    if (path.endsWith('/members')) return json({ items: members });
    if (path.endsWith('/invite')) { members.push({ user_id: peer.id, role: 'MEMBER', email: peer.email, first_name: peer.first_name, last_name: peer.last_name, is_active: true }); return json({ success: true }); }
    if (path.endsWith('/moderation')) return json({ moderation: { conversation_id: roomId, user_id: body.userId, reason: body.reason, muted_until: body.action === 'MUTE' ? '2099-01-01T00:00:00Z' : null } });
    if (path.endsWith('/archive') || path.endsWith('/unarchive')) { current.state = path.endsWith('/unarchive') ? 'ACTIVE' : 'ARCHIVED'; return json({ conversation: current }); }
    if (path.endsWith('/read')) return json({ receipt: { conversation_id: roomId, user_id: actor.id, last_read_seq: body.lastReadSeq, last_delivered_seq: 1, updated_at: stamp } });
    if (path.endsWith('/pins')) return json({ items: pins });
    if (path.endsWith('/bookmarks') && method === 'POST') { const bookmark = { id: 'bookmark-business', conversation_id: roomId, ...body, message_id: body.messageId, created_by: actor.id, created_at: stamp }; bookmarks.push(bookmark); return json({ bookmark }); }
    if (path.endsWith('/bookmarks')) return json({ items: bookmarks });
    if (path.startsWith('/api/v1/chat/bookmarks/') && method === 'DELETE') { bookmarks.splice(0); return json({ success: true }); }
    if (path.endsWith('/messages') && roomId) {
      if (method === 'POST') { const message = { ...messages[0], id: 'message-created', conversation_id: roomId, seq: 2, body_text: body.text }; messages.push(message); return json({ message }); }
      return json({ items: messages.filter(message => message.conversation_id === roomId), hasOlder: false });
    }
    const messageId = path.match(/^\/api\/v1\/chat\/messages\/([^/]+)/)?.[1];
    const message = messages.find(item => item.id === messageId);
    if (message && path.endsWith('/pin')) { const pin = { id: 'pin-business', conversation_id: message.conversation_id, message_id: message.id, pinned_by: actor.id, pinned_at: stamp, message }; pins.push(pin); return json({ pin }); }
    if (path.endsWith('/unpin')) { pins.splice(0); return json({ success: true }); }
    if (message && path.endsWith('/restore')) { delete message.deleted_at; message.body_text = 'Restored business message'; deletedMessages.splice(0); return json({ messageId, already_restored: false }); }
    if (message && path.endsWith('/reactions')) {
      message.reactions = (message.reactions ?? []).filter((reaction: any) => !(reaction.user_id === actor.id && reaction.emoji === body.emoji));
      if (body.op === 'add') message.reactions.push({ message_id: message.id, user_id: actor.id, emoji: body.emoji });
      return json({ message: { id: message.id }, reactions: message.reactions });
    }
    if (message && method === 'PATCH') { message.body_text = body.text; message.edited_at = stamp; return json({ message }); }
    if (message && method === 'DELETE') { message.deleted_at = stamp; deletedMessages.push({ id: message.id, conversation_id: message.conversation_id, deleted_at: stamp }); return json({ message }); }
    if (path === `/api/v1/chat/conversations/${roomId}` && current) {
      if (method === 'PATCH') {
        const error = chatSettingsValidationError(body);
        if (error) return json({ error: { code: 'VALIDATION_ERROR', message: error } }, 422);
        Object.assign(current, body);
      }
      if (method === 'DELETE') {
        current.deleted_at = stamp; deletedRooms.push({ ...current }); deleteStarted = true;
        if (options.holdDelete) await new Promise<void>(resolve => { releaseDelete = resolve; });
        return json({ success: true, conversationId: roomId });
      }
      return json(method === 'GET' ? { conversation: current, viewer: { is_member: true, role: 'OWNER' } } : { conversation: current });
    }
    if (path.includes('/thread/')) return json({ items: [], threadRootId: messageId });
    return json({});
  });
  return { actor, peer, room, rooms, messages, pins, bookmarks, members, writes,
    deleteStarted: () => deleteStarted, releaseDelete: () => releaseDelete?.() };
}

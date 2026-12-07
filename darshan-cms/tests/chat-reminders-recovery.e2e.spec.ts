import { expect, test } from '@playwright/test';
import { installChatBusinessFixture } from './helpers/chatBusinessFixture';

test('Pinned reminders appear above the timeline and can be followed and unpinned without reload', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  await page.goto('/chat/room-business');
  let documentLoads = 0;
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentLoads += 1; });
  await page.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Pin message', exact: true }).click();
  const bar = page.getByRole('region', { name: 'Pinned messages', exact: true });
  await expect(bar).toContainText('Pinned messages (1)');
  await expect(bar.getByRole('button', { name: 'Go to pinned message: Canonical business message', exact: true })).toBeVisible();
  await bar.getByRole('button').click();
  await expect(page).toHaveURL(/focusMessageId=message-business/);
  await expect(page.locator('[data-chat-message-id="message-business"]')).toBeVisible();
  await page.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Unpin message', exact: true }).click();
  await expect(bar).toHaveCount(0);
  expect(state.pins).toHaveLength(0);
  expect(documentLoads).toBe(0);
});

test('Legacy reactions render as emoji and remove the exact stored alias; new choices send Unicode', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  state.messages[0].reactions = [{ message_id: state.messages[0].id, user_id: state.actor.id, emoji: ':thumbsup:' }];
  await page.goto('/chat/room-business');
  const oldReaction = page.getByRole('button', { name: 'React with 👍', exact: true });
  await expect(oldReaction).toContainText('👍');
  await expect(page.getByText(':thumbsup:', { exact: true })).toHaveCount(0);
  await oldReaction.click();
  await expect(oldReaction).toHaveCount(0);
  expect(state.writes.find(write => write.path.endsWith('/reactions'))?.body).toEqual({ emoji: ':thumbsup:', op: 'remove' });
  await page.getByRole('button', { name: 'Add reaction', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Heart', exact: true }).click();
  await expect(page.getByRole('button', { name: 'React with ❤️', exact: true })).toContainText('❤️');
  expect(state.writes.filter(write => write.path.endsWith('/reactions')).at(-1)?.body).toEqual({ emoji: '❤️', op: 'add' });
});

test('Equivalent legacy and Unicode reactions count users once and cannot be duplicated by the chooser', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  state.messages[0].reactions = [
    { message_id: state.messages[0].id, user_id: state.actor.id, emoji: ':thumbsup:' },
    { message_id: state.messages[0].id, user_id: state.actor.id, emoji: '👍' },
    { message_id: state.messages[0].id, user_id: state.peer.id, emoji: ':+1:' },
  ];
  await page.goto('/chat/room-business');
  const chip = page.getByRole('button', { name: 'React with 👍', exact: true });
  await expect(chip).toHaveCount(1); await expect(chip).toContainText('2');
  await page.getByRole('button', { name: 'Add reaction', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Thumbs up', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await chip.click();
  await expect(chip).toContainText('1');
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  expect(state.writes.filter(write => write.path.endsWith('/reactions')).map(write => write.body)).toEqual([
    { emoji: ':thumbsup:', op: 'remove' }, { emoji: '👍', op: 'remove' },
  ]);
  expect(state.messages[0].reactions).toEqual([{ message_id: state.messages[0].id, user_id: state.peer.id, emoji: ':+1:' }]);
});

test('Pending grouped reaction removal is single-flight and stops queued aliases after leaving the message', async ({ page }) => {
  const state = await installChatBusinessFixture(page, { otherRoom: true });
  state.messages[0].reactions = [
    { message_id: state.messages[0].id, user_id: state.actor.id, emoji: ':thumbsup:' },
    { message_id: state.messages[0].id, user_id: state.actor.id, emoji: '👍' },
  ];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const removed: string[] = [];
  await page.route('**/api/v1/chat/messages/message-business/reactions', async route => {
    const body = route.request().postDataJSON(); removed.push(body.emoji);
    await held;
    state.messages[0].reactions = state.messages[0].reactions.filter((reaction: any) => reaction.emoji !== body.emoji);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ reactions: state.messages[0].reactions }) });
  });
  await page.goto('/chat/room-business');
  const chip = page.getByRole('button', { name: 'React with 👍', exact: true });
  await chip.click();
  await expect(chip).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add reaction', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: /Other business room/ }).click();
  await expect(page).toHaveURL(/chat\/room-other$/);
  release();
  await expect.poll(() => state.messages[0].reactions.length).toBe(1);
  await expect(page.getByRole('heading', { name: 'Other business room', exact: true })).toBeVisible();
  expect(removed).toEqual([':thumbsup:']);
});

test('A failed first grouped removal stops remaining aliases, clears pending and does not retry the write', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  state.messages[0].reactions = [
    { message_id: state.messages[0].id, user_id: state.actor.id, emoji: ':thumbsup:' },
    { message_id: state.messages[0].id, user_id: state.actor.id, emoji: '👍' },
  ];
  const attempted: string[] = [];
  await page.route('**/api/v1/chat/messages/message-business/reactions', route => {
    attempted.push(route.request().postDataJSON().emoji);
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Controlled reaction failure' } }) });
  });
  await page.goto('/chat/room-business');
  const chip = page.getByRole('button', { name: 'React with 👍', exact: true });
  await chip.click();
  await expect(page.getByText('Controlled reaction failure', { exact: true })).toBeVisible();
  await expect(chip).toBeEnabled();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  expect(state.messages[0].reactions).toHaveLength(2);
  expect(attempted).toEqual([':thumbsup:']);
});

test('Deleted previews distinguish three messages, preserve text safety and restore only the chosen message', async ({ page }) => {
  await installChatBusinessFixture(page);
  const deleted = [
    { id: 'deleted-one', conversation_id: 'room-business', sender_id: 'sender-one', conversation_title: 'Business room', sender_first_name: 'First', sender_last_name: 'Operator', body_text: 'First distinct deleted instruction', created_at: '2026-12-01T10:00:00Z', deleted_at: '2026-12-01T10:10:00Z', preview_attachments: [] },
    { id: 'deleted-two', conversation_id: 'room-business', sender_id: 'sender-two', conversation_title: 'Business room', sender_first_name: 'Second', sender_last_name: 'Operator', body_text: '<img src=x onerror=alert(1)> Restore this instruction only', created_at: '2026-12-01T10:01:00Z', deleted_at: '2026-12-01T10:11:00Z', preview_attachments: [] },
    { id: 'deleted-three', conversation_id: 'room-business', sender_id: 'sender-one', conversation_title: 'Business room', sender_first_name: 'First', sender_last_name: 'Operator', body_text: null, created_at: '2026-12-01T10:02:00Z', deleted_at: '2026-12-01T10:12:00Z', preview_attachments: [{ name: 'Control room plan.pdf', content_type: 'application/pdf' }] },
  ];
  const restored: string[] = [];
  await page.route('**/api/v1/chat/deleted/messages**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: deleted }) }));
  await page.route('**/api/v1/chat/messages/*/restore', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    restored.push(id); deleted.splice(deleted.findIndex(item => item.id === id), 1);
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ messageId: id, already_restored: false }) });
  });
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Deleted content', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Deleted chat content', exact: true });
  await expect(dialog.getByText('First distinct deleted instruction', { exact: true })).toBeVisible();
  await expect(dialog.getByText('<img src=x onerror=alert(1)> Restore this instruction only', { exact: true })).toBeVisible();
  await expect(dialog.locator('img')).toHaveCount(0);
  await expect(dialog.getByText('📎 Control room plan.pdf (application/pdf)', { exact: true })).toBeVisible();
  await dialog.getByRole('article', { name: 'Deleted message deleted-two', exact: true }).getByRole('button', { name: 'Restore message', exact: true }).click();
  await expect(dialog.getByRole('article', { name: 'Deleted message deleted-two', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('article')).toHaveCount(2);
  expect(restored).toEqual(['deleted-two']);
});

test('Thread-only pinned messages open their exact reply from both the reminder bar and Details', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  const reply = { ...state.messages[0], id: 'thread-only-reply', seq: 2, body_text: 'Remember this thread-only instruction', thread_root_id: state.messages[0].id, also_to_channel: false };
  state.pins.push({ id: 'thread-pin', conversation_id: state.room.id, message_id: reply.id, pinned_by: state.actor.id, pinned_at: reply.created_at, message: reply });
  await page.route('**/api/v1/chat/conversations/room-business/thread/message-business**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ rootMessage: state.messages[0], items: [reply], hasOlder: false, threadRootId: state.messages[0].id }) }));
  await page.goto('/chat/room-business');
  const bar = page.getByRole('region', { name: 'Pinned messages', exact: true });
  await bar.getByRole('button', { name: 'Go to pinned message: Remember this thread-only instruction', exact: true }).click();
  await expect(page).toHaveURL(/chat\/room-business\/thread\/message-business\?focusReplyId=thread-only-reply$/);
  const thread = page.getByRole('dialog', { name: 'Thread', exact: true });
  await expect(thread.getByText('Remember this thread-only instruction', { exact: true })).toBeVisible();
  await thread.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByRole('tab', { name: 'Pins', exact: true }).click();
  await details.getByRole('button', { name: 'Jump to message', exact: true }).click();
  await expect(details).toHaveCount(0);
  await expect(page).toHaveURL(/chat\/room-business\/thread\/message-business\?focusReplyId=thread-only-reply$/);
  await expect(thread.getByText('Remember this thread-only instruction', { exact: true })).toBeVisible();
});

test('Another open administrator deleted-content list updates after selective restore despite a late pre-restore GET', async ({ page }) => {
  const other = await page.context().newPage();
  const rows = ['a', 'b', 'c'].map(letter => ({ id: `deleted-${letter}`, conversation_id: 'room-business', deleted_at: '2026-12-07T10:00:00Z', body_text: `Distinct deleted instruction ${letter.toUpperCase()}`, preview_attachments: [] }));
  let sendOtherHint!: () => void;
  let holdOtherRead = false, oldReadStarted = false, oldReadFinished = false;
  let releaseOld!: () => void;
  const oldRead = new Promise<void>(resolve => { releaseOld = resolve; });
  const restored: string[] = [];
  for (const target of [page, other]) {
    await target.clock.install();
    await installChatBusinessFixture(target);
    await target.routeWebSocket('**/socket.io/**', socket => {
      socket.send('0{"sid":"restore-fixture","upgrades":[],"pingInterval":3600000,"pingTimeout":3600000}');
      socket.onMessage(message => {
        const packet = String(message);
        if (packet.startsWith('40/chat')) {
          socket.send('40/chat,{"sid":"restore-chat"}');
          if (target === other) sendOtherHint = () => socket.send('42/chat,["chat:inbox:changed",{}]');
        }
        if (packet.startsWith('40/notifications')) socket.send('40/notifications,{"sid":"quiet-notifications"}');
        const ack = packet.match(/^42\/chat,(\d+)\[/);
        if (ack && packet.includes('"chat:subscribe"')) socket.send(`43/chat,${ack[1]}[{"subscribed":["room-business"],"rejected":[]}]`);
      });
    });
    await target.route('**/api/v1/chat/deleted/messages**', async route => {
      const snapshot = JSON.stringify({ items: rows });
      if (target === other && holdOtherRead) {
        holdOtherRead = false; oldReadStarted = true; await oldRead;
        await route.fulfill({ contentType: 'application/json', body: snapshot }).catch(() => undefined);
        oldReadFinished = true; return;
      }
      return route.fulfill({ contentType: 'application/json', body: snapshot });
    });
    await target.goto('/chat/room-business');
    await target.getByRole('button', { name: 'Deleted content', exact: true }).click();
    await expect(target.getByRole('dialog', { name: 'Deleted chat content', exact: true }).getByRole('article')).toHaveCount(3);
  }
  await expect.poll(() => typeof sendOtherHint).toBe('function');
  const otherDialog = other.getByRole('dialog', { name: 'Deleted chat content', exact: true });
  await otherDialog.getByRole('button', { name: 'Close', exact: true }).click();
  // The application intentionally caches successful reads for 60 seconds. Age
  // that cache before the normal reopen so its new GET can overlap the restore.
  await other.clock.fastForward(60_001);
  holdOtherRead = true;
  await other.getByRole('button', { name: 'Deleted content', exact: true }).click();
  await expect.poll(() => oldReadStarted).toBe(true);
  await page.route('**/api/v1/chat/messages/*/restore', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    restored.push(id); rows.splice(rows.findIndex(item => item.id === id), 1); sendOtherHint();
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ messageId: id, already_restored: false }) });
  });
  const ownerDialog = page.getByRole('dialog', { name: 'Deleted chat content', exact: true });
  await ownerDialog.getByRole('article', { name: 'Deleted message deleted-b', exact: true }).getByRole('button', { name: 'Restore message', exact: true }).click();
  await expect(ownerDialog.getByRole('article')).toHaveCount(2);
  await expect(otherDialog.getByRole('article')).toHaveCount(2);
  releaseOld(); await expect.poll(() => oldReadFinished).toBe(true);
  await expect(otherDialog.getByRole('article', { name: 'Deleted message deleted-b', exact: true })).toHaveCount(0);
  await expect(otherDialog.getByText('Distinct deleted instruction A', { exact: true })).toBeVisible();
  await expect(otherDialog.getByText('Distinct deleted instruction C', { exact: true })).toBeVisible();
  expect(restored).toEqual(['deleted-b']);
  await other.close();
});

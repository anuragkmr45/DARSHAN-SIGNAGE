import { expect, test } from '@playwright/test';
import { installChatBusinessFixture } from './helpers/chatBusinessFixture';

test('CMS-FRESH15 Chat message edit pin bookmark unpin delete and restore reconcile visible evidence', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  await page.goto('/chat/room-business');
  await expect(page.getByText('Canonical business message', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit message', exact: true }).click();
  await page.getByLabel('Edit message text').fill('Fresh canonical message');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Fresh canonical message', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Pin message', exact: true }).click();
  await expect(page.getByText('Pinned', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByRole('tab', { name: 'Pins', exact: true }).click();
  await expect(details.getByText('Fresh canonical message', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Unpin', exact: true }).click();
  await expect(details.getByText('Fresh canonical message', { exact: true })).toHaveCount(0);
  await details.getByRole('tab', { name: 'Bookmarks', exact: true }).click();
  await details.getByPlaceholder('Label', { exact: true }).fill('Operator runbook');
  await details.getByPlaceholder('https://...', { exact: true }).fill('https://example.invalid/runbook');
  await details.getByRole('button', { name: 'Add link bookmark', exact: true }).click();
  await expect(details.getByText('Operator runbook', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Delete bookmark', exact: true }).click();
  await expect(details.getByText('Operator runbook', { exact: true })).toHaveCount(0);
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete message', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete this message?', exact: true }).getByRole('button', { name: 'Delete message', exact: true }).click();
  await expect(page.getByText('This message was deleted.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Deleted content', exact: true }).click();
  const deleted = page.getByRole('dialog', { name: 'Deleted chat content', exact: true });
  await deleted.getByRole('button', { name: 'Restore message', exact: true }).click();
  await expect(deleted.getByText('No deleted messages.', { exact: true })).toBeVisible();
  await deleted.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText('Restored business message', { exact: true })).toBeVisible();
  expect(state.pins).toHaveLength(0); expect(state.bookmarks).toHaveLength(0);
});

test('CMS-FRESH15 Chat metadata settings invite moderation archive delete and restore remain current', async ({ page }) => {
  test.setTimeout(90_000);
  const state = await installChatBusinessFixture(page);
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByLabel('Title', { exact: true }).fill('Updated business room');
  await details.getByLabel('Topic', { exact: true }).fill('Fresh operational topic');
  await details.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect(details.getByLabel('Title', { exact: true })).toHaveValue('Updated business room');
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Updated business room', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await details.getByRole('button', { name: 'Archive conversation', exact: true }).click();
  await expect(details.getByRole('button', { name: 'Unarchive conversation', exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Unarchive conversation', exact: true }).click();
  await expect(details.getByRole('button', { name: 'Archive conversation', exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Invite members', exact: true }).click();
  const invite = page.getByRole('dialog', { name: 'Invite Members', exact: true });
  await invite.getByRole('checkbox').check();
  await invite.getByRole('button', { name: 'Invite 1 member', exact: true }).click();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await details.getByRole('tab', { name: 'Members', exact: true }).click();
  await expect(details.getByText('Room Peer', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Show moderation tools', exact: true }).click();
  await page.getByPlaceholder('Target user id', { exact: true }).fill(state.peer.id);
  await page.getByRole('button', { name: 'Mute member', exact: true }).click();
  await expect(page.getByText('MUTE applied.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await details.getByRole('tab', { name: 'Settings', exact: true }).click();
  await details.getByRole('button', { name: 'Delete conversation permanently', exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(details).toHaveCount(0);
  await page.getByRole('button', { name: 'Deleted content', exact: true }).click();
  const deleted = page.getByRole('dialog', { name: 'Deleted chat content', exact: true });
  await expect(deleted.getByText('Updated business room', { exact: true })).toBeVisible();
  await deleted.getByRole('button', { name: 'Restore conversation', exact: true }).click();
  await expect(deleted.getByText('No deleted conversations.', { exact: true })).toBeVisible();
  expect(state.room.state).toBe('ACTIVE');
  expect(state.members.some(member => member.user_id === state.peer.id)).toBe(true);
});

test('CMS-FRESH15 deleting the selected conversation closes Details and releases inbox actions', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByRole('button', { name: 'Delete conversation permanently', exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(details).toHaveCount(0);
  await page.getByRole('button', { name: 'Deleted content', exact: true }).click();
  const deleted = page.getByRole('dialog', { name: 'Deleted chat content', exact: true });
  await expect(deleted.getByText('Business room', { exact: true })).toBeVisible();
  expect(state.writes.filter(write => write.method === 'DELETE' && write.path === '/api/v1/chat/conversations/room-business')).toHaveLength(1);
});

test('CMS-FRESH15 a delayed delete of A cannot close Details or navigate away from B', async ({ page }) => {
  const state = await installChatBusinessFixture(page, { holdDelete: true, otherRoom: true });
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByRole('button', { name: 'Delete conversation permanently', exact: true }).click();
  await expect.poll(state.deleteStarted).toBe(true);
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: /^Other business room / }).click();
  await expect(page).toHaveURL(/\/chat\/room-other$/);
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(details.getByLabel('Title', { exact: true })).toHaveValue('Other business room');
  await page.evaluate(() => {
    const routes: string[] = [];
    (window as any).__chatDeleteRouteChanges = routes;
    const push = history.pushState.bind(history), replace = history.replaceState.bind(history);
    history.pushState = (...args) => {
      routes.push(new URL(String(args[2] ?? location.href), location.href).pathname);
      return push(...args);
    };
    history.replaceState = (...args) => {
      routes.push(new URL(String(args[2] ?? location.href), location.href).pathname);
      return replace(...args);
    };
  });
  const deletedResponse = page.waitForResponse(response => response.request().method() === 'DELETE' && new URL(response.url()).pathname === '/api/v1/chat/conversations/room-business');
  const reconciledInbox = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/chat/conversations');
  state.releaseDelete();
  await (await deletedResponse).finished();
  await (await reconciledInbox).finished();
  // Every HTTP fixture response must settle before checking the page callback.
  // Desktop's automatic /chat -> first-room redirect must not hide a stale
  // navigate('/chat') by restoring B before a final-URL-only assertion.
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await page.evaluate(() => (window as any).__chatDeleteRouteChanges)).toEqual([]);
  await expect(page).toHaveURL(/\/chat\/room-other$/);
  await expect(details.getByLabel('Title', { exact: true })).toHaveValue('Other business room');
  expect(state.writes.filter(write => write.method === 'DELETE' && write.path === '/api/v1/chat/conversations/room-business')).toHaveLength(1);
});

test('CMS-FRESH15 Chat creates a DM and private group into the already cached inbox', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  await page.goto('/chat');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create Conversation', exact: true });
  await create.getByRole('checkbox').check();
  await create.getByRole('button', { name: 'Create conversation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Direct Room Peer', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await create.getByRole('combobox').first().click();
  await page.getByRole('option', { name: 'Private Group', exact: true }).click();
  await create.getByPlaceholder('Conversation title').fill('New private team');
  await create.getByRole('button', { name: 'Create conversation', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New private team', exact: true })).toBeVisible();
  expect(state.rooms.map(room => room.id)).toEqual(['room-business', 'room-dm-created', 'room-group-created']);
});


test('CMS-FRESH15 successful Chat send reaction and share link remain visible in one SPA', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  // Exercise the real manual-copy fallback deterministically, without clipboard permissions.
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('Clipboard unavailable'); } } }));
  await page.goto('/chat/room-business');
  const composer = page.getByLabel('Message composer', { exact: true });
  await composer.fill('Newly sent operational message');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const sent = page.locator('[data-chat-message-id="message-created"]');
  await expect(sent.getByText('Newly sent operational message', { exact: true })).toBeVisible();
  await expect(composer).toHaveValue('');
  await sent.getByRole('button', { name: 'Add reaction', exact: true }).click();
  await expect(sent.getByRole('button', { name: 'React with :thumbsup:', exact: true })).toHaveText(':thumbsup: 1');
  await page.getByRole('button', { name: 'Share link', exact: true }).click();
  await expect(page.getByLabel('Conversation share link', { exact: true })).toHaveValue(`${new URL(page.url()).origin}/chat/room-business`);
  expect(state.writes.filter(write => write.method === 'POST' && write.path.endsWith('/messages'))).toHaveLength(1);
  expect(state.writes.filter(write => write.method === 'POST' && write.path.endsWith('/reactions'))).toHaveLength(1);
  expect(state.writes.filter(write => write.method === 'POST' && write.path.endsWith('/share-link'))).toHaveLength(1);
});

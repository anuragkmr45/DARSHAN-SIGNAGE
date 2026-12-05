import { expect, test } from '@playwright/test';
import { chatSettingsValidationError, installChatBusinessFixture } from './helpers/chatBusinessFixture';

test('Chat missed socket hints reconcile open details while preserving unsaved settings and Composer', async ({ page }, testInfo) => {
  await page.clock.install();
  const state = await installChatBusinessFixture(page);
  await page.routeWebSocket('**/socket.io/**', socket => {
    socket.send('0{"sid":"chat-unavailable","upgrades":[],"pingInterval":3600000,"pingTimeout":3600000}');
    socket.onMessage(message => {
      const packet = String(message);
      if (packet.startsWith('40/chat')) socket.send('44/chat,{"message":"Controlled unavailable chat socket"}');
      if (packet.startsWith('40/notifications')) socket.send('40/notifications,{"sid":"quiet-notifications"}');
    });
  });
  await page.goto('/chat/room-business');
  const composer = page.getByLabel('Message composer', { exact: true });
  await composer.fill('Keep my unsent operational draft');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByLabel('Title', { exact: true }).fill('My unsaved room title');
  await page.clock.runFor(1000);
  let navigations = 0;
  const writes: string[] = [];
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations += 1; });
  page.on('request', request => { if (request.url().includes('/api/') && !['GET', 'HEAD'].includes(request.method())) writes.push(request.url()); });
  state.room.topic = 'Remotely updated clean topic';
  state.room.last_seq = 2;
  state.pins.push({ id: 'remote-pin', conversation_id: state.room.id, message_id: state.messages[0].id,
    pinned_by: state.peer.id, pinned_at: new Date().toISOString(), message: state.messages[0] });
  state.bookmarks.push({ id: 'remote-bookmark', conversation_id: state.room.id, type: 'LINK',
    label: 'Remote runbook', url: 'https://example.invalid/runbook', created_by: state.peer.id, created_at: new Date().toISOString() });
  state.members.push({ user_id: state.peer.id, role: 'MEMBER', email: state.peer.email,
    first_name: state.peer.first_name, last_name: state.peer.last_name, is_active: true });
  await page.clock.fastForward(60_001);
  await expect(details.getByLabel('Topic', { exact: true })).toHaveValue('Remotely updated clean topic');
  await expect(details.getByLabel('Title', { exact: true })).toHaveValue('My unsaved room title');
  await details.getByRole('tab', { name: 'Pins', exact: true }).click();
  await expect(details.getByText('Canonical business message', { exact: true })).toBeVisible();
  await details.getByRole('tab', { name: 'Bookmarks', exact: true }).click();
  await expect(details.getByText('Remote runbook', { exact: true })).toBeVisible();
  await details.getByRole('tab', { name: 'Members', exact: true }).click();
  await expect(details.getByText('Room Peer', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(composer).toHaveValue('Keep my unsent operational draft');
  expect(navigations).toBe(0);
  expect(writes).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('chat-missed-hints-draft-preserved.png'), fullPage: true });
});

test('Chat settings save preserves newer typing and uses the canonical response without repeating the write', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  let releaseSave!: () => void;
  const release = new Promise<void>(resolve => { releaseSave = resolve; });
  let submitted = false, writes = 0;
  await page.route('**/api/v1/chat/conversations/room-business', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    writes += 1; submitted = true;
    const payload = route.request().postDataJSON();
    const error = chatSettingsValidationError(payload);
    if (error) return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: error } }) });
    await release;
    Object.assign(state.room, payload, { title: payload.title.trim() });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ conversation: state.room }) });
  });
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByLabel('Title', { exact: true }).fill('  Canonical saved title  ');
  await details.getByLabel('Topic', { exact: true }).fill('Submitted topic');
  await details.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect.poll(() => submitted).toBe(true);
  await expect(details.getByRole('button', { name: 'Save settings', exact: true })).toBeDisabled();
  await details.getByLabel('Topic', { exact: true }).fill('Newer unsaved topic');
  releaseSave();
  await expect(details.getByRole('button', { name: 'Save settings', exact: true })).toBeEnabled();
  await expect(details.getByLabel('Title', { exact: true })).toHaveValue('Canonical saved title');
  await expect(details.getByLabel('Topic', { exact: true })).toHaveValue('Newer unsaved topic');
  expect(writes).toBe(1);
});

test('Chat settings accepts a title change with blank optional fields under the actual string contract', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByLabel('Title', { exact: true }).fill('Updated room with no topic');
  await details.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect.poll(() => state.room.title).toBe('Updated room with no topic');
  const writes = state.writes.filter(write => write.method === 'PATCH');
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ title: 'Updated room with no topic', topic: '', purpose: '' });
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(details.getByLabel('Title', { exact: true })).toHaveValue('Updated room with no topic');
});

test('Chat settings clears existing optional fields with empty strings and retains one saved write', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  state.room.topic = 'Original topic'; state.room.purpose = 'Original purpose';
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByLabel('Topic', { exact: true }).fill('');
  await details.getByLabel('Purpose', { exact: true }).fill('');
  await details.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect.poll(() => [state.room.topic, state.room.purpose]).toEqual(['', '']);
  const writes = state.writes.filter(write => write.method === 'PATCH');
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ title: 'Business room', topic: '', purpose: '' });
  await expect(details.getByLabel('Topic', { exact: true })).toHaveValue('');
  await expect(details.getByLabel('Purpose', { exact: true })).toHaveValue('');
});

test('Chat settings rejects blank and oversized titles before any write', async ({ page }) => {
  const state = await installChatBusinessFixture(page);
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  for (const title of ['', '   ', 'x'.repeat(256)]) {
    await details.getByLabel('Title', { exact: true }).fill(title);
    await expect(details.getByRole('button', { name: 'Save settings', exact: true })).toBeDisabled();
    await expect(details.getByRole('alert')).toContainText('Title must contain 1 to 255 characters');
  }
  expect(state.writes.filter(write => write.method === 'PATCH')).toEqual([]);
});

test('Chat saved pin with failed dependent GET stays saved and automatically recovers through reads only', async ({ page }) => {
  await page.clock.install();
  const state = await installChatBusinessFixture(page);
  let failPins = false, pinWrites = 0;
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/pin')) { pinWrites += 1; failPins = true; } });
  await page.route('**/api/v1/chat/conversations/room-business/pins', route => failPins
    ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Controlled read failure' } }) })
    : route.fallback());
  await page.goto('/chat/room-business');
  await page.getByRole('button', { name: 'More message actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Pin message', exact: true }).click();
  await page.clock.runFor(1500);
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Conversation Details', exact: true });
  await details.getByRole('tab', { name: 'Pins', exact: true }).click();
  await expect(details.getByRole('alert')).toContainText('Could not refresh pinned messages');
  await expect(details.getByText('Canonical business message', { exact: true })).toBeVisible();
  await expect(details.getByRole('button', { name: 'Unpin', exact: true })).toBeDisabled();
  expect(state.pins).toHaveLength(1);
  failPins = false;
  await page.clock.fastForward(60_001);
  await expect(details.getByRole('alert')).toHaveCount(0);
  await expect(details.getByRole('button', { name: 'Unpin', exact: true })).toBeEnabled();
  expect(pinWrites).toBe(1);
  expect(state.pins).toHaveLength(1);
});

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

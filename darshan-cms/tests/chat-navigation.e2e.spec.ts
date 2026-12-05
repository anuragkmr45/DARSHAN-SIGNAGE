import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { installControlledMediaUpload } from "./helpers/controlledMediaUpload";
import { expect, test, type Page, type Route } from "@playwright/test";
import { OPERATOR_TEST_ROLE_ID, testAuthorization } from "./helpers/selfAuthorization";

const origin = "http://127.0.0.1:5173";
const user = {
  id: "33333333-3333-4333-8333-333333333333",
  email: "chat.reader@example.invalid",
  first_name: "Chat",
  last_name: "Reader",
  role_id: OPERATOR_TEST_ROLE_ID,
  role: "OPERATOR",
  department_id: null,
};
const rooms = [
  { id: "room-a", type: "FORUM_OPEN", state: "ACTIVE", title: "Operations room", last_seq: 1, unread_count: 2, viewer_is_member: true, last_message: { id: "root-room-a", seq: 1, body_text: "Welcome to operations" } },
  { id: "room-b", type: "GROUP_CLOSED", state: "ACTIVE", title: "Planning room", last_seq: 1, unread_count: 0, viewer_is_member: true, last_message: { id: "root-room-b", seq: 1, body_text: "Welcome to planning" } },
];

async function installChatFixture(page: Page, options: { chatAdmin?: boolean; platformModerator?: boolean; rejectRemoval?: boolean; rootOutsideTimeline?: boolean; rootDeleted?: boolean; threadFailsInitially?: boolean; longHistory?: boolean; sendFails?: boolean } = {}) {
  const actor = options.platformModerator ? { ...user, role: "SUPER_ADMIN" } : user;
  const conversations = rooms.map((room) => ({
    ...room,
    last_seq: options.longHistory && room.id === "room-a" ? 240 : room.last_seq,
    viewer_role: options.chatAdmin ? "CHAT_ADMIN" : "MEMBER",
  }));
  let threadReads = 0;
  let sendWrites = 0;
  let longMainCount = 120;
  const longMainMessage = (seq: number) => ({
    id: seq === 1 ? "root-room-a" : `main-${seq}`, conversation_id: "room-a", seq,
    sender_id: user.id, body_text: `Main message ${seq}`,
    created_at: new Date(Date.UTC(2026, 10, 3, 1, 0, seq)).toISOString(), attachments: [], reactions: [],
  });
  const longReply = (index: number) => ({
    id: `reply-${index}`, conversation_id: "room-a", seq: 120 + index,
    sender_id: user.id, body_text: `Thread reply ${index}`,
    thread_root_id: "root-room-a", reply_to_message_id: "root-room-a",
    created_at: new Date(Date.UTC(2026, 10, 3, 2, 0, index)).toISOString(), attachments: [], reactions: [],
  });
  const pageHistory = <T extends { seq: number }>(items: T[], requestUrl: URL) => {
    const limit = Number(requestUrl.searchParams.get("limit") || 50);
    const beforeSeq = requestUrl.searchParams.get("beforeSeq");
    const afterSeq = requestUrl.searchParams.get("afterSeq");
    const aroundMessageId = requestUrl.searchParams.get("aroundMessageId");
    if (requestUrl.searchParams.get("latest") === "true" || beforeSeq || aroundMessageId) {
      const anchor = aroundMessageId && items.find((item) => "id" in item && item.id === aroundMessageId);
      const eligible = beforeSeq
        ? items.filter((item) => item.seq < Number(beforeSeq))
        : anchor ? items.filter((item) => item.seq <= anchor.seq) : items;
      return { items: eligible.slice(-limit), hasOlder: eligible.length > limit };
    }
    return { items: items.filter((item) => item.seq > Number(afterSeq || 0)).slice(0, limit) };
  };
  const members = [
    { user_id: user.id, role: "CHAT_ADMIN", is_system: false, is_active: true, email: user.email, first_name: "Chat", last_name: "Reader" },
    { user_id: "44444444-4444-4444-8444-444444444444", role: "MEMBER", is_system: false, is_active: true, email: "peer@example.invalid", first_name: "Room", last_name: "Peer" },
    { user_id: "55555555-5555-4555-8555-555555555555", role: "CHAT_ADMIN", is_system: true, is_active: true, email: "admin@example.invalid", first_name: "Site", last_name: "Admin" },
    { user_id: "66666666-6666-4666-8666-666666666666", role: "OWNER", is_system: false, is_active: true, email: "owner@example.invalid", first_name: "Room", last_name: "Owner" },
  ];
  await page.context().addCookies([
    { name: "access_token", value: "qa-session", url: origin, httpOnly: true, sameSite: "Lax" },
    { name: "csrf_token", value: "qa-csrf", url: origin, sameSite: "Lax" },
  ]);
  await page.route("**/config/app-config.json", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ cms: {
      environment: { name: "development", deploymentId: "chat-nav", cmsId: "chat-nav" },
      api: { baseUrl: new URL(route.request().url()).origin },
      realtime: { socketBaseUrl: new URL(route.request().url()).origin, socketTransports: ["websocket"] },
    } }),
  }));
  await page.route("**/api/v1/**", (route) => {
    const requestUrl = new URL(route.request().url());
    const path = requestUrl.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/auth/me") return json(actor);
    if (path === "/api/v1/auth/authorization") return json(testAuthorization(actor, [
      { action: "read", subject: "Conversation" },
      { action: "create", subject: "Conversation" },
      ...(options.platformModerator ? [{ action: "manage", subject: "Conversation" }] : []),
    ], { roleId: OPERATOR_TEST_ROLE_ID }));
    if (path === "/api/v1/roles") return json({ items: [{ id: OPERATOR_TEST_ROLE_ID, name: "OPERATOR", permissions: { inherits: [], grants: [{ action: "read", subject: "Conversation" }] } }], page: 1, limit: 100, total: 1 });
    if (path === "/api/v1/users") return json({ items: [user], page: 1, limit: 100, total: 1 });
    if (path === "/api/v1/notifications/unread-count") return json({ unread_total: 0 });
    if (path === "/api/v1/media" && route.request().method() === "GET") return json({
      items: [{
        id: "qa-document", name: "QA plan", filename: "QA plan.pdf", type: "DOCUMENT",
        content_type: "application/pdf", status: "READY", size: 1024, media_url: null,
      }],
      page: 1, limit: 100, total: 1,
    });
    if (path === "/api/v1/chat/messages/root-room-a" && route.request().method() === "PATCH") {
      return json({ error: { code: "EDIT_REJECTED", message: "Message could not be saved." } }, 500);
    }
    if (path === "/api/v1/chat/conversations") return json({ items: conversations });
    if (/^\/api\/v1\/chat\/conversations\/room-[ab]\/participants$/.test(path)) return json({ items: members.map(({ user_id, email, first_name, last_name }) => ({ id: user_id, email, first_name, last_name })) });
    if (/^\/api\/v1\/chat\/conversations\/room-[ab]\/members$/.test(path) && route.request().method() === "GET") {
      return options.chatAdmin ? json({ items: members }) : json({ error: { code: "FORBIDDEN", message: "Forbidden" } }, 403);
    }
    if (path === "/api/v1/chat/conversations/room-b/members/remove" && route.request().method() === "POST") {
      if (options.rejectRemoval) return json({ error: { code: "FORBIDDEN", message: "Permission changed" } }, 403);
      const { userId } = route.request().postDataJSON() as { userId: string };
      const index = members.findIndex((member) => member.user_id === userId);
      if (index !== -1) members.splice(index, 1);
      return json({ success: true });
    }
    const readRoom = path.match(/^\/api\/v1\/chat\/conversations\/(room-[ab])\/read$/)?.[1];
    if (readRoom && route.request().method() === "POST") {
      const conversation = conversations.find((item) => item.id === readRoom);
      if (conversation) conversation.unread_count = 0;
      return json({ conversation_id: readRoom, last_read_seq: 1 });
    }
    const roomId = path.match(/^\/api\/v1\/chat\/conversations\/(room-[ab])$/)?.[1];
    if (roomId) {
      const conversation = conversations.find((item) => item.id === roomId);
      return json({ conversation, viewer: { is_member: true, role: options.chatAdmin ? "CHAT_ADMIN" : "MEMBER" } });
    }
    const messagesRoom = path.match(/^\/api\/v1\/chat\/conversations\/(room-[ab])\/messages$/)?.[1];
    if (messagesRoom && route.request().method() === "POST") {
      sendWrites += 1;
      if (options.sendFails) {
        return json({ error: { code: "TEMPORARY", message: "Message delivery could not be confirmed." } }, 503);
      }
    }
    if (messagesRoom && options.longHistory && messagesRoom === "room-a") {
      return json(pageHistory(Array.from({ length: longMainCount }, (_value, index) => longMainMessage(index + 1)), requestUrl));
    }
    if (messagesRoom) return json({ items: options.rootOutsideTimeline && messagesRoom === "room-a" ? [] : [{
      id: `root-${messagesRoom}`, conversation_id: messagesRoom, seq: 1,
      sender_id: user.id, body_text: `Welcome to ${messagesRoom}`,
      created_at: "2026-11-03T01:00:00Z", attachments: [], reactions: [],
    }] });
    if (/\/thread\//.test(path)) {
      threadReads += 1;
      if (options.threadFailsInitially && threadReads <= 2) return json({ error: { code: "TEMPORARY", message: "Thread unavailable" } }, 503);
      if (options.longHistory) return json({
        threadRootId: "root-room-a", rootMessage: longMainMessage(1),
        ...pageHistory(Array.from({ length: 120 }, (_value, index) => longReply(index + 1)), requestUrl),
      });
      return json({
        threadRootId: "root-room-a",
        rootMessage: options.rootDeleted ? {
          id: "root-room-a", conversation_id: "room-a", seq: 1,
          sender_id: user.id, body_text: null, deleted_at: "2026-11-04T01:00:00Z",
          created_at: "2026-11-03T01:00:00Z", attachments: [], reactions: [],
        } : options.rootOutsideTimeline ? {
          id: "root-room-a", conversation_id: "room-a", seq: 1,
          sender_id: user.id, body_text: "Older parent outside the current message page",
          created_at: "2026-11-03T01:00:00Z",
          attachments: [{ media_asset_id: "media-old", filename: "Old plan.pdf", content_type: "application/pdf" }],
          reactions: [],
        } : undefined,
        items: [],
      });
    }
    if (/\/pins$|\/bookmarks$/.test(path)) return json({ items: [] });
    return json({});
  });
  return {
    addMainMessages: (count: number) => { longMainCount += count; },
    getSendWrites: () => sendWrites,
    renameOperationsRoom: (title: string) => { conversations[0].title = title; },
  };
}

test("Jump to latest stays above the composer and a normal pointer click scrolls and marks the latest message read", async ({ page }, testInfo) => {
  const fixture = await installChatFixture(page, { longHistory: true });
  let sendChat: ((event: string, payload: unknown) => void) | undefined;
  await page.routeWebSocket("**/socket.io/**", socket => {
    socket.send('0{"sid":"jump-pointer","upgrades":[],"pingInterval":3600000,"pingTimeout":3600000}');
    socket.onMessage(message => {
      const packet = String(message);
      if (packet.startsWith("40/chat")) socket.send('40/chat,{"sid":"jump-chat"}');
      const match = packet.match(/^42\/chat,(\d+)\[/);
      if (match && packet.includes('"chat:subscribe"')) socket.send(`43/chat,${match[1]}[{"subscribed":["room-a","room-b"],"rejected":[]}]`);
    });
    sendChat = (event, payload) => socket.send(`42/chat,${JSON.stringify([event, payload])}`);
  });
  const reads: number[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/chat/conversations/room-a/read") {
      reads.push(request.postDataJSON()?.lastReadSeq);
    }
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/chat/room-a");
  const viewport = page.getByRole("region", { name: "Conversation messages", exact: true });
  const composer = page.getByLabel("Message composer", { exact: true });
  await expect(page.getByText("Main message 120", { exact: true })).toBeVisible();
  await expect.poll(() => reads.includes(120)).toBe(true);
  await composer.fill("Keep this unsent draft");
  let navigations = 0;
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations += 1; });
  let latest = 120;
  for (const size of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await viewport.hover();
    await page.mouse.wheel(0, -1600);
    await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(100);
    fixture.addMainMessages(1); latest += 1;
    await expect.poll(() => Boolean(sendChat)).toBe(true);
    sendChat!("chat:message:new", { conversationId: "room-a", message: { id: `main-${latest}`, seq: latest,
      conversation_id: "room-a", sender_id: user.id, body_text: `Main message ${latest}`, created_at: new Date().toISOString(), attachments: [], reactions: [] } });
    const jump = page.getByRole("button", { name: "Jump to latest message", exact: true });
    await expect(jump).toBeVisible();
    expect(reads).not.toContain(latest);
    const hit = await jump.evaluate(button => {
      const rect = button.getBoundingClientRect(), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const actual = document.elementFromPoint(x, y);
      return { x, y, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        actualHit: actual === button || Boolean(actual && button.contains(actual)), hitTag: actual?.tagName ?? null };
    });
    expect(hit.actualHit).toBe(true);
    const viewportBox = (await viewport.boundingBox())!, composerBox = (await composer.boundingBox())!;
    expect(hit.rect.y).toBeGreaterThanOrEqual(viewportBox.y);
    expect(hit.rect.y + hit.rect.height).toBeLessThanOrEqual(viewportBox.y + viewportBox.height);
    expect(hit.rect.y + hit.rect.height).toBeLessThan(composerBox.y);
    await writeFile(testInfo.outputPath(`jump-pointer-${size.width}.json`), JSON.stringify({ ...size, ...hit }, null, 2));
    await page.screenshot({ path: testInfo.outputPath(`jump-pointer-${size.width}.png`), fullPage: true });
    await jump.click(); // Real pointer hit; no forced click or DOM dispatch.
    await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(24);
    await expect(jump).toHaveCount(0);
    await expect.poll(() => reads.includes(latest)).toBe(true);
    await expect(composer).toHaveValue("Keep this unsent draft");
  }
  expect(navigations).toBe(0);
});

test("typing expires without a stop packet and cannot stick across a subscription refresh or disconnect", async ({ page }, testInfo) => {
  const fixture = await installChatFixture(page);
  let sendChat: ((event: string, payload: unknown) => void) | undefined;
  let disconnectChat: (() => void) | undefined;
  await page.routeWebSocket("**/socket.io/**", socket => {
    socket.send('0{"sid":"typing-lifecycle","upgrades":[],"pingInterval":25000,"pingTimeout":20000}');
    socket.onMessage(message => {
      const packet = String(message);
      if (packet.startsWith("40/chat")) socket.send('40/chat,{"sid":"typing-chat"}');
      const match = packet.match(/^42\/chat,(\d+)\[/);
      if (match && packet.includes('"chat:subscribe"')) socket.send(`43/chat,${match[1]}[{"subscribed":["room-a","room-b"],"rejected":[]}]`);
    });
    sendChat = (event, payload) => socket.send(`42/chat,${JSON.stringify([event, payload])}`);
    disconnectChat = () => socket.close();
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/chat/room-a");
  await expect(page.getByText("Welcome to room-a", { exact: true })).toBeVisible();
  await expect.poll(() => Boolean(sendChat)).toBe(true);
  let navigations = 0;
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations += 1; });
  const typing = page.getByText("Room Peer is typing...", { exact: true });
  const hint = () => sendChat!("chat:typing", { conversationId: "room-a", userId: "44444444-4444-4444-8444-444444444444", isTyping: true, ttlSeconds: 7 });
  hint(); await expect(typing).toBeVisible();
  fixture.renameOperationsRoom("Operations room updated");
  sendChat!("chat:inbox:changed", { conversationId: "room-a" });
  await expect(page.getByText("Operations room updated", { exact: true }).first()).toBeVisible();
  await expect(typing).toHaveCount(0);
  hint(); await expect(typing).toBeVisible();
  await expect(typing).toHaveCount(0, { timeout: 8500 });
  hint(); await expect(typing).toBeVisible();
  disconnectChat!(); await expect(typing).toHaveCount(0);
  expect(navigations).toBe(0);
  await page.screenshot({ path: testInfo.outputPath("typing-expired-without-refresh.png"), fullPage: true });
});

test("an uncertain send response is not retried automatically", async ({ page }) => {
  const fixture = await installChatFixture(page, { sendFails: true });
  await page.goto("/chat/room-a");
  await page.getByLabel("Message composer").fill("Send this message once");
  await page.getByRole("button", { name: "Send message" }).click();

  await expect(page.getByRole("main").getByText("Message delivery could not be confirmed.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await page.waitForTimeout(2_500);
  expect(fixture.getSendWrites()).toBe(1);

  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => fixture.getSendWrites()).toBe(2);
});

test("chat admin reviews members and confirms removal while system and self controls stay protected", async ({ page }, testInfo) => {
  await installChatFixture(page, { chatAdmin: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chat/room-b");
  await page.getByRole("button", { name: "Details" }).click();
  const details = page.getByRole("dialog", { name: "Conversation Details" });
  const scrim = page.locator(".app-scrim").first();
  await expect(scrim).toBeVisible();
  const scrimAppearance = await scrim.evaluate((element) => {
    const root = document.documentElement;
    const originalDark = root.classList.contains("dark");
    root.classList.remove("dark");
    const light = getComputedStyle(element).backgroundColor;
    root.classList.add("dark");
    const dark = getComputedStyle(element).backgroundColor;
    root.classList.toggle("dark", originalDark);
    return { light, dark, blur: getComputedStyle(element).backdropFilter };
  });
  expect(scrimAppearance.blur).toBe("none");
  expect(scrimAppearance.light).not.toBe("rgba(0, 0, 0, 0)");
  expect(scrimAppearance.dark).not.toBe(scrimAppearance.light);
  await details.getByRole("tab", { name: "Members" }).click();
  await expect(details.getByText("Room Peer")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("chat-members-before-removal.png"), fullPage: true });
  await expect(details.getByRole("button", { name: "Remove Chat Reader" })).toHaveCount(0);
  await expect(details.getByRole("button", { name: "Remove Site Admin" })).toHaveCount(0);
  await expect(details.getByRole("button", { name: "Remove Room Owner" })).toHaveCount(0);
  await details.getByRole("button", { name: "Remove Room Peer" }).click();
  await expect(page.getByRole("dialog", { name: "Remove member?" })).toBeVisible();
  await page.getByRole("dialog", { name: "Remove member?" }).getByRole("button", { name: "Remove member" }).click();
  await expect(details.getByText("Room Peer")).toHaveCount(0);
});

test("chat admin keeps removal confirmation open when server denies a stale action", async ({ page }) => {
  await installChatFixture(page, { chatAdmin: true, rejectRemoval: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chat/room-b");
  await page.getByRole("button", { name: "Details" }).click();
  await page.getByRole("dialog", { name: "Conversation Details" }).getByRole("tab", { name: "Members" }).click();
  await page.getByRole("button", { name: "Remove Room Peer" }).click();
  await page.getByRole("dialog", { name: "Remove member?" }).getByRole("button", { name: "Remove member" }).click();
  await expect(page.getByRole("dialog", { name: "Remove member?" })).toBeVisible();
  await expect(page.getByText("Room Peer", { exact: true })).toBeVisible();
});

test("open forum roster explains that membership removal cannot revoke access", async ({ page }) => {
  await installChatFixture(page, { chatAdmin: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chat/room-a");
  await page.getByRole("button", { name: "Details" }).click();
  const details = page.getByRole("dialog", { name: "Conversation Details" });
  await details.getByRole("tab", { name: "Members" }).click();
  await expect(details.getByText("Recorded forum members.")).toBeVisible();
  await expect(details.getByText(/Removing a membership would not revoke access/)).toBeVisible();
  await expect(details.getByRole("button", { name: "Remove Room Peer" })).toHaveCount(0);
});

test("phone chat member roster stays within the viewport", async ({ page }, testInfo) => {
  await installChatFixture(page, { chatAdmin: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/chat/room-b");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Details" }).click();
  const details = page.getByRole("dialog", { name: "Conversation Details" });
  await details.getByRole("tab", { name: "Members" }).click();
  await expect(details.getByRole("button", { name: "Remove Room Peer" })).toBeVisible();
  const box = await details.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeLessThan(2);
  expect(box!.width).toBeGreaterThan(380);
  await page.screenshot({ path: testInfo.outputPath("phone-chat-members.png"), fullPage: true });
});

test("phone chat follows list, conversation and thread routes without losing text drafts", async ({ page }, testInfo) => {
  await installChatFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/chat");
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByLabel("Search conversations")).toBeVisible();
  await expect(page.getByRole("button", { name: /Operations room/ })).toContainText("2");
  await page.screenshot({ path: testInfo.outputPath("phone-chat-list.png"), fullPage: true });

  await page.getByRole("button", { name: /Operations room/ }).click();
  await expect(page).toHaveURL(/\/chat\/room-a$/);
  await expect(page.getByRole("button", { name: "Chats" })).toBeVisible();
  await expect(page.getByLabel("Search conversations")).toBeHidden();
  await page.getByLabel("Message composer").fill("Unsent operations draft");
  await page.getByRole("button", { name: "More message actions" }).click();
  await page.getByRole("menuitem", { name: "Delete message" }).click();
  await expect(page.getByRole("dialog", { name: "Delete this message?" })).toBeVisible();
  await page.getByRole("dialog", { name: "Delete this message?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Welcome to room-a")).toBeVisible();
  await page.getByRole("button", { name: "More message actions" }).click();
  await page.getByRole("menuitem", { name: "Edit message" }).click();
  await page.getByLabel("Edit message text").fill("Keep this unsaved edit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await expect(page.getByLabel("Edit message text")).toHaveValue("Keep this unsaved edit");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath("phone-chat-conversation.png"), fullPage: true });
  await page.getByRole("button", { name: "Chats" }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByRole("button", { name: /Operations room/ })).not.toContainText("2");
  await page.getByRole("button", { name: /Planning room/ }).click();
  await page.getByLabel("Message composer").fill("Unsent planning draft");
  await page.getByRole("button", { name: "Chats" }).click();
  await page.getByRole("button", { name: /Operations room/ }).click();
  await expect(page.getByLabel("Message composer")).toHaveValue("Unsent operations draft");

  await page.getByRole("button", { name: "Reply in thread" }).first().click();
  await expect(page).toHaveURL(/\/chat\/room-a\/thread\/root-room-a$/);
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread).toBeVisible();
  await expect(thread.getByRole("button", { name: "More message actions" })).toHaveCount(0);
  await expect.poll(async () => (await thread.boundingBox())?.x ?? 999).toBeLessThan(2);
  expect((await thread.boundingBox())?.width).toBeGreaterThan(380);
  await page.getByLabel("Thread reply composer").fill("Unsent thread draft");
  await page.screenshot({ path: testInfo.outputPath("phone-chat-thread.png"), fullPage: true });
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(/\/chat\/room-a$/);
  await page.getByRole("button", { name: "Reply in thread" }).first().click();
  await expect(page.getByLabel("Thread reply composer")).toHaveValue("Unsent thread draft");
});

test("an unsent attachment stays with its conversation across desktop and phone navigation", async ({ page }) => {
  await installChatFixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chat/room-a");

  await page.getByRole("button", { name: "Attach files" }).click();
  const picker = page.getByRole("dialog", { name: "Add Attachments" });
  await expect(picker.getByText("QA plan", { exact: true }).first()).toBeVisible();
  await picker.getByRole("button", { name: "Add" }).click();
  await picker.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("Pending Attachments")).toBeVisible();
  await expect(page.getByText("QA plan", { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.getByRole("button", { name: /Planning room/ }).click();
  await expect(page.getByLabel("Message composer")).toBeVisible();
  await expect(page.getByText("Pending Attachments")).toBeHidden();
  await page.getByRole("button", { name: /Operations room/ }).click();
  await expect(page.getByText("QA plan", { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Chats" }).click();
  await page.getByRole("button", { name: /Operations room/ }).click();
  await expect(page.getByText("QA plan", { exact: true }).filter({ visible: true }).first()).toBeVisible();
});

test("a verifying upload survives a chat switch and cannot be sent before it is ready", async ({ page }) => {
  await installChatFixture(page);
  let mediaReady = false;
  const media = (status: "PROCESSING" | "READY") => ({
    id: "qa-upload-media", name: "QA upload", filename: "QA upload.pdf", type: "DOCUMENT",
    content_type: "application/pdf", status, size: 12, media_url: null,
  });
  const json = (route: Route, body: unknown) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/v1/media/upload-policy", (route) => json(route, {
    max_bytes: 10_000_000, max_mb: 10, multipart_threshold_bytes: 5_000_000,
    part_size_bytes: 5_000_000, multipart_concurrency: 3, allowed_mime_types: ["application/pdf"],
  }));
  await page.route("**/api/v1/media/uploads", (route) => json(route, {
    session_id: "qa-upload-session", media_id: "qa-upload-media", state: "ACTIVE", strategy: "single",
    expires_at: "2099-01-01T00:00:00Z", part_size: null, part_count: 1, uploaded_parts: [],
    upload_url: `${origin}/qa-upload-storage`, media: null,
  }));
  await page.route("**/qa-upload-storage", (route) => route.fulfill({ status: 200, headers: { ETag: '"qa-upload"' } }));
  await page.route("**/api/v1/media/uploads/qa-upload-session/complete", (route) => json(route, {
    session_id: "qa-upload-session", media_id: "qa-upload-media", state: "COMPLETED", strategy: "single",
    expires_at: "2099-01-01T00:00:00Z", part_size: null, part_count: 1, uploaded_parts: [],
    media: media("PROCESSING"),
  }));
  await page.route("**/api/v1/media/qa-upload-media", (route) => json(route, media(mediaReady ? "READY" : "PROCESSING")));

  await page.goto("/chat/room-a");
  await page.getByRole("button", { name: "Attach files" }).click();
  const picker = page.getByRole("dialog", { name: "Add Attachments" });
  await picker.getByRole("tab", { name: "Upload New" }).click();
  await picker.locator('input[type="file"]').setInputFiles({
    name: "QA upload.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nQA\n"),
  });
  await expect(picker.getByText("processing", { exact: true })).toBeVisible();
  await picker.getByRole("button", { name: "Close" }).click();
  await page.getByLabel("Message composer").fill("Wait for verified attachment");
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();

  await page.getByRole("button", { name: /Planning room/ }).click();
  await page.getByRole("button", { name: /Operations room/ }).click();
  await expect(page.getByLabel("Message composer")).toHaveValue("Wait for verified attachment");
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();

  mediaReady = true;
  await expect(page.getByText("Pending Attachments")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
});

test("long chats and threads open at the latest page, load older, and catch up without duplicates", async ({ page }) => {
  const fixture = await installChatFixture(page, { longHistory: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chat/room-a");
  await expect(page.getByText("Main message 120", { exact: true })).toBeVisible();
  await expect(page.getByText("Main message 1", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.getByText("Main message 70", { exact: true })).toBeVisible();
  await expect(page.getByText("Main message 70", { exact: true })).toHaveCount(1);

  fixture.addMainMessages(55);
  await page.getByRole("button", { name: "Check for new messages" }).first().click();
  await expect(page.getByText("Main message 175", { exact: true })).toBeVisible();
  await expect(page.getByText("Main message 120", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Main message 70", { exact: true })).toHaveCount(1);

  await page.goto("/chat/room-a/thread/root-room-a");
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread.getByText("Thread reply 120", { exact: true })).toBeVisible();
  await expect(thread.getByText("Thread reply 1", { exact: true })).toHaveCount(0);
  await thread.getByRole("button", { name: "Load earlier thread replies" }).click();
  await expect(thread.getByText("Thread reply 70", { exact: true })).toBeVisible();
  await expect(thread.getByText("Thread reply 70", { exact: true })).toHaveCount(1);

  await page.goto("/chat/room-a?focusMessageId=main-4");
  await expect(page.getByText("Main message 4", { exact: true })).toBeVisible();
  await expect(page.getByText("Main message 120", { exact: true })).toHaveCount(0);
  await expect(page.getByText("This message is earlier in the conversation.")).toHaveCount(0);

  await page.goto("/chat/room-a/thread/root-room-a?focusReplyId=reply-4");
  const focusedThread = page.getByRole("dialog", { name: "Thread" });
  await expect(focusedThread.getByText("Thread reply 4", { exact: true })).toBeVisible();
  await expect(focusedThread.getByLabel("Selected thread reply")).toContainText("Thread reply 4");
  await expect(focusedThread.getByText("Thread reply 120", { exact: true })).toHaveCount(0);
});

test("an old thread deep link shows its parent even when the main message page omits it", async ({ page }, testInfo) => {
  await installChatFixture(page, { rootOutsideTimeline: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/chat/room-a/thread/root-room-a");
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread).toBeVisible();
  await expect(thread.getByText("Parent Message")).toBeVisible();
  await expect(thread.getByText("Older parent outside the current message page")).toBeVisible();
  await expect(thread.getByText("Old plan.pdf").first()).toBeVisible();
  await expect(thread.getByText("No replies yet.")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("old-thread-parent-390.png"), fullPage: true });
});

test("legacy conversation links open the list, room, and thread on direct load", async ({ page }) => {
  await installChatFixture(page, { rootOutsideTimeline: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/conversations");
  await expect(page.getByLabel("Search conversations")).toBeVisible();
  await page.goto("/conversations/room-a");
  await expect(page.getByLabel("Message composer")).toBeVisible();
  await page.goto("/conversations/room-a/thread/root-room-a");
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread).toBeVisible();
  await expect(thread.getByText("Older parent outside the current message page")).toBeVisible();
});

test("a failed thread read shows Retry without claiming there are no replies", async ({ page }) => {
  await installChatFixture(page, { rootOutsideTimeline: true, threadFailsInitially: true });
  await page.goto("/chat/room-a/thread/root-room-a");
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread.getByRole("alert")).toContainText("Couldn’t load this thread");
  await expect(thread.getByText("No replies yet.")).toHaveCount(0);
  await expect(thread.getByText("Up to date")).toHaveCount(0);
  await expect(thread.getByLabel("Thread reply composer")).toBeDisabled();
  await thread.getByRole("button", { name: "Retry thread" }).click();
  await expect(thread.getByText("Older parent outside the current message page")).toBeVisible();
  await expect(thread.getByText("No replies yet.")).toBeVisible();
  await expect(thread.getByLabel("Thread reply composer")).toBeEnabled();
});

test("the thread uses the server's deleted parent over a stale main-timeline copy", async ({ page }) => {
  await installChatFixture(page, { rootDeleted: true });
  await page.goto("/chat/room-a/thread/root-room-a");
  const thread = page.getByRole("dialog", { name: "Thread" });
  await expect(thread.getByText("This message was deleted.")).toBeVisible();
  await expect(thread.getByText("Welcome to room-a")).toHaveCount(0);
});

test("desktop chat keeps the list and conversation visible together", async ({ page }, testInfo) => {
  await installChatFixture(page);
  await page.setViewportSize({ width: 820, height: 900 });
  await page.goto("/chat");
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByLabel("Search conversations")).toBeVisible();
  await expect(page.getByLabel("Message composer")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("tablet-chat-list.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page).toHaveURL(/\/chat\/room-a$/);
  await expect(page.getByLabel("Search conversations")).toBeVisible();
  await expect(page.getByLabel("Message composer")).toBeVisible();
  await expect(page.getByRole("button", { name: "Chats" })).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("desktop-chat.png"), fullPage: true });
});


test("CMS-FRESH15 caller direct Composer drop upload refreshes warmed picker and stages verified attachment", async ({ page }) => {
  await installChatFixture(page);
  const items: any[] = [{ id: 'existing-upload-picker', name: 'Existing picker asset', filename: 'existing.pdf', type: 'DOCUMENT', content_type: 'application/pdf', status: 'READY', media_url: null }];
  await page.route('**/api/v1/media?*', route => route.fulfill({ json: { items, page: 1, limit: 100, total: items.length } }));
  const upload = await installControlledMediaUpload(page, media => items.push(media));
  await page.goto('/chat/room-a');
  await page.evaluate(() => { (window as any).__callerUploadSpa = 'retained'; });
  const documentMarker = await page.evaluate(() => { const token = crypto.randomUUID(); (window as any).__callerUploadDocument = token; return token; });
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Add Attachments', exact: true });
  await expect(picker.locator('div.rounded-md.border.p-3').filter({ has: page.locator('span.truncate').filter({ hasText: /^Existing picker asset$/ }) }).getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  await expect(picker.getByText('Composer direct drop.pdf', { exact: true })).toHaveCount(0);
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['%PDF-1.4\nOwned composer upload\n'], 'Composer direct drop.pdf', { type: 'application/pdf' }));
    return data;
  });
  await page.getByLabel('Message composer', { exact: true }).dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();
  await expect(page.getByText('Pending Attachments', { exact: true })).toBeVisible();
  await expect(page.getByText(upload.id, { exact: true })).toBeVisible();
  await expect(page.getByText(upload.id, { exact: true }).locator('..').getByText('Composer direct drop', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  await expect(picker.locator('div.rounded-md.border.p-3').filter({ has: page.locator('span.truncate').filter({ hasText: /^Composer direct drop$/ }) }).getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__callerUploadDocument)).toBe(documentMarker);
  expect(upload.writes).toEqual(['create', 'storage', 'complete']);
  const bytes = Buffer.from('%PDF-1.4\nOwned composer upload\n');
  expect(upload.requests).toEqual([
    { method: 'POST', path: '/api/v1/media/uploads', body: expect.objectContaining({ filename: 'Composer direct drop.pdf', display_name: 'Composer direct drop', content_type: 'application/pdf', size: bytes.length, checksum_sha256: createHash('sha256').update(bytes).digest('hex') }) },
    { method: 'PUT', path: '/controlled-upload-storage', bytes: bytes.toString('base64') },
    { method: 'POST', path: `/api/v1/media/uploads/${upload.sessionId}/complete`, body: {} },
  ]);
  expect(await page.evaluate(() => (window as any).__callerUploadSpa)).toBe('retained');
});


test("operator sees participant names and mentions an existing administrator outside their user directory", async ({ page }, testInfo) => {
  await installChatFixture(page);
  const adminId = "55555555-5555-4555-8555-555555555555";
  await page.route("**/api/v1/chat/conversations/room-a/messages?**", route => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ items: [{ id: "admin-message", seq: 1,
      sender_id: adminId, body_text: "Welcome from administrator", created_at: "2026-12-04T01:00:00Z", attachments: [], reactions: [] }] }),
  }));
  await page.goto("/chat/room-a");
  const message = page.locator('[data-chat-message-id="admin-message"]');
  await expect(message.getByText("Site Admin", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(message.getByText(adminId, { exact: true })).toHaveCount(0);
  const composer = page.getByLabel("Message composer");
  await composer.fill("@Site");
  await expect(page.getByRole("option", { name: /Site Admin/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("operator-participant-name-and-mention.png"), fullPage: true });
  await page.getByRole("option", { name: /Site Admin/ }).click();
  await expect(composer).toHaveValue(`@${adminId} `);
});

test("sidebar shows conversation unread activity outside the inbox", async ({ page }, testInfo) => {
  await installChatFixture(page);
  await page.route("**/api/v1/auth/authorization", route => route.fulfill({ contentType: "application/json", body: JSON.stringify(testAuthorization(user, [
    { action: "read", subject: "Conversation" }, { action: "read", subject: "Notification" },
  ], { roleId: OPERATOR_TEST_ROLE_ID })) }));
  await page.route("**/api/v1/notifications?**", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: [], pagination: { total: 0, limit: 50, page: 1 } }) }));
  await page.goto("/notifications");
  await expect(page.getByRole("link", { name: "Conversations, 2 unread" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("sidebar-unread-outside-chat.png"), fullPage: true });
});

test("superadmin moderation tools scroll to the bottom without clipping or issuing an action", async ({ page }, info) => {
  await installChatFixture(page, { platformModerator: true });
  let moderationWrites = 0;
  page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/moderation")) moderationWrites++; });
  for (const height of [600, 420]) {
    await page.setViewportSize({ width: 1366, height });
    await page.goto("/chat/room-a");
    await page.getByRole("button", { name: "Show moderation tools", exact: true }).click();
    const tools = page.getByRole("region", { name: "Conversation moderation", exact: true });
    await expect(tools).toBeVisible();
    const bounds = await tools.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
    await tools.focus();
    await page.keyboard.press("End");
    await expect(tools.getByRole("button", { name: "Unban member", exact: true })).toBeInViewport({ ratio: 1 });
    await expect.poll(() => tools.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath(`moderation-bottom-${height}.png`) });
    await page.getByRole("button", { name: "Hide moderation tools", exact: true }).click();
  }
  expect(moderationWrites).toBe(0);
});

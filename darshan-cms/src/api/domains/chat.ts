import { ApiError, apiClient } from "@/api/apiClient";
import { endpoints } from "@/api/endpoints";
import type {
  ChatBookmark,
  ChatBookmarksListResponse,
  ChatConversationResponse,
  ChatConversationMember,
  ChatResolveResponse,
  ChatShareLinkResponse,
  ChatInvitePolicy,
  ChatConversationSettings,
  ChatListConversationsResponse,
  ChatListMessagesResponse,
  ChatMarkReadResponse,
  ChatModerationResponse,
  ChatNormalizedError,
  ChatPinResponse,
  ChatPinsListResponse,
  ChatReactionsResponse,
  ChatSendMessageResponse,
  ChatThreadResponse,
  ChatUpdateMessageResponse,
  ChatDeleteMessageResponse,
  ChatConversationType,
  MediaAsset,
} from "@/api/types";

export interface ChatCursorParams {
  afterSeq?: number;
  beforeSeq?: number;
  latest?: boolean;
  aroundMessageId?: string;
  limit?: number;
}

interface ChatCursorRequestParams extends ChatCursorParams {
  signal?: AbortSignal;
}

export interface CreateChatConversationInput {
  type: Exclude<ChatConversationType, "DM">;
  title?: string;
  topic?: string;
  purpose?: string;
  members?: string[];
  invite_policy?: ChatInvitePolicy;
}

export interface SendChatMessageInput {
  conversationId: string;
  text?: string;
  replyTo?: string | null;
  attachmentMediaIds?: string[];
  alsoToChannel?: boolean;
}

export interface UpdateChatConversationInput {
  title?: string | null;
  topic?: string | null;
  purpose?: string | null;
  invite_policy?: ChatInvitePolicy;
  state?: "ACTIVE" | "ARCHIVED" | "DELETED";
  settings?: ChatConversationSettings;
}

export interface ChatModerationInput {
  userId: string;
  action: "MUTE" | "UNMUTE" | "BAN" | "UNBAN";
  until?: string;
  reason?: string;
}

export interface CreateBookmarkInput {
  type: "LINK" | "FILE" | "MESSAGE";
  label: string;
  emoji?: string;
  url?: string;
  mediaAssetId?: string;
  messageId?: string;
}

const DEFAULT_CURSOR_LIMIT = 50;
const MAX_CURSOR_LIMIT = 100;

const normalizeAfterSeq = (afterSeq?: number) => {
  const parsed = Number(afterSeq);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.floor(parsed);
};

export const normalizeCursorParams = (params?: ChatCursorParams) => {
  const parsedLimit = Number(params?.limit);
  const normalizedLimit = Number.isFinite(parsedLimit) && parsedLimit > 0
    ? Math.floor(parsedLimit)
    : DEFAULT_CURSOR_LIMIT;

  const limit = Math.min(MAX_CURSOR_LIMIT, normalizedLimit);
  const selectedCursors = [params?.afterSeq !== undefined, params?.beforeSeq !== undefined, params?.latest === true, Boolean(params?.aroundMessageId)].filter(Boolean);
  if (selectedCursors.length > 1) throw new Error("Choose only one chat message cursor.");
  if (params?.latest) return { latest: true, limit };
  if (params?.aroundMessageId) return { aroundMessageId: params.aroundMessageId, limit };
  if (params?.beforeSeq !== undefined) {
    if (!Number.isSafeInteger(params.beforeSeq) || params.beforeSeq <= 0) {
      throw new Error("beforeSeq must be a positive safe integer.");
    }
    return { beforeSeq: params.beforeSeq, limit };
  }
  return { afterSeq: normalizeAfterSeq(params?.afterSeq), limit };
};

export const normalizeChatError = (error: unknown): ChatNormalizedError => {
  if (error instanceof ApiError) {
    return {
      code: error.code,
      message: error.message,
      details: error.details,
      httpStatus: error.status,
      traceId: error.traceId,
    };
  }

  if (error instanceof Error) {
    return {
      message: error.message,
    };
  }

  return {
    message: "Request failed. Please try again.",
  };
};

export interface DeletedChatMessagePreview {
  id: string;
  conversation_id: string;
  sender_id?: string;
  deleted_at: string;
  created_at?: string;
  body_text?: string | null;
  preview_truncated?: boolean;
  conversation_title?: string | null;
  sender_first_name?: string | null;
  sender_last_name?: string | null;
  preview_attachments?: Array<{ name: string; content_type?: string | null }>;
}

export const chatApi = {
  getAttachmentMedia: (conversationId: string, mediaId: string, signal?: AbortSignal) =>
    apiClient.request<MediaAsset>({
      path: endpoints.chat.attachmentMedia(conversationId, mediaId),
      method: "GET",
      signal,
    }),
  deletedConversations: (page = 1, signal?: AbortSignal) => apiClient.request<{ items: Array<{ id: string; title: string | null; type: string; deleted_at: string }> }>({ path: `${endpoints.chat.deletedConversations}?page=${page}`, method: 'GET', signal }),
  deletedMessages: (page = 1, signal?: AbortSignal) => apiClient.request<{ items: DeletedChatMessagePreview[] }>({ path: `${endpoints.chat.deletedMessages}?page=${page}`, method: 'GET', signal }),
  restoreConversation: (id: string) => apiClient.request<{ conversationId: string; already_restored: boolean }>({ path: endpoints.chat.restoreConversation(id), method: 'POST' }),
  restoreMessage: (id: string) => apiClient.request<{ messageId: string; already_restored: boolean }>({ path: endpoints.chat.restoreMessage(id), method: 'POST' }),
  createDm: (otherUserId: string) =>
    apiClient.request<ChatConversationResponse>({
      path: endpoints.chat.dm,
      method: "POST",
      body: { otherUserId },
    }),

  createConversation: (payload: CreateChatConversationInput) =>
    apiClient.request<ChatConversationResponse>({
      path: endpoints.chat.conversations,
      method: "POST",
      body: payload,
    }),

  listConversations: (signal?: AbortSignal) =>
    apiClient.request<ChatListConversationsResponse>({
      path: endpoints.chat.conversations,
      method: "GET",
      signal,
    }),

  resolveConversation: (conversationId: string, signal?: AbortSignal) =>
    apiClient.request<ChatResolveResponse>({
      path: endpoints.chat.conversationById(conversationId),
      method: "GET",
      signal,
    }),

  createShareLink: (conversationId: string) =>
    apiClient.request<ChatShareLinkResponse>({
      path: endpoints.chat.shareLink(conversationId),
      method: "POST",
    }),

  listMessages: (conversationId: string, params?: ChatCursorRequestParams) =>
    apiClient.request<ChatListMessagesResponse>({
      path: endpoints.chat.messages(conversationId),
      method: "GET",
      query: normalizeCursorParams(params),
      signal: params?.signal,
    }),

  listThread: (conversationId: string, parentMessageId: string, params?: ChatCursorRequestParams) =>
    apiClient.request<ChatThreadResponse>({
      path: endpoints.chat.thread(conversationId, parentMessageId),
      method: "GET",
      query: normalizeCursorParams(params),
      signal: params?.signal,
    }),

  sendMessage: ({ conversationId, text, replyTo, attachmentMediaIds, alsoToChannel }: SendChatMessageInput) => {
    const normalizedText = typeof text === "string" ? text.trim() : undefined;
    const normalizedAttachmentIds = (attachmentMediaIds ?? []).filter(Boolean);
    const body: {
      text?: string;
      replyTo?: string;
      attachmentMediaIds: string[];
      alsoToChannel?: boolean;
    } = {
      text: normalizedText || undefined,
      replyTo: replyTo ?? undefined,
      attachmentMediaIds: normalizedAttachmentIds,
    };
    if (replyTo && typeof alsoToChannel === "boolean") {
      body.alsoToChannel = alsoToChannel;
    }
    return apiClient.request<ChatSendMessageResponse>({
      path: endpoints.chat.messages(conversationId),
      method: "POST",
      body,
    });
  },

  editMessage: (messageId: string, text: string) =>
    apiClient.request<ChatUpdateMessageResponse>({
      path: endpoints.chat.messageById(messageId),
      method: "PATCH",
      body: { text },
    }),

  deleteMessage: (messageId: string) =>
    apiClient.request<ChatDeleteMessageResponse>({
      path: endpoints.chat.messageById(messageId),
      method: "DELETE",
    }),

  reactToMessage: (messageId: string, payload: { emoji: string; op: "add" | "remove" }) =>
    apiClient.request<ChatReactionsResponse>({
      path: endpoints.chat.reactions(messageId),
      method: "POST",
      body: payload,
    }),

  pinMessage: (messageId: string) =>
    apiClient.request<ChatPinResponse>({
      path: endpoints.chat.pinMessage(messageId),
      method: "POST",
    }),

  unpinMessage: (messageId: string) =>
    apiClient.request<{ success: boolean }>({
      path: endpoints.chat.unpinMessage(messageId),
      method: "POST",
    }),

  listPins: (conversationId: string, signal?: AbortSignal) =>
    apiClient.request<ChatPinsListResponse>({
      path: endpoints.chat.listPins(conversationId),
      method: "GET",
      signal,
    }),

  createBookmark: (conversationId: string, payload: CreateBookmarkInput) =>
    apiClient.request<{ bookmark: ChatBookmark }>({
      path: endpoints.chat.createBookmark(conversationId),
      method: "POST",
      body: payload,
    }),

  listBookmarks: (conversationId: string, signal?: AbortSignal) =>
    apiClient.request<ChatBookmarksListResponse>({
      path: endpoints.chat.listBookmarks(conversationId),
      method: "GET",
      signal,
    }),

  deleteBookmark: (bookmarkId: string) =>
    apiClient.request<{ success: boolean }>({
      path: endpoints.chat.deleteBookmark(bookmarkId),
      method: "DELETE",
    }),

  markRead: (conversationId: string, lastReadSeq: number) =>
    apiClient.request<ChatMarkReadResponse>({
      path: endpoints.chat.read(conversationId),
      method: "POST",
      body: { lastReadSeq },
    }),

  inviteMembers: (conversationId: string, userIds: string[]) =>
    apiClient.request<{ success: boolean }>({
      path: endpoints.chat.invite(conversationId),
      method: "POST",
      body: { userIds },
    }),

  removeMember: (conversationId: string, userId: string) =>
    apiClient.request<{ success: boolean }>({
      path: endpoints.chat.removeMember(conversationId),
      method: "POST",
      body: { userId },
    }),

  listParticipants: (conversationId: string, signal?: AbortSignal) =>
    apiClient.request<{ items: Array<{ id: string; first_name: string | null; last_name: string | null; email: string }> }>({
      path: endpoints.chat.participants(conversationId), method: "GET", signal,
    }),

  listMembers: (conversationId: string, signal?: AbortSignal) =>
    apiClient.request<{ items: ChatConversationMember[] }>({
      path: endpoints.chat.listMembers(conversationId),
      method: "GET",
      signal,
    }),

  updateConversation: (conversationId: string, payload: UpdateChatConversationInput) =>
    apiClient.request<ChatConversationResponse>({
      path: endpoints.chat.updateConversation(conversationId),
      method: "PATCH",
      body: payload,
    }),

  patchConversationSettings: (conversationId: string, settings: ChatConversationSettings) =>
    apiClient.request<ChatConversationResponse>({
      path: endpoints.chat.updateConversation(conversationId),
      method: "PATCH",
      body: { settings },
    }),

  archiveConversation: (conversationId: string) =>
    apiClient.request<ChatConversationResponse>({
      path: endpoints.chat.archiveConversation(conversationId),
      method: "POST",
    }),

  unarchiveConversation: (conversationId: string) =>
    apiClient.request<ChatConversationResponse>({
      path: endpoints.chat.unarchiveConversation(conversationId),
      method: "POST",
    }),

  deleteConversation: (conversationId: string) =>
    apiClient.request<{ success: boolean; conversationId?: string }>({
      path: endpoints.chat.deleteConversation(conversationId),
      method: "DELETE",
    }),

  moderateConversation: (conversationId: string, payload: ChatModerationInput) =>
    apiClient.request<ChatModerationResponse>({
      path: endpoints.chat.moderateConversation(conversationId),
      method: "POST",
      body: payload,
    }),
};

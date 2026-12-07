import { createQueryHintRefresher } from "@/api/queryHintRefresh";
import { apiClient } from "@/api/apiClient";
import { mutationDependencyKeys } from "@/api/mutationEffects";
import { useEffect, useMemo, useRef, useState } from "react";
import { InfiniteData, useQueryClient } from "@tanstack/react-query";
import { chatApi, normalizeChatError } from "@/api/domains/chat";
import type {
  ChatBookmarkUpdateEvent,
  ChatConversationUpdatedEvent,
  ChatListMessagesResponse,
  ChatMessageDeletedEvent,
  ChatMessageNewEvent,
  ChatPinUpdateEvent,
  ChatSubscribeAck,
  ChatMessageUpdatedEvent,
  ChatTypingEvent,
} from "@/api/types";
import { chatQueryKeys } from "@/hooks/chat/useChatQueries";
import {
  appendMessagesInInfiniteData,
  flattenMessagePages,
  getLastSeenSeq,
} from "@/hooks/chat/cursorUtils";
import { connectChatSocket } from "@/lib/chatSocket";
import { useAppSelector } from "@/store/hooks";

interface UseChatRealtimeOptions {
  activeConversationId?: string;
  subscribedConversationIds?: string[];
  onActiveConversationRejected?: (conversationId: string) => void;
}

export const getLastSeenSeqFromCache = (queryClient: ReturnType<typeof useQueryClient>, conversationId: string) => {
  // The ordinary timeline owns reconnect continuity. A focused deep-link
  // cache can contain a later isolated message while that timeline has a gap.
  const timeline = queryClient.getQueryData<InfiniteData<ChatListMessagesResponse>>(chatQueryKeys.messages(conversationId));
  if (timeline) return getLastSeenSeq(flattenMessagePages(timeline.pages));
  const entries = queryClient.getQueriesData({
    queryKey: ["chat", "messages", conversationId],
  });

  let maxSeq = 0;
  entries.forEach((entry) => {
    const value = entry[1] as InfiniteData<ChatListMessagesResponse> | undefined;
    const pages = value?.pages ?? [];
    const seq = getLastSeenSeq(flattenMessagePages(pages));
    if (seq > maxSeq) maxSeq = seq;
  });

  return maxSeq;
};

const normalizeRejectedIds = (ack?: Partial<ChatSubscribeAck> | null) => {
  if (!ack || !Array.isArray(ack.rejected)) return [] as string[];
  return ack.rejected
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (entry && typeof entry === "object" && "conversationId" in entry) {
        const value = (entry as { conversationId?: unknown }).conversationId;
        return typeof value === "string" ? value : undefined;
      }
      return undefined;
    })
    .filter((value): value is string => Boolean(value));
};

export const clearChatTypingTimeouts = (timeouts: Record<string, number>) => {
  Object.values(timeouts).forEach((timeoutId) => {
    window.clearTimeout(timeoutId);
  });
  Object.keys(timeouts).forEach((key) => {
    delete timeouts[key];
  });
};

export const useChatRealtime = ({
  activeConversationId,
  subscribedConversationIds = [],
  onActiveConversationRejected,
}: UseChatRealtimeOptions) => {
  const queryClient = useQueryClient();
  const authToken = useAppSelector((state) => state.auth.token);
  const user = useAppSelector((state) => state.auth.user);
  const isAuthenticated = Boolean(authToken || user);
  const selfUserId = useAppSelector((state) => state.auth.user?.id);
  const [isConnected, setIsConnected] = useState(false);
  const [typingMap, setTypingMap] = useState<Record<string, string[]>>({});
  const [rejectedConversationIds, setRejectedConversationIds] = useState<string[]>([]);
  const typingTimeoutRef = useRef<Record<string, number>>({});

  const subscriptionIds = useMemo(() => {
    const ids = new Set<string>();
    subscribedConversationIds.forEach((id) => id && ids.add(id));
    if (activeConversationId) ids.add(activeConversationId);
    return Array.from(ids);
  }, [activeConversationId, subscribedConversationIds]);

  useEffect(() => {
    const typingTimeouts = typingTimeoutRef.current;
    const resetTyping = () => {
      clearChatTypingTimeouts(typingTimeouts);
      setTypingMap({});
    };
    // A subscription/session replacement owns both the TTL and its UI hint.
    // Canceling only timers leaves the previous hook state visible forever.
    resetTyping();
    setRejectedConversationIds([]);
    if (!isAuthenticated) return;
    const socket = connectChatSocket(authToken);
    if (!socket) return;
    let disposed = false;
    let typingConnectionActive = socket.connected;
    let subscriptionRevision = 0;
    const sessionGeneration = apiClient.getSessionGeneration();
    const hintRefresher = createQueryHintRefresher(queryClient);
    const pendingHints = new Map<string, readonly unknown[]>();
    const afterHints = new Set<() => void>();
    let hintTimer: number | undefined;
    let accessProbe: AbortController | undefined;
    const queueHints = (keys: ReadonlyArray<readonly unknown[]>, after?: () => void) => {
      if (disposed) return;
      keys.forEach(key => pendingHints.set(JSON.stringify(key), key));
      if (after) afterHints.add(after);
      if (hintTimer !== undefined) return;
      hintTimer = window.setTimeout(() => {
        hintTimer = undefined;
        const keys = [...pendingHints.values()], callbacks = [...afterHints];
        pendingHints.clear(); afterHints.clear();
        void Promise.allSettled(keys.map(hintRefresher.refresh)).then(() => {
          if (!disposed) callbacks.forEach(callback => callback());
        });
      }, 500);
    };
    const activeSyncs = new Map<string, Promise<void>>();

    const syncMainFrom = (conversationId: string, startSeq: number) => {
      const existing = activeSyncs.get(conversationId);
      if (existing) return existing;
      const run = (async () => {
        let cursor = startSeq;
        let fetched = 0;
        let reachedHead = false;
        for (let pageIndex = 0; pageIndex < 20 && !disposed; pageIndex += 1) {
          const response = await queryClient.fetchQuery({ queryKey: ["chat", "catch-up", conversationId, cursor], queryFn: ({ signal }) => chatApi.listMessages(conversationId, { afterSeq: cursor, limit: 50, signal }), retry: false, staleTime: 0 });
          if (disposed) return;
          if (response.items.length === 0) {
            reachedHead = true;
            break;
          }
          const nextSeq = getLastSeenSeq(response.items);
          if (nextSeq <= cursor) throw new Error("Chat reconnect cursor did not advance.");
          queryClient.setQueriesData(
            { queryKey: ["chat", "messages", conversationId] },
            (current: InfiniteData<ChatListMessagesResponse> | undefined) => {
              const existing = new Set(flattenMessagePages(current?.pages).map(message => message.id));
              return appendMessagesInInfiniteData(current, response.items.filter(message => !existing.has(message.id)));
            },
          );
          fetched += response.items.length;
          cursor = nextSeq;
          if (response.items.length < 50) {
            reachedHead = true;
            break;
          }
        }
        if (disposed) return;
        queryClient.setQueryData(chatQueryKeys.messagesCursor(conversationId), {
          lastSeenSeq: cursor,
          lastFetchCount: fetched,
        });
        if (!reachedHead) queueHints([chatQueryKeys.messages(conversationId)]);
        queueHints(mutationDependencyKeys("chat-message", conversationId));
      })();
      activeSyncs.set(conversationId, run);
      void run.finally(() => {
        if (activeSyncs.get(conversationId) === run) activeSyncs.delete(conversationId);
      }).catch(() => {});
      return run;
    };

    const subscribe = () => {
      if (disposed || !typingConnectionActive || subscriptionIds.length === 0) return;
      const revision = ++subscriptionRevision;
      socket.emit("chat:subscribe", { conversationIds: subscriptionIds }, (ack?: ChatSubscribeAck) => {
        if (disposed || !typingConnectionActive || revision !== subscriptionRevision ||
          sessionGeneration !== apiClient.getSessionGeneration()) return;
        const rejectedIds = normalizeRejectedIds(ack);
        setRejectedConversationIds(rejectedIds);
        if (activeConversationId && rejectedIds.includes(activeConversationId)) {
          onActiveConversationRejected?.(activeConversationId);
        }
      });
    };

    const onConnect = () => {
      if (disposed) return;
      typingConnectionActive = true;
      resetTyping();
      setIsConnected(true); subscribe();
      queueHints([chatQueryKeys.conversations]);
      if (!activeConversationId) return;
      queueHints([chatQueryKeys.resolveConversation(activeConversationId), ["chat", "thread", activeConversationId]]);
      const hasHistory = queryClient.getQueriesData({ queryKey: ["chat", "messages", activeConversationId] }).some(([, value]) => Boolean(value));
      if (hasHistory) void syncMainFrom(activeConversationId, getLastSeenSeqFromCache(queryClient, activeConversationId)).catch(() => {
        if (!disposed) queueHints(mutationDependencyKeys("chat-message", activeConversationId));
      });
    };
    const onDisconnect = () => {
      if (disposed) return;
      typingConnectionActive = false;
      subscriptionRevision += 1;
      resetTyping();
      setIsConnected(false);
    };

    const onMessageNew = (payload: ChatMessageNewEvent) => {
      if (subscriptionIds.includes(payload.conversationId)) queueHints(mutationDependencyKeys("chat-message", payload.conversationId));
    };

    const onMessageUpdated = (payload: ChatMessageUpdatedEvent) => {
      if (subscriptionIds.includes(payload.conversationId)) queueHints(mutationDependencyKeys("chat-message", payload.conversationId));
    };

    const onMessageDeleted = (payload: ChatMessageDeletedEvent) => {
      if (subscriptionIds.includes(payload.conversationId)) queueHints(mutationDependencyKeys("chat-message", payload.conversationId));
    };

    const onConversationUpdated = (payload: ChatConversationUpdatedEvent) => {
      queueHints(mutationDependencyKeys("chat-conversation", payload.conversationId));
      if (payload.patch.membersChanged) onInboxChanged({ conversationId: payload.conversationId });
    };

    const onInboxChanged = (payload?: { conversationId?: string }) => {
      queueHints([chatQueryKeys.conversations, ["chat", "deleted-conversations"], ["chat", "deleted-messages"]], subscribe);
      if (!activeConversationId || payload?.conversationId !== activeConversationId) return;
      queueHints([chatQueryKeys.resolveConversation(activeConversationId), chatQueryKeys.members(activeConversationId)]);
      accessProbe?.abort();
      const controller = new AbortController(); accessProbe = controller;
      void chatApi.resolveConversation(activeConversationId, controller.signal).catch(error => {
        if (disposed || controller.signal.aborted) return;
        const status = normalizeChatError(error).httpStatus;
        if (status === 403 || status === 404) onActiveConversationRejected?.(activeConversationId);
      });
    };

    const onPinUpdate = (payload: ChatPinUpdateEvent) => {
      if (subscriptionIds.includes(payload.conversationId)) queueHints([chatQueryKeys.pins(payload.conversationId)]);
    };

    const onBookmarkUpdate = (payload: ChatBookmarkUpdateEvent) => {
      if (subscriptionIds.includes(payload.conversationId)) queueHints([chatQueryKeys.bookmarks(payload.conversationId)]);
    };

    const onTyping = (payload: ChatTypingEvent) => {
      if (disposed || !typingConnectionActive || !payload ||
        typeof payload.conversationId !== "string" || typeof payload.userId !== "string" ||
        typeof payload.isTyping !== "boolean" || !subscriptionIds.includes(payload.conversationId) ||
        !payload.userId || payload.userId === selfUserId) return;
      const key = `${payload.conversationId}:${payload.userId}`;
      // Server hints currently expire in7s. Never accept an unbounded/invalid
      // lifetime; absence of a stop packet is normal on route/network loss.
      const ttl = typeof payload.ttlSeconds === "number" && Number.isFinite(payload.ttlSeconds) && payload.ttlSeconds > 0
        ? Math.min(payload.ttlSeconds * 1000, 7000) : 4000;

      setTypingMap((prev) => {
        if (disposed) return prev;
        const currentUsers = new Set(prev[payload.conversationId] ?? []);
        if (payload.isTyping) {
          currentUsers.add(payload.userId);
        } else {
          currentUsers.delete(payload.userId);
        }
        return { ...prev, [payload.conversationId]: Array.from(currentUsers) };
      });

      if (typingTimeoutRef.current[key]) {
        window.clearTimeout(typingTimeoutRef.current[key]);
        delete typingTimeoutRef.current[key];
      }

      if (payload.isTyping) {
        const timeout = window.setTimeout(() => {
          if (disposed || typingTimeouts[key] !== timeout) return;
          delete typingTimeouts[key];
          setTypingMap((prev) => disposed ? prev : ({
            ...prev,
            [payload.conversationId]: (prev[payload.conversationId] ?? []).filter((id) => id !== payload.userId),
          }));
        }, ttl);
        typingTimeouts[key] = timeout;
      }
    };

    const onReconnect = () => { onConnect(); };

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("reconnect", onReconnect);
    socket.on("chat:message:new", onMessageNew);
    socket.on("chat:message:updated", onMessageUpdated);
    socket.on("chat:message:deleted", onMessageDeleted);
    socket.on("chat:conversation:updated", onConversationUpdated);
    socket.on("chat:inbox:changed", onInboxChanged);
    socket.on("chat:pin:update", onPinUpdate);
    socket.on("chat:bookmark:update", onBookmarkUpdate);
    socket.on("chat:typing", onTyping);

    if (socket.connected) onConnect();
    else socket.connect();

    return () => {
      disposed = true;
      hintRefresher.dispose();
      if (hintTimer !== undefined) window.clearTimeout(hintTimer);
      accessProbe?.abort();
      for (const id of activeSyncs.keys()) void queryClient.cancelQueries({ queryKey: ["chat", "catch-up", id] });
      resetTyping();
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("reconnect", onReconnect);
      socket.off("chat:message:new", onMessageNew);
      socket.off("chat:message:updated", onMessageUpdated);
      socket.off("chat:message:deleted", onMessageDeleted);
      socket.off("chat:conversation:updated", onConversationUpdated);
      socket.off("chat:inbox:changed", onInboxChanged);
      socket.off("chat:pin:update", onPinUpdate);
      socket.off("chat:bookmark:update", onBookmarkUpdate);
      socket.off("chat:typing", onTyping);
    };
  }, [activeConversationId, authToken, isAuthenticated, onActiveConversationRejected, queryClient, selfUserId, subscriptionIds]);

  return {
    isConnected,
    typingByConversation: typingMap,
    rejectedConversationIds,
  };
};

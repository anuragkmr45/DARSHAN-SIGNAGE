import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useChatConversationsList, chatQueryKeys } from "./useChatQueries";
import { connectChatSocket } from "@/lib/chatSocket";
import { createQueryHintRefresher } from "@/api/queryHintRefresh";
import { useAppSelector } from "@/store/hooks";

/** Private user-room wakeups work on every page; no conversation-room ownership. */
export function useChatInboxUnread(enabled: boolean) {
  const client = useQueryClient();
  const token = useAppSelector(state => state.auth.token);
  const query = useChatConversationsList(enabled);
  useEffect(() => {
    if (!enabled) return;
    const socket = connectChatSocket(token);
    if (!socket) return;
    const refresher = createQueryHintRefresher(client);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refresher.refresh(chatQueryKeys.conversations).catch(() => {});
      }, 500);
    };
    socket.on("connect", refresh);
    socket.on("chat:inbox:changed", refresh);
    if (socket.connected) refresh();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      refresher.dispose();
      socket.off("connect", refresh);
      socket.off("chat:inbox:changed", refresh);
    };
  }, [client, enabled, token]);
  // A failed read never invents a zero or presents an obsolete count as current.
  const unreadTotal = enabled && !query.isError && Array.isArray(query.data?.items)
    ? query.data.items.reduce((sum, item) => sum + Math.max(0, item.unread_count ?? 0), 0)
    : undefined;
  return { ...query, unreadTotal };
}

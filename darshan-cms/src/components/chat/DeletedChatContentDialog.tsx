import { useSessionMutation as useMutation } from "@/hooks/useSessionMutation";
import { useState } from 'react';
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { chatApi } from '@/api/domains/chat';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { applyMutationEffects } from '@/api/mutationEffects';
import { formatChatTime } from '@/lib/chatTime';

export function DeletedChatContentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [conversationPage, setConversationPage] = useState(1);
  const [messagePage, setMessagePage] = useState(1);
  const conversations = useQuery({ queryKey: ['chat', 'deleted-conversations', conversationPage], queryFn: ({ signal }) => chatApi.deletedConversations(conversationPage, signal), enabled: open });
  const messages = useQuery({ queryKey: ['chat', 'deleted-messages', messagePage], queryFn: ({ signal }) => chatApi.deletedMessages(messagePage, signal), enabled: open });
  const restored = async (title: string) => {
    const result = await applyMutationEffects(queryClient, { domain: "chat-restore" });
    toast({ title, description: result.refreshed ? undefined : "Restore saved. Active data could not refresh; reload the data." });
  };
  const restoreConversation = useMutation({
    retry: false,
    mutationFn: chatApi.restoreConversation,
    onSuccess: () => restored('Conversation restored'),
    onError: (error: Error) => toast({ title: 'Restore failed', description: error.message, variant: 'destructive' }),
  });
  const restoreMessage = useMutation({
    retry: false,
    mutationFn: chatApi.restoreMessage,
    onSuccess: () => restored('Message restored'),
    onError: (error: Error) => toast({ title: 'Restore failed', description: error.message, variant: 'destructive' }),
  });

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[80vh] overflow-y-auto">
      <DialogHeader><DialogTitle>Deleted chat content</DialogTitle></DialogHeader>
      {(conversations.isError || messages.isError) && <p>Unable to load deleted chat content.</p>}
      <h3 className="font-semibold">Conversations</h3>
      {conversations.data?.items.length === 0 && <p>No deleted conversations.</p>}
      {conversations.data?.items.map((item) => <div key={item.id} className="flex items-center justify-between gap-2 border-b py-2">
        <span>{item.title || item.type}</span>
        <Button variant="outline" disabled={restoreConversation.isPending} onClick={() => restoreConversation.mutate(item.id)}>Restore conversation</Button>
      </div>)}
      <div className="flex items-center justify-between gap-2"><Button variant="outline" disabled={conversationPage === 1 || conversations.isFetching} onClick={() => setConversationPage((page) => page - 1)}>Previous conversations</Button><span>Page {conversationPage}</span><Button variant="outline" disabled={conversations.isFetching || (conversations.data?.items.length ?? 0) < 100} onClick={() => setConversationPage((page) => page + 1)}>Next conversations</Button></div>
      <h3 className="font-semibold">Messages</h3>
      {messages.data?.items.length === 0 && <p>No deleted messages.</p>}
      {messages.data?.items.map((item) => <article key={item.id} aria-label={`Deleted message ${item.id}`} className="space-y-2 rounded-md border p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 text-xs text-muted-foreground">
            <p className="break-words font-medium text-foreground">{item.conversation_title || `Conversation ${item.conversation_id.slice(0, 8)}`}</p>
            <p>{[item.sender_first_name, item.sender_last_name].filter(Boolean).join(' ') || `Sender ${item.sender_id?.slice(0, 8) || 'unavailable'}`}</p>
            {item.created_at && <p>Sent {formatChatTime(item.created_at)}</p>}
            <p>Deleted {formatChatTime(item.deleted_at)} · Message {item.id.slice(0, 8)}</p>
          </div>
          <Button variant="outline" disabled={restoreMessage.isPending} onClick={() => restoreMessage.mutate(item.id)}>Restore message</Button>
        </div>
        <div aria-label="Deleted message preview" className="max-h-40 overflow-y-auto rounded bg-muted/50 p-2 text-sm">
          {item.body_text ? <p className="whitespace-pre-wrap break-words">{item.body_text}{item.preview_truncated ? '…' : ''}</p>
            : <p className="text-muted-foreground">{item.preview_attachments?.length ? 'Attachment-only message' : 'No text preview available.'}</p>}
          {item.preview_truncated && <p className="mt-1 text-xs text-muted-foreground">Preview limited to the first 1,000 characters.</p>}
          {(item.preview_attachments?.length ?? 0) > 0 && <ul className="mt-2 space-y-1">
            {item.preview_attachments!.map((attachment, index) => <li key={index} className="break-words">📎 {attachment.name}{attachment.content_type ? ` (${attachment.content_type})` : ''}</li>)}
          </ul>}
        </div>
      </article>)}
      <div className="flex items-center justify-between gap-2"><Button variant="outline" disabled={messagePage === 1 || messages.isFetching} onClick={() => setMessagePage((page) => page - 1)}>Previous messages</Button><span>Page {messagePage}</span><Button variant="outline" disabled={messages.isFetching || (messages.data?.items.length ?? 0) < 100} onClick={() => setMessagePage((page) => page + 1)}>Next messages</Button></div>
    </DialogContent>
  </Dialog>;
}

import { useEffect, useMemo, useRef, useState } from "react";
import { useServerDraft } from "@/hooks/useServerDraft";
import { apiClient } from "@/api/apiClient";
import { AlertTriangle } from "lucide-react";
import type {
  ChatBookmark,
  ChatConversationListItem,
  ChatConversationMember,
  ChatConversationSettings,
  ChatConversationResponse,
  ChatEditDeletePolicy,
  ChatInvitePolicy,
  ChatMentionPolicy,
  ChatPin,
  ChatMentionRule,
  MediaAsset,
} from "@/api/types";
import { BookmarksPanel } from "@/components/chat/BookmarksPanel";
import { PinsPanel } from "@/components/chat/PinsPanel";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const DEFAULT_SETTINGS: ChatConversationSettings = {
  mention_policy: {
    everyone: "ADMINS_ONLY",
    channel: "ADMINS_ONLY",
    here: "ANY_MEMBER",
  },
  edit_policy: "OWN",
  delete_policy: "OWN",
};

const resolveConversationSettings = (conversation?: ChatConversationListItem): ChatConversationSettings =>
  conversation?.settings || conversation?.metadata?.settings || DEFAULT_SETTINGS;

interface ConversationSettingsPanelProps {
  conversation?: ChatConversationListItem;
  open: boolean;
  canManage: boolean;
  canManageLifecycle: boolean;
  canMutateItems?: boolean;
  isSuperAdmin?: boolean;
  pins?: ChatPin[];
  pinsLoading?: boolean;
  pinsError?: boolean;
  onRefreshPins?: () => void;
  bookmarks?: ChatBookmark[];
  bookmarksLoading?: boolean;
  bookmarksError?: boolean;
  onRefreshBookmarks?: () => void;
  bookmarkMediaById?: Record<string, MediaAsset>;
  members?: ChatConversationMember[];
  membersLoading?: boolean;
  membersError?: string | null;
  memberRemovalPending?: boolean;
  currentUserId?: string;
  onRefreshMembers?: () => void;
  onRemoveMember?: (userId: string) => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  onSave: (payload: {
    title?: string;
    topic?: string;
    purpose?: string;
    invite_policy?: ChatInvitePolicy;
    settings?: ChatConversationSettings;
  }) => Promise<ChatConversationResponse | void> | ChatConversationResponse | void;
  onArchive: () => Promise<void> | void;
  onUnarchive: () => Promise<void> | void;
  onDelete: () => Promise<void> | void;
  onJumpToMessage?: (messageId: string) => void;
  onUnpinMessage?: (messageId: string) => Promise<void> | void;
  onCreateBookmark?: (payload: {
    type: "LINK" | "FILE" | "MESSAGE";
    label: string;
    emoji?: string;
    url?: string;
    mediaAssetId?: string;
    messageId?: string;
  }) => Promise<void> | void;
  onDeleteBookmark?: (bookmarkId: string) => Promise<void> | void;
}

export function ConversationSettingsPanel({
  conversation,
  open,
  canManage,
  canManageLifecycle,
  canMutateItems = false,
  isSuperAdmin = false,
  pins = [],
  pinsLoading = false,
  pinsError = false,
  onRefreshPins,
  bookmarks = [],
  bookmarksLoading = false,
  bookmarksError = false,
  onRefreshBookmarks,
  bookmarkMediaById = {},
  members = [],
  membersLoading = false,
  membersError = null,
  memberRemovalPending = false,
  currentUserId,
  onRefreshMembers,
  onRemoveMember,
  onOpenChange,
  onSave,
  onArchive,
  onUnarchive,
  onDelete,
  onJumpToMessage,
  onUnpinMessage,
  onCreateBookmark,
  onDeleteBookmark,
}: ConversationSettingsPanelProps) {
  const [tab, setTab] = useState("settings");
  const serverDraft = useMemo(() => {
    const settings = resolveConversationSettings(conversation);
    return { title: conversation?.title || "", topic: conversation?.topic || "", purpose: conversation?.purpose || "",
      invitePolicy: conversation?.invite_policy || "ANY_MEMBER_CAN_INVITE" as ChatInvitePolicy,
      mentionPolicy: settings.mention_policy, editPolicy: settings.edit_policy, deletePolicy: settings.delete_policy };
  }, [conversation]);
  const ownerKey = `${conversation?.id ?? ""}:${open}:${apiClient.getSessionGeneration()}`;
  const ownerRef = useRef({ key: ownerKey });
  if (ownerRef.current.key !== ownerKey) ownerRef.current = { key: ownerKey };
  const [draft, setDraft, acceptSaved] = useServerDraft(serverDraft, serverDraft, ownerKey);
  const { title, topic, purpose, invitePolicy, mentionPolicy, editPolicy, deletePolicy } = draft;
  const titleValidationError = !title.trim() || title.length > 255
    ? "Title must contain 1 to 255 characters and cannot be blank." : undefined;
  const [isSaving, setIsSaving] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<ChatConversationMember | null>(null);

  useEffect(() => { setRemoveTarget(null); }, [conversation?.id]);
  useEffect(() => { if (!open) setRemoveTarget(null); }, [open]);

  useEffect(() => { setIsSaving(false); }, [ownerKey]);
  useEffect(() => () => { ownerRef.current = { key: ownerRef.current.key }; }, []);

  const saveSettings = async () => {
    if (!conversation || !canManage || isSaving || titleValidationError) return;
    const owner = ownerRef.current, submitted = draft, generation = apiClient.getSessionGeneration();
    setIsSaving(true);
    try {
      const result = await onSave({ title: submitted.title, topic: submitted.topic,
        purpose: submitted.purpose, invite_policy: submitted.invitePolicy,
        settings: { mention_policy: submitted.mentionPolicy, edit_policy: submitted.editPolicy, delete_policy: submitted.deletePolicy } });
      if (ownerRef.current !== owner || generation !== apiClient.getSessionGeneration() ||
        !result || !result.conversation || result.conversation.id !== conversation.id) return;
      const saved = result.conversation, settings = resolveConversationSettings(saved);
      acceptSaved(submitted, { title: saved.title || "", topic: saved.topic || "", purpose: saved.purpose || "",
        invitePolicy: saved.invite_policy || "ANY_MEMBER_CAN_INVITE", mentionPolicy: settings.mention_policy,
        editPolicy: settings.edit_policy, deletePolicy: settings.delete_policy });
    } catch {
      // The caller reports the error; preserve this draft, never replay the write.
    } finally {
      if (ownerRef.current === owner && generation === apiClient.getSessionGeneration()) setIsSaving(false);
    }
  };

  const isArchived = conversation?.state === "ARCHIVED";

  const mentionPolicyField = (
    audience: keyof ChatMentionPolicy,
    label: string,
    value: ChatMentionRule,
    onChange: (value: ChatMentionRule) => void,
  ) => (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Select value={value} onValueChange={(next) => onChange(next as ChatMentionRule)} disabled={!canManage}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ANY_MEMBER">Any member</SelectItem>
          <SelectItem value="ADMINS_ONLY">Admins only</SelectItem>
          <SelectItem value="DISABLED">Disabled</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-[11px] text-muted-foreground">Controls @{audience} mentions.</p>
    </div>
  );

  const memberName = (member: ChatConversationMember) =>
    `${member.first_name || ""} ${member.last_name || ""}`.trim() || member.email || "Former user";

  return (
    <>
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full max-w-[460px] overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Conversation Details</SheetTitle>
          <SheetDescription>Settings, members, pins, and bookmarks.</SheetDescription>
        </SheetHeader>

        {!conversation ? (
          <p className="mt-4 text-sm text-muted-foreground">No conversation selected.</p>
        ) : (
          <Tabs value={tab} onValueChange={setTab} className="mt-4">
            <TabsList className="w-full">
              <TabsTrigger value="settings" className="flex-1">Settings</TabsTrigger>
              {conversation.type !== "DM" && canManage && <TabsTrigger value="members" className="flex-1">Members</TabsTrigger>}
              <TabsTrigger value="pins" className="flex-1">Pins</TabsTrigger>
              <TabsTrigger value="bookmarks" className="flex-1">Bookmarks</TabsTrigger>
            </TabsList>

            <TabsContent value="settings" className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="chat-title">Title</Label>
                <Input
                  id="chat-title"
                  value={title}
                  aria-invalid={Boolean(titleValidationError)}
                  aria-describedby={titleValidationError ? "chat-title-validation" : undefined}
                  onChange={(event) => setDraft(previous => ({ ...previous, title: event.target.value }))}
                  disabled={!canManage}
                />
                {canManage && titleValidationError && <p id="chat-title-validation" role="alert" className="text-xs text-destructive">{titleValidationError}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="chat-topic">Topic</Label>
                <Input
                  id="chat-topic"
                  value={topic}
                  onChange={(event) => setDraft(previous => ({ ...previous, topic: event.target.value }))}
                  disabled={!canManage}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="chat-purpose">Purpose</Label>
                <Input
                  id="chat-purpose"
                  value={purpose}
                  onChange={(event) => setDraft(previous => ({ ...previous, purpose: event.target.value }))}
                  disabled={!canManage}
                />
              </div>

              {conversation.type !== "DM" && (
                <>
                  <div className="space-y-2">
                    <Label>Invite Policy</Label>
                    <Select
                      value={invitePolicy}
                      onValueChange={(value) => setDraft(previous => ({ ...previous, invitePolicy: value as ChatInvitePolicy }))}
                      disabled={!canManage}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ANY_MEMBER_CAN_INVITE">Any member can invite</SelectItem>
                        <SelectItem value="ADMINS_ONLY_CAN_INVITE">Admins only can invite</SelectItem>
                        <SelectItem value="INVITES_DISABLED">Invites disabled</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2 rounded-md border p-3">
                    <p className="text-xs font-semibold uppercase text-muted-foreground">Mention Policy</p>
                    {mentionPolicyField("everyone", "@everyone", mentionPolicy.everyone, (value) =>
                      setDraft(previous => ({ ...previous, mentionPolicy: { ...previous.mentionPolicy, everyone: value } })))}
                    {mentionPolicyField("channel", "@channel", mentionPolicy.channel, (value) =>
                      setDraft(previous => ({ ...previous, mentionPolicy: { ...previous.mentionPolicy, channel: value } })))}
                    {mentionPolicyField("here", "@here", mentionPolicy.here, (value) =>
                      setDraft(previous => ({ ...previous, mentionPolicy: { ...previous.mentionPolicy, here: value } })))}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label>Edit Policy</Label>
                      <Select value={editPolicy} onValueChange={(value) => setDraft(previous => ({ ...previous, editPolicy: value as ChatEditDeletePolicy }))} disabled={!canManage}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="OWN">Own messages</SelectItem>
                          <SelectItem value="ADMINS_ONLY">Admins only</SelectItem>
                          <SelectItem value="DISABLED">Disabled</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label>Delete Policy</Label>
                      <Select value={deletePolicy} onValueChange={(value) => setDraft(previous => ({ ...previous, deletePolicy: value as ChatEditDeletePolicy }))} disabled={!canManage}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="OWN">Own messages</SelectItem>
                          <SelectItem value="ADMINS_ONLY">Admins only</SelectItem>
                          <SelectItem value="DISABLED">Disabled</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </>
              )}

              <Button
                className="w-full"
                onClick={() => void saveSettings()}
                disabled={!canManage || isSaving || Boolean(titleValidationError)}
              >
                Save settings
              </Button>

              {canManageLifecycle && <div className="space-y-2 rounded-md border p-3">
                <p className="text-xs font-semibold uppercase text-muted-foreground">Lifecycle</p>
                {isArchived ? (
                  <Button className="w-full" variant="outline" onClick={() => onUnarchive()}>
                    Unarchive conversation
                  </Button>
                ) : (
                  <Button className="w-full" variant="outline" onClick={() => onArchive()}>
                    Archive conversation
                  </Button>
                )}
              </div>}

              {isSuperAdmin && (
                <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                  <p className="flex items-center gap-1 text-xs font-semibold uppercase text-destructive">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Danger Zone
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Hard delete purges message history and removes conversation from all users.
                  </p>
                  <Button className="w-full" variant="destructive" onClick={() => onDelete()}>
                    Delete conversation permanently
                  </Button>
                </div>
              )}
            </TabsContent>

            {conversation.type !== "DM" && canManage && <TabsContent value="members" className="space-y-3">
              {conversation.type === "FORUM_OPEN" && <p className="text-sm text-muted-foreground">This forum is open to authorized site users. Removing a membership would not revoke access; ask a site administrator to moderate a participant.</p>}
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">{conversation.type === "FORUM_OPEN" ? "Recorded forum members." : "People with access to this conversation."}</p>
                <Button variant="ghost" size="sm" onClick={onRefreshMembers} disabled={membersLoading}>Refresh</Button>
              </div>
              {membersLoading && <p role="status" className="text-sm text-muted-foreground">Loading members…</p>}
              {membersError && <p role="alert" className="text-sm text-destructive">{membersError}</p>}
              {!membersLoading && !membersError && members.length === 0 && <p className="text-sm text-muted-foreground">{conversation.type === "FORUM_OPEN" ? "No recorded members." : "No members found."}</p>}
              <div className="divide-y rounded-lg border">
                {members.map((member) => <div key={member.user_id} className="flex items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{memberName(member)}{member.user_id === currentUserId ? " (you)" : ""}</p>
                    {member.email && memberName(member) !== member.email && <p className="truncate text-xs text-muted-foreground">{member.email}</p>}
                    <p className="text-xs text-muted-foreground">{member.is_system ? "Site administrator" : member.role === "OWNER" ? "Owner" : member.role === "CHAT_ADMIN" ? "Chat admin" : member.role === "MOD" ? "Moderator" : "Member"}</p>
                  </div>
                  {conversation.type === "GROUP_CLOSED" && !member.is_system && member.role !== "OWNER" && member.user_id !== currentUserId && <Button variant="outline" size="sm" onClick={() => setRemoveTarget(member)} aria-label={`Remove ${memberName(member)}`} disabled={memberRemovalPending || isArchived}>Remove</Button>}
                </div>)}
              </div>
              {isArchived && <p className="text-xs text-muted-foreground">Unarchive this conversation before changing its members.</p>}
            </TabsContent>}

            <TabsContent value="pins">
              {pinsError && <div role="alert" className="mb-3 space-y-2 rounded-md border p-3 text-sm">
                <p>Could not refresh pinned messages. Showing the last loaded data; changes are disabled until a read succeeds.</p>
                <Button size="sm" variant="outline" onClick={onRefreshPins}>Retry pins</Button>
              </div>}
              <PinsPanel
                pins={pins}
                isLoading={pinsLoading}
                canMutate={canMutateItems && !pinsError}
                onJumpToMessage={onJumpToMessage}
                onUnpinMessage={onUnpinMessage}
              />
            </TabsContent>

            <TabsContent value="bookmarks">
              {bookmarksError && <div role="alert" className="mb-3 space-y-2 rounded-md border p-3 text-sm">
                <p>Could not refresh bookmarks. Showing the last loaded data; changes are disabled until a read succeeds.</p>
                <Button size="sm" variant="outline" onClick={onRefreshBookmarks}>Retry bookmarks</Button>
              </div>}
              <BookmarksPanel
                bookmarks={bookmarks}
                isLoading={bookmarksLoading}
                canMutate={canMutateItems && !bookmarksError}
                mediaById={bookmarkMediaById}
                onCreateBookmark={async (payload) => {
                  await onCreateBookmark?.(payload);
                }}
                onDeleteBookmark={async (bookmarkId) => {
                  await onDeleteBookmark?.(bookmarkId);
                }}
                onJumpToMessage={onJumpToMessage}
              />
            </TabsContent>
          </Tabs>
        )}
      </SheetContent>
    </Sheet>
    <ConfirmDialog
      open={Boolean(removeTarget)}
      title="Remove member?"
      description={`${removeTarget ? memberName(removeTarget) : "This member"} will lose access to this conversation and its shared files. Past messages stay in the conversation.`}
      confirmLabel="Remove member"
      isLoading={memberRemovalPending}
      onCancel={() => setRemoveTarget(null)}
      onConfirm={() => {
        if (!removeTarget || !onRemoveMember) return;
        void Promise.resolve(onRemoveMember(removeTarget.user_id)).then(() => setRemoveTarget(null)).catch(() => {});
      }}
    />
    </>
  );
}

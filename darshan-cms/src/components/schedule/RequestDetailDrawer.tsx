import { useSessionMutation as useMutation } from "@/hooks/useSessionMutation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  X,
  FileText,
  Image as ImageIcon,
  Calendar,
  Monitor,
  MessageSquare,
  CheckCircle2,
  XCircle,
  Upload,
  Copy,
  Eye,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ContentTypeBadge, type ContentType } from "@/components/dashboard/ContentTypeBadge";
import { StatusBadge } from "@/components/dashboard/StatusBadge";
import { useAuthorization } from "@/hooks/useAuthorization";
import { useToast } from "@/hooks/use-toast";
import { mediaApi } from "@/api/domains/media";
import { scheduleRequestsApi } from "@/api/domains/scheduleRequests";
import { schedulesApi } from "@/api/domains/schedules";
import { apiClient } from "@/api/apiClient";
import { applyMutationEffects, mutationDependencyKeys, refreshQueryDependencies } from "@/api/mutationEffects";
import type { DisplayPreflightResponse, MediaAsset, PresentationSlot, ScheduleRequestListItem } from "@/api/types";
import { MediaPreview } from "@/components/common/MediaPreview";
import { AspectFrame } from "@/components/common/AspectFrame";
import { resolveMediaDisplayName } from "@/lib/media";
import { resolveVideoLoopLabel } from "@/lib/scheduleCreatorState";
import { getContentCreatorLabel, getContentOwnershipLabel } from "@/lib/access";
import { LiveRequestReview } from "@/components/live/LiveRequestReview";
import { WithdrawalProgress } from "@/components/schedule/WithdrawalProgress";
import { approveThenPublish, recheckRequestLivePolicy, reloadScheduleRequest, requestActionFailure } from "@/lib/liveRequestReview";

interface RequestDetailDrawerProps {
  request: ScheduleRequestListItem;
  onClose: () => void;
  onReuse?: (mode: "replay" | "reschedule") => void;
}

type ActionType = "approve" | "reject" | "approve_publish" | "cancel_request" | "take_down" | "aspect_override" | "approve_publish_aspect_override";

type LayoutSlot = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z?: number;
};

const formatDateTime = (value?: string | null) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
};

const formatDuration = (seconds?: number | null) => {
  if (!seconds || seconds <= 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
};

const formatRequestId = (id?: string | null) => (id ? `REQ-${id.slice(-12)}` : "REQ-—");

const getUserLabel = (user?: ScheduleRequestListItem["requested_by_user"] | null) => {
  if (!user) return "";
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  const label = name || user.email || user.id || "";
  return user.status === "DELETED" ? `${label} (deleted)` : label;
};

const resolveContentType = (media: MediaAsset): ContentType => {
  const type = media.type?.toUpperCase();
  if (type === "IMAGE") return "image";
  if (type === "VIDEO") return "video";
  if (type === "DOCUMENT") return "document";

  const contentType = media.content_type || media.source_content_type || "";
  if (contentType.includes("pdf")) return "pdf";
  if (contentType.includes("presentation") || contentType.includes("ppt")) return "pptx";
  if (contentType.includes("csv")) return "csv";
  if (contentType.includes("word") || contentType.includes("doc")) return "docx";
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  return "document";
};

const normalizeLayoutSlots = (spec?: unknown): LayoutSlot[] => {
  if (!spec) return [];
  if (Array.isArray(spec)) return spec as LayoutSlot[];
  if (typeof spec === "object" && spec && "slots" in spec) {
    const slots = (spec as { slots?: LayoutSlot[] }).slots;
    return Array.isArray(slots) ? slots : [];
  }
  return [];
};

export function RequestDetailDrawer({ request, onClose, onReuse }: RequestDetailDrawerProps) {
  const { can, isLoading: isAuthzLoading } = useAuthorization();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [currentRequest, setCurrentRequest] = useState(request);
  const [actionDialog, setActionDialog] = useState<ActionType | null>(null);
  const [actionComment, setActionComment] = useState("");
  const [previewMedia, setPreviewMedia] = useState<MediaAsset | null>(null);
  const [displayPreflight, setDisplayPreflight] = useState<DisplayPreflightResponse | null>(null);
  const [actionFailure, setActionFailure] = useState<ReturnType<typeof requestActionFailure> | null>(null);
  const [reloading, setReloading] = useState(false);
  const [savedRefresh, setSavedRefresh] = useState<"idle" | "refreshing" | "failed">("idle");
  const [preflightPending, setPreflightPending] = useState(false);
  const approvalCommitted = useRef(false);
  const activeRequestId = useRef<string | null>(request.id);

  useEffect(() => {
    activeRequestId.current = request.id;
    return () => { activeRequestId.current = null; };
  }, [request.id]);

  useEffect(() => {
    setCurrentRequest(request);
  }, [request]);
  useEffect(() => {
    setActionFailure(null); setSavedRefresh("idle"); setDisplayPreflight(null); setPreviewMedia(null);
    setActionDialog(null); setActionComment("");
  }, [request.id]);

  const canApprove = can("approve", "ScheduleRequest") || can("manage", "ScheduleRequest");
  const canPublish = can("publish", "ScheduleRequest");
  const canCancel = can("update", "ScheduleRequest");
  const allowApprove = !isAuthzLoading && canApprove;
  const allowPublish = !isAuthzLoading && canPublish;
  const allowCancel = !isAuthzLoading && canCancel;
  const allowTakeDown = !isAuthzLoading && canPublish;

  const mediaItems = useMemo(() => currentRequest.media ?? [], [currentRequest.media]);
  const presentations = useMemo(() => currentRequest.presentations ?? [], [currentRequest.presentations]);
  const presentationSlots = useMemo(
    () => currentRequest.presentation_slots ?? [],
    [currentRequest.presentation_slots],
  );
  const scheduleItems = useMemo(() => currentRequest.schedule_items ?? [], [currentRequest.schedule_items]);
  const liveApproval = currentRequest.live_approval;
  const hasLive = Boolean(liveApproval?.items.length || scheduleItems.some(item => item.source_kind === "LIVE"));
  const onlyLive = hasLive && scheduleItems.every(item => item.source_kind === "LIVE");
  const screens = useMemo(() => currentRequest.screens ?? [], [currentRequest.screens]);
  const screenGroups = useMemo(() => currentRequest.screen_groups ?? [], [currentRequest.screen_groups]);

  const totalSlotDuration = presentationSlots.reduce((sum, slot) => sum + (slot.duration_seconds || 0), 0);

  const primaryPresentation = presentations[0];
  const layoutSpec = primaryPresentation?.layout?.spec;
  const layoutSlots = normalizeLayoutSlots(layoutSpec);

  const slotsForPresentation = useMemo(() => {
    if (!primaryPresentation?.id) return presentationSlots;
    return presentationSlots.filter((slot) => slot.presentation_id === primaryPresentation.id);
  }, [presentationSlots, primaryPresentation?.id]);

  const mediaById = useMemo(() => new Map(mediaItems.map((media) => [media.id, media])), [mediaItems]);
  const slotMediaById = useMemo(() => {
    const map = new Map<string, { slot: PresentationSlot; media: MediaAsset | undefined }>();
    [...slotsForPresentation]
      .sort((left, right) => left.order - right.order)
      .forEach((slot) => {
      if (!map.has(slot.slot_id)) map.set(slot.slot_id, { slot, media: mediaById.get(slot.media_id) });
    });
    return map;
  }, [slotsForPresentation, mediaById]);

  const screenPreviewMedia = useMemo(() => {
    const first = slotMediaById.values().next();
    return first.done ? undefined : first.value;
  }, [slotMediaById]);

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(currentRequest.id);
      toast({ title: "Copied", description: "Request ID copied to clipboard." });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unable to copy request ID.";
      toast({ title: "Copy failed", description: message, variant: "destructive" });
    }
  };

  const invalidateList = () =>
    applyMutationEffects(queryClient, { domain: "schedule", id: currentRequest.id });
  // A committed write remains saved if its dependent reads fail. This function
  // also owns completion UI across drawer changes and account switches.
  const refreshSavedViews = async (id: string, readOnly = false) => {
    const generation = apiClient.getSessionGeneration();
    const ownsDrawer = () => activeRequestId.current === id && generation === apiClient.getSessionGeneration();
    if (ownsDrawer()) setSavedRefresh("refreshing");
    let refreshed = false;
    try {
      refreshed = readOnly
        ? await refreshQueryDependencies(queryClient, mutationDependencyKeys("schedule", id))
        : (await applyMutationEffects(queryClient, { domain: "schedule", id, expectedGeneration: generation })).refreshed;
    } catch { /* Refresh errors cannot turn a committed write into a failed write. */ }
    if (ownsDrawer()) setSavedRefresh(refreshed ? "idle" : "failed");
  };
  const previewMutation = useMutation({
    retry: false,
    mutationFn: (media: MediaAsset) => media.media_url ? Promise.resolve(media) : mediaApi.getById(media.id),
    onSuccess: (media) => setPreviewMedia(media),
    onError: (error) => {
      const message = error instanceof Error ? error.message : "Unable to load this media preview.";
      toast({ title: "Preview unavailable", description: message, variant: "destructive" });
    },
  });
  const reportActionFailure = (error: unknown) => { setActionFailure(requestActionFailure(error, hasLive)); };
  const closeActionDialog = () => { setActionDialog(null); setActionComment(""); };
  const reloadRequest = async () => {
    if (reloading) return; const id = currentRequest.id; setReloading(true);
    try {
      const updated = await reloadScheduleRequest(id);
      setCurrentRequest(previous => previous.id === id ? updated : previous);
      setDisplayPreflight(null); void invalidateList();
      await recheckRequestLivePolicy(updated);
      setActionFailure(null);
      closeActionDialog();
    } catch (error) { reportActionFailure(error); }
    finally { setReloading(false); }
  };

  const approveMutation = useMutation({
    retry: false,
    mutationFn: ({ id, comment }: { id: string; comment?: string }) =>
      scheduleRequestsApi.approve(id, comment ? { comment } : undefined),
    onSuccess: async (data, variables) => {
      setActionFailure(null);
      setCurrentRequest((prev) => prev.id !== variables.id ? prev : ({
        ...prev,
        status: data.status ?? "APPROVED",
        review_notes: data.review_notes === undefined ? prev.review_notes : data.review_notes,
        reviewed_at: data.reviewed_at === undefined ? prev.reviewed_at : data.reviewed_at,
      }));
      closeActionDialog();
      toast({ title: "Approved", description: "Schedule request approved." });
      await refreshSavedViews(variables.id);
    },
    onError: (error) => {
      reportActionFailure(error);
      const message = error instanceof Error ? error.message : "Unable to approve request.";
      toast({ title: "Approve failed", description: message, variant: "destructive" });
    },
  });

  const rejectMutation = useMutation({
    retry: false,
    mutationFn: ({ id, comment }: { id: string; comment?: string }) =>
      scheduleRequestsApi.reject(id, comment ? { comment } : undefined),
    onSuccess: async (data, variables) => {
      setActionFailure(null);
      setCurrentRequest((prev) => prev.id !== variables.id ? prev : ({
        ...prev,
        status: data.status ?? "REJECTED",
        review_notes: data.review_notes === undefined ? prev.review_notes : data.review_notes,
        reviewed_at: data.reviewed_at === undefined ? prev.reviewed_at : data.reviewed_at,
      }));
      closeActionDialog();
      toast({ title: "Rejected", description: "Schedule request rejected." });
      await refreshSavedViews(variables.id);
    },
    onError: (error) => {
      reportActionFailure(error);
      const message = error instanceof Error ? error.message : "Unable to reject request.";
      toast({ title: "Reject failed", description: message, variant: "destructive" });
    },
  });

  const cancelMutation = useMutation({
    retry: false,
    mutationFn: scheduleRequestsApi.cancel,
    onSuccess: async (data, id) => {
      setActionFailure(null);
      setCurrentRequest((previous) => previous.id !== id ? previous : ({
        ...previous,
        status: data.status ?? "CANCELLED",
        reservation_summary: data.reservation_summary === undefined ? previous.reservation_summary : data.reservation_summary,
      }));
      closeActionDialog();
      toast({ title: "Request cancelled", description: "The request can no longer be published. Its held screen time was released." });
      await refreshSavedViews(id);
    },
    onError: (error) => {
      reportActionFailure(error);
      toast({ title: "Cancel failed", description: error instanceof Error ? error.message : "Unable to cancel request.", variant: "destructive" });
    },
  });

  const publishMutation = useMutation({
    retry: false,
    mutationFn: ({ id, issueHash, reason }: { id: string; issueHash?: string; reason?: string }) => scheduleRequestsApi.publish(
      id,
      issueHash ? { aspect_override: { acknowledged: true, issue_hash: issueHash, reason } } : undefined,
    ),
    onSuccess: async (_data, variables) => {
      setActionFailure(null);
      setCurrentRequest((prev) => prev.id !== variables.id ? prev : ({
        ...prev,
        status: "PUBLISHED",
      }));
      closeActionDialog();
      setDisplayPreflight(null);
      toast({ title: "Published", description: "Schedule request published." });
      await refreshSavedViews(variables.id);
    },
    onError: (error) => {
      reportActionFailure(error);
      const message = error instanceof Error ? error.message : "Unable to publish request.";
      toast({ title: "Publish failed", description: message, variant: "destructive" });
    },
  });

  const approvePublishMutation = useMutation({
    retry: false,
    mutationFn: async ({ id, comment, issueHash }: { id: string; comment?: string; issueHash?: string }) => {
      approvalCommitted.current = false;
      return approveThenPublish(() => scheduleRequestsApi.approve(id, comment ? { comment } : undefined), () => scheduleRequestsApi.publish(
        id,
        issueHash ? { aspect_override: { acknowledged: true, issue_hash: issueHash, reason: comment } } : undefined,
      ), approved => {
        approvalCommitted.current = true;
        setCurrentRequest(previous => previous.id === id ? { ...previous, status: approved.status ?? "APPROVED",
          review_notes: approved.review_notes === undefined ? previous.review_notes : approved.review_notes, reviewed_at: approved.reviewed_at === undefined ? previous.reviewed_at : approved.reviewed_at } : previous);
        closeActionDialog();
      });
    },
    onSuccess: async (_data, variables) => {
      setActionFailure(null);
      setCurrentRequest((prev) => prev.id !== variables.id ? prev : ({
        ...prev,
        status: "PUBLISHED",
      }));
      closeActionDialog();
      setDisplayPreflight(null);
      toast({ title: "Published", description: "Approved and published." });
      await refreshSavedViews(variables.id);
    },
    onError: async (error, variables) => {
      if (approvalCommitted.current) {
        setActionFailure({ ...requestActionFailure(error, hasLive), message: "Approval was saved, but publishing failed. Reload the request, then publish it from Approved." });
      } else reportActionFailure(error);
      const message = approvalCommitted.current
        ? "Approval was saved, but publishing failed. Reload the request, then publish it from Approved."
        : error instanceof Error ? error.message : "Unable to approve and publish.";
      toast({ title: "Publish failed", description: message, variant: "destructive" });
      if (approvalCommitted.current) await refreshSavedViews(variables.id);
    },
  });

  const takeDownMutation = useMutation({
    retry: false,
    mutationFn: ({ id, reason }: { id: string; reason?: string }) =>
      scheduleRequestsApi.takeDown(id, reason ? { reason } : undefined),
    onSuccess: async (data, variables) => {
      setActionFailure(null);
      setCurrentRequest((prev) => prev.id !== variables.id ? prev : ({
        ...prev,
        status: data.status ?? "TAKEN_DOWN",
        taken_down_at: data.taken_down_at === undefined ? prev.taken_down_at : data.taken_down_at,
        taken_down_by: data.taken_down_by === undefined ? prev.taken_down_by : data.taken_down_by,
        takedown_reason: data.takedown_reason === undefined ? prev.takedown_reason : data.takedown_reason,
        reservation_summary: data.reservation_summary === undefined ? prev.reservation_summary : data.reservation_summary,
      }));
      closeActionDialog();
      toast({
        title: "Withdrawal saved",
        // A committed authority response is not evidence of player disposal.
        // Legacy message strings can claim removal, so use phase-aware copy.
        description: `${data.authority_status === "WITHDRAWN" ? "Schedule authority withdrawn." : "Take Down saved."} Player confirmation has not been verified.`,
      });
      await refreshSavedViews(variables.id);
    },
    onError: (error) => {
      reportActionFailure(error);
      const message = error instanceof Error ? error.message : "Unable to take down schedule.";
      toast({ title: "Take down failed", description: message, variant: "destructive" });
    },
  });

  const statusUpper = (currentRequest.status || "").toUpperCase();
  const isExpiredRequest =
    statusUpper === "EXPIRED" || Boolean(currentRequest.schedule_time_status?.is_expired);
  const showPublishOnly = !isExpiredRequest && statusUpper === "APPROVED";
  const showActions = !isExpiredRequest && (statusUpper === "PENDING" || statusUpper === "APPROVED");
  const showCancelAction = statusUpper === "PENDING" || statusUpper === "APPROVED";
  const showTakeDownAction = statusUpper === "PUBLISHED";

  const isMutating =
    preflightPending ||
    approveMutation.isPending ||
    rejectMutation.isPending ||
    cancelMutation.isPending ||
    publishMutation.isPending ||
    approvePublishMutation.isPending ||
    takeDownMutation.isPending;
  const cannotReviewLive = hasLive && !liveApproval;
  const actionsBlocked = isMutating || reloading || savedRefresh !== "idle" || Boolean(actionFailure);

  const handleActionConfirm = () => {
    if (!actionDialog || actionsBlocked) return;
    const comment = actionComment.trim() || undefined;
    if (actionDialog === "approve") {
      approveMutation.mutate({ id: currentRequest.id, comment });
    }
    if (actionDialog === "reject") {
      rejectMutation.mutate({ id: currentRequest.id, comment });
    }
    if (actionDialog === "cancel_request") {
      cancelMutation.mutate(currentRequest.id);
    }
    if (actionDialog === "approve_publish") {
      void handleApproveAndPublish(comment);
    }
    if (actionDialog === "take_down") {
      takeDownMutation.mutate({ id: currentRequest.id, reason: comment });
    }
    if (actionDialog === "aspect_override" && displayPreflight?.issue_hash) {
      publishMutation.mutate({ id: currentRequest.id, issueHash: displayPreflight.issue_hash, reason: comment });
    }
    if (actionDialog === "approve_publish_aspect_override" && displayPreflight?.issue_hash) {
      approvePublishMutation.mutate({ id: currentRequest.id, comment, issueHash: displayPreflight.issue_hash });
    }
  };

  const handlePublish = async () => {
    if (isMutating || actionFailure) return;
    const requestId = currentRequest.id;
    const scheduleId = currentRequest.schedule?.id;
    if (!scheduleId) {
      publishMutation.mutate({ id: currentRequest.id });
      return;
    }
    try {
      setPreflightPending(true);
      const preflight = await schedulesApi.displayPreflight({ schedule_id: scheduleId });
      if (activeRequestId.current !== requestId) return;
      if (preflight.compatible || !preflight.issue_hash) {
        publishMutation.mutate({ id: requestId });
        return;
      }
      setDisplayPreflight(preflight);
      setActionComment("");
      setActionDialog("aspect_override");
    } catch (error) {
      if (activeRequestId.current !== requestId) return;
      reportActionFailure(error);
      const message = error instanceof Error ? error.message : "Unable to run display preflight.";
      toast({ title: "Display preflight failed", description: message, variant: "destructive" });
    } finally { if (activeRequestId.current === requestId) setPreflightPending(false); }
  };

  const handleApproveAndPublish = async (comment?: string) => {
    if (isMutating || actionFailure) return;
    const requestId = currentRequest.id;
    const scheduleId = currentRequest.schedule?.id;
    if (!scheduleId) {
      approvePublishMutation.mutate({ id: currentRequest.id, comment });
      return;
    }
    try {
      setPreflightPending(true);
      const preflight = await schedulesApi.displayPreflight({ schedule_id: scheduleId });
      if (activeRequestId.current !== requestId) return;
      if (preflight.compatible || !preflight.issue_hash) {
        approvePublishMutation.mutate({ id: requestId, comment });
        return;
      }
      setDisplayPreflight(preflight);
      setActionComment(comment || "");
      setActionDialog("approve_publish_aspect_override");
    } catch (error) {
      if (activeRequestId.current !== requestId) return;
      reportActionFailure(error);
      const message = error instanceof Error ? error.message : "Unable to run display preflight.";
      toast({ title: "Display preflight failed", description: message, variant: "destructive" });
    } finally { if (activeRequestId.current === requestId) setPreflightPending(false); }
  };

  const showScheduleOverview = Boolean(currentRequest.schedule);
  const showRequestNotes = Boolean(currentRequest.notes);
  const showReviewNotes = Boolean(currentRequest.review_notes);
  const requestedByLabel = getUserLabel(currentRequest.requested_by_user);
  const requestedDepartment = currentRequest.requested_by_user?.department?.name;
  const expiredLabel = currentRequest.schedule_time_status?.is_expired;
  const scheduleStatus = currentRequest.schedule_time_status?.status;
  const scheduleNow = currentRequest.schedule_time_status?.now;

  const scheduleTimingLine = currentRequest.schedule?.start_at || currentRequest.schedule?.end_at
    ? `${formatDateTime(currentRequest.schedule?.start_at)} → ${formatDateTime(currentRequest.schedule?.end_at)}`
    : "";

  return (
    <div className="flex w-full min-w-0 flex-col rounded-lg border border-border bg-background xl:w-[480px] xl:rounded-none xl:border-l xl:border-y-0 xl:border-r-0">
      {/* Header */}
      <div className="border-b border-border p-4 sm:p-6">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="mb-1 truncate text-xl font-bold text-foreground">
                {currentRequest.schedule?.name || "Schedule request"}
              </h2>
              <StatusBadge status={currentRequest.status} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="break-all">{formatRequestId(currentRequest.id)}</span>
              <Button variant="ghost" size="icon" onClick={handleCopyId} aria-label="Copy request ID">
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close request details">
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Quick Actions */}
        {onReuse && <div className="mb-3 space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => onReuse("replay")} disabled={isMutating || hasLive}>Replay schedule</Button>
            <Button size="sm" variant="outline" onClick={() => onReuse("reschedule")} disabled={isMutating || hasLive}>Reschedule</Button>
          </div>
          <p className="text-xs text-muted-foreground">{hasLive ? "Create a new Live broadcast to get fresh approval and admissions." : "Open a new draft with this content and audience. The original schedule is unchanged."}</p>
        </div>}
        {showActions && (
          <div className="flex flex-wrap gap-2">
            {showPublishOnly ? (
              <Button size="sm" variant="default" onClick={handlePublish} disabled={!allowPublish || actionsBlocked || cannotReviewLive}>
                <Upload className="h-4 w-4 mr-2" />
                Publish
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setActionDialog("reject")}
                  disabled={!allowApprove || actionsBlocked}
                >
                  <XCircle className="h-4 w-4 mr-2" />
                  Reject
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setActionDialog("approve")}
                  disabled={!allowApprove || actionsBlocked || cannotReviewLive}
                >
                  <CheckCircle2 className="h-4 w-4 mr-2" />
                  Approve
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  onClick={() => setActionDialog("approve_publish")}
                  disabled={!allowApprove || !allowPublish || actionsBlocked || cannotReviewLive}
                >
                  <CheckCircle2 className="h-4 w-4 mr-2" />
                  Approve & Publish
                </Button>
              </>
            )}
          </div>
        )}
        {showCancelAction && allowCancel && (
          <Button size="sm" variant="outline" className="mt-2 text-destructive" onClick={() => setActionDialog("cancel_request")} disabled={actionsBlocked}>
            <XCircle className="mr-2 h-4 w-4" />Cancel Request
          </Button>
        )}
        {showTakeDownAction && (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              onClick={() => setActionDialog("take_down")}
              disabled={!allowTakeDown || actionsBlocked}
            >
              <AlertTriangle className="h-4 w-4 mr-2" />
              Take Down Schedule
            </Button>
          </div>
        )}
        {hasLive && <Button className="mt-3" variant="outline" size="sm" onClick={() => void reloadRequest()} disabled={reloading || isMutating}>
          {reloading ? "Reloading request…" : statusUpper === "PENDING" || statusUpper === "APPROVED" ? "Reload request and live eligibility" : "Reload historical request"}
        </Button>}
      </div>

      {savedRefresh !== "idle" && <div role="status" className="space-y-2 border-b p-4 text-sm">
        <p>{savedRefresh === "refreshing" ? "Changes saved. Refreshing views…" : "Changes saved, but some views could not refresh."}</p>
        {savedRefresh === "failed" && <Button variant="outline" size="sm" onClick={() => void refreshSavedViews(currentRequest.id, true)}>Retry refresh</Button>}
      </div>}
      {(actionFailure || cannotReviewLive) && <div role="alert" className="space-y-2 border-b p-4 text-sm">
        <p className="text-destructive">{actionFailure?.message ?? "This LIVE request has no valid frozen approval. Cancel and resubmit it for a fresh review."}</p>
        {actionFailure?.stale && <p>Current live eligibility differs from the stored review. Reload to inspect it; cancel and resubmit for fresh approval if the source, fallback, audience or window changed.</p>}
        {actionFailure?.code && <p className="font-mono text-xs">{actionFailure.code}</p>}
        {!hasLive && <Button variant="outline" size="sm" onClick={() => void reloadRequest()} disabled={reloading || isMutating}>{reloading ? "Reloading request…" : "Reload request"}</Button>}
      </div>}

      {/* Tabs */}
      <Tabs defaultValue="summary" className="flex-1 flex flex-col">
        <TabsList className="h-auto w-full justify-start gap-2 overflow-x-auto px-4 py-2 sm:px-6">
          <TabsTrigger value="summary">
            <FileText className="h-4 w-4 mr-1" />
            Summary
          </TabsTrigger>
          <TabsTrigger value="media">
            <ImageIcon className="h-4 w-4 mr-1" />
            Media
          </TabsTrigger>
          <TabsTrigger value="schedule">
            <Calendar className="h-4 w-4 mr-1" />
            Schedule
          </TabsTrigger>
          <TabsTrigger value="screens">
            <Monitor className="h-4 w-4 mr-1" />
            Screens
          </TabsTrigger>
          <TabsTrigger value="activity">
            <MessageSquare className="h-4 w-4 mr-1" />
            Activity
          </TabsTrigger>
        </TabsList>

        <ScrollArea className="flex-1">
          {/* Summary Tab */}
          <TabsContent value="summary" className="space-y-6 p-4 sm:p-6">
            {(requestedByLabel || currentRequest.created_at || currentRequest.updated_at || showRequestNotes || showReviewNotes) && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Request Details</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {requestedByLabel && (
                      <div>
                        <p className="text-sm text-muted-foreground">Requested By</p>
                        <p className="font-medium">{requestedByLabel}</p>
                        {currentRequest.requested_by_user?.email && (
                          <p className="text-xs text-muted-foreground">
                            {currentRequest.requested_by_user.email}
                          </p>
                        )}
                      </div>
                    )}
                    {requestedDepartment && (
                      <div>
                        <p className="text-sm text-muted-foreground">Department</p>
                        <p className="font-medium">{requestedDepartment}</p>
                      </div>
                    )}
                    {currentRequest.created_at && (
                      <div>
                        <p className="text-sm text-muted-foreground">Created</p>
                        <p className="font-medium">{formatDateTime(currentRequest.created_at)}</p>
                      </div>
                    )}
                    {currentRequest.updated_at && (
                      <div>
                        <p className="text-sm text-muted-foreground">Updated</p>
                        <p className="font-medium">{formatDateTime(currentRequest.updated_at)}</p>
                      </div>
                    )}
                  </div>

                  {(showRequestNotes || showReviewNotes) && <Separator />}

                  {showRequestNotes && (
                    <div>
                      <p className="text-sm text-muted-foreground mb-2">Request Notes</p>
                      <div className="rounded-md border bg-muted/40 p-3 text-sm">
                        {currentRequest.notes}
                      </div>
                    </div>
                  )}

                  {showReviewNotes && (
                    <div>
                      <p className="text-sm text-muted-foreground mb-2">Review Notes</p>
                      <div className="rounded-md border bg-muted/40 p-3 text-sm">
                        {currentRequest.review_notes}
                      </div>
                    </div>
                  )}

                  {currentRequest.taken_down_at && (
                    <div>
                      <p className="text-sm text-muted-foreground mb-2">Take Down</p>
                      <div className="rounded-md border bg-muted/40 p-3 text-sm space-y-1">
                        <p>Taken down at: {formatDateTime(currentRequest.taken_down_at)}</p>
                        {currentRequest.takedown_reason ? (
                          <p>Reason: {currentRequest.takedown_reason}</p>
                        ) : null}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {statusUpper === "TAKEN_DOWN" && <WithdrawalProgress key={currentRequest.id} parent={{ requestId: currentRequest.id }} />}
            {liveApproval && <LiveRequestReview requestId={currentRequest.id} approval={liveApproval} />}

            {showScheduleOverview && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Schedule Overview</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {currentRequest.schedule?.name && (
                    <div>
                      <p className="text-sm text-muted-foreground">Schedule Name</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium">{currentRequest.schedule.name}</p>
                        {getContentOwnershipLabel(currentRequest.schedule) ? (
                          <Badge variant="secondary">{getContentOwnershipLabel(currentRequest.schedule)}</Badge>
                        ) : null}
                        {getContentCreatorLabel(currentRequest.schedule) ? (
                          <Badge variant="outline">{getContentCreatorLabel(currentRequest.schedule)}</Badge>
                        ) : null}
                      </div>
                    </div>
                  )}
                  {currentRequest.schedule?.id && (
                    <div>
                      <p className="text-sm text-muted-foreground">Schedule ID</p>
                      <p className="text-xs font-mono">{currentRequest.schedule.id}</p>
                    </div>
                  )}
                  {scheduleTimingLine && (
                    <div className="text-sm text-muted-foreground">
                      {scheduleTimingLine}
                    </div>
                  )}
                  {scheduleStatus && (
                    <div>
                      <p className="text-sm text-muted-foreground">Schedule Status</p>
                      <p className="font-medium">{scheduleStatus}</p>
                    </div>
                  )}
                  {typeof expiredLabel === "boolean" && (
                    <div>
                      <p className="text-sm text-muted-foreground">Expired</p>
                      <p className="font-medium">{expiredLabel ? "Yes" : "No"}</p>
                    </div>
                  )}
                  {scheduleNow && (
                    <div>
                      <p className="text-sm text-muted-foreground">Checked At</p>
                      <p className="font-medium">{formatDateTime(scheduleNow)}</p>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* Media Tab */}
          <TabsContent value="media" className="space-y-4 p-4 sm:p-6">
            {onlyLive && liveApproval && <LiveRequestReview requestId={currentRequest.id} approval={liveApproval} />}
            {hasLive && !onlyLive && <p className="rounded border p-3 text-sm">Library references below are current. They do not replace the frozen LIVE fallback reviewed in Summary.</p>}
            {!onlyLive && <>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold">Media Items ({mediaItems.length})</h3>
            </div>

            {mediaItems.length === 0 ? (
              <p className="text-sm text-muted-foreground">No media linked to this request.</p>
            ) : (
              <div className="space-y-3">
                {mediaItems.map((media) => (
                  <Card key={media.id}>
                    <CardContent className="p-4">
                      <div className="flex flex-wrap items-center gap-4">
                        <MediaPreview media={media} />
                        <div className="min-w-0 flex-1 space-y-1 sm:min-w-[220px]">
                          <p className="truncate text-sm font-medium">{resolveMediaDisplayName(media)}</p>
                          <div className="flex items-center gap-2 mt-1">
                            <ContentTypeBadge type={resolveContentType(media)} />
                            {getContentOwnershipLabel(media) ? (
                              <Badge variant="secondary">{getContentOwnershipLabel(media)}</Badge>
                            ) : null}
                            {getContentCreatorLabel(media) ? (
                              <Badge variant="outline">{getContentCreatorLabel(media)}</Badge>
                            ) : null}
                            {media.duration_seconds && (
                              <span className="text-xs text-muted-foreground">
                                Duration: {formatDuration(media.duration_seconds)}
                              </span>
                            )}
                          </div>
                          {(media.content_type || media.source_content_type) && (
                            <p className="text-xs text-muted-foreground mt-1 truncate">
                              {(media.content_type || media.source_content_type) as string}
                            </p>
                          )}
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={previewMutation.isPending}
                          onClick={() => previewMutation.mutate(media)}
                        >
                          <Eye className="h-4 w-4 mr-2" />
                          {previewMutation.isPending && previewMutation.variables?.id === media.id ? "Loading…" : "Preview"}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}

            {totalSlotDuration > 0 && (
              <div className="p-4 bg-muted rounded-lg text-sm">
                <p className="font-medium mb-1">Total Slot Duration</p>
                <p className="text-2xl font-bold text-primary">{formatDuration(totalSlotDuration)}</p>
              </div>
            )}

            {(presentationSlots.length > 0 || presentations.length > 0) && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Presentation Slots ({presentationSlots.length})</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {presentationSlots.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No presentation slots provided.</p>
                  ) : (
                    presentationSlots.map((slot) => {
                      const loopLabel = resolveVideoLoopLabel(
                        slot.media?.type ?? mediaById.get(slot.media_id)?.type,
                        slot.loop_enabled,
                      );
                      return (
                        <div key={slot.id} className="rounded-md border p-3 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline">Slot {slot.slot_id}</Badge>
                            {slot.duration_seconds ? (
                              <Badge variant="secondary">{formatDuration(slot.duration_seconds)}</Badge>
                            ) : null}
                            <Badge variant="secondary">{slot.fit_mode}</Badge>
                            <Badge variant="secondary">Audio {slot.audio_enabled ? "On" : "Off"}</Badge>
                            {loopLabel ? <Badge variant="secondary">{loopLabel}</Badge> : null}
                            {typeof slot.page_number === "number" ? (
                              <Badge variant="secondary">Page {slot.page_number}</Badge>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground mt-2">Media ID: {slot.media_id}</p>
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            )}

            {presentations.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Presentations ({presentations.length})</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {presentations.map((presentation) => (
                    <div key={presentation.id} className="flex items-center justify-between gap-3 text-sm">
                      <div>
                        <p className="font-medium">{presentation.name}</p>
                        <p className="text-xs text-muted-foreground">{presentation.id}</p>
                      </div>
                      <div className="flex flex-wrap justify-end gap-2">
                        {getContentOwnershipLabel(presentation) ? (
                          <Badge variant="secondary">{getContentOwnershipLabel(presentation)}</Badge>
                        ) : null}
                        {getContentCreatorLabel(presentation) ? (
                          <Badge variant="outline">{getContentCreatorLabel(presentation)}</Badge>
                        ) : null}
                        {presentation.layout && getContentOwnershipLabel(presentation.layout) ? (
                          <Badge variant="secondary">
                            Layout: {getContentOwnershipLabel(presentation.layout)}
                          </Badge>
                        ) : null}
                        {presentation.layout && getContentCreatorLabel(presentation.layout) ? (
                          <Badge variant="outline">{getContentCreatorLabel(presentation.layout)}</Badge>
                        ) : null}
                        {presentation.layout_id && !presentation.layout ? (
                          <Badge variant="outline">Layout {presentation.layout_id}</Badge>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
            </>}
          </TabsContent>

          {/* Schedule Tab */}
          <TabsContent value="schedule" className="space-y-4 p-4 sm:p-6">
            {currentRequest.schedule && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Scheduling Window</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {currentRequest.schedule.start_at && (
                    <div>
                      <p className="text-sm text-muted-foreground">Start Date & Time</p>
                      <p className="font-medium mt-1">{formatDateTime(currentRequest.schedule.start_at)}</p>
                    </div>
                  )}
                  {currentRequest.schedule.end_at && (
                    <div>
                      <p className="text-sm text-muted-foreground">End Date & Time</p>
                      <p className="font-medium mt-1">{formatDateTime(currentRequest.schedule.end_at)}</p>
                    </div>
                  )}
                  {(currentRequest.schedule.start_at || currentRequest.schedule.end_at) && <Separator />}
                  {scheduleItems.length > 0 && (
                    <div>
                      <p className="text-sm text-muted-foreground">Schedule Items ({scheduleItems.length})</p>
                      <div className="space-y-2 mt-2">
                        {scheduleItems.map((item) => (
                          <div key={item.id} className="rounded-md border p-3 text-sm">
                            <div className="flex items-center justify-between">
                              <span className="font-medium">{item.source_kind === "LIVE" ? "LIVE broadcast · fallback presentation" : "Scheduled presentation"} · Priority {item.priority}</span>
                              <Badge variant="outline">{item.id}</Badge>
                            </div>
                            {(item.start_at || item.end_at) && (
                              <p className="text-xs text-muted-foreground mt-1">
                                {formatDateTime(item.start_at)} → {formatDateTime(item.end_at)}
                              </p>
                            )}
                            {(item.screen_ids?.length || item.screen_group_ids?.length) && (
                              <p className="text-xs text-muted-foreground mt-1">
                                Screens: {item.screen_ids?.length ?? 0} · Groups: {item.screen_group_ids?.length ?? 0}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* Screens Tab */}
          <TabsContent value="screens" className="space-y-4 p-4 sm:p-6">
            {!onlyLive && layoutSlots.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Layout Preview</CardTitle>
                </CardHeader>
                <CardContent>
                  <AspectFrame
                    aspectRatio={primaryPresentation?.layout?.aspect_ratio}
                    className="relative w-[280px] max-w-full overflow-hidden rounded-lg border-2 bg-muted/30 mx-auto"
                  >
                    {layoutSlots.map((slot) => {
                      const slotEntry = slotMediaById.get(slot.id);
                      const media = slotEntry?.media;
                      const mediaLabel = resolveMediaDisplayName(media);
                      const contentType = media?.content_type || media?.source_content_type || "";
                      const isImage =
                        Boolean(media?.media_url) &&
                        (media?.type === "IMAGE" || contentType.startsWith("image/"));
                      const isVideo =
                        Boolean(media?.media_url) &&
                        (media?.type === "VIDEO" || contentType.startsWith("video/"));
                      return (
                        <div
                          key={slot.id}
                          className="absolute border border-border/60 rounded-md bg-background/60 overflow-hidden"
                          style={{
                            left: `${slot.x * 100}%`,
                            top: `${slot.y * 100}%`,
                            width: `${slot.w * 100}%`,
                            height: `${slot.h * 100}%`,
                          }}
                        >
                          {isImage || isVideo || Boolean(media?.media_url) ? (
                            <MediaPreview
                              media={media}
                              className="h-full w-full object-contain"
                              fit="contain"
                              pdfPage={slotEntry?.slot.page_number ?? 1}
                              videoControls={false}
                              videoMuted
                            />
                          ) : (
                            <div className="h-full w-full flex flex-col items-center justify-center gap-1 p-2 text-center text-xs text-muted-foreground">
                              <Badge variant="secondary" className="text-[10px]">
                                {slot.id}
                              </Badge>
                              {mediaLabel ? (
                                <>
                                  <span className="font-medium text-foreground truncate max-w-full">
                                    {mediaLabel}
                                  </span>
                                  <span>{media?.type || "Media"}</span>
                                </>
                              ) : (
                                <span>Empty</span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </AspectFrame>
                </CardContent>
              </Card>
            )}

            {screens.length > 0 && (
              <div>
                <h3 className="font-semibold mb-3">Target Screens ({screens.length})</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {screens.map((screen) => (
                    <div key={screen.id} className="bg-muted rounded-lg border border-border/50 p-3">
                      <AspectFrame
                        aspectRatio={screen.aspect_ratio}
                        className="w-full overflow-hidden rounded-md border border-border/30 mb-3"
                      >
                          {screenPreviewMedia?.media ? (
                            <MediaPreview
                              media={screenPreviewMedia.media}
                              pdfPage={screenPreviewMedia.slot.page_number ?? 1}
                              className="w-full h-full object-contain"
                            />
                          ) : (
                          <div className="h-full w-full flex items-center justify-center text-xs text-muted-foreground">
                            No preview
                          </div>
                        )}
                      </AspectFrame>
                      <div className="space-y-1 text-center">
                        <p className="text-xs font-medium">{screen.name}</p>
                        <p className="text-xs text-muted-foreground">{screen.id}</p>
                        {screen.status && (
                          <Badge variant="secondary" className="mt-1 text-[10px]">
                            {screen.status}
                          </Badge>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {screenGroups.length > 0 && (
              <div>
                <Separator />
                <h3 className="font-semibold mb-3">Screen Groups ({screenGroups.length})</h3>
                <div className="space-y-2">
                  {screenGroups.map((group) => (
                    <div key={group.id} className="rounded-md border p-3 text-sm">
                      <p className="font-medium">{group.name}</p>
                      <p className="text-xs text-muted-foreground">{group.id}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </TabsContent>

          {/* Activity Tab */}
          <TabsContent value="activity" className="space-y-4 p-4 sm:p-6">
            <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
              No activity data is provided by the schedule-requests API.
            </div>
          </TabsContent>
        </ScrollArea>
      </Tabs>

      <Dialog open={!!actionDialog} onOpenChange={(open) => { if (!open && !isMutating) closeActionDialog(); }}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>
              {actionDialog === "approve" && "Approve request"}
              {actionDialog === "reject" && "Reject request"}
              {actionDialog === "cancel_request" && "Cancel request"}
              {actionDialog === "approve_publish" && "Approve & publish"}
              {actionDialog === "approve_publish_aspect_override" && "Approve & confirm letterboxing"}
              {actionDialog === "take_down" && "Take down published schedule"}
              {actionDialog === "aspect_override" && "Confirm letterboxing"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {actionDialog === "cancel_request"
                ? "Cancel this pending or approved request? It cannot be published after cancellation, and its held screen time will be released."
                : actionDialog === "take_down"
                ? "This published schedule will be removed from all targeted screens. If another published schedule still applies, it will become active automatically; otherwise the screen falls back to default media."
                : actionDialog === "aspect_override" || actionDialog === "approve_publish_aspect_override"
                  ? `${displayPreflight?.issues.length ?? 0} target presentation/display combination(s) will letterbox. Review the predicted unused area and explicitly confirm this current preflight result.`
                : "Add an optional note for this action."}
            </p>
            {(actionDialog === "aspect_override" || actionDialog === "approve_publish_aspect_override") && displayPreflight?.issues.length ? (
              <div className="max-h-36 space-y-1 overflow-y-auto rounded border bg-muted/30 p-2 text-xs">
                {displayPreflight.issues.map((issue) => (
                  <p key={`${issue.screen_id}-${issue.presentation_id}`}>
                    {issue.layout_aspect_ratio} → {issue.screen_aspect_ratio?.toFixed(3) ?? "unknown"}; unused area {issue.usable_area_fraction === null ? "unknown" : `${((1 - issue.usable_area_fraction) * 100).toFixed(1)}%`}.
                  </p>
                ))}
              </div>
            ) : null}
            {actionDialog !== "cancel_request" && <><label htmlFor="schedule-review-comment" className="text-sm text-muted-foreground">
              {actionDialog === "take_down" ? "Reason (optional)" : actionDialog === "aspect_override" || actionDialog === "approve_publish_aspect_override" ? "Confirmation reason (optional)" : "Comment (optional)"}
            </label>
            <Textarea
              id="schedule-review-comment"
              value={actionComment}
              onChange={(event) => setActionComment(event.target.value)}
              placeholder={
                actionDialog === "take_down"
                  ? "Add an optional takedown note"
                  : actionDialog === "aspect_override" || actionDialog === "approve_publish_aspect_override"
                    ? "Optional reason for accepting letterboxing"
                  : "Add a note for this action"
              }
              rows={4}
            /></>}
            {actionFailure ? <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{actionFailure.message}</p>
              <p>The server may have completed the action. Reload the request before trying again.</p>
              <Button variant="outline" size="sm" onClick={() => void reloadRequest()} disabled={reloading}>Reload request</Button>
            </div> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeActionDialog} disabled={isMutating}>
              {actionDialog === "cancel_request" ? "Keep request" : "Cancel"}
            </Button>
            <Button onClick={handleActionConfirm} disabled={isMutating || Boolean(actionFailure)}>
              {isMutating ? "Processing..." : actionDialog === "cancel_request" ? "Cancel request" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!previewMedia} onOpenChange={(open) => (open ? null : setPreviewMedia(null))}>
        <DialogContent className="sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle>{resolveMediaDisplayName(previewMedia) || "Media preview"}</DialogTitle>
          </DialogHeader>
          {previewMedia?.media_url ? (
            <MediaPreview
              media={previewMedia}
              alt={resolveMediaDisplayName(previewMedia) || "Media"}
              className="max-h-[480px] min-h-64 w-full object-contain"
              fit="contain"
            />
          ) : (
            <div className="rounded-md border bg-muted/40 p-6 text-sm text-muted-foreground">
              No preview available for this media asset.
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPreviewMedia(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, ImageIcon, Video } from "lucide-react";
import { mediaApi, type DeletedMediaAsset } from "@/api/domains/media";
import { apiClient } from "@/api/apiClient";
import { applyMutationEffects } from "@/api/mutationEffects";
import { useSessionMutation as useMutation } from "@/hooks/useSessionMutation";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MediaPreview } from "@/components/common/MediaPreview";

function DeletedPreview({ item, expanded = false }: { item: DeletedMediaAsset; expanded?: boolean }) {
  const [failed, setFailed] = useState(false);
  const source = item.permanent_delete_state !== "pending" ? item.preview_url : undefined;
  const thumbnail = item.permanent_delete_state !== "pending" ? item.thumbnail_url : undefined;
  useEffect(() => setFailed(false), [item.id, source, thumbnail]);
  const kind = item.type.toUpperCase();
  const cls = expanded ? "h-[50vh] min-h-48 w-full object-contain" : "h-24 w-32 shrink-0 object-contain";
  if (!failed && (expanded ? source : thumbnail || (kind === "IMAGE" && source))) {
    const url = expanded ? source! : thumbnail || source!;
    if (thumbnail && !expanded || kind === "IMAGE") return <img src={url} alt={`Preview of ${item.name}`} className={`${cls} rounded bg-muted`} onError={() => setFailed(true)} />;
    if (kind === "VIDEO") return <video aria-label={`Preview of ${item.name}`} src={url} controls muted preload="metadata" playsInline className={`${cls} rounded bg-muted`} onError={() => setFailed(true)} />;
    if ((item.content_type ?? "").includes("pdf")) return <MediaPreview url={url} type="application/pdf" alt={`Preview of ${item.name}`} className={cls} fit="contain" />;
  }
  return <div role="img" aria-label={`Preview unavailable for ${item.name}`} className={`${cls} flex flex-col items-center justify-center gap-1 rounded bg-muted p-2 text-center text-xs text-muted-foreground`}>
    {kind === "VIDEO" ? <Video className="h-6 w-6" /> : kind === "IMAGE" ? <ImageIcon className="h-6 w-6" /> : <FileText className="h-6 w-6" />}
    <span>{item.permanent_delete_state === "pending" ? "Cleanup pending" : expanded || failed || !source ? "Preview unavailable" : `Open ${kind.toLowerCase()} preview`}</span>
  </div>;
}

type OwnedAction = { item: DeletedMediaAsset; revision: number; generation: number };
type DeletedList = { items: DeletedMediaAsset[]; has_more?: boolean };

export function DeletedMediaDialog({ open, onOpenChange, enabled }: { open: boolean; onOpenChange: (open: boolean) => void; enabled: boolean }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const previewTrigger = useRef<HTMLButtonElement | null>(null);
  const confirmTrigger = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = (event: Event, origin: HTMLButtonElement | null) => { event.preventDefault(); if (origin?.isConnected) origin.focus(); else refreshButton.current?.focus(); };
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<DeletedMediaAsset | null>(null);
  const [target, setTarget] = useState<DeletedMediaAsset | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const uncertainReadVersion = useRef(0);
  const [receiptUnknown, setReceiptUnknown] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const owner = useRef({ open, enabled, revision: 0, mounted: true });
  owner.current.enabled = enabled;
  if (owner.current.open !== open) { owner.current.open = open; owner.current.revision += 1; }
  useEffect(() => { owner.current.mounted = true; return () => { owner.current.mounted = false; }; }, []);
  useEffect(() => { if (!open || !enabled) { setPreview(null); setTarget(null); setConfirmation(""); setActionError(null); setRefreshError(false); } }, [open, enabled]);
  const owns = (action: OwnedAction) => owner.current.mounted && owner.current.open && owner.current.enabled && action.revision === owner.current.revision && action.generation === apiClient.getSessionGeneration();
  const query = useQuery({ queryKey: ["media", "deleted", page], queryFn: ({ signal }) => mediaApi.deleted(page, signal), enabled: enabled && open });
  useEffect(() => {
    if (receiptUnknown && !query.isFetching && !query.isError && query.dataUpdatedAt > uncertainReadVersion.current) {
      setReceiptUnknown(false); setActionError(null); setRefreshError(false);
    }
  }, [receiptUnknown, query.isFetching, query.isError, query.dataUpdatedAt]);
  const action = (item: DeletedMediaAsset): OwnedAction => ({ item, revision: owner.current.revision, generation: apiClient.getSessionGeneration() });
  const patch = (id: string, pending = false) => client.setQueriesData<DeletedList>({ queryKey: ["media", "deleted"] }, old => old && ({ ...old, items: pending
    ? old.items.map(item => item.id === id ? { ...item, permanent_delete_state: "pending", preview_url: null, thumbnail_url: null } : item)
    : old.items.filter(item => item.id !== id) }));
  const restore = useMutation({ retry: false,
    mutationFn: (owned: OwnedAction) => mediaApi.restore(owned.item.id),
    onSuccess: async (_data, owned) => {
      const result = await applyMutationEffects(client, { domain: "media", expectedGeneration: owned.generation, patch: () => patch(owned.item.id) });
      if (!owns(owned)) return;
      setRefreshError(!result.refreshed);
      toast({ title: "Media restored", description: result.refreshed ? undefined : "Restore saved. Active data could not refresh; reload the data." });
    },
    onError: (error: Error, owned) => { if (owns(owned)) setActionError(error.message); },
  });
  const permanent = useMutation({ retry: false,
    mutationFn: (owned: OwnedAction) => mediaApi.permanentlyDelete({ id: owned.item.id, confirm_name: owned.item.name }),
    onSuccess: async (data, owned) => {
      const complete = data?.id === owned.item.id && data.cleanup_status === "complete" && data.permanently_deleted === true;
      const pending = data?.id === owned.item.id && data.cleanup_status === "pending" && data.permanently_deleted === false;
      if (!complete && !pending) {
        const result = await applyMutationEffects(client, { domain: "media", expectedGeneration: owned.generation });
        if (!owns(owned)) return;
        uncertainReadVersion.current = query.dataUpdatedAt;
        setTarget(null); setConfirmation(""); setReceiptUnknown(!result.refreshed);
        setRefreshError(!result.refreshed);
        setActionError("The deletion response could not be verified. Review the current list after reloading; no automatic deletion retry was made.");
        return;
      }
      const result = await applyMutationEffects(client, { domain: "media", expectedGeneration: owned.generation, patch: () => patch(owned.item.id, pending) });
      if (!owns(owned)) return;
      setTarget(null); setConfirmation(""); setActionError(null); setRefreshError(!result.refreshed);
      toast({ title: pending ? "Permanent deletion pending" : "Media permanently deleted", description: pending
        ? "Restore is disabled. File cleanup is pending; retry cleanup from Deleted Media when available."
        : result.refreshed ? "This media can no longer be restored." : "Deletion saved. The list could not refresh. Retry loading the list; do not repeat deletion." });
    },
    onError: (error: Error, owned) => { if (owns(owned)) setActionError(error.message); },
  });
  const busy = restore.isPending || permanent.isPending;
  const refreshList = () => void query.refetch().then(result => {
    if (!result.isError) { setRefreshError(false); setReceiptUnknown(false); setActionError(null); }
  });
  const hasMore = query.data?.has_more ?? (query.data?.items.length ?? 0) >= 100;
  const close = (value: boolean) => { if (!value) void client.cancelQueries({ queryKey: ["media", "deleted"] }); onOpenChange(value); };
  const chooseTarget = (item: DeletedMediaAsset) => { setTarget(item); setConfirmation(""); setActionError(null); };
  return <>
    <Dialog open={open && enabled} onOpenChange={close}>
      <DialogContent className="max-w-3xl">
        <DialogHeader className="pr-8"><DialogTitle>Deleted Media</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Preview retained files before restoring them. Permanent deletion cannot be undone.</p>
        {actionError && !target && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
        {(refreshError || query.isError) && <div role="alert" className="space-y-2 text-sm"><p>{refreshError ? "The change was saved, but the list could not refresh." : "Unable to load deleted media."}</p><Button variant="outline" size="sm" onClick={refreshList}>Retry loading list</Button></div>}
        <div className="max-h-[55vh] space-y-3 overflow-y-auto">
          {query.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading deleted media…</p>}
          {query.data?.items.length === 0 && !query.isError && <p>{page === 1 && !hasMore ? "No deleted media." : "No deleted media on this page."}</p>}
          {query.data?.items.map(item => <article key={item.id} aria-label={`Deleted media ${item.name}`} className="flex min-w-0 flex-col gap-3 rounded-md border p-3 sm:flex-row">
            <DeletedPreview item={item} />
            <div className="min-w-0 flex-1 space-y-2"><p className="break-words font-medium">{item.name}</p><div className="flex flex-wrap gap-2"><Badge variant="outline">{item.type}</Badge>{item.width && item.height ? <span className="text-xs text-muted-foreground">{item.width} × {item.height}</span> : null}{item.page_count ? <span className="text-xs">{item.page_count} pages</span> : null}</div>
              <p className="text-xs text-muted-foreground">Deleted: {item.deleted_at ? new Date(item.deleted_at).toLocaleString() : "Not recorded"}</p>
              {item.permanent_delete_state === "pending" && <p className="text-sm" role="status">Permanent deletion pending. Restore and preview are disabled.</p>}
              {!item.preview_url && item.permanent_delete_state !== "pending" && <p className="text-xs text-muted-foreground">No retained preview is available.</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={!item.preview_url || item.permanent_delete_state === "pending"} onClick={event => { previewTrigger.current = event.currentTarget; setPreview(item); }}>Preview</Button>
                <Button variant="outline" size="sm" disabled={busy || receiptUnknown || item.permanent_delete_state === "pending"} onClick={() => { setActionError(null); restore.mutate(action(item)); }}>Restore</Button>
                <Button variant="destructive" size="sm" disabled={busy || receiptUnknown} onClick={event => { confirmTrigger.current = event.currentTarget; chooseTarget(item); }}>{item.permanent_delete_state === "pending" ? "Retry permanent deletion" : "Permanently delete"}</Button>
              </div>
            </div>
          </article>)}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2" aria-label="Deleted media pages">
          <Button variant="outline" disabled={page === 1 || query.isFetching || busy} onClick={() => setPage(value => value - 1)}>Previous</Button><span>Page {page}</span>
          <Button variant="outline" disabled={query.isFetching || busy || !hasMore} onClick={() => setPage(value => value + 1)}>Next</Button>
          <Button ref={refreshButton} variant="outline" disabled={query.isFetching} onClick={refreshList}>Refresh previews</Button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(preview && open && enabled)} onOpenChange={value => { if (!value) setPreview(null); }}>
      <DialogContent className="max-w-3xl" onCloseAutoFocus={event => restoreFocus(event, previewTrigger.current)}><DialogHeader className="pr-8"><DialogTitle>Preview deleted media: {preview?.name}</DialogTitle></DialogHeader>{preview && <DeletedPreview item={preview} expanded />}</DialogContent>
    </Dialog>
    <Dialog open={Boolean(target && open && enabled)} onOpenChange={value => { if (!value && !permanent.isPending) { setTarget(null); setConfirmation(""); setActionError(null); } }}>
      <DialogContent className="max-w-lg" onCloseAutoFocus={event => restoreFocus(event, confirmTrigger.current)}><DialogHeader className="pr-8"><DialogTitle>Permanently delete media?</DialogTitle></DialogHeader>
        <p className="text-sm">This permanently removes retained files for <strong className="break-words">{target?.name}</strong>. You will not be able to restore this media. Media still in use cannot be permanently deleted.</p>
        <Label htmlFor="permanent-media-confirmation">Type the exact media name to confirm</Label><Input id="permanent-media-confirmation" value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" disabled={permanent.isPending} />
        {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
        <DialogFooter><Button variant="outline" disabled={permanent.isPending} onClick={() => { setTarget(null); setConfirmation(""); setActionError(null); }}>Cancel</Button><Button variant="destructive" disabled={!target?.name || confirmation !== target.name || permanent.isPending} onClick={() => { if (target?.name && confirmation === target.name) permanent.mutate(action(target)); }}>{permanent.isPending ? "Deleting…" : "Permanently delete"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

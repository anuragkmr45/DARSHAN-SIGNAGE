import { useSessionMutation as useMutation } from "@/hooks/useSessionMutation";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { playbackTransitionsApi, type WithdrawalParent, type WithdrawalTarget } from "@/api/domains/playbackTransitions";
import { useAppSelector } from "@/store/hooks";
import { Button } from "@/components/ui/button";

const phase: Record<WithdrawalTarget["status"], string> = { PENDING: "Player confirmation pending", CONTROL_ACCEPTED: "Control accepted; renderer confirmation pending",
  RENDERER_APPLIED: "Renderer application reported", MISSING: "Target missing", RESTRICTED_OR_UNKNOWN: "Restricted or unknown target; confirmation unavailable" };

/** All phases are backend evidence; a successful command is not renderer evidence. */
export function WithdrawalProgress({ parent }: { parent: WithdrawalParent }) {
  const actorId = useAppSelector(state => state.auth.user?.id);
  const client = useQueryClient();
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [notice, setNotice] = useState("");
  const [memoryKeys] = useState(() => new Map<string, string>());
  const root = ["playback-transitions", actorId, parent.requestId ?? parent.publishId];
  const operations = useQuery({ queryKey: [...root, "list"], queryFn: ({ signal }) => playbackTransitionsApi.list(parent, signal), retry: false });
  const operation = operations.data?.items?.[0];
  const detail = useQuery({ queryKey: [...root, operation?.operation_id, cursors.at(-1)],
    queryFn: ({ signal }) => playbackTransitionsApi.detail(parent, operation!.operation_id, cursors.at(-1), signal),
    enabled: Boolean(operation), retry: false, refetchInterval: 15_000 });
  const evidenceUnavailable = operations.isError || detail.isError;
  const refresh = async () => {
    await client.cancelQueries({ queryKey: root });
    await client.invalidateQueries({ queryKey: root });
  };
  const repair = useMutation({ retry: false, mutationFn: async () => {
    if (evidenceUnavailable || !operation || !detail.data?.allowed_actions.reconcile) throw new Error("Delivery repair is not currently permitted.");
    const storageKey = `darshan:withdrawal-repair:${actorId}:${operation.operation_id}`;
    let key = memoryKeys.get(storageKey);
    try { key ??= sessionStorage.getItem(storageKey) ?? undefined; } catch { /* retain the in-window key */ }
    key ??= crypto.randomUUID();
    memoryKeys.set(storageKey, key);
    try { sessionStorage.setItem(storageKey, key); } catch { setNotice("Retry identity is available only in this open window. Keep it open until the result is known."); }
    const result = await playbackTransitionsApi.reconcile(parent, operation.operation_id, key);
    return { result, storageKey };
  }, onSuccess: async ({ storageKey }) => {
    memoryKeys.delete(storageKey);
    try { sessionStorage.removeItem(storageKey); } catch { /* next confirmed repair may safely reuse its known result */ }
    setNotice("Delivery repair accepted. Player confirmation has not been verified.");
    setCursors([undefined]);
    await refresh();
  }, onError: error => setNotice(`${error instanceof Error ? error.message : "Repair result unknown."} Retry retains the same repair identity; it does not repeat the withdrawal.`) });

  return <section aria-label="Withdrawal delivery progress" className="space-y-3 rounded-md border p-4">
    <h3 className="font-medium">Withdrawal delivery progress</h3>
    <p className="text-sm text-muted-foreground">Saved authority, player control, renderer reporting and replacement readiness are separate phases. These reports do not confirm physical display output.</p>
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {operations.isLoading && <p>Loading withdrawal history…</p>}
    {(operations.isError || detail.isError) && <div role="alert"><p>Delivery evidence unavailable. The saved withdrawal is unchanged.</p><Button variant="outline" onClick={() => { setCursors([undefined]); void refresh(); }}>Retry delivery read</Button></div>}
    {!evidenceUnavailable && operations.data && !operation && <p>Operation evidence is unavailable for this legacy withdrawal. Player confirmation is unknown.</p>}
    {!evidenceUnavailable && operation && <p className="text-xs break-all">Operation: {operation.operation_id} · authority withdrawn · delivery generation {detail.data?.delivery_generation ?? operation.delivery_generation}</p>}
    {!evidenceUnavailable && detail.data && <>
      <p className="text-sm">Targets: {detail.data.target_counts.total} · renderer reports: {detail.data.target_counts.confirmed} · pending: {detail.data.target_counts.pending} · missing: {detail.data.target_counts.missing}. Restricted targets remain unverified here.</p>
      <ul className="space-y-2 text-sm">{detail.data.targets.map((target, index) => <li key={target.screen_id ?? `restricted-${index}`}>
        <span>{target.screen_id ? target.name || target.screen_id : "Restricted target"}: {phase[target.status]}</span>
        {target.screen_id && <span className="block text-xs text-muted-foreground">Replacement readiness: {target.replacement_ready_at ? "reported ready" : "not verified"}</span>}
      </li>)}</ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={cursors.length === 1 || detail.isFetching} onClick={() => setCursors(current => current.slice(0, -1))}>Previous targets</Button>
        <Button variant="outline" disabled={!detail.data.next_cursor || detail.isFetching} onClick={() => setCursors(current => [...current, detail.data!.next_cursor!])}>Next targets</Button>
        <Button variant="outline" disabled={detail.isFetching} onClick={() => void refresh()}>Refresh delivery evidence</Button>
        {detail.data.allowed_actions.reconcile && <Button disabled={repair.isPending || detail.isFetching} onClick={() => repair.mutate()}>{repair.isError ? "Retry delivery repair" : "Reconcile delivery"}</Button>}
      </div>
    </>}
  </section>;
}

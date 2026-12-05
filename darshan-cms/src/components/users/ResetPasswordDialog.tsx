import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { User } from "@/api/types";
import { ApiError, apiClient } from "@/api/apiClient";
import { usersApi } from "@/api/domains/users";
import { applyMutationEffects, mutationDependencyKeys, refreshQueryDependencies } from "@/api/mutationEffects";
import { useSessionMutation } from "@/hooks/useSessionMutation";
import { describePasswordPolicy, parsePasswordPolicy, validateNewPassword } from "@/lib/passwordPolicy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Mounted only for one opening, target and authenticated session. Never cache credentials. */
export function ResetPasswordDialog({ user, onClose }: { user: Pick<User, "id" | "email">; onClose: () => void }) {
  const client = useQueryClient();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"saved" | "unknown" | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  const credential = useRef("");
  const generation = useRef(apiClient.getSessionGeneration()).current;
  const owns = () => mounted.current && generation === apiClient.getSessionGeneration();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; credential.current = ""; }; }, []);
  const policyQuery = useQuery({
    queryKey: ["users", "password-policy", user.id, generation],
    queryFn: async ({ signal }) => parsePasswordPolicy(await usersApi.passwordPolicy(signal, user.id)),
    staleTime: 0, retry: false,
  });
  const policy = !policyQuery.isError && !policyQuery.isFetching ? policyQuery.data : undefined;
  const validation = policy ? validateNewPassword(password, policy) : { valid: false, message: "" };
  const mismatch = Boolean(confirmation) && password !== confirmation;
  const clear = () => { credential.current = ""; setPassword(""); setConfirmation(""); };
  const close = () => { mounted.current = false; clear(); mutation.reset(); onClose(); };
  const mutation = useSessionMutation({
    // Only this non-secret identity is retained by React Query's mutation cache.
    mutationFn: (id: string) => {
      if (!owns() || !credential.current) throw new Error("Password reset was canceled before submission.");
      const request = usersApi.resetPassword(id, { new_password: credential.current });
      credential.current = "";
      return request;
    },
    onSuccess: async (receipt, id) => {
      const verified = receipt?.id === id && receipt?.email === user.email && receipt?.message === "Password updated successfully";
      if (owns()) { clear(); setOutcome(verified ? "saved" : "unknown"); setError(null); }
      const result = await applyMutationEffects(client, { domain: "user", id, expectedGeneration: generation });
      if (owns()) setRefreshFailed(!result.refreshed);
    },
    onError: async (cause: Error, id) => {
      const rejected = cause instanceof ApiError && [400, 401, 403, 404, 409, 422, 429].includes(cause.status);
      if (owns()) { clear(); if (rejected) setError(cause.message); else { setError(null); setOutcome("unknown"); } }
      // A lost response or server error can follow a committed credential write.
      // Reconcile reads only; never invite replay of an uncertain reset.
      if (!rejected && generation === apiClient.getSessionGeneration()) {
        const refreshed = await refreshQueryDependencies(client, mutationDependencyKeys("user", id));
        if (owns()) setRefreshFailed(!refreshed);
      }
    },
    onSettled: () => { credential.current = ""; mutation.reset(); },
  });
  const valid = Boolean(policy && password && confirmation && validation.valid && password === confirmation);
  const submit = () => {
    if (!valid || mutation.isPending || outcome || !owns()) return;
    credential.current = password;
    setPassword(""); setConfirmation(""); setError(null);
    mutation.mutate(user.id);
  };
  const retryReads = async () => {
    setRefreshing(true);
    const refreshed = await refreshQueryDependencies(client, mutationDependencyKeys("user", user.id));
    if (owns()) { setRefreshFailed(!refreshed); setRefreshing(false); }
  };
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader className="pr-8"><DialogTitle>Reset password</DialogTitle></DialogHeader>
      {outcome ? <>
        <p role="status">{outcome === "saved" ? `Password updated for ${user.email}. Their previous sessions were ended.` : "The reset outcome could not be verified. The password may have changed. Do not repeat this reset to reload data; check account access first."}</p>
        {refreshFailed && <div role="alert" className="space-y-2"><p>{outcome === "saved" ? "The password changed, but account data could not refresh." : "The reset outcome is unknown, and account data could not refresh."}</p><Button variant="outline" onClick={() => void retryReads()} disabled={refreshing}>{refreshing ? "Loading account data…" : "Retry loading account data"}</Button></div>}
        <DialogFooter><Button onClick={close}>Done</Button></DialogFooter>
      </> : <form className="space-y-4" onSubmit={event => { event.preventDefault(); submit(); }}>
        <p className="text-sm text-muted-foreground">Set a new password for <strong className="break-words">{user.email}</strong>. Their previous sessions will end after this change. Share the password through your approved channel.</p>
        <div className="space-y-2"><Label htmlFor="reset-new-password">New password</Label><Input id="reset-new-password" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} disabled={mutation.isPending} aria-describedby="reset-password-requirements" />
          <p id="reset-password-requirements" className="text-xs text-muted-foreground">{policy ? describePasswordPolicy(policy) : policyQuery.isError ? "Password requirements could not load. Reset is unavailable until they load." : "Loading password requirements…"}</p>
          {policyQuery.isError && <Button type="button" variant="outline" onClick={() => void policyQuery.refetch()}>Retry password requirements</Button>}
          {password && policy && !validation.valid && <p role="alert" className="text-sm text-destructive">{validation.message}</p>}
        </div>
        <div className="space-y-2"><Label htmlFor="reset-confirm-password">Confirm new password</Label><Input id="reset-confirm-password" type="password" autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={mutation.isPending} />{mismatch && <p role="alert" className="text-sm text-destructive">Passwords must match.</p>}</div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {mutation.isPending && <p role="status" className="text-sm text-muted-foreground">A reset request is in progress. Closing this form cannot cancel an already submitted password change.</p>}
        <DialogFooter><Button type="button" variant="outline" onClick={close}>{mutation.isPending ? "Close form" : "Cancel"}</Button><Button type="submit" disabled={!valid || mutation.isPending}>{mutation.isPending ? "Resetting…" : "Reset password"}</Button></DialogFooter>
      </form>}
    </DialogContent>
  </Dialog>;
}

import { useEffect, useRef, useState } from "react";
import { mergeServerDraft } from "@/lib/serverDraft";

export function useServerDraft<T>(initial: T, server: T | undefined, ownerKey?: string) {
  const [draft, setDraft] = useState<T>(initial);
  const baseline = useRef(initial);
  const owner = useRef(ownerKey);
  useEffect(() => {
    if (owner.current !== ownerKey) {
      owner.current = ownerKey;
      baseline.current = server === undefined ? initial : server;
      setDraft(server === undefined ? initial : server);
      return;
    }
    if (server === undefined) return;
    const previous = baseline.current;
    baseline.current = server;
    setDraft(current => mergeServerDraft(current, previous, server));
  }, [server, ownerKey]);
  const acceptSaved = (submitted: T, canonical: T) => {
    baseline.current = canonical;
    setDraft(current => mergeServerDraft(current, submitted, canonical));
  };
  return [draft, setDraft, acceptSaved] as const;
}

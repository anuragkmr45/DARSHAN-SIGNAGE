import { useEffect, useState, type ReactNode } from "react";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useAppearanceSettings } from "@/hooks/useSettingsApi";

// Match the existing lg desktop breakpoint. Narrow desktop/tablet layouts use
// icons; the Sidebar's existing <768px sheet still owns phone navigation.
const WIDE_SIDEBAR_QUERY = "(min-width: 1024px)";

export function SiteSidebarProvider({ children }: { children: ReactNode }) {
  const { data: appearance } = useAppearanceSettings();
  const mode = appearance?.sidebar_mode ?? "expanded";
  const [isWide, setIsWide] = useState(() =>
    typeof window !== "undefined" && window.matchMedia(WIDE_SIDEBAR_QUERY).matches,
  );
  const preferredOpen = mode === "expanded" || (mode === "auto" && isWide);
  const [open, setOpen] = useState(preferredOpen);

  useEffect(() => {
    const media = window.matchMedia(WIDE_SIDEBAR_QUERY);
    const update = () => setIsWide(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // A server preference may arrive after mount or change after Save. Keep the
  // shell mounted so changing appearance never discards an operator's draft.
  // The header toggle remains a temporary view override until the preference
  // or responsive width changes.
  useEffect(() => setOpen(preferredOpen), [mode, preferredOpen]);

  return <SidebarProvider open={open} onOpenChange={setOpen}>{children}</SidebarProvider>;
}

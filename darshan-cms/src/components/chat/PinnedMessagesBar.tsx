import { Pin } from "lucide-react";
import type { ChatPin } from "@/api/types";

/** Keep the reminders visible outside the message scroller without reordering conversation history. */
export function PinnedMessagesBar({ pins, onJumpToMessage }: { pins: ChatPin[]; onJumpToMessage: (messageId: string) => void }) {
  const visible = pins.filter(pin => !pin.message?.deleted_at);
  if (!visible.length) return null;
  return <section aria-label="Pinned messages" className="shrink-0 border-b bg-muted/40 px-3 py-2">
    <h3 className="mb-1 flex items-center gap-1 text-xs font-semibold"><Pin className="h-3.5 w-3.5" />Pinned messages ({visible.length})</h3>
    <div className="max-h-24 space-y-1 overflow-y-auto overscroll-contain">
      {visible.map(pin => <button key={pin.id} type="button" onClick={() => onJumpToMessage(pin.message_id)}
        className="block w-full rounded px-2 py-1 text-left text-sm hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={`Go to pinned message: ${pin.message?.body_text || "Attachment or message"}`}>
        <span className="line-clamp-2 break-words">{pin.message?.body_text || "Attachment or message"}</span>
      </button>)}
    </div>
  </section>;
}

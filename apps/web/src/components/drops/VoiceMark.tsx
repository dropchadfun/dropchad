import { Volume2 } from "lucide-react";

/**
 * The voice icon of a list row. Only an icon: no button, not
 * focusable, no audio. It never shrinks, the title next to it cuts first. Screen readers get
 * `voice message`.
 */
export function VoiceMark() {
  return (
    <span data-voice-mark="" className="inline-flex shrink-0 items-center text-chad-text-dim">
      <Volume2 size={16} strokeWidth={2} aria-hidden="true" />
      <span className="sr-only">voice message</span>
    </span>
  );
}

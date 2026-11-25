/**
 * The voice message on `/create`: the warning, the
 * lines under the text box, and the counter. Pure, so each line is tested.
 */
import { ApiError } from "@/lib/api";

/** Item 3: 1 to 150 characters, counted as Unicode code points. */
export const VOICE_TEXT_MAX = 150;

/** Item 14: the one warning line. */
export const VOICE_WARNING =
  "swearing is fine. no racism, no religion talk, no war talk, no links.";

/** Items 4 and 14: the lines under the text box. */
export const VOICE_LINES = {
  ok: "the text is fine.",
  refused: "this text is not allowed. change it and try again.",
  down: "the voice check is down. try again, or create the drop without a voice.",
  limit: "too many checks. wait a little and try again.",
  invalid: "use 1 to 150 characters on one line.",
  signIn: "sign in with X to check the text.",
} as const;

export interface VoiceLine {
  readonly text: string;
  readonly tone: "ok" | "error";
}

/** The line for a check answer: `"ok"`, or what the check threw. */
export function voiceCheckLine(outcome: unknown): VoiceLine {
  if (outcome === "ok") return { text: VOICE_LINES.ok, tone: "ok" };
  const error = (text: string): VoiceLine => ({ text, tone: "error" });
  if (!(outcome instanceof ApiError)) return error(VOICE_LINES.down);
  switch (outcome.code) {
    case "voice_text_refused":
      return error(VOICE_LINES.refused);
    case "voice_check_limit":
      return error(VOICE_LINES.limit);
    case "invalid_body":
      return error(VOICE_LINES.invalid);
    case "unauthorized":
      return error(VOICE_LINES.signIn);
    default:
      return error(VOICE_LINES.down);
  }
}

/**
 * Every letter its small letter, Unicode lower case not tied to any
 * language, the same as the api, so `SOL` is read as a word.
 */
export function smallLetters(text: string): string {
  return text.toLowerCase();
}

/** The counter: the text as it will be sent, trimmed, small letters and NFC, in code points. */
export function voiceTextCount(text: string): number {
  return [...smallLetters(text.trim()).normalize("NFC")].length;
}

/** The text box turns every letter small as you type and never holds more than 150 code points. */
export function clampVoiceText(text: string): string {
  const points = [...smallLetters(text)];
  return points.slice(0, VOICE_TEXT_MAX).join("");
}

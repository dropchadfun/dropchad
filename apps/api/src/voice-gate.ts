/**
 * The voice text gate: the input, the order of the check,
 * the word list file and the limits of `POST /api/voice/check`.
 */
import { readFileSync } from "node:fs";

import type { VoiceChecker } from "./voice-check.js";
import {
  normalizeVoiceText,
  parseWordList,
  voiceTextRefused,
  type WordList,
} from "./voice-text.js";
import type { Voice } from "./voices.js";

export interface VoiceInput {
  readonly key: string;
  /** Trimmed and NFC. */
  readonly text: string;
}

/**
 * Item 3: exactly `{ key, text }`, the key in `VOICES`, the text by the text rules. Anything
 * else is `null`, which the routes answer `400 invalid_body`.
 */
export function parseVoiceInput(raw: unknown, voices: readonly Voice[]): VoiceInput | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const keys = Object.keys(raw).sort();
  if (keys.length !== 2 || keys[0] !== "key" || keys[1] !== "text") {
    return null;
  }
  const { key, text } = raw as { key: unknown; text: unknown };
  if (typeof key !== "string" || !voices.some((voice) => voice.key === key)) {
    return null;
  }
  const normalized = normalizeVoiceText(text);
  return normalized === null ? null : { key, text: normalized };
}

export type VoiceTextVerdict = "ok" | "refused" | "unavailable";

/**
 * Item 4, in order: the word list, links and wallet addresses, then the ai check. No word list or
 * no checker is `unavailable`, fail closed; the ai check is never called then.
 */
export async function runVoiceTextCheck(
  text: string,
  words: WordList | undefined,
  checker: VoiceChecker | undefined,
): Promise<VoiceTextVerdict> {
  if (words === undefined || checker === undefined) {
    return "unavailable";
  }
  if (voiceTextRefused(text, words)) {
    return "refused";
  }
  const result = await checker.check(text);
  return result.kind === "allow" ? "ok" : result.kind === "block" ? "refused" : "unavailable";
}

/** The file of `VOICE_WORDS_FILE`, read once at start. */
export function loadVoiceWords(path: string): WordList {
  return parseWordList(readFileSync(path, "utf8"));
}

/** Item 5: 1 check every 5 seconds and 10 a UTC day per X id. */
export const VOICE_CHECK_GAP_MS = 5000;
export const VOICE_CHECKS_PER_X_DAY = 10;

export interface VoiceCheckLimits {
  /**
   * Takes one check of `chars` characters for this X id at `now`, or refuses it. A refused take
   * counts nothing. One api process, so the counts live in memory, like the create quota.
   */
  take(xId: string, chars: number, now: Date): boolean;
}

export function createVoiceCheckLimits(options: { dailyChars: number }): VoiceCheckLimits {
  let day = "";
  let charsToday = 0;
  const perX = new Map<string, { last: number; count: number }>();

  return {
    take(xId, chars, now) {
      const today = now.toISOString().slice(0, 10);
      if (today !== day) {
        day = today;
        charsToday = 0;
        perX.clear();
      }
      const mine = perX.get(xId);
      const at = now.getTime();
      if (mine !== undefined && at - mine.last < VOICE_CHECK_GAP_MS) return false;
      if (mine !== undefined && mine.count >= VOICE_CHECKS_PER_X_DAY) return false;
      if (charsToday + chars > options.dailyChars) return false;

      charsToday += chars;
      perX.set(xId, { last: at, count: (mine?.count ?? 0) + 1 });
      return true;
    },
  };
}

/**
 * The timing of the voice player. Pure, so it runs on fake timers.
 *
 * - `scheduleWords`: each word shows at its `s`, one by one; the words said stay. It returns the
 *   stop, which cancels the words not shown yet.
 * - `nextReadDelay`: a waiting clip is read again every 3 seconds for the first minute, then every
 *   15 seconds, and not after 10 minutes.
 * - `waveBars`: the player's waveform, a fixed pattern from the drop id; no audio analysis.
 */
import type { VoiceWord } from "@/lib/api";

export const VOICE_REREAD = {
  fastMs: 3_000,
  fastForMs: 60_000,
  slowMs: 15_000,
  stopAfterMs: 600_000,
} as const;

/** The wait before the next read, by the time since the page opened; `null` is no more reads. */
export function nextReadDelay(elapsedMs: number): number | null {
  if (elapsedMs >= VOICE_REREAD.stopAfterMs) return null;
  return elapsedMs < VOICE_REREAD.fastForMs ? VOICE_REREAD.fastMs : VOICE_REREAD.slowMs;
}

/**
 * `onShow(count)` runs at each word's `s` with how many words are shown by then. `fromMs`: play on
 * from that time, the words already said show at once.
 */
export function scheduleWords(
  words: readonly VoiceWord[],
  onShow: (count: number) => void,
  fromMs = 0,
): () => void {
  const timers = words.map((word, i) =>
    setTimeout(() => onShow(i + 1), Math.max(0, word.s - fromMs)),
  );
  return () => {
    for (const timer of timers) clearTimeout(timer);
  };
}

/** How many words are said by `ms`: the first word always, then each one whose `s` has passed. */
export function wordsShownAt(words: readonly VoiceWord[], ms: number): number {
  let count = 0;
  for (const word of words) if (word.s <= ms || count === 0) count += 1;
  return Math.min(count, words.length);
}

/** The number of bars in the player's waveform. */
export const WAVE_BARS = 40;

/**
 * The waveform of one drop: `WAVE_BARS` heights in percent, 25 to 100, from the drop id
 * (an FNV-1a hash seeds a small xorshift), lightly smoothed so it reads as speech. Same id, same bars.
 */
export function waveBars(seed: string): number[] {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  let x = h || 1;
  const next = () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x100000000;
  };
  const raw = Array.from({ length: WAVE_BARS }, () => next());
  return raw.map((v, i) => {
    const near = (raw[i - 1] ?? v) * 0.25 + v * 0.5 + (raw[i + 1] ?? v) * 0.25;
    const edge = Math.min(1, (Math.min(i, WAVE_BARS - 1 - i) + 1) / 4);
    return Math.round(25 + 75 * near * (0.55 + 0.45 * edge));
  });
}

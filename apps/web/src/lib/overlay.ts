/**
 * The overlay page `/overlay` for OBS, without React: the secret
 * from the fragment, the clip queue, the timings and the coin logo. Pure, so the tests read it
 * without a browser.
 *
 * - One clip at a time, oldest first, never two together.
 * - A clip ends 4 seconds after its last word ends, then the next one starts.
 * - `pause` holds the next clip, the one playing goes on; `resume` frees the queue.
 * - `skip` ends the clip playing now.
 * - The test clip goes first in line and plays even while paused; it is never marked played.
 * - Each drop plays once per page: a repeat `voice` or a reconnect `snapshot` adds nothing.
 */
import type { VoiceWord } from "@/lib/api";

/** One clip of the feed; the test clip has `test` and `audioUrl`. */
export interface OverlayClip {
  readonly drop: string | null;
  readonly sender: string;
  readonly senderImageUrl: string | null;
  readonly amount: string | null;
  readonly coin: string | null;
  readonly coinLogoUrl: string | null;
  readonly text: string;
  readonly words: readonly VoiceWord[];
  readonly test?: true;
  readonly audioUrl?: string;
}

export type OverlayControl =
  | { readonly type: "skip" }
  | { readonly type: "pause" }
  | { readonly type: "resume" }
  | { readonly type: "test"; readonly clip: OverlayClip };

export type OverlayEvent =
  | {
      readonly type: "snapshot";
      readonly handle: string;
      readonly paused: boolean;
      readonly clips: readonly OverlayClip[];
    }
  | { readonly type: "voice"; readonly clip: OverlayClip }
  | { readonly type: "control"; readonly control: OverlayControl }
  /** The clip playing ended: its last word plus 4 seconds, or its audio did not load. */
  | { readonly type: "done" };

export interface OverlayState {
  readonly handle: string | null;
  readonly paused: boolean;
  readonly current: OverlayClip | null;
  readonly queue: readonly OverlayClip[];
  /** Counts each clip that starts, so the player starts again for every one. */
  readonly playing: number;
  /** The drops already queued or played on this page. */
  readonly seen: readonly string[];
}

export const initialOverlay: OverlayState = {
  handle: null,
  paused: false,
  current: null,
  queue: [],
  playing: 0,
  seen: [],
};

/** The drops kept in `seen`; older ones fall out of the 10 minute window long before. */
const SEEN_MAX = 500;

/** The time after the last word ends before the clip goes away. */
export const CLIP_TAIL_MS = 4_000;

/** From the start of a clip to its end: the last word's end plus 4 seconds. */
export function clipEndDelayMs(words: readonly VoiceWord[]): number {
  return words.reduce((last, word) => Math.max(last, word.e), 0) + CLIP_TAIL_MS;
}

const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;

/** The wait before the next try after the feed dropped, by the tries so far. */
export function reconnectDelayMs(tries: number): number {
  return RECONNECT_MS[Math.min(tries, RECONNECT_MS.length - 1)] ?? 30_000;
}

/** `k` from `#k=<secret>`, the only place the secret is read. `null` for none or a bad shape. */
export function secretFromHash(hash: string): string | null {
  const k = new URLSearchParams(hash.replace(/^#/, "")).get("k");
  return k !== null && /^[A-Za-z0-9_-]{1,128}$/.test(k) ? k : null;
}

/** The token's logo, else the chain coin's own mark; `null` for none. */
export function coinLogoOf(clip: OverlayClip): string | null {
  if (clip.coinLogoUrl !== null) return clip.coinLogoUrl;
  if (clip.coin === "ETH") return "/chains/ethereum.svg";
  if (clip.coin === "SOL") return "/chains/solana.svg";
  return null;
}

/** The drop to mark played when this event ends the clip playing now, else `null`. */
export function playedDropOf(state: OverlayState, event: OverlayEvent): string | null {
  const ends = event.type === "done" || (event.type === "control" && event.control.type === "skip");
  if (!ends || state.current === null || state.current.test === true) return null;
  return state.current.drop;
}

function addClips(state: OverlayState, clips: readonly OverlayClip[]): OverlayState {
  let queue = state.queue;
  let seen = state.seen;
  for (const clip of clips) {
    if (clip.drop === null || seen.includes(clip.drop)) continue;
    queue = [...queue, clip];
    seen = [...seen, clip.drop].slice(-SEEN_MAX);
  }
  return { ...state, queue, seen };
}

/** Starts the next clip when nothing plays: held while paused, except the test clip. */
function advance(state: OverlayState): OverlayState {
  const [next, ...rest] = state.queue;
  if (state.current !== null || next === undefined) return state;
  if (state.paused && next.test !== true) return state;
  return { ...state, current: next, queue: rest, playing: state.playing + 1 };
}

export function overlayReducer(state: OverlayState, event: OverlayEvent): OverlayState {
  switch (event.type) {
    case "snapshot":
      return advance(
        addClips({ ...state, handle: event.handle, paused: event.paused }, event.clips),
      );
    case "voice":
      return advance(addClips(state, [event.clip]));
    case "done":
      return advance({ ...state, current: null });
    case "control": {
      const control = event.control;
      switch (control.type) {
        case "skip":
          return advance({ ...state, current: null });
        case "pause":
          return { ...state, paused: true };
        case "resume":
          return advance({ ...state, paused: false });
        case "test":
          return advance({ ...state, queue: [control.clip, ...state.queue] });
      }
    }
  }
}

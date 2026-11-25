/**
 * The ElevenLabs client: one call to `with-timestamps`
 * per clip, and the word times from the character times of the answer.
 *
 * Fail closed: no key, a timeout, a down service, a status other than 200, a body that is not
 * the expected JSON, audio that is missing or over 1 MB, or an `alignment` that is missing or
 * does not spell the sent text is `failed`. A failed clip shows nothing, never wrong words.
 *
 * The key goes only in the `xi-api-key` header of the one url below. Nothing here logs.
 */
import type { VoiceWord } from "./db/schema.js";

export const VOICE_SPEECH_URL = "https://api.elevenlabs.io/v1/text-to-speech";
export const VOICE_MODEL_DEFAULT = "eleven_v4";
export const VOICE_OUTPUT_FORMAT_DEFAULT = "mp3_22050_32";
/** Item 6: an audio answer over 1 MB is a fail. */
export const VOICE_AUDIO_MAX_BYTES = 1024 * 1024;
export const VOICE_SPEECH_TIMEOUT_MS = 30_000;
/** A body this long cannot hold audio under the limit plus 150 characters of times. */
const MAX_BODY_CHARS = 4 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export type VoiceSpeechResult =
  | { readonly kind: "made"; readonly audio: Uint8Array; readonly words: VoiceWord[] }
  | { readonly kind: "failed" };

/** The one interface the worker uses. A fake stands in for it in tests. */
export interface VoiceSpeaker {
  speak(voiceId: string, text: string): Promise<VoiceSpeechResult>;
}

const FAILED: VoiceSpeechResult = { kind: "failed" };

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Item 7: the characters grouped into words on white space. Each word is `{ w, s, e }`, the word
 * as typed, the start of its first character and the end of its last, in ms, in text order.
 *
 * `null` unless the answer is sound: three lists of one length, the characters spell `text`
 * exactly, every time a number of at least 0 with no character ending before it starts, words
 * in time order, and at least one word.
 */
export function voiceWordTimes(text: string, alignment: unknown): VoiceWord[] | null {
  if (typeof alignment !== "object" || alignment === null || Array.isArray(alignment)) {
    return null;
  }
  const {
    characters: chars,
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  } = alignment as Record<string, unknown>;
  if (!Array.isArray(chars) || !Array.isArray(starts) || !Array.isArray(ends)) {
    return null;
  }
  if (chars.length !== starts.length || chars.length !== ends.length) {
    return null;
  }
  if (!chars.every((c): c is string => typeof c === "string" && c.length > 0)) {
    return null;
  }
  if (chars.join("") !== text) {
    return null;
  }

  const words: VoiceWord[] = [];
  let word = "";
  let wordStart = 0;
  let wordEnd = 0;
  const close = (): boolean => {
    if (word.length === 0) {
      return true;
    }
    const s = Math.round(wordStart * 1000);
    const e = Math.round(wordEnd * 1000);
    const previous = words[words.length - 1];
    if (e < s || (previous !== undefined && s < previous.s)) {
      return false;
    }
    words.push({ w: word, s, e });
    word = "";
    return true;
  };

  for (let i = 0; i < chars.length; i++) {
    const c = chars[i] as string;
    const start: unknown = starts[i];
    const end: unknown = ends[i];
    if (!isTime(start) || !isTime(end) || end < start) {
      return null;
    }
    if (/^\s+$/u.test(c)) {
      if (!close()) {
        return null;
      }
      continue;
    }
    if (word.length === 0) {
      wordStart = start;
    }
    word += c;
    wordEnd = end;
  }
  if (!close() || words.length === 0) {
    return null;
  }
  return words;
}

/** The decoded audio when it is base64 of 1 to `VOICE_AUDIO_MAX_BYTES` bytes. Else `null`. */
function readAudio(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0) {
    return null;
  }
  if (!BASE64.test(value)) {
    return null;
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const size = (value.length / 4) * 3 - padding;
  if (size < 1 || size > VOICE_AUDIO_MAX_BYTES) {
    return null;
  }
  return new Uint8Array(Buffer.from(value, "base64"));
}

export interface VoiceSpeakerOptions {
  /** `ELEVENLABS_API_KEY`. Unset or empty: every clip is `failed` and nothing is sent. */
  readonly apiKey: string | undefined;
  /** `VOICE_MODEL_ID`. Absent means `eleven_v4`. */
  readonly modelId?: string | undefined;
  /** `VOICE_OUTPUT_FORMAT`. Absent means `mp3_22050_32`. */
  readonly outputFormat?: string | undefined;
  /** Absent means the global `fetch`; tests pass a fake. */
  readonly fetchImpl?: typeof fetch | undefined;
  /** Absent means 30 seconds; tests make it short. */
  readonly timeoutMs?: number | undefined;
}

export function createVoiceSpeaker(options: VoiceSpeakerOptions): VoiceSpeaker {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? VOICE_SPEECH_TIMEOUT_MS;
  const modelId = options.modelId ?? VOICE_MODEL_DEFAULT;
  const outputFormat = options.outputFormat ?? VOICE_OUTPUT_FORMAT_DEFAULT;
  const apiKey = options.apiKey;

  return {
    async speak(voiceId: string, text: string): Promise<VoiceSpeechResult> {
      if (apiKey === undefined || apiKey.length === 0) {
        return FAILED;
      }
      const url =
        `${VOICE_SPEECH_URL}/${encodeURIComponent(voiceId)}/with-timestamps` +
        `?output_format=${encodeURIComponent(outputFormat)}`;
      try {
        const response = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "xi-api-key": apiKey },
          body: JSON.stringify({ text, model_id: modelId }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status !== 200) {
          await response.body?.cancel();
          return FAILED;
        }
        const raw = await response.text();
        if (raw.length > MAX_BODY_CHARS) {
          return FAILED;
        }
        const body: unknown = JSON.parse(raw);
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          return FAILED;
        }
        const { audio_base64: audioBase64, alignment } = body as Record<string, unknown>;
        const audio = readAudio(audioBase64);
        if (audio === null) {
          return FAILED;
        }
        const words = voiceWordTimes(text, alignment);
        return words === null ? FAILED : { kind: "made", audio, words };
      } catch {
        // A timeout, a down service or a body that is not JSON. The error is never logged: it
        // can carry the request, and the request carries the key.
        return FAILED;
      }
    },
  };
}

/**
 * Fakes for the ElevenLabs client. No key, no network.
 *
 * - `createFakeVoiceSpeaker`: the `VoiceSpeaker` interface, for the worker. It makes a clip with
 *   200 ms per character, and fails for a text with `fakespeakdown`.
 * - `fakeElevenLabsApi`: a stand in for `with-timestamps`, for the real client. By default it
 *   answers like the service: base64 audio and one time pair per character of the sent text.
 */
import type { VoiceSpeaker, VoiceSpeechResult } from "../src/voice-speech.js";
import type { VoiceWord } from "../src/db/schema.js";

/** The audio bytes every fake answer carries. */
export const FAKE_AUDIO = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x01, 0x02, 0x03]);

export interface FakeAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

/** One time pair per character, `step` seconds each, the way the service sends them. */
export function fakeAlignment(text: string, step = 0.05): FakeAlignment {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => Number((i * step).toFixed(3))),
    character_end_times_seconds: characters.map((_, i) => Number(((i + 1) * step).toFixed(3))),
  };
}

/** A `with-timestamps` answer. */
export function speechAnswer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export interface FakeSpeechCall {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: Record<string, unknown>;
}

/** A fake `fetch` that records each call and answers like the service would. */
export function fakeElevenLabsApi(
  answer?: (call: FakeSpeechCall) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: FakeSpeechCall[] } {
  const calls: FakeSpeechCall[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const raw = typeof init?.body === "string" ? init.body : "";
    const body = JSON.parse(raw) as Record<string, unknown>;
    const call: FakeSpeechCall = { url, init: init ?? {}, body };
    calls.push(call);
    if (answer !== undefined) {
      return answer(call);
    }
    const text = typeof body.text === "string" ? body.text : "";
    return speechAnswer({
      audio_base64: Buffer.from(FAKE_AUDIO).toString("base64"),
      alignment: fakeAlignment(text),
      normalized_alignment: fakeAlignment(text.toLowerCase()),
    });
  };
  return { fetch: fakeFetch, calls };
}

/** The `VoiceSpeaker` interface without the service, for the worker tests of a later piece. */
export function createFakeVoiceSpeaker(): VoiceSpeaker & {
  readonly seen: { voiceId: string; text: string }[];
} {
  const seen: { voiceId: string; text: string }[] = [];
  return {
    seen,
    speak(voiceId: string, text: string): Promise<VoiceSpeechResult> {
      seen.push({ voiceId, text });
      if (text.includes("fakespeakdown")) {
        return Promise.resolve({ kind: "failed" });
      }
      const words: VoiceWord[] = [];
      let at = 0;
      for (const part of text.split(/(\s+)/u)) {
        const length = [...part].length;
        if (part.length > 0 && !/^\s+$/u.test(part)) {
          words.push({ w: part, s: at * 200, e: (at + length) * 200 });
        }
        at += length;
      }
      return Promise.resolve({ kind: "made", audio: FAKE_AUDIO, words });
    },
  };
}

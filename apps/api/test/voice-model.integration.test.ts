/**
 * One real `with-timestamps` call per model, to see which model returns `alignment`
 * It runs only when `ELEVENLABS_API_KEY` and `VOICE_TEST_VOICE_ID` are both
 * set, and skips itself in every other run.
 *
 *   npx vitest run test/voice-model.integration.test.ts --maxWorkers 1   (from apps/api)
 *
 * It prints one line per model: the model, the http status, whether `alignment` came back, the
 * number of characters with times and the audio size in bytes. It never prints the key, the
 * voice id, the response body or the audio, and it writes nothing to disk.
 */
import { describe, expect, it } from "vitest";

const KEY = process.env.ELEVENLABS_API_KEY ?? "";
const VOICE_ID = process.env.VOICE_TEST_VOICE_ID ?? "";
const READY = KEY !== "" && VOICE_ID !== "";

const MODELS = ["eleven_v3", "eleven_flash_v2_5", "eleven_v4", "eleven_v4_turbo"] as const;
const SAMPLE_TEXT = "This is a short test line for the voice check.";
const OUTPUT_FORMAT = "mp3_22050_32";
const CALL_TIMEOUT_MS = 30_000;

interface Result {
  model: string;
  status: number;
  alignment: boolean;
  timedChars: number;
  audioBytes: number;
  error?: string;
}

function countTimedChars(alignment: unknown): number {
  if (typeof alignment !== "object" || alignment === null) return 0;
  const a = alignment as Record<string, unknown>;
  const chars = a.characters;
  const starts = a.character_start_times_seconds;
  const ends = a.character_end_times_seconds;
  if (!Array.isArray(chars) || !Array.isArray(starts) || !Array.isArray(ends)) return 0;
  let n = 0;
  for (let i = 0; i < chars.length; i++) {
    if (Number.isFinite(starts[i]) && Number.isFinite(ends[i])) n++;
  }
  return n;
}

async function callModel(model: string): Promise<Result> {
  const url =
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(VOICE_ID)}` +
    `/with-timestamps?output_format=${OUTPUT_FORMAT}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "xi-api-key": KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ text: SAMPLE_TEXT, model_id: model }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (err) {
    // Only the error name: a message or cause could carry the request url.
    const name = err instanceof Error ? err.name : "unknown";
    return { model, status: 0, alignment: false, timedChars: 0, audioBytes: 0, error: name };
  }
  if (res.status !== 200) {
    await res.body?.cancel();
    return { model, status: res.status, alignment: false, timedChars: 0, audioBytes: 0 };
  }
  const body = (await res.json()) as Record<string, unknown>;
  const audio = typeof body.audio_base64 === "string" ? body.audio_base64 : "";
  const hasAlignment = typeof body.alignment === "object" && body.alignment !== null;
  return {
    model,
    status: res.status,
    alignment: hasAlignment,
    timedChars: countTimedChars(body.alignment),
    audioBytes: Buffer.from(audio, "base64").length,
  };
}

function line(r: Result): string {
  return (
    `model=${r.model} status=${r.status} alignment=${r.alignment ? "yes" : "no"} ` +
    `chars_with_times=${r.timedChars} audio_bytes=${r.audioBytes}` +
    (r.error ? ` error=${r.error}` : "")
  );
}

describe.skipIf(!READY)(
  `voice model call${READY ? "" : " (skipped: ELEVENLABS_API_KEY or VOICE_TEST_VOICE_ID unset)"}`,
  () => {
    it("calls with-timestamps once per model and reports the answer shape", async () => {
      const results: Result[] = [];
      for (const model of MODELS) {
        const r = await callModel(model);
        console.log(line(r));
        results.push(r);
      }
      for (const r of results) {
        expect(r.status, r.model).toBe(200);
      }
    }, 150_000);
  },
);

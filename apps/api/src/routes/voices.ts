/**
 * `GET /api/voices`. No session needed. The voice list in list order,
 * `[{ key, name }]`, never `voiceId`. The switch off or an empty list sends `[]`, and the web
 * shows no voice field.
 *
 * The sample routes. No session needed, each 60 a minute per ip. They only read
 * `voice_samples`; they never call ElevenLabs.
 * - `GET /api/voices/:key/sample` sends `{ name, text, words }`.
 * - `GET /api/voices/:key/sample/audio` sends the audio bytes like the clip audio route.
 * Both are `404 not_found` while the switch is off, for a key not in `VOICES`, while
 * `VOICE_SAMPLE_TEXT` is empty, and when no current sample is stored.
 */
import { Hono, type Context } from "hono";

import type { AppEnv } from "../app.js";
import type { VoiceSampleRow } from "../db/schema.js";
import { rateLimit } from "../middleware/rate-limit.js";
import { readVoiceSample, voiceAudioType } from "../voice-samples.js";
import type { Voice } from "../voices.js";

export const VOICE_SAMPLE_RATE_LIMIT = { limit: 60, windowSeconds: 60 } as const;

/** The voice and its current sample, or `null` for every `404 not_found` case. */
async function currentSample(
  c: Context<AppEnv>,
): Promise<{ voice: Voice; text: string; row: VoiceSampleRow } | null> {
  const { config, db } = c.var.deps;
  const text = config.voiceSampleText;
  if (config.VOICE_DROPS !== "on" || text === null) {
    return null;
  }
  const voice = config.voices.find((v) => v.key === c.req.param("key"));
  if (voice === undefined) {
    return null;
  }
  const row = await readVoiceSample(db, voice, text);
  return row === null ? null : { voice, text, row };
}

export function createVoiceRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.get("/", (c) => {
    const { config } = c.var.deps;
    if (config.VOICE_DROPS !== "on") {
      return c.json([]);
    }
    return c.json(config.voices.map(({ key, name }) => ({ key, name })));
  });

  routes.get("/:key/sample", rateLimit(VOICE_SAMPLE_RATE_LIMIT), async (c) => {
    const sample = await currentSample(c);
    if (sample === null) {
      return c.json({ error: "not_found" }, 404);
    }
    return c.json({ name: sample.voice.name, text: sample.text, words: sample.row.words });
  });

  routes.get("/:key/sample/audio", rateLimit(VOICE_SAMPLE_RATE_LIMIT), async (c) => {
    const sample = await currentSample(c);
    if (sample === null) {
      return c.json({ error: "not_found" }, 404);
    }
    return c.body(new Uint8Array(sample.row.audio), 200, {
      "content-type": voiceAudioType(c.var.deps.config.VOICE_OUTPUT_FORMAT),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "public, max-age=60",
    });
  });

  return routes;
}

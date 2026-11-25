/**
 * The voice samples: one fixed line, `VOICE_SAMPLE_TEXT`, made
 * once per voice and stored in `voice_samples`. Made at start, in one background pass, for a
 * voice with no stored sample, a stored `voice_id` other than its `voiceId`, or stored words that
 * do not spell the sample text. A fail stores nothing and keeps any older row. The routes only
 * read; they never call ElevenLabs.
 */
import { eq } from "drizzle-orm";

import type { Config } from "./config.js";
import type { Database } from "./db/client.js";
import { voiceSamples, type VoiceSampleRow, type VoiceWord } from "./db/schema.js";
import type { VoiceSpeaker } from "./voice-speech.js";
import type { Voice } from "./voices.js";

/** The stored `w` values joined with one space equal the text with white space runs made one. */
export function sampleWordsSpell(words: readonly VoiceWord[], text: string): boolean {
  if (words.length === 0) {
    return false;
  }
  return words.map((word) => word.w).join(" ") === text.trim().replace(/\s+/gu, " ");
}

/** The type of the audio bytes: `audio/mpeg` for an `mp3_` format. */
export function voiceAudioType(outputFormat: string): string {
  return outputFormat.startsWith("mp3_") ? "audio/mpeg" : "application/octet-stream";
}

/** A stored row that is current for this voice and this text. */
function isCurrent(row: VoiceSampleRow | undefined, voice: Voice, text: string): boolean {
  return row !== undefined && row.voiceId === voice.voiceId && sampleWordsSpell(row.words, text);
}

/** The stored sample of a voice, or `null` when there is none for its `voiceId` and the text. */
export async function readVoiceSample(
  db: Database,
  voice: Voice,
  text: string,
): Promise<VoiceSampleRow | null> {
  const [row] = await db.select().from(voiceSamples).where(eq(voiceSamples.voiceKey, voice.key));
  return isCurrent(row, voice, text) ? (row ?? null) : null;
}

export interface VoiceSampleSummary {
  /** Voice keys, in list order. */
  readonly made: string[];
  readonly kept: string[];
  readonly failed: string[];
}

/** One pass over the voices, in list order, one call at a time. */
export async function makeVoiceSamples(options: {
  readonly db: Database;
  readonly voices: readonly Voice[];
  readonly sampleText: string;
  readonly speaker: VoiceSpeaker;
}): Promise<VoiceSampleSummary> {
  const { db, voices, sampleText, speaker } = options;
  const summary: VoiceSampleSummary = { made: [], kept: [], failed: [] };
  for (const voice of voices) {
    const [row] = await db.select().from(voiceSamples).where(eq(voiceSamples.voiceKey, voice.key));
    if (isCurrent(row, voice, sampleText)) {
      summary.kept.push(voice.key);
      continue;
    }
    let result;
    try {
      result = await speaker.speak(voice.voiceId, sampleText);
    } catch {
      result = { kind: "failed" } as const;
    }
    if (result.kind !== "made") {
      summary.failed.push(voice.key);
      continue;
    }
    const values = {
      voiceKey: voice.key,
      voiceId: voice.voiceId,
      audio: result.audio,
      words: result.words,
      madeAt: new Date(),
    };
    await db
      .insert(voiceSamples)
      .values(values)
      .onConflictDoUpdate({
        target: voiceSamples.voiceKey,
        set: {
          voiceId: values.voiceId,
          audio: values.audio,
          words: values.words,
          madeAt: values.madeAt,
        },
      });
    summary.made.push(voice.key);
  }
  return summary;
}

/**
 * The pass at start: only with the switch on and `VOICE_SAMPLE_TEXT` set. It returns the running
 * pass, or `null` when there is none; the caller does not wait for it.
 */
export function voiceSamplesAtStart(options: {
  readonly config: Config;
  readonly db: Database;
  readonly speaker: VoiceSpeaker;
}): Promise<VoiceSampleSummary> | null {
  const { config, db, speaker } = options;
  if (config.VOICE_DROPS !== "on" || config.voiceSampleText === null) {
    return null;
  }
  return makeVoiceSamples({
    db,
    voices: config.voices,
    sampleText: config.voiceSampleText,
    speaker,
  });
}

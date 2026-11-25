/**
 * The voice list. `VOICES` in the api env is a JSON list of
 * `{ key, name, voiceId }`: at most 20 items, keys unique. A bad list stops the api at start.
 * A new voice is an env change and an api restart, no new build.
 */
import { z } from "zod";

export const VOICES_MAX = 20;

export interface Voice {
  /** 1 to 24 of `a` to `z`, `0` to `9` and `-`. */
  readonly key: string;
  /** 1 to 24 characters, counted as code points. */
  readonly name: string;
  /** The ElevenLabs voice id. Server only, never sent. */
  readonly voiceId: string;
}

function codePoints(value: string): number {
  return [...value].length;
}

const voiceSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9-]{1,24}$/, "key must be 1 to 24 of a to z, 0 to 9 and -"),
  name: z.string().refine((value) => codePoints(value) >= 1 && codePoints(value) <= 24, {
    message: "name must be 1 to 24 characters",
  }),
  voiceId: z.string().min(1, "voiceId must not be empty"),
});

const listSchema = z
  .array(voiceSchema)
  .max(VOICES_MAX, `at most ${String(VOICES_MAX)} voices`)
  .refine((list) => new Set(list.map((voice) => voice.key)).size === list.length, {
    message: "keys must be unique",
  });

/** Unset or empty is no voices. Anything else must be a valid list, or this throws. */
export function parseVoices(raw: string | undefined): readonly Voice[] {
  if (raw === undefined || raw.length === 0) {
    return [];
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("VOICES: must be a JSON list of { key, name, voiceId }");
  }
  const parsed = listSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  VOICES.${issue.path.join(".") || "(list)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`VOICES is not a valid voice list.\n${problems}`);
  }
  return parsed.data.map(({ key, name, voiceId }) => ({ key, name, voiceId }));
}

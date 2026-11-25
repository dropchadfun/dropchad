/**
 * What the api sends about a voice clip, and the sweep that deletes it.
 *
 * - `voiceAnswer`: `{ state: "waiting", name }` while waiting, `{ state: "made", name, text,
 *   words }` when made, else `null`; a row at or past its `delete_at` is already gone. A key no
 *   longer in `VOICES` sends the stored key as the name. The switch does not change the answer.
 * - `voiceFlagsFor`:, the yes or no of the lists: a `waiting` or `made` row not at
 *   or past its `delete_at`, the same rows that get a voice answer. Reads no text or audio.
 * - `sweepVoiceClips`: past `delete_at` in `waiting`, `made` or `failed`, and a `waiting` row
 *   with no `delete_at` whose drop's funding deadline passed, go to `deleted` with no `text`,
 *   `audio` or `words`. `removed` rows are left alone.
 */
import { and, eq, inArray, isNull, lte } from "drizzle-orm";

import type { Database } from "./db/client.js";
import { drops, voiceClips, type VoiceClipRow, type VoiceWord } from "./db/schema.js";
import type { Voice } from "./voices.js";

/** Item 9: the sweep runs at start and then every 10 minutes. */
export const VOICE_SWEEP_INTERVAL_MS = 10 * 60 * 1000;

export type VoiceAnswer =
  | { readonly state: "waiting"; readonly name: string }
  | {
      readonly state: "made";
      readonly name: string;
      readonly text: string;
      readonly words: readonly VoiceWord[];
    };

/** The columns the answer needs; never the audio. */
type VoiceAnswerRow = Pick<VoiceClipRow, "voiceKey" | "state" | "text" | "words" | "deleteAt">;

function isGone(row: Pick<VoiceClipRow, "deleteAt">, now: Date): boolean {
  return row.deleteAt !== null && row.deleteAt.getTime() <= now.getTime();
}

export function voiceAnswer(
  row: VoiceAnswerRow | undefined,
  voices: readonly Voice[],
  now: Date,
): VoiceAnswer | null {
  if (row === undefined || isGone(row, now)) {
    return null;
  }
  const name = voices.find((voice) => voice.key === row.voiceKey)?.name ?? row.voiceKey;
  if (row.state === "waiting") {
    return { state: "waiting", name };
  }
  if (row.state === "made" && row.text !== null && row.words !== null) {
    return { state: "made", name, text: row.text, words: row.words };
  }
  return null;
}

const ANSWER_COLUMNS = {
  dropAddress: voiceClips.dropAddress,
  voiceKey: voiceClips.voiceKey,
  state: voiceClips.state,
  text: voiceClips.text,
  words: voiceClips.words,
  deleteAt: voiceClips.deleteAt,
};

/** The answer for each of these drop addresses, as stored. A drop with no clip is `null`. */
export async function voiceAnswersFor(
  db: Database,
  addresses: readonly string[],
  voices: readonly Voice[],
  now: Date,
): Promise<Map<string, VoiceAnswer | null>> {
  const answers = new Map<string, VoiceAnswer | null>();
  if (addresses.length === 0) {
    return answers;
  }
  const rows = await db
    .select(ANSWER_COLUMNS)
    .from(voiceClips)
    .where(inArray(voiceClips.dropAddress, [...addresses]));
  const byAddress = new Map(rows.map((r) => [r.dropAddress, r]));
  for (const address of addresses) {
    answers.set(address, voiceAnswer(byAddress.get(address), voices, now));
  }
  return answers;
}

/** The drop addresses of these that have a voice to show. Never the text. */
export async function voiceFlagsFor(
  db: Database,
  addresses: readonly string[],
  now: Date,
): Promise<Set<string>> {
  const flagged = new Set<string>();
  if (addresses.length === 0) {
    return flagged;
  }
  const rows = await db
    .select({
      dropAddress: voiceClips.dropAddress,
      state: voiceClips.state,
      deleteAt: voiceClips.deleteAt,
    })
    .from(voiceClips)
    .where(
      and(
        inArray(voiceClips.dropAddress, [...addresses]),
        inArray(voiceClips.state, ["waiting", "made"]),
      ),
    );
  for (const row of rows) {
    if (!isGone(row, now)) {
      flagged.add(row.dropAddress);
    }
  }
  return flagged;
}

/** The audio bytes of a made clip that is not past its `delete_at`, else `null`. */
export async function readVoiceAudio(
  db: Database,
  dropAddress: string,
  now: Date,
): Promise<Uint8Array | null> {
  const [row] = await db
    .select({ state: voiceClips.state, audio: voiceClips.audio, deleteAt: voiceClips.deleteAt })
    .from(voiceClips)
    .where(eq(voiceClips.dropAddress, dropAddress));
  if (row === undefined || row.state !== "made" || row.audio === null || isGone(row, now)) {
    return null;
  }
  return row.audio;
}

const GONE = { state: "deleted", text: null, audio: null, words: null } as const;

/** Item 9: one sweep. Returns how many rows went to `deleted`. */
export async function sweepVoiceClips(db: Database, now: Date): Promise<{ deleted: number }> {
  const pastDeleteAt = await db
    .update(voiceClips)
    .set(GONE)
    .where(
      and(lte(voiceClips.deleteAt, now), inArray(voiceClips.state, ["waiting", "made", "failed"])),
    )
    .returning({ dropAddress: voiceClips.dropAddress });

  const nowSeconds = BigInt(Math.floor(now.getTime() / 1000));
  const neverLive = await db
    .update(voiceClips)
    .set(GONE)
    .where(
      and(
        eq(voiceClips.state, "waiting"),
        isNull(voiceClips.deleteAt),
        inArray(
          voiceClips.dropAddress,
          db
            .select({ address: drops.address })
            .from(drops)
            .where(lte(drops.fundingDeadline, nowSeconds)),
        ),
      ),
    )
    .returning({ dropAddress: voiceClips.dropAddress });

  return { deleted: pastDeleteAt.length + neverLive.length };
}

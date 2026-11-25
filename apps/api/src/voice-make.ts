/**
 * The worker job `voice_make`.
 *
 * - `startVoiceClip`: when the worker marks a drop live, the `waiting` voice row gets `delete_at`
 *   (the drop's `claimDeadline`). True when there is such a row; the worker then queues the job.
 * - `runVoiceMake`: one try. Before any call, in this order: the switch off ends the job and the
 *   row stays `waiting`; a voice key no longer in `VOICES` and a drop over the daily limit are
 *   `failed` at once. Then one call. The first try runs at once, then after 1, 5 and 30 minutes;
 *   after the fourth failed try the row is `failed`.
 *
 * Nothing here logs: the text belongs to the sender.
 */
import { and, count, eq, gte, lt } from "drizzle-orm";

import type { Database } from "./db/client.js";
import { voiceClips } from "./db/schema.js";
import type { VoiceSpeaker, VoiceSpeechResult } from "./voice-speech.js";
import { smallLetters } from "./voice-text.js";
import type { Voice } from "./voices.js";

/** The wait after the first, second and third failed try. */
export const VOICE_RETRY_MS = [60_000, 300_000, 1_800_000] as const;
/** The first try and the three after it. */
export const VOICE_MAX_TRIES = VOICE_RETRY_MS.length + 1;

/** What the worker needs for the job. Absent in the worker deps is the same as off. */
export interface VoiceMakeSettings {
  /** `VOICE_DROPS === "on"`. */
  readonly on: boolean;
  readonly voices: readonly Voice[];
  /** `VOICE_CLIPS_PER_X_DAY`. */
  readonly clipsPerXDay: number;
  readonly speaker: VoiceSpeaker;
}

/** The job is over, the clip was just made, or it runs again at `runAfter`. */
export type VoiceMakeOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "made" }
  | { readonly kind: "again"; readonly runAfter: Date };

const DONE: VoiceMakeOutcome = { kind: "done" };

/** Sets `delete_at` on the drop's `waiting` voice row. True when the drop has one. */
export async function startVoiceClip(
  db: Database,
  dropAddress: string,
  claimDeadline: Date,
): Promise<boolean> {
  const rows = await db
    .update(voiceClips)
    .set({ deleteAt: claimDeadline })
    .where(and(eq(voiceClips.dropAddress, dropAddress), eq(voiceClips.state, "waiting")))
    .returning({ dropAddress: voiceClips.dropAddress });
  return rows.length > 0;
}

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Rows of this X id in state `made` with `made_at` in the UTC day of `now`. */
async function madeToday(db: Database, xId: string, now: Date): Promise<number> {
  const start = utcDayStart(now);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({ n: count() })
    .from(voiceClips)
    .where(
      and(
        eq(voiceClips.xId, xId),
        eq(voiceClips.state, "made"),
        gte(voiceClips.madeAt, start),
        lt(voiceClips.madeAt, end),
      ),
    );
  return row?.n ?? 0;
}

/** Only a row still `waiting` is ever written, so a second run can never undo a made clip. */
async function setWaitingRow(
  db: Database,
  dropAddress: string,
  values: Partial<typeof voiceClips.$inferInsert>,
): Promise<void> {
  await db
    .update(voiceClips)
    .set(values)
    .where(and(eq(voiceClips.dropAddress, dropAddress), eq(voiceClips.state, "waiting")));
}

/** One run of the job for one drop. */
export async function runVoiceMake(options: {
  readonly db: Database;
  readonly dropAddress: string;
  readonly now: Date;
  readonly settings: VoiceMakeSettings | undefined;
}): Promise<VoiceMakeOutcome> {
  const { db, dropAddress, now, settings } = options;
  const [row] = await db.select().from(voiceClips).where(eq(voiceClips.dropAddress, dropAddress));
  if (row === undefined || row.state !== "waiting" || row.text === null) {
    return DONE;
  }
  if (settings === undefined || !settings.on) {
    return DONE;
  }
  const voice = settings.voices.find((v) => v.key === row.voiceKey);
  if (voice === undefined) {
    await setWaitingRow(db, dropAddress, { state: "failed" });
    return DONE;
  }
  if ((await madeToday(db, row.xId, now)) >= settings.clipsPerXDay) {
    await setWaitingRow(db, dropAddress, { state: "failed" });
    return DONE;
  }

  const tries = row.tries + 1;
  let result: VoiceSpeechResult;
  try {
    // Always the small text; an older row with capitals is made small here.
    result = await settings.speaker.speak(voice.voiceId, smallLetters(row.text));
  } catch {
    result = { kind: "failed" };
  }

  if (result.kind === "made") {
    await setWaitingRow(db, dropAddress, {
      state: "made",
      audio: result.audio,
      words: result.words,
      madeAt: now,
      tries,
    });
    return { kind: "made" };
  }
  if (tries >= VOICE_MAX_TRIES) {
    await setWaitingRow(db, dropAddress, { state: "failed", tries });
    return DONE;
  }
  await setWaitingRow(db, dropAddress, { tries });
  // tries is 1 to 3 here, so the index is 0 to 2.
  const wait: number = VOICE_RETRY_MS[tries - 1] ?? VOICE_RETRY_MS[2];
  return { kind: "again", runAfter: new Date(now.getTime() + wait) };
}

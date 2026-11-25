/**
 * Build piece V2: migration `0029`, the tables `voice_clips` and
 * `voice_samples`. Every column is written and read back through drizzle, so the SQL and
 * `src/db/schema.ts` cannot drift apart. Fake audio bytes and fake voice ids only.
 */
import { afterEach, describe, expect, it } from "vitest";

import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { drops, profiles, voiceClips, voiceSamples } from "../src/db/schema.js";

const DROP_ADDRESS = "0x00000000000000000000000000000000000d0000";
const HASH = (byte: string) => `0x${byte.repeat(32)}` as const;
const AUDIO = new Uint8Array([0xff, 0xf3, 0x00, 0x01, 0x80, 0x7f]);
const WORDS = [
  { w: "gm", s: 0, e: 310 },
  { w: "chad", s: 320, e: 700 },
];

let handle: DatabaseHandle | undefined;

afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

async function withDrop(): Promise<DatabaseHandle> {
  const opened = await openAndMigrate("memory://");
  await opened.db
    .insert(profiles)
    .values({ xUserId: "1", handle: "a", displayName: "A", profileImageUrl: null });
  await opened.db.insert(drops).values({
    address: DROP_ADDRESS,
    chainId: 46630,
    chainKey: "robinhood-testnet",
    xUserId: "1",
    nonce: 0n,
    creatorCommitment: HASH("11"),
    salt: HASH("22"),
    asset: "0x0000000000000000000000000000000000000000",
    merkleRoot: HASH("33"),
    manifestHash: HASH("44"),
    manifestJson: "{}",
    totalEntitlements: "1",
    feeAmount: "0",
    grossRequired: "1",
    leafCount: 1,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: 1n,
    claimPeriod: 1,
    createTxHash: HASH("55"),
  });
  return opened;
}

/** A row as the create would write it: `waiting`, the text kept, no audio yet. */
function waitingClip() {
  return {
    dropAddress: DROP_ADDRESS,
    chainKey: "robinhood-testnet",
    xId: "1",
    voiceKey: "robot",
    text: "gm chad",
    state: "waiting" as const,
  };
}

/** Runs a raw insert and gives back the database error, or `undefined` when none. */
async function refusal(db: DatabaseHandle, sql: string): Promise<string | undefined> {
  try {
    await db.client.query(sql);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("voice_clips", () => {
  it("round trips every column through drizzle, audio bytes included", async () => {
    handle = await withDrop();
    const created = new Date("2026-11-18T10:00:00.000Z");
    const made = new Date("2026-11-18T10:01:00.000Z");
    const deleteAt = new Date("2026-11-21T10:00:00.000Z");
    const row = {
      dropAddress: DROP_ADDRESS,
      chainKey: "robinhood-testnet",
      xId: "1",
      voiceKey: "robot",
      text: "gm chad",
      state: "made" as const,
      audio: AUDIO,
      words: WORDS,
      tries: 1,
      createdAt: created,
      madeAt: made,
      deleteAt,
    };
    await handle.db.insert(voiceClips).values(row);
    const [read] = await handle.db.select().from(voiceClips);
    expect(read).toEqual({ ...row, audio: expect.any(Uint8Array) as Uint8Array });
    expect(Array.from(read?.audio ?? [])).toEqual(Array.from(AUDIO));
  });

  it("a new row is waiting, 0 tries, no audio, no words, made_at and delete_at NULL", async () => {
    handle = await withDrop();
    await handle.db.insert(voiceClips).values(waitingClip());
    expect((await handle.db.select().from(voiceClips))[0]).toMatchObject({
      state: "waiting",
      tries: 0,
      audio: null,
      words: null,
      madeAt: null,
      deleteAt: null,
    });
    expect((await handle.db.select().from(voiceClips))[0]?.createdAt).toBeInstanceOf(Date);
  });

  it("one row per drop", async () => {
    handle = await withDrop();
    await handle.db.insert(voiceClips).values(waitingClip());
    await expect(handle.db.insert(voiceClips).values(waitingClip())).rejects.toThrow();
  });

  it("refuses a state outside the five", async () => {
    handle = await withDrop();
    const error = await refusal(
      handle,
      `INSERT INTO voice_clips (drop_address, chain_key, x_id, voice_key, text, state)
       VALUES ('${DROP_ADDRESS}', 'robinhood-testnet', '1', 'robot', 'gm', 'played')`,
    );
    expect(error).toMatch(/voice_clips_state_check/);
  });

  it("keeps audio and words NULL unless made, and needs both when made", async () => {
    handle = await withDrop();
    const audioWhileWaiting = await refusal(
      handle,
      `INSERT INTO voice_clips (drop_address, chain_key, x_id, voice_key, text, state, audio)
       VALUES ('${DROP_ADDRESS}', 'robinhood-testnet', '1', 'robot', 'gm', 'waiting', '\\x00')`,
    );
    expect(audioWhileWaiting).toMatch(/voice_clips_audio_check/);
    const madeWithoutAudio = await refusal(
      handle,
      `INSERT INTO voice_clips (drop_address, chain_key, x_id, voice_key, text, state, words)
       VALUES ('${DROP_ADDRESS}', 'robinhood-testnet', '1', 'robot', 'gm', 'made', '[]')`,
    );
    expect(madeWithoutAudio).toMatch(/voice_clips_audio_check/);
  });

  it("keeps no text once deleted or removed, and needs the text before that", async () => {
    handle = await withDrop();
    for (const state of ["deleted", "removed"]) {
      const kept = await refusal(
        handle,
        `INSERT INTO voice_clips (drop_address, chain_key, x_id, voice_key, text, state)
         VALUES ('${DROP_ADDRESS}', 'robinhood-testnet', '1', 'robot', 'gm', '${state}')`,
      );
      expect(kept, state).toMatch(/voice_clips_text_check/);
    }
    const noText = await refusal(
      handle,
      `INSERT INTO voice_clips (drop_address, chain_key, x_id, voice_key, state)
       VALUES ('${DROP_ADDRESS}', 'robinhood-testnet', '1', 'robot', 'waiting')`,
    );
    expect(noText).toMatch(/voice_clips_text_check/);

    await handle.db.insert(voiceClips).values({
      ...waitingClip(),
      text: null,
      state: "removed",
    });
    expect((await handle.db.select().from(voiceClips))[0]).toMatchObject({
      state: "removed",
      text: null,
      audio: null,
      words: null,
    });
  });

  it("refuses a negative tries count", async () => {
    handle = await withDrop();
    const error = await refusal(
      handle,
      `INSERT INTO voice_clips (drop_address, chain_key, x_id, voice_key, text, state, tries)
       VALUES ('${DROP_ADDRESS}', 'robinhood-testnet', '1', 'robot', 'gm', 'waiting', -1)`,
    );
    expect(error).toMatch(/voice_clips_tries_check/);
  });

  it("refuses a row for a drop we do not have, and goes when the drop goes", async () => {
    handle = await withDrop();
    await expect(
      handle.db
        .insert(voiceClips)
        .values({ ...waitingClip(), dropAddress: "0x00000000000000000000000000000000000d0001" }),
    ).rejects.toThrow();
    await handle.db.insert(voiceClips).values(waitingClip());
    await handle.db.delete(drops);
    expect(await handle.db.select().from(voiceClips)).toHaveLength(0);
  });
});

describe("voice_samples", () => {
  it("round trips every column through drizzle, one row per voice", async () => {
    handle = await openAndMigrate("memory://");
    const made = new Date("2026-11-18T09:00:00.000Z");
    const row = {
      voiceKey: "robot",
      voiceId: "fake-voice-robot",
      audio: AUDIO,
      words: WORDS,
      madeAt: made,
    };
    await handle.db.insert(voiceSamples).values(row);
    const [read] = await handle.db.select().from(voiceSamples);
    expect(read).toEqual({ ...row, audio: expect.any(Uint8Array) as Uint8Array });
    expect(Array.from(read?.audio ?? [])).toEqual(Array.from(AUDIO));
    await expect(handle.db.insert(voiceSamples).values(row)).rejects.toThrow();
  });

  it("needs the voice id, the audio and the words; made_at defaults to now", async () => {
    handle = await openAndMigrate("memory://");
    for (const sql of [
      "INSERT INTO voice_samples (voice_key, audio, words) VALUES ('robot', '\\x00', '[]')",
      "INSERT INTO voice_samples (voice_key, voice_id, words) VALUES ('robot', 'fake', '[]')",
      "INSERT INTO voice_samples (voice_key, voice_id, audio) VALUES ('robot', 'fake', '\\x00')",
    ]) {
      expect(await refusal(handle, sql), sql).toMatch(/null value/);
    }
    await handle.db.insert(voiceSamples).values({
      voiceKey: "robot",
      voiceId: "fake-voice-robot",
      audio: AUDIO,
      words: WORDS,
    });
    expect((await handle.db.select().from(voiceSamples))[0]?.madeAt).toBeInstanceOf(Date);
  });
});

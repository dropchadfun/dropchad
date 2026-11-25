/**
 * Build piece V9: what the api sends about a voice clip,
 * the audio route with its headers, and the sweep that deletes clips. Fake rows only.
 */
import { eq } from "drizzle-orm";
import { getAddress } from "viem";
import { afterEach, describe, expect, it } from "vitest";

import { singleAdapter } from "../src/chain/adapter.js";
import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { drops, profiles, voiceClips, type VoiceClipRow } from "../src/db/schema.js";
import {
  sweepVoiceClips,
  VOICE_SWEEP_INTERVAL_MS,
  voiceAnswer,
  type VoiceAnswer,
} from "../src/voice-read.js";
import type { Voice } from "../src/voices.js";
import { createFakeChain, evmAdapterFor } from "./fake-chain.js";
import { FAKE_AUDIO } from "./fake-voice-speaker.js";
import { createHarness, type Harness } from "./harness.js";

const ROBOT: Voice = { key: "robot", name: "the robot", voiceId: "fake-voice-robot" };
const VOICES_ENV = JSON.stringify([ROBOT]);
const DROP = getAddress("0x00000000000000000000000000000000000d0000");
const NOW = new Date("2026-11-19T10:00:00.000Z");
const LATER = new Date("2026-11-22T10:00:00.000Z");
const WORDS = [
  { w: "gm", s: 0, e: 300 },
  { w: "chad", s: 400, e: 900 },
];

function row(extra: Partial<VoiceClipRow>): VoiceClipRow {
  return {
    dropAddress: DROP.toLowerCase(),
    chainKey: "robinhood-testnet",
    xId: "1",
    voiceKey: "robot",
    text: "gm chad",
    state: "waiting",
    audio: null,
    words: null,
    tries: 0,
    createdAt: NOW,
    madeAt: null,
    deleteAt: LATER,
    ...extra,
  };
}

const made = (extra: Partial<VoiceClipRow> = {}) =>
  row({ state: "made", audio: FAKE_AUDIO, words: WORDS, madeAt: NOW, tries: 1, ...extra });

describe("the voice answer", () => {
  it("waiting: the state and the name only, so the web can show loading", () => {
    const answer = voiceAnswer(row({}), [ROBOT], NOW);
    expect(answer).toEqual({ state: "waiting", name: "the robot" });
    expect(JSON.stringify(answer)).not.toContain("gm chad");
  });

  it("made: the state, the name, the text and the words", () => {
    expect(voiceAnswer(made(), [ROBOT], NOW)).toEqual({
      state: "made",
      name: "the robot",
      text: "gm chad",
      words: WORDS,
    });
  });

  it("null for failed, deleted, removed and no clip", () => {
    expect(voiceAnswer(row({ state: "failed" }), [ROBOT], NOW)).toBeNull();
    const gone = { text: null, audio: null, words: null };
    expect(voiceAnswer(row({ state: "deleted", ...gone }), [ROBOT], NOW)).toBeNull();
    expect(voiceAnswer(row({ state: "removed", ...gone }), [ROBOT], NOW)).toBeNull();
    expect(voiceAnswer(undefined, [ROBOT], NOW)).toBeNull();
  });

  it("null for a row at or past its delete_at, before the sweep", () => {
    expect(voiceAnswer(made({ deleteAt: NOW }), [ROBOT], NOW)).toBeNull();
    expect(voiceAnswer(row({ deleteAt: new Date(NOW.getTime() - 1) }), [ROBOT], NOW)).toBeNull();
    expect(
      voiceAnswer(made({ deleteAt: new Date(NOW.getTime() + 1) }), [ROBOT], NOW),
    ).not.toBeNull();
  });

  it("a key no longer in VOICES sends the stored key as the name, and still plays", () => {
    expect(voiceAnswer(made({ voiceKey: "gone" }), [ROBOT], NOW)).toMatchObject({
      state: "made",
      name: "gone",
    });
    expect(voiceAnswer(row({ voiceKey: "gone" }), [], NOW)).toEqual({
      state: "waiting",
      name: "gone",
    });
  });
});

describe("the sweep", () => {
  let handle: DatabaseHandle | undefined;
  afterEach(async () => {
    await handle?.close();
    handle = undefined;
  });

  const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

  async function seed(n: number, clip: Partial<VoiceClipRow>, fundingDeadline = 1_900_000_000n) {
    const db = handle!.db;
    await db
      .insert(profiles)
      .values({ xUserId: "1", handle: "chad", displayName: "C", profileImageUrl: null })
      .onConflictDoNothing();
    await db.insert(drops).values({
      address: address(n),
      chainId: 46630,
      chainKey: "robinhood-testnet",
      xUserId: "1",
      nonce: BigInt(n),
      creatorCommitment: `0x${n.toString(16).padStart(64, "0")}`,
      salt: null,
      asset: "0x0000000000000000000000000000000000000000",
      merkleRoot: `0x${"11".repeat(32)}`,
      manifestHash: `0x${"22".repeat(32)}`,
      manifestJson: "{}",
      totalEntitlements: "1",
      feeAmount: "0",
      grossRequired: "1",
      leafCount: 1,
      refundRecipient: "0x000000000000000000000000000000000000dEaD",
      fundingDeadline,
      claimPeriod: 259_200,
      mode: "handle",
      state: "created",
      createTxHash: "0x01",
    });
    await db.insert(voiceClips).values({ ...row(clip), dropAddress: address(n) });
  }

  async function stateOf(n: number) {
    const [r] = await handle!.db
      .select()
      .from(voiceClips)
      .where(eq(voiceClips.dropAddress, address(n)));
    return r;
  }

  const SECONDS = (d: Date) => BigInt(Math.floor(d.getTime() / 1000));

  it("runs every 10 minutes", () => {
    expect(VOICE_SWEEP_INTERVAL_MS).toBe(10 * 60 * 1000);
  });

  it("deletes waiting, made and failed rows at or past delete_at, keeps no text, audio or words", async () => {
    handle = await openAndMigrate("memory://");
    await seed(1, { state: "waiting", deleteAt: NOW });
    await seed(2, { ...made(), deleteAt: new Date(NOW.getTime() - 1) });
    await seed(3, { state: "failed", tries: 4, deleteAt: NOW });
    await seed(4, { ...made(), deleteAt: new Date(NOW.getTime() + 1) });
    expect(await sweepVoiceClips(handle.db, NOW)).toEqual({ deleted: 3 });
    for (const n of [1, 2, 3]) {
      expect(await stateOf(n)).toMatchObject({
        state: "deleted",
        text: null,
        audio: null,
        words: null,
      });
    }
    expect((await stateOf(4))?.state).toBe("made");
    expect((await stateOf(4))?.text).toBe("gm chad");
  });

  it("deletes a waiting row with no delete_at whose drop never went live by its funding deadline", async () => {
    handle = await openAndMigrate("memory://");
    await seed(1, { state: "waiting", deleteAt: null }, SECONDS(NOW));
    await seed(2, { state: "waiting", deleteAt: null }, SECONDS(NOW) + 1n);
    expect(await sweepVoiceClips(handle.db, NOW)).toEqual({ deleted: 1 });
    expect(await stateOf(1)).toMatchObject({ state: "deleted", text: null });
    expect(await stateOf(2)).toMatchObject({ state: "waiting", text: "gm chad" });
  });

  it("leaves removed and deleted rows alone, and a second run deletes nothing", async () => {
    handle = await openAndMigrate("memory://");
    const gone = { text: null, audio: null, words: null };
    await seed(1, { state: "removed", deleteAt: NOW, ...gone });
    await seed(2, { state: "waiting", deleteAt: NOW });
    expect(await sweepVoiceClips(handle.db, NOW)).toEqual({ deleted: 1 });
    expect((await stateOf(1))?.state).toBe("removed");
    expect(await sweepVoiceClips(handle.db, NOW)).toEqual({ deleted: 0 });
  });
});

describe("the drop detail and the audio route", () => {
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  async function setup(env: Record<string, string> = {}) {
    harness = await createHarness({
      writeSides: singleAdapter(evmAdapterFor(createFakeChain())),
      env: { VOICES: VOICES_ENV, ...env },
    });
    harness.setNow(NOW);
    const db = harness.handle.db;
    await db
      .insert(profiles)
      .values({ xUserId: "1", handle: "chad", displayName: "C", profileImageUrl: null })
      .onConflictDoNothing();
    await db.insert(drops).values({
      address: DROP.toLowerCase(),
      chainId: 46630,
      chainKey: "robinhood-testnet",
      xUserId: "1",
      nonce: 1n,
      creatorCommitment: `0x${"01".repeat(32)}`,
      salt: null,
      asset: "0x0000000000000000000000000000000000000000",
      merkleRoot: `0x${"11".repeat(32)}`,
      manifestHash: `0x${"22".repeat(32)}`,
      manifestJson: "{}",
      totalEntitlements: "1",
      feeAmount: "0",
      grossRequired: "1",
      leafCount: 1,
      refundRecipient: "0x000000000000000000000000000000000000dEaD",
      fundingDeadline: 1_900_000_000n,
      claimPeriod: 259_200,
      mode: "handle",
      state: "active",
      createTxHash: "0x01",
    });
    return harness;
  }

  async function addClip(h: Harness, clip: Partial<VoiceClipRow>) {
    await h.handle.db.insert(voiceClips).values(row(clip));
  }

  async function detailVoice(h: Harness): Promise<VoiceAnswer | null | undefined> {
    const res = await h.app.request(`/api/drops/${DROP}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ours: { data: { voice?: VoiceAnswer | null } } };
    return body.ours.data.voice;
  }

  it("the detail sends voice null for a drop with no clip", async () => {
    const h = await setup();
    expect(await detailVoice(h)).toBeNull();
  });

  it("the detail sends the waiting answer, then the made answer", async () => {
    const h = await setup();
    await addClip(h, {});
    expect(await detailVoice(h)).toEqual({ state: "waiting", name: "the robot" });
    await h.handle.db
      .update(voiceClips)
      .set({ state: "made", audio: FAKE_AUDIO, words: WORDS, madeAt: NOW, tries: 1 })
      .where(eq(voiceClips.dropAddress, DROP.toLowerCase()));
    expect(await detailVoice(h)).toEqual({
      state: "made",
      name: "the robot",
      text: "gm chad",
      words: WORDS,
    });
  });

  it("the detail sends null for a failed clip and for one past delete_at", async () => {
    const h = await setup();
    await addClip(h, { state: "failed", tries: 4 });
    expect(await detailVoice(h)).toBeNull();
    await h.handle.db
      .update(voiceClips)
      .set({ state: "made", audio: FAKE_AUDIO, words: WORDS, madeAt: NOW, deleteAt: NOW })
      .where(eq(voiceClips.dropAddress, DROP.toLowerCase()));
    expect(await detailVoice(h)).toBeNull();
  });

  it("the switch off does not change the answer", async () => {
    const h = await setup({ VOICE_DROPS: "off" });
    await addClip(h, made());
    expect((await detailVoice(h))?.state).toBe("made");
  });

  it("the audio route sends the bytes of a made clip with the safe headers, no sign in", async () => {
    const h = await setup();
    await addClip(h, made());
    const res = await h.app.request(`/api/drops/${DROP}/voice`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...FAKE_AUDIO]);
  });

  it("the audio route answers 404 not_found in every other case", async () => {
    const h = await setup();
    const notFound = async () => {
      const res = await h.app.request(`/api/drops/${DROP}/voice`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    };
    await notFound();
    await addClip(h, {});
    await notFound();
    const set = (values: Partial<VoiceClipRow>) =>
      h.handle.db
        .update(voiceClips)
        .set(values)
        .where(eq(voiceClips.dropAddress, DROP.toLowerCase()));
    await set({ state: "failed" });
    await notFound();
    await set({ state: "made", audio: FAKE_AUDIO, words: WORDS, madeAt: NOW, deleteAt: NOW });
    await notFound();
    await set({ state: "deleted", text: null, audio: null, words: null });
    await notFound();
    const bad = await h.app.request("/api/drops/not-an-address/voice");
    expect(bad.status).toBe(400);
  });

  it("the audio route allows 60 a minute per ip, then 429", async () => {
    const h = await setup();
    await addClip(h, made());
    for (let i = 0; i < 60; i++) {
      expect((await h.app.request(`/api/drops/${DROP}/voice`)).status).toBe(200);
    }
    expect((await h.app.request(`/api/drops/${DROP}/voice`)).status).toBe(429);
  });

  it("no list sends the voice", async () => {
    const h = await setup();
    await addClip(h, made());
    const list = await h.app.request("/api/drops");
    expect(await list.text()).not.toContain("gm chad");
    const user = await h.app.request("/api/users/chad");
    expect(await user.text()).not.toContain("gm chad");
  });
});

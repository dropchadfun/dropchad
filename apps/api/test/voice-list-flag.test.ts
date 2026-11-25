/**
 * The drop lists carry `hasVoice`, `true` or `false`, and never
 * the text, the words, the voice name or the audio. `true` only when the drop detail would send
 * a voice that is not `null`: `waiting` or `made`, not past its `delete_at`.
 */
import { afterEach, describe, expect, it } from "vitest";

import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { drops, profiles, voiceClips, type VoiceClipRow } from "../src/db/schema.js";
import { voiceFlagsFor } from "../src/voice-read.js";
import { FAKE_AUDIO } from "./fake-voice-speaker.js";
import { createHarness, type Harness } from "./harness.js";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const LATER = new Date("2026-11-23T10:00:00.000Z");
const SECONDS = Math.floor(NOW.getTime() / 1000);
const WORDS = [
  { w: "gm", s: 0, e: 300 },
  { w: "chad", s: 400, e: 900 },
];
const GONE = { text: null, audio: null, words: null };

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

function dropRow(n: number) {
  return {
    address: addr(n),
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
    fundingDeadline: 1_900_000_000n,
    claimPeriod: 259_200,
    mode: "handle" as const,
    state: "active" as const,
    createTxHash: "0x01",
    createdAt: new Date(NOW.getTime() - n * 1000),
  };
}

function clip(n: number, extra: Partial<VoiceClipRow>): VoiceClipRow {
  return {
    dropAddress: addr(n),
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

const made = (n: number, extra: Partial<VoiceClipRow> = {}) =>
  clip(n, { state: "made", audio: FAKE_AUDIO, words: WORDS, madeAt: NOW, tries: 1, ...extra });

async function seedProfile(db: DatabaseHandle["db"]) {
  await db
    .insert(profiles)
    .values({ xUserId: "1", handle: "chad", displayName: "C", profileImageUrl: null })
    .onConflictDoNothing();
}

describe("voiceFlagsFor", () => {
  let handle: DatabaseHandle | undefined;
  afterEach(async () => {
    await handle?.close();
    handle = undefined;
  });

  it("true only for waiting and made, before delete_at; false for every other case", async () => {
    handle = await openAndMigrate("memory://");
    const db = handle.db;
    await seedProfile(db);
    await db.insert(drops).values([1, 2, 3, 4, 5, 6, 7, 8].map(dropRow));
    await db.insert(voiceClips).values([
      clip(1, {}),
      made(2),
      clip(3, { state: "failed", tries: 4 }),
      clip(4, { state: "deleted", ...GONE }),
      clip(5, { state: "removed", ...GONE }),
      made(6, { deleteAt: NOW }),
      clip(7, { deleteAt: new Date(NOW.getTime() - 1) }),
      // 8 has no clip
    ]);
    const flags = await voiceFlagsFor(db, [1, 2, 3, 4, 5, 6, 7, 8].map(addr), NOW);
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => flags.has(addr(n)))).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("no addresses, no read, an empty set", async () => {
    handle = await openAndMigrate("memory://");
    expect((await voiceFlagsFor(handle.db, [], NOW)).size).toBe(0);
  });
});

describe("the lists send hasVoice and nothing else of the voice", () => {
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  const indexed = (n: number) => ({
    address: addr(n),
    chainId: 46630,
    status: "Active",
    totalEntitlements: "1",
    leafCount: 1,
    claimedCount: 0,
    createdAt: String(SECONDS - n),
    finality: "final",
  });

  async function setup(env: Record<string, string> = {}) {
    harness = await createHarness({
      indexer: { dropsByAddress: { [addr(1)]: indexed(1), [addr(2)]: indexed(2) } },
      env: {
        VOICES: JSON.stringify([{ key: "robot", name: "the robot", voiceId: "fake" }]),
        ...env,
      },
    });
    harness.setNow(NOW);
    const db = harness.handle.db;
    await seedProfile(db);
    await db.insert(drops).values([dropRow(1), dropRow(2)]);
    await db.insert(voiceClips).values(made(1));
    return harness;
  }

  /** The text, the voice name and the voice key never reach a list. */
  const NEVER = ["gm chad", "the robot", "robot"];

  it("GET /api/drops: hasVoice true on the drop with a clip, false on the other", async () => {
    const h = await setup();
    const res = await h.app.request("/api/drops");
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      drops: { address: string; dropchad: { hasVoice: unknown } | null }[];
    };
    const byAddress = new Map(body.drops.map((d) => [d.address, d.dropchad?.hasVoice]));
    expect(byAddress.get(addr(1))).toBe(true);
    expect(byAddress.get(addr(2))).toBe(false);
    for (const word of NEVER) expect(text).not.toContain(word);
  });

  it("GET /api/users/:handle: each wall drop carries hasVoice, true or false", async () => {
    const h = await setup();
    const res = await h.app.request("/api/users/chad");
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as { drops: { address: string; hasVoice: unknown }[] };
    const byAddress = new Map(body.drops.map((d) => [d.address, d.hasVoice]));
    expect(byAddress.get(addr(1))).toBe(true);
    expect(byAddress.get(addr(2))).toBe(false);
    for (const word of NEVER) expect(text).not.toContain(word);
  });

  it("the switch off does not change hasVoice", async () => {
    const h = await setup({ VOICE_DROPS: "off" });
    const body = (await (await h.app.request("/api/users/chad")).json()) as {
      drops: { address: string; hasVoice: unknown }[];
    };
    expect(body.drops.find((d) => d.address === addr(1))?.hasVoice).toBe(true);
  });
});

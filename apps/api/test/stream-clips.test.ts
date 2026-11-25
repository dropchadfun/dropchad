/**
 * Build piece: which clips go to a streamer, and the live
 * bus keyed by receiver. Made in the last 10 minutes, not past `delete_at`, a handle leaf for the
 * streamer, the leaf at or above `minUsd` at the frozen price (no price only at 0), the sender
 * not blocked, not played. Fake rows only.
 */
import { afterEach, describe, expect, it } from "vitest";

import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import {
  dropHandleLeaves,
  drops,
  profiles,
  streamOverlays,
  voiceClips,
  xUsers,
} from "../src/db/schema.js";
import { CLIP_WINDOW_MS, atLeastUsd, clipsFor, markPlayed } from "../src/stream-clips.js";
import { createDropEventBus, type DropEvent } from "../src/worker/events.js";

const NOW = new Date("2026-11-21T10:00:00.000Z");
const STREAMER = "2";
const OTHER = "3";
const SENDER = "1";
const HASH = (byte: string) => `0x${byte.repeat(32)}` as const;
const ETH = 10n ** 18n;
const WORDS = [{ w: "gm", s: 0, e: 200 }];

let handle: DatabaseHandle | undefined;

afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

async function open(): Promise<DatabaseHandle> {
  handle = await openAndMigrate("memory://");
  await handle.db.insert(profiles).values([
    { xUserId: SENDER, handle: "SenderChad", displayName: "S", profileImageUrl: null },
    { xUserId: STREAMER, handle: "streamer", displayName: "T", profileImageUrl: null },
  ]);
  await handle.db.insert(xUsers).values({
    xUserId: SENDER,
    handle: "SenderChad",
    displayName: "S",
    profileImageUrl: "https://pbs.twimg.com/profile_images/1/sender.png",
  });
  return handle;
}

let count = 0;

/** A live handle drop with a made voice clip; `leaves` are `[xUserId, base units]`. */
async function seedClip(
  db: DatabaseHandle,
  options: {
    leaves?: [string, bigint][];
    priceUsd?: string | null;
    madeAt?: Date;
    deleteAt?: Date | null;
    state?: "waiting" | "made" | "failed";
    sender?: string;
    token?: { symbol: string; decimals: number };
  } = {},
): Promise<string> {
  count += 1;
  const address = `0x${count.toString(16).padStart(40, "0")}`;
  const leaves = options.leaves ?? [[STREAMER, ETH / 1000n]];
  const total = leaves.reduce((sum, [, amount]) => sum + amount, 0n).toString();
  await db.db.insert(drops).values({
    address,
    chainId: 46630,
    chainKey: "robinhood-testnet",
    xUserId: options.sender ?? SENDER,
    nonce: BigInt(count),
    creatorCommitment: HASH("11"),
    salt: HASH("22"),
    asset:
      options.token === undefined
        ? "0x0000000000000000000000000000000000000000"
        : "0x00000000000000000000000000000000000000aa",
    merkleRoot: HASH("33"),
    manifestHash: HASH("44"),
    manifestJson: "{}",
    totalEntitlements: total,
    feeAmount: "0",
    grossRequired: total,
    leafCount: leaves.length,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: 1n,
    claimPeriod: 1,
    mode: "handle",
    state: "active",
    createTxHash: HASH("55"),
    priceUsd: options.priceUsd === undefined ? "2000" : options.priceUsd,
    ...(options.token === undefined
      ? {}
      : {
          tokenProgram: "erc20",
          tokenDecimals: options.token.decimals,
          tokenSymbol: options.token.symbol,
          tokenName: "Fake",
        }),
  });
  await db.db.insert(dropHandleLeaves).values(
    leaves.map(([xUserId, amount], leafIndex) => ({
      dropAddress: address,
      leafIndex,
      xUserId,
      amount: amount.toString(),
    })),
  );
  const state = options.state ?? "made";
  await db.db.insert(voiceClips).values({
    dropAddress: address,
    chainKey: "robinhood-testnet",
    xId: options.sender ?? SENDER,
    voiceKey: "robot",
    text: "gm streamer",
    state,
    words: state === "made" ? WORDS : null,
    audio: state === "made" ? new Uint8Array([1, 2, 3]) : null,
    madeAt: state === "made" ? (options.madeAt ?? new Date(NOW.getTime() - 60_000)) : null,
    deleteAt:
      options.deleteAt === undefined ? new Date(NOW.getTime() + 86_400_000) : options.deleteAt,
  });
  return address;
}

async function settings(
  db: DatabaseHandle,
  values: { minUsd?: string; blocked?: string[] } = {},
): Promise<void> {
  await db.db
    .insert(streamOverlays)
    .values({ xUserId: STREAMER, ...values })
    .onConflictDoUpdate({ target: streamOverlays.xUserId, set: values });
}

const dropsOf = async (db: DatabaseHandle, now = NOW) =>
  (await clipsFor(db.db, { xUserId: STREAMER, now })).map((clip) => clip.drop);

describe("atLeastUsd", () => {
  it("minUsd 0 always counts, a missing price included", () => {
    expect(atLeastUsd(1n, 18, "2000", "0")).toBe(true);
    expect(atLeastUsd(1n, 18, null, "0")).toBe(true);
    expect(atLeastUsd(0n, 18, null, "0.00")).toBe(true);
  });

  it("no frozen price counts only at 0", () => {
    expect(atLeastUsd(ETH * 1000n, 18, null, "0.01")).toBe(false);
  });

  it("compares the leaf at the frozen price, exactly", () => {
    // 0.001 ETH at 2000 usd is 2 usd.
    expect(atLeastUsd(ETH / 1000n, 18, "2000", "2")).toBe(true);
    expect(atLeastUsd(ETH / 1000n, 18, "2000", "2.00")).toBe(true);
    expect(atLeastUsd(ETH / 1000n - 1n, 18, "2000", "2")).toBe(false);
    expect(atLeastUsd(ETH / 1000n, 18, "2000", "2.01")).toBe(false);
    // 0.5 SOL at 150.25 usd is 75.125 usd.
    expect(atLeastUsd(500_000_000n, 9, "150.25", "75.125")).toBe(true);
    expect(atLeastUsd(500_000_000n, 9, "150.25", "75.126")).toBe(false);
  });
});

describe("clipsFor", () => {
  it("a made clip with a leaf for the streamer: the clip of", async () => {
    const db = await open();
    const address = await seedClip(db);
    expect(await clipsFor(db.db, { xUserId: STREAMER, now: NOW })).toEqual([
      {
        drop: address,
        sender: "SenderChad",
        senderImageUrl: "https://pbs.twimg.com/profile_images/1/sender.png",
        amount: "0.001",
        coin: "ETH",
        coinLogoUrl: null,
        text: "gm streamer",
        words: WORDS,
      },
    ]);
  });

  it("no leaf for the streamer: none", async () => {
    const db = await open();
    await seedClip(db, { leaves: [[OTHER, ETH]] });
    expect(await dropsOf(db)).toEqual([]);
  });

  it("several receivers: counts when the streamer is one of them, the streamer's part", async () => {
    const db = await open();
    await seedClip(db, {
      leaves: [
        [OTHER, ETH],
        [STREAMER, ETH / 4n],
      ],
    });
    const [clip] = await clipsFor(db.db, { xUserId: STREAMER, now: NOW });
    expect(clip?.amount).toBe("0.25");
  });

  it("only made clips: waiting and failed are none", async () => {
    const db = await open();
    await seedClip(db, { state: "waiting" });
    await seedClip(db, { state: "failed" });
    expect(await dropsOf(db)).toEqual([]);
  });

  it("past delete_at never", async () => {
    const db = await open();
    await seedClip(db, { deleteAt: NOW });
    await seedClip(db, { deleteAt: new Date(NOW.getTime() - 1) });
    const kept = await seedClip(db, { deleteAt: new Date(NOW.getTime() + 1) });
    expect(await dropsOf(db)).toEqual([kept]);
  });

  it("made in the last 10 minutes only, oldest first", async () => {
    const db = await open();
    expect(CLIP_WINDOW_MS).toBe(600_000);
    await seedClip(db, { madeAt: new Date(NOW.getTime() - CLIP_WINDOW_MS) });
    const newer = await seedClip(db, { madeAt: new Date(NOW.getTime() - 1_000) });
    const older = await seedClip(db, { madeAt: new Date(NOW.getTime() - CLIP_WINDOW_MS + 1_000) });
    expect(await dropsOf(db)).toEqual([older, newer]);
  });

  it("minUsd: the streamer's leaf at the frozen price", async () => {
    const db = await open();
    // 0.001 ETH at 2000 is 2 usd; at 1999 a little under.
    const two = await seedClip(db, { priceUsd: "2000" });
    await seedClip(db, { priceUsd: "1999" });
    await settings(db, { minUsd: "2" });
    expect(await dropsOf(db)).toEqual([two]);
  });

  it("no frozen price: only when minUsd is 0, a token drop included", async () => {
    const db = await open();
    const native = await seedClip(db, { priceUsd: null });
    const token = await seedClip(db, {
      priceUsd: null,
      token: { symbol: "FAKE", decimals: 6 },
      leaves: [[STREAMER, 5_000_000n]],
    });
    expect(await dropsOf(db)).toEqual([native, token]);
    await settings(db, { minUsd: "0.01" });
    expect(await dropsOf(db)).toEqual([]);
  });

  it("a token drop names the token and its logo", async () => {
    const db = await open();
    await seedClip(db, {
      priceUsd: null,
      token: { symbol: "FAKE", decimals: 6 },
      leaves: [[STREAMER, 5_500_000n]],
    });
    const [clip] = await clipsFor(db.db, { xUserId: STREAMER, now: NOW });
    expect(clip?.amount).toBe("5.5");
    expect(clip?.coin).toBe("FAKE");
    expect(clip?.coinLogoUrl).toBe(
      "/api/tokens/0x00000000000000000000000000000000000000aa/logo?chain=robinhood",
    );
  });

  it("the block list, compared without case", async () => {
    const db = await open();
    await seedClip(db);
    await settings(db, { blocked: ["senderchad"] });
    expect(await dropsOf(db)).toEqual([]);
    await settings(db, { blocked: ["someoneelse"] });
    expect(await dropsOf(db)).toHaveLength(1);
  });

  it("a sender with no x_users row: the profile's handle", async () => {
    const db = await open();
    await db.db
      .insert(profiles)
      .values({ xUserId: "9", handle: "OnlyProfile", displayName: "P", profileImageUrl: null });
    await seedClip(db, { sender: "9" });
    const [clip] = await clipsFor(db.db, { xUserId: STREAMER, now: NOW });
    expect(clip?.sender).toBe("OnlyProfile");
    expect(clip?.senderImageUrl).toBeNull();
  });

  it("played clips are none; marking twice is fine", async () => {
    const db = await open();
    const played = await seedClip(db);
    const kept = await seedClip(db);
    await markPlayed(db.db, STREAMER, played, NOW);
    await markPlayed(db.db, STREAMER, played, NOW);
    expect(await dropsOf(db)).toEqual([kept]);
  });

  it("one drop only, when asked", async () => {
    const db = await open();
    const one = await seedClip(db);
    await seedClip(db);
    const clips = await clipsFor(db.db, { xUserId: STREAMER, now: NOW, drop: one });
    expect(clips.map((clip) => clip.drop)).toEqual([one]);
  });

  it("markPlayed of an unknown drop stores nothing and does not throw", async () => {
    const db = await open();
    await expect(markPlayed(db.db, STREAMER, "0xnotadrop", NOW)).resolves.toBeUndefined();
  });
});

describe("the bus keyed by receiver", () => {
  const made: DropEvent = { type: "voice_made", drop: "0xAbC", receivers: ["2", "3"] };

  it("a voice_made reaches each receiver's listeners, never the drop's", () => {
    const bus = createDropEventBus();
    const two: DropEvent[] = [];
    const three: DropEvent[] = [];
    const four: DropEvent[] = [];
    const drop: DropEvent[] = [];
    bus.subscribeReceiver("2", (event) => two.push(event));
    bus.subscribeReceiver("3", (event) => three.push(event));
    bus.subscribeReceiver("4", (event) => four.push(event));
    bus.subscribe("0xabc", (event) => drop.push(event));
    bus.emit(made);
    expect(two).toEqual([made]);
    expect(three).toEqual([made]);
    expect(four).toEqual([]);
    expect(drop).toEqual([]);
  });

  it("other events never reach a receiver listener", () => {
    const bus = createDropEventBus();
    const seen: DropEvent[] = [];
    bus.subscribeReceiver("2", (event) => seen.push(event));
    bus.emit({ type: "activated", drop: "0xabc", txHash: null, claimDeadline: "1" });
    expect(seen).toEqual([]);
  });

  it("unsubscribe leaves nothing behind; a throwing listener does not stop the others", () => {
    const bus = createDropEventBus();
    const seen: DropEvent[] = [];
    const off = bus.subscribeReceiver("2", () => {
      throw new Error("gone");
    });
    bus.subscribeReceiver("3", (event) => seen.push(event));
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      bus.emit(made);
    } finally {
      console.error = original;
    }
    expect(seen).toEqual([made]);
    expect(errors).toHaveLength(1);
    expect(bus.receiverListenerCount("2")).toBe(1);
    off();
    expect(bus.receiverListenerCount("2")).toBe(0);
  });
});

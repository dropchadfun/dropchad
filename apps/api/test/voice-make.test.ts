/**
 * Build piece V8: the worker job `voice_make`. It starts when the
 * worker marks a drop live, checks the switch, the voice and the daily limit before any call,
 * tries at once and then after 1, 5 and 30 minutes, at most 4 calls. The fake speaker only.
 */
import { and, eq, sql } from "drizzle-orm";
import { getAddress } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { singleAdapter } from "../src/chain/adapter.js";
import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { dropHandleLeaves, dropJobs, drops, profiles, voiceClips } from "../src/db/schema.js";
import { VOICE_MAX_TRIES, VOICE_RETRY_MS } from "../src/voice-make.js";
import type { VoiceSpeaker, VoiceSpeechResult } from "../src/voice-speech.js";
import type { Voice } from "../src/voices.js";
import { createDropEventBus, type DropEvent, type DropEventBus } from "../src/worker/events.js";
import { createWorker, type WorkerDeps } from "../src/worker/worker.js";
import { createFakeVoiceSpeaker, FAKE_AUDIO } from "./fake-voice-speaker.js";
import { FAKE_CHAIN_ID, createFakeChain, evmAdapterFor, type FakeChain } from "./fake-chain.js";

const DROP = getAddress("0x00000000000000000000000000000000000d0000");
const OTHER = getAddress("0x00000000000000000000000000000000000d0001");
const AMOUNT = 100_000_000_000_000n;
const CLAIM_DEADLINE = 1_900_000_000n;
const ROBOT: Voice = { key: "robot", name: "the robot", voiceId: "fake-voice-robot" };
const TEXT = "gm Chad, fake voice line";
const MINUTE = 60_000;

let handle: DatabaseHandle;
let chain: FakeChain;
let clock: Date;

beforeEach(async () => {
  handle = await openAndMigrate("memory://");
  chain = createFakeChain();
  clock = new Date("2026-11-18T10:00:00.000Z");
  return () => handle.close();
});

/** A speaker that records each call and answers from a list, then like the fake. */
function scripted(answers: ("made" | "failed" | "throw")[] = []) {
  const fake = createFakeVoiceSpeaker();
  const calls: { voiceId: string; text: string }[] = [];
  const speaker: VoiceSpeaker = {
    speak(voiceId: string, text: string): Promise<VoiceSpeechResult> {
      calls.push({ voiceId, text });
      const next = answers.shift() ?? "made";
      if (next === "throw") return Promise.reject(new Error("boom"));
      if (next === "failed") return Promise.resolve({ kind: "failed" });
      return fake.speak(voiceId, text);
    },
  };
  return { speaker, calls };
}

function worker(
  voice: WorkerDeps["voice"],
  chains = singleAdapter(evmAdapterFor(chain)),
  events: DropEventBus = createDropEventBus(),
) {
  return createWorker({
    db: handle.db,
    chains,
    events,
    now: () => clock,
    pollMs: 5_000,
    ...(voice === undefined ? {} : { voice }),
  });
}

function voiceOn(speaker: VoiceSpeaker, extra: Partial<NonNullable<WorkerDeps["voice"]>> = {}) {
  return { on: true, voices: [ROBOT], clipsPerXDay: 10, speaker, ...extra };
}

function manifest(address: string): string {
  return JSON.stringify({
    version: 2,
    mode: "handle",
    drop: getAddress(address),
    chainId: FAKE_CHAIN_ID,
    root: `0x${"33".repeat(32)}`,
    totalEntitlements: AMOUNT.toString(),
    leafCount: 1,
    entries: [
      { index: 0, xId: "44196397", amount: AMOUNT.toString(), proof: [`0x${"44".repeat(32)}`] },
    ],
  });
}

async function seedDrop(
  address: string,
  options: { state?: string; chainKey?: string; xUserId?: string } = {},
): Promise<void> {
  const xUserId = options.xUserId ?? "1";
  await handle.db
    .insert(profiles)
    .values({ xUserId, handle: `chad${xUserId}`, displayName: "S", profileImageUrl: null })
    .onConflictDoNothing();
  await handle.db.insert(drops).values({
    address: address.toLowerCase(),
    chainId: FAKE_CHAIN_ID,
    chainKey: options.chainKey ?? "robinhood-testnet",
    xUserId,
    nonce: 0n,
    creatorCommitment: `0x${"11".repeat(32)}`,
    salt: `0x${"22".repeat(32)}`,
    asset: "0x0000000000000000000000000000000000000000",
    merkleRoot: `0x${"33".repeat(32)}`,
    manifestHash: `0x${"44".repeat(32)}`,
    manifestJson: manifest(address),
    totalEntitlements: AMOUNT.toString(),
    feeAmount: "0",
    grossRequired: AMOUNT.toString(),
    leafCount: 1,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: 1_800_000_000n,
    claimPeriod: 604_800,
    mode: "handle",
    state: options.state ?? "created",
    createTxHash: `0x${"55".repeat(32)}`,
  });
}

/** A handle drop ready to go live on the next drain, with or without a waiting voice row. */
async function seedFundedDrop(withVoice: boolean, voiceKey = "robot"): Promise<void> {
  await seedDrop(DROP);
  await handle.db.insert(dropJobs).values({
    dropAddress: DROP.toLowerCase(),
    kind: "watch_funding",
    state: "ready",
    runAfter: clock,
  });
  if (withVoice) {
    await handle.db.insert(voiceClips).values({
      dropAddress: DROP.toLowerCase(),
      chainKey: "robinhood-testnet",
      xId: "1",
      voiceKey,
      text: TEXT,
      state: "waiting",
    });
  }
  chain.setBalance(DROP, AMOUNT);
  chain.setClaimDeadline(DROP, CLAIM_DEADLINE);
}

/** A made clip of the same X id on another drop, made at `madeAt`. */
async function seedMadeClip(madeAt: Date, xId = "1"): Promise<void> {
  await seedDrop(OTHER, { state: "active", xUserId: xId });
  await handle.db.insert(voiceClips).values({
    dropAddress: OTHER.toLowerCase(),
    chainKey: "robinhood-testnet",
    xId,
    voiceKey: "robot",
    text: "an older fake line",
    state: "made",
    audio: FAKE_AUDIO,
    words: [{ w: "older", s: 0, e: 100 }],
    tries: 1,
    madeAt,
  });
}

async function clip() {
  const rows = await handle.db
    .select()
    .from(voiceClips)
    .where(eq(voiceClips.dropAddress, DROP.toLowerCase()));
  return rows[0];
}

async function voiceJob() {
  const rows = await handle.db
    .select()
    .from(dropJobs)
    .where(and(eq(dropJobs.dropAddress, DROP.toLowerCase()), eq(dropJobs.kind, "voice_make")));
  return rows[0];
}

function later(ms: number): void {
  clock = new Date(clock.getTime() + ms);
}

describe("the schedule", () => {
  it("is the first try at once, then after 1, 5 and 30 minutes, at most 4 calls", () => {
    expect(VOICE_RETRY_MS).toEqual([1 * MINUTE, 5 * MINUTE, 30 * MINUTE]);
    expect(VOICE_MAX_TRIES).toBe(4);
  });
});

describe("the start at live", () => {
  it("sets delete_at to claimDeadline and queues one voice_make job, due at once", async () => {
    await seedFundedDrop(true);
    await worker(undefined).drain();
    expect(chain.activations).toEqual([DROP]);
    const row = await clip();
    expect(row?.deleteAt?.toISOString()).toBe(
      new Date(Number(CLAIM_DEADLINE) * 1000).toISOString(),
    );
    const job = await voiceJob();
    expect(job).toBeDefined();
    expect(job?.runAfter.toISOString()).toBe(clock.toISOString());
  });

  it("queues no job for a drop without a voice row", async () => {
    await seedFundedDrop(false);
    await worker(voiceOn(scripted().speaker)).drain();
    expect(chain.activations).toEqual([DROP]);
    expect(await voiceJob()).toBeUndefined();
  });

  it("delete_at stays NULL until the drop is live", async () => {
    await seedFundedDrop(true);
    chain.setBalance(DROP, 0n);
    await worker(voiceOn(scripted().speaker)).drain();
    expect(chain.activations).toEqual([]);
    expect((await clip())?.deleteAt).toBeNull();
    expect(await voiceJob()).toBeUndefined();
  });

  it("an activate run twice still queues one job", async () => {
    await seedFundedDrop(true);
    const w = worker(undefined);
    await w.drain();
    await w.drain();
    const jobs = await handle.db.select().from(dropJobs).where(eq(dropJobs.kind, "voice_make"));
    expect(jobs).toHaveLength(1);
  });
});

describe("a clip made", () => {
  it("the first try runs at once with the voiceId and the stored text; the row is made", async () => {
    await seedFundedDrop(true);
    const { speaker, calls } = scripted();
    await worker(voiceOn(speaker)).drain();
    // A row stored before the small letters rule is made small at the speech call.
    expect(calls).toEqual([{ voiceId: ROBOT.voiceId, text: "gm chad, fake voice line" }]);
    const row = await clip();
    expect(row?.state).toBe("made");
    expect([...(row?.audio ?? [])]).toEqual([...FAKE_AUDIO]);
    expect(row?.words?.map((w) => w.w)).toEqual(["gm", "chad,", "fake", "voice", "line"]);
    expect(row?.madeAt?.toISOString()).toBe(clock.toISOString());
    expect(row?.tries).toBe(1);
    expect(row?.text).toBe(TEXT);
    expect((await voiceJob())?.state).toBe("done");
  });

  it("runs even when this process has no relayer for the drop's chain", async () => {
    await seedDrop(DROP, { state: "active", chainKey: "solana-devnet" });
    await handle.db.insert(voiceClips).values({
      dropAddress: DROP.toLowerCase(),
      chainKey: "solana-devnet",
      xId: "1",
      voiceKey: "robot",
      text: TEXT,
      state: "waiting",
    });
    await handle.db.insert(dropJobs).values({
      dropAddress: DROP.toLowerCase(),
      kind: "voice_make",
      state: "ready",
      runAfter: clock,
    });
    const { speaker, calls } = scripted();
    await worker(voiceOn(speaker)).drain();
    expect(calls).toHaveLength(1);
    expect((await clip())?.state).toBe("made");
  });

  it("makes no call for a row that is not waiting", async () => {
    await seedFundedDrop(true);
    const { speaker, calls } = scripted();
    const w = worker(voiceOn(speaker));
    await w.drain();
    await handle.db
      .update(dropJobs)
      .set({ state: "ready", runAfter: clock })
      .where(eq(dropJobs.kind, "voice_make"));
    await w.drain();
    expect(calls).toHaveLength(1);
    expect((await voiceJob())?.state).toBe("done");
  });
});

describe("the voice_made event", () => {
  /** A bus that keeps every voice_made, by drop and by receiver. */
  function watched() {
    const events = createDropEventBus();
    const byDrop: DropEvent[] = [];
    const byReceiver: DropEvent[] = [];
    events.subscribe(DROP, (event) => byDrop.push(event));
    events.subscribeReceiver("44196397", (event) => byReceiver.push(event));
    return { events, byDrop, byReceiver };
  }

  async function seedLeaves(): Promise<void> {
    await handle.db.insert(dropHandleLeaves).values([
      { dropAddress: DROP.toLowerCase(), leafIndex: 0, xUserId: "44196397", amount: "1" },
      { dropAddress: DROP.toLowerCase(), leafIndex: 1, xUserId: "783214", amount: "1" },
    ]);
  }

  it("a made clip sends one voice_made with the drop and each receiver's X id", async () => {
    await seedFundedDrop(true);
    await seedLeaves();
    const { events, byDrop, byReceiver } = watched();
    await worker(voiceOn(scripted().speaker), undefined, events).drain();
    expect(byReceiver).toEqual([
      { type: "voice_made", drop: DROP.toLowerCase(), receivers: ["44196397", "783214"] },
    ]);
    // only by receiver X id, never on the drop key.
    expect(byDrop.filter((event) => event.type === "voice_made")).toEqual([]);
  });

  it("a failed try sends none, and the made one on the next try sends one", async () => {
    await seedFundedDrop(true);
    await seedLeaves();
    const { events, byReceiver } = watched();
    const w = worker(voiceOn(scripted(["failed", "made"]).speaker), undefined, events);
    await w.drain();
    expect(byReceiver).toEqual([]);
    later(MINUTE);
    await w.drain();
    expect(byReceiver).toHaveLength(1);
    later(60 * MINUTE);
    await w.drain();
    expect(byReceiver).toHaveLength(1);
  });

  it("a row that goes to failed sends none", async () => {
    await seedFundedDrop(true, "gone");
    await seedLeaves();
    const { events, byReceiver } = watched();
    await worker(voiceOn(scripted().speaker), undefined, events).drain();
    expect((await clip())?.state).toBe("failed");
    expect(byReceiver).toEqual([]);
  });
});

describe("the checks before any call", () => {
  it("the switch off: no call, the row stays waiting, the job ends", async () => {
    await seedFundedDrop(true);
    const { speaker, calls } = scripted();
    await worker(voiceOn(speaker, { on: false })).drain();
    expect(calls).toEqual([]);
    const row = await clip();
    expect(row?.state).toBe("waiting");
    expect(row?.tries).toBe(0);
    expect(row?.text).toBe(TEXT);
    expect((await voiceJob())?.state).toBe("done");
  });

  it("no voice settings given at all is off", async () => {
    await seedFundedDrop(true);
    await worker(undefined).drain();
    expect((await clip())?.state).toBe("waiting");
    expect((await voiceJob())?.state).toBe("done");
  });

  it("the voice key no longer in VOICES: failed at once, no call", async () => {
    await seedFundedDrop(true, "gone");
    const { speaker, calls } = scripted();
    await worker(voiceOn(speaker)).drain();
    expect(calls).toEqual([]);
    const row = await clip();
    expect(row?.state).toBe("failed");
    expect(row?.tries).toBe(0);
    expect(row?.audio).toBeNull();
    expect((await voiceJob())?.state).toBe("done");
  });

  it("over the daily limit: failed at once, no call, never tried again", async () => {
    await seedFundedDrop(true);
    await seedMadeClip(new Date("2026-11-18T00:00:00.000Z"));
    const { speaker, calls } = scripted();
    const w = worker(voiceOn(speaker, { clipsPerXDay: 1 }));
    await w.drain();
    expect(calls).toEqual([]);
    expect((await clip())?.state).toBe("failed");
    later(24 * 60 * MINUTE);
    await w.drain();
    expect(calls).toEqual([]);
    expect((await voiceJob())?.state).toBe("done");
  });

  it("the limit counts made rows of that X id in the UTC day of the try only", async () => {
    await seedFundedDrop(true);
    await seedMadeClip(new Date("2026-11-17T23:59:59.999Z"));
    const { speaker, calls } = scripted();
    await worker(voiceOn(speaker, { clipsPerXDay: 1 })).drain();
    expect(calls).toHaveLength(1);
    expect((await clip())?.state).toBe("made");
  });

  it("a made row of another X id does not count", async () => {
    await seedFundedDrop(true);
    await seedMadeClip(new Date("2026-11-18T09:00:00.000Z"), "2");
    const { speaker, calls } = scripted();
    await worker(voiceOn(speaker, { clipsPerXDay: 1 })).drain();
    expect(calls).toHaveLength(1);
    expect((await clip())?.state).toBe("made");
  });
});

describe("the tries", () => {
  it("fails 4 times: at once, then after 1, 5 and 30 minutes, then failed", async () => {
    await seedFundedDrop(true);
    const { speaker, calls } = scripted(["failed", "failed", "failed", "failed", "made"]);
    const w = worker(voiceOn(speaker));
    await w.drain();
    expect(calls).toHaveLength(1);
    expect(await clip()).toMatchObject({ state: "waiting", tries: 1 });
    expect((await voiceJob())?.runAfter.getTime()).toBe(clock.getTime() + MINUTE);

    later(MINUTE - 1);
    await w.drain();
    expect(calls).toHaveLength(1);

    later(1);
    await w.drain();
    expect(calls).toHaveLength(2);
    expect(await clip()).toMatchObject({ state: "waiting", tries: 2 });
    expect((await voiceJob())?.runAfter.getTime()).toBe(clock.getTime() + 5 * MINUTE);

    later(5 * MINUTE);
    await w.drain();
    expect(calls).toHaveLength(3);
    expect((await voiceJob())?.runAfter.getTime()).toBe(clock.getTime() + 30 * MINUTE);

    later(30 * MINUTE);
    await w.drain();
    expect(calls).toHaveLength(4);
    const row = await clip();
    expect(row).toMatchObject({ state: "failed", tries: 4 });
    expect(row?.audio).toBeNull();
    expect(row?.words).toBeNull();
    expect((await voiceJob())?.state).toBe("done");

    later(60 * MINUTE);
    await w.drain();
    expect(calls).toHaveLength(4);
  });

  it("a fail then a made clip on the second try", async () => {
    await seedFundedDrop(true);
    const { speaker, calls } = scripted(["failed", "made"]);
    const w = worker(voiceOn(speaker));
    await w.drain();
    later(MINUTE);
    await w.drain();
    expect(calls).toHaveLength(2);
    expect(await clip()).toMatchObject({ state: "made", tries: 2 });
    expect((await clip())?.madeAt?.toISOString()).toBe(clock.toISOString());
  });

  it("a speaker that throws counts as a failed try", async () => {
    await seedFundedDrop(true);
    const { speaker } = scripted(["throw"]);
    await worker(voiceOn(speaker)).drain();
    expect(await clip()).toMatchObject({ state: "waiting", tries: 1 });
    expect((await voiceJob())?.state).toBe("ready");
  });

  it("the switch turned off between tries: no more calls, the row stays waiting", async () => {
    await seedFundedDrop(true);
    const { speaker, calls } = scripted(["failed"]);
    await worker(voiceOn(speaker)).drain();
    later(MINUTE);
    await worker(voiceOn(speaker, { on: false })).drain();
    expect(calls).toHaveLength(1);
    expect(await clip()).toMatchObject({ state: "waiting", tries: 1 });
    expect((await voiceJob())?.state).toBe("done");
  });
});

describe("a database error in the job", () => {
  const SECRET = "fakesecretvoiceword";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Every console call, errors with their message, cause and stack, as one string. */
  function printed(spies: { mock: { calls: unknown[][] } }[]): string {
    const show = (value: unknown): string =>
      value instanceof Error
        ? `${value.message} ${String(value.cause)} ${value.stack ?? ""} ${show(value.cause)}`
        : typeof value === "string"
          ? value
          : (JSON.stringify(value) ?? "");
    return spies.flatMap((spy) => spy.mock.calls.flat().map(show)).join("\n");
  }

  it("never puts the voice text in a log or in a stored error", async () => {
    await seedFundedDrop(false);
    await handle.db.insert(voiceClips).values({
      dropAddress: DROP.toLowerCase(),
      chainKey: "robinhood-testnet",
      xId: "1",
      voiceKey: "robot",
      text: `gm ${SECRET} chad`,
      state: "waiting",
    });
    const fake = createFakeVoiceSpeaker();
    // The made write then fails in the database, with the words, and so the text, in its values.
    const speaker: VoiceSpeaker = {
      async speak(voiceId, text) {
        await handle.db.execute(sql`ALTER TABLE voice_clips RENAME COLUMN words TO words_gone`);
        return fake.speak(voiceId, text);
      },
    };
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    await worker(voiceOn(speaker)).drain();

    const all = printed(spies);
    expect(all).toContain("voice_make");
    expect(all).not.toContain(SECRET);
    const job = await voiceJob();
    expect(job?.state).toBe("ready");
    expect(job?.attempts).toBe(1);
    expect(job?.lastError ?? "").not.toContain(SECRET);
    const [drop] = await handle.db
      .select()
      .from(drops)
      .where(eq(drops.address, DROP.toLowerCase()));
    expect(drop?.lastError ?? "").not.toContain(SECRET);
  });
});

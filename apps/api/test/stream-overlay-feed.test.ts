/**
 * Build piece: the ticket, `POST /api/overlay/ticket`,
 * and the feed, `GET /api/overlay/live?t=<ticket>`. A ticket is good for one feed for 60 seconds;
 * the feed sends a snapshot and a heartbeat; at most 2 open feeds per streamer; a new link closes
 * the open feeds: the snapshot clips, the `voice` event from `voice_made`,
 * and `POST /api/overlay/played`.
 */
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CSRF_HEADER } from "../src/auth/session.js";
import {
  dropHandleLeaves,
  drops,
  profiles,
  streamOverlays,
  streamPlayed,
  voiceClips,
} from "../src/db/schema.js";
import { createOverlayHub } from "../src/stream-overlay.js";
import { cookieHeader, createHarness, login, type Harness } from "./harness.js";

const START = new Date("2026-11-21T10:00:00.000Z");
const LINK = /#k=([A-Za-z0-9_-]{43})$/;
const TICKET = /^[A-Za-z0-9_-]{43}$/;
/** The X id the harness signs in with. */
const STREAMER = "1234567890";
const WORDS = [{ w: "gm", s: 0, e: 200 }];
const HASH = (byte: string) => `0x${byte.repeat(32)}` as const;

let harness: Harness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

async function setup(options: { env?: Record<string, string>; heartbeatMs?: number } = {}) {
  harness = await createHarness({
    env: options.env ?? { STREAM_OVERLAY: "on" },
    overlayHub: createOverlayHub({ heartbeatMs: options.heartbeatMs ?? 60_000 }),
  });
  harness.setNow(START);
  const { jar } = await login(harness);
  const headers = { cookie: cookieHeader(jar), [CSRF_HEADER]: jar["dc_csrf"] ?? "" };
  return { headers, h: harness };
}

function app() {
  if (harness === undefined) throw new Error("no harness");
  return harness.app;
}

/** A new overlay link through the route; its secret. */
async function newSecret(headers: Record<string, string>): Promise<string> {
  const res = await app().request("/api/stream/overlay", { method: "POST", headers });
  const link = ((await res.json()) as { link?: string }).link ?? "";
  const secret = LINK.exec(link)?.[1];
  if (secret === undefined) throw new Error("no secret");
  return secret;
}

function askTicket(body: string) {
  return app().request("/api/overlay/ticket", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

async function ticketFor(secret: string): Promise<string> {
  const res = await askTicket(JSON.stringify({ k: secret }));
  expect(res.status).toBe(200);
  return ((await res.json()) as { ticket: string }).ticket;
}

function openFeed(ticket: string) {
  return app().request(`/api/overlay/live?t=${encodeURIComponent(ticket)}`);
}

let seeded = 0;

/** A live handle drop with a made clip from `sender`; one leaf of 0.001 ETH for `receiver`. */
async function seedClip(
  options: { receiver?: string; madeAt?: Date; sender?: string } = {},
): Promise<string> {
  if (harness === undefined) throw new Error("no harness");
  const db = harness.handle.db;
  seeded += 1;
  const address = `0x${seeded.toString(16).padStart(40, "0")}`;
  const sender = options.sender ?? "chad";
  await db
    .insert(profiles)
    .values({ xUserId: `x-${sender}`, handle: sender, displayName: "C", profileImageUrl: null })
    .onConflictDoNothing();
  await db.insert(drops).values({
    address,
    chainId: 46630,
    chainKey: "robinhood-testnet",
    xUserId: `x-${sender}`,
    nonce: BigInt(seeded),
    creatorCommitment: HASH("11"),
    salt: HASH("22"),
    asset: "0x0000000000000000000000000000000000000000",
    merkleRoot: HASH("33"),
    manifestHash: HASH("44"),
    manifestJson: "{}",
    totalEntitlements: "1000000000000000",
    feeAmount: "0",
    grossRequired: "1000000000000000",
    leafCount: 1,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: 1n,
    claimPeriod: 1,
    mode: "handle",
    state: "active",
    createTxHash: HASH("55"),
    priceUsd: "2000",
  });
  await db.insert(dropHandleLeaves).values({
    dropAddress: address,
    leafIndex: 0,
    xUserId: options.receiver ?? STREAMER,
    amount: "1000000000000000",
  });
  await db.insert(voiceClips).values({
    dropAddress: address,
    chainKey: "robinhood-testnet",
    xId: `x-${sender}`,
    voiceKey: "robot",
    text: "gm streamer",
    state: "made",
    audio: new Uint8Array([1, 2, 3]),
    words: WORDS,
    madeAt: options.madeAt ?? new Date(START.getTime() - 60_000),
    deleteAt: new Date(START.getTime() + 86_400_000),
  });
  return address;
}

const clipOf = (drop: string, sender = "chad") => ({
  drop,
  sender,
  senderImageUrl: null,
  amount: "0.001",
  coin: "ETH",
  coinLogoUrl: null,
  text: "gm streamer",
  words: WORDS,
});

function played(body: string) {
  return app().request("/api/overlay/played", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

/** Reads SSE frames from a feed until `want` arrived, the stream ended, or `ms` passed. */
function reader(response: Response) {
  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null) throw new Error("no body");
  const stream = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  // One read at a time: a read that outlives a timeout is kept for the next turn, never lost.
  let pending: ReturnType<typeof stream.read> | null = null;
  return {
    async frames(want: number, ms = 2_000): Promise<{ event: string; data: unknown }[]> {
      const out: { event: string; data: unknown }[] = [];
      const deadline = Date.now() + ms;
      while (out.length < want && !ended && Date.now() < deadline) {
        pending ??= stream.read();
        const next = await Promise.race([
          pending,
          new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 100)),
        ]);
        if (next === "timeout") continue;
        pending = null;
        if (next.done) {
          ended = true;
          break;
        }
        buffer += decoder.decode(next.value, { stream: true });
        let split = buffer.indexOf("\n\n");
        while (split >= 0) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const event = /event:\s*(.+)/.exec(frame)?.[1]?.trim() ?? "";
          const data = /data:\s*(.+)/.exec(frame)?.[1]?.trim() ?? "null";
          out.push({ event, data: JSON.parse(data) as unknown });
          split = buffer.indexOf("\n\n");
        }
      }
      return out;
    },
    /** True when the server ended the stream within `ms`. */
    async ends(ms = 2_000): Promise<boolean> {
      const deadline = Date.now() + ms;
      while (!ended && Date.now() < deadline) await this.frames(1, 100);
      return ended;
    },
    cancel: () => stream.cancel(),
  };
}

describe("the switch", () => {
  it("off: the ticket and the feed answer 404 not_found", async () => {
    await setup({ env: {} });
    const ticket = await askTicket(JSON.stringify({ k: "x".repeat(43) }));
    expect(ticket.status).toBe(404);
    expect(await ticket.json()).toEqual({ error: "not_found" });
    const feed = await openFeed("x".repeat(43));
    expect(feed.status).toBe(404);
  });
});

describe("POST /api/overlay/ticket", () => {
  it("a known secret answers 200 { ticket }, a random ticket", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const res = await askTicket(JSON.stringify({ k: secret }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ticket: string };
    expect(Object.keys(body)).toEqual(["ticket"]);
    expect(body.ticket).toMatch(TICKET);
    expect(body.ticket).not.toBe(secret);
    expect(await ticketFor(secret)).not.toBe(body.ticket);
  });

  it("the ticket answer sends Cache-Control no-store", async () => {
    const { headers } = await setup();
    const res = await askTicket(JSON.stringify({ k: await newSecret(headers) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("anything else is 404 not_found", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const bad = [
      JSON.stringify({ k: "A".repeat(43) }),
      JSON.stringify({ k: secret.slice(1) }),
      JSON.stringify({ k: `${secret}x` }),
      JSON.stringify({ k: "" }),
      JSON.stringify({ k: 1 }),
      JSON.stringify({ k: "x".repeat(10_000) }),
      JSON.stringify({}),
      JSON.stringify([secret]),
      "not json",
      "",
    ];
    for (const body of bad) {
      const res = await askTicket(body);
      expect(res.status, body.slice(0, 40)).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("the old secret after a new link is 404", async () => {
    const { headers } = await setup();
    const old = await newSecret(headers);
    await newSecret(headers);
    expect((await askTicket(JSON.stringify({ k: old }))).status).toBe(404);
  });

  it("30 a minute per ip, wrong ones counted; the 31st is 429 rate_limited", async () => {
    await setup();
    for (let i = 0; i < 30; i += 1) {
      expect((await askTicket(JSON.stringify({ k: "A".repeat(43) }))).status).toBe(404);
    }
    const over = await askTicket(JSON.stringify({ k: "A".repeat(43) }));
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
  });
});

describe("GET /api/overlay/live", () => {
  it("a good ticket opens the feed: a snapshot with the handle, paused and no clips yet", async () => {
    const { headers } = await setup();
    const res = await openFeed(await ticketFor(await newSecret(headers)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    // No proxy may compress or hold back the frames.
    expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
    const feed = reader(res);
    expect(await feed.frames(1)).toEqual([
      {
        event: "snapshot",
        data: { handle: "dropchadfun", paused: false, clips: [] },
      },
    ]);
    await feed.cancel();
  });

  it("no ticket, an unknown ticket or a used ticket is 404", async () => {
    const { headers } = await setup();
    expect((await app().request("/api/overlay/live")).status).toBe(404);
    expect((await openFeed("A".repeat(43))).status).toBe(404);
    const ticket = await ticketFor(await newSecret(headers));
    const first = await openFeed(ticket);
    expect(first.status).toBe(200);
    const second = await openFeed(ticket);
    expect(second.status).toBe(404);
    expect(await second.json()).toEqual({ error: "not_found" });
    await reader(first).cancel();
  });

  it("a ticket is good for 60 seconds", async () => {
    const { headers, h } = await setup();
    const secret = await newSecret(headers);
    const soon = await ticketFor(secret);
    const late = await ticketFor(secret);
    h.setNow(new Date(START.getTime() + 59_000));
    const ok = await openFeed(soon);
    expect(ok.status).toBe(200);
    await reader(ok).cancel();
    h.setNow(new Date(START.getTime() + 60_000));
    expect((await openFeed(late)).status).toBe(404);
  });

  it("a ticket from before a new link is 404", async () => {
    const { headers } = await setup();
    const ticket = await ticketFor(await newSecret(headers));
    await newSecret(headers);
    expect((await openFeed(ticket)).status).toBe(404);
  });

  it("a heartbeat after a quiet time", async () => {
    const { headers } = await setup({ heartbeatMs: 30 });
    const feed = reader(await openFeed(await ticketFor(await newSecret(headers))));
    const frames = await feed.frames(2);
    expect(frames.map((frame) => frame.event)).toEqual(["snapshot", "heartbeat"]);
    await feed.cancel();
  });

  it("at most 2 open feeds per streamer: a third closes the oldest", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const one = reader(await openFeed(await ticketFor(secret)));
    expect(await one.frames(1)).toHaveLength(1);
    const two = reader(await openFeed(await ticketFor(secret)));
    expect(await two.frames(1)).toHaveLength(1);
    const three = reader(await openFeed(await ticketFor(secret)));
    expect(await three.frames(1)).toHaveLength(1);
    expect(await one.ends()).toBe(true);
    expect(await two.ends(300)).toBe(false);
    expect(await three.ends(300)).toBe(false);
    await two.cancel();
    await three.cancel();
  });

  it("a closed feed frees its place", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const one = reader(await openFeed(await ticketFor(secret)));
    await one.frames(1);
    await one.cancel();
    const two = reader(await openFeed(await ticketFor(secret)));
    await two.frames(1);
    const three = reader(await openFeed(await ticketFor(secret)));
    await three.frames(1);
    expect(await two.ends(300)).toBe(false);
    await two.cancel();
    await three.cancel();
  });

  it("a new link closes the open feeds at once", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const one = reader(await openFeed(await ticketFor(secret)));
    const two = reader(await openFeed(await ticketFor(secret)));
    await one.frames(1);
    await two.frames(1);
    await newSecret(headers);
    expect(await one.ends()).toBe(true);
    expect(await two.ends()).toBe(true);
  });

  it("never logs the secret or a ticket", async () => {
    const lines: string[] = [];
    for (const name of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, name).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const ticket = await ticketFor(secret);
    const feed = reader(await openFeed(ticket));
    await feed.frames(1);
    await feed.cancel();
    const text = lines.join("\n");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(ticket);
  });
});

describe("the snapshot clips", () => {
  it("the clips of the last 10 minutes for this streamer, not played, oldest first", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    await seedClip({ madeAt: new Date(START.getTime() - 600_000) });
    const newer = await seedClip({ madeAt: new Date(START.getTime() - 1_000) });
    const older = await seedClip({ madeAt: new Date(START.getTime() - 300_000) });
    await seedClip({ receiver: "someone-else" });
    const feed = reader(await openFeed(await ticketFor(secret)));
    const [snapshot] = await feed.frames(1);
    expect(snapshot?.data).toMatchObject({ clips: [clipOf(older), clipOf(newer)] });
    await feed.cancel();
  });
});

describe("the voice event", () => {
  it("a voice_made for this streamer sends one voice event with the clip", async () => {
    const { headers, h } = await setup();
    const feed = reader(await openFeed(await ticketFor(await newSecret(headers))));
    expect(await feed.frames(1)).toHaveLength(1);
    const address = await seedClip({ madeAt: START });
    h.deps.events.emit({ type: "voice_made", drop: address, receivers: [STREAMER] });
    expect(await feed.frames(1)).toEqual([{ event: "voice", data: clipOf(address) }]);
    await feed.cancel();
  });

  it("a voice_made for others, or from a blocked sender, sends nothing", async () => {
    const { headers, h } = await setup();
    const secret = await newSecret(headers);
    await h.handle.db
      .update(streamOverlays)
      .set({ blocked: ["badchad"] })
      .where(eq(streamOverlays.xUserId, STREAMER));
    const feed = reader(await openFeed(await ticketFor(secret)));
    expect(await feed.frames(1)).toHaveLength(1);
    const others = await seedClip({ receiver: "someone-else", madeAt: START });
    h.deps.events.emit({ type: "voice_made", drop: others, receivers: ["someone-else"] });
    const blocked = await seedClip({ sender: "BadChad", madeAt: START });
    h.deps.events.emit({ type: "voice_made", drop: blocked, receivers: [STREAMER] });
    expect(await feed.frames(1, 400)).toEqual([]);
    const good = await seedClip({ madeAt: START });
    h.deps.events.emit({ type: "voice_made", drop: good, receivers: [STREAMER] });
    expect(await feed.frames(1)).toEqual([{ event: "voice", data: clipOf(good) }]);
    await feed.cancel();
  });

  it("a closed feed leaves no listener on the bus", async () => {
    const { headers, h } = await setup();
    const feed = reader(await openFeed(await ticketFor(await newSecret(headers))));
    await feed.frames(1);
    expect(h.deps.events.receiverListenerCount(STREAMER)).toBe(1);
    await feed.cancel();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(h.deps.events.receiverListenerCount(STREAMER)).toBe(0);
  });
});

describe("POST /api/overlay/played", () => {
  it("marks the clip played: the next snapshot leaves it out", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const done = await seedClip();
    const kept = await seedClip();
    const res = await played(JSON.stringify({ k: secret, drop: done }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await played(JSON.stringify({ k: secret, drop: done }))).status).toBe(200);
    const feed = reader(await openFeed(await ticketFor(secret)));
    const [snapshot] = await feed.frames(1);
    expect(snapshot?.data).toMatchObject({ clips: [clipOf(kept)] });
    await feed.cancel();
  });

  it("a wrong secret or a bad body is 404 not_found", async () => {
    const { headers } = await setup();
    const secret = await newSecret(headers);
    const drop = await seedClip();
    const bad = [
      JSON.stringify({ k: "A".repeat(43), drop }),
      JSON.stringify({ k: secret }),
      JSON.stringify({ k: secret, drop: 1 }),
      JSON.stringify({ k: secret, drop: "" }),
      JSON.stringify({ k: secret, drop: "x".repeat(200) }),
      JSON.stringify({ drop }),
      "not json",
    ];
    for (const body of bad) {
      const res = await played(body);
      expect(res.status, body.slice(0, 40)).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("an unknown drop answers 200 and stores nothing", async () => {
    const { headers, h } = await setup();
    const secret = await newSecret(headers);
    const res = await played(JSON.stringify({ k: secret, drop: "0xnotadrop" }));
    expect(res.status).toBe(200);
    expect(await h.handle.db.select().from(streamPlayed)).toEqual([]);
  });

  it("60 a minute per ip, wrong ones counted; the 61st is 429 rate_limited", async () => {
    await setup();
    const body = JSON.stringify({ k: "A".repeat(43), drop: "0x1" });
    for (let i = 0; i < 60; i += 1) {
      expect((await played(body)).status).toBe(404);
    }
    const over = await played(body);
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
  });

  it("the switch off is 404", async () => {
    await setup({ env: {} });
    const res = await played(JSON.stringify({ k: "A".repeat(43), drop: "0x1" }));
    expect(res.status).toBe(404);
  });
});

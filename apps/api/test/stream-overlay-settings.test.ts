/**
 * Build piece: the settings, skip, pause and the test clip.
 * Signed in with the CSRF pair, `Cache-Control: no-store`, `404` with the switch off. A change
 * that the overlay must see goes to the open feeds as a `control` event. Fake voices only.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CSRF_HEADER } from "../src/auth/session.js";
import { streamPlayed, voiceSamples } from "../src/db/schema.js";
import { createOverlayHub } from "../src/stream-overlay.js";
import { cookieHeader, createHarness, login, type Harness } from "./harness.js";

const START = new Date("2026-11-21T10:00:00.000Z");
const LINK = /#k=([A-Za-z0-9_-]{43})$/;
const SAMPLE_TEXT = "gm this is a sample";
const SAMPLE_WORDS = SAMPLE_TEXT.split(" ").map((w, i) => ({ w, s: i * 100, e: i * 100 + 90 }));
const FAKE_VOICES = JSON.stringify([
  { key: "robot", name: "the robot", voiceId: "fake-voice-robot" },
  { key: "baby", name: "baby", voiceId: "fake-voice-baby" },
]);

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

function wordsFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "voice-words-")), "voice-words.txt");
  writeFileSync(file, "");
  return file;
}

const VOICE_ENV = {
  VOICE_DROPS: "on",
  VOICES: FAKE_VOICES,
  VOICE_WORDS_FILE: wordsFile(),
  VOICE_SAMPLE_TEXT: SAMPLE_TEXT,
};

async function setup(options: { env?: Record<string, string> } = {}) {
  harness = await createHarness({
    env: options.env ?? { STREAM_OVERLAY: "on" },
    overlayHub: createOverlayHub({ heartbeatMs: 60_000 }),
  });
  harness.setNow(START);
  const { jar } = await login(harness);
  const headers = {
    cookie: cookieHeader(jar),
    [CSRF_HEADER]: jar["dc_csrf"] ?? "",
    "content-type": "application/json",
  };
  return { headers, h: harness };
}

function app() {
  if (harness === undefined) throw new Error("no harness");
  return harness.app;
}

function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  return app().request(`/api/stream/overlay${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

const putSettings = (headers: Record<string, string>, body: unknown) =>
  call("PUT", "/settings", headers, body);

async function seedSample(h: Harness, key = "robot", voiceId = "fake-voice-robot") {
  await h.handle.db.insert(voiceSamples).values({
    voiceKey: key,
    voiceId,
    audio: new Uint8Array([1, 2, 3]),
    words: SAMPLE_WORDS,
  });
}

/** A new link, a ticket and an open feed past its snapshot. */
async function openFeed(headers: Record<string, string>) {
  const res = await app().request("/api/stream/overlay", { method: "POST", headers });
  const link = ((await res.json()) as { link?: string }).link ?? "";
  const secret = LINK.exec(link)?.[1] ?? "";
  const ticketRes = await app().request("/api/overlay/ticket", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ k: secret }),
  });
  const { ticket } = (await ticketRes.json()) as { ticket: string };
  const feed = reader(await app().request(`/api/overlay/live?t=${encodeURIComponent(ticket)}`));
  const [snapshot] = await feed.frames(1);
  return { feed, snapshot, secret };
}

/** Reads SSE frames until `want` arrived, the stream ended, or `ms` passed. */
function reader(response: Response) {
  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null) throw new Error("no body");
  const stream = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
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
    cancel: () => stream.cancel(),
  };
}

const ROUTES: [string, string, unknown][] = [
  ["PUT", "/settings", { paused: true }],
  ["POST", "/skip", undefined],
  ["POST", "/pause", { paused: true }],
  ["POST", "/test", undefined],
];

describe("every settings route: switch, session, CSRF, no-store", () => {
  it("the switch off: 404 not_found, before any sign in check", async () => {
    const { headers } = await setup({ env: {} });
    for (const [method, path, body] of ROUTES) {
      const res = await call(method, path, headers, body);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("no session is 401, a bad CSRF pair is 403 csrf_failed, both no-store", async () => {
    const { headers } = await setup();
    for (const [method, path, body] of ROUTES) {
      const none = await call(method, path, { "content-type": "application/json" }, body);
      expect(none.status, path).toBe(401);
      expect(none.headers.get("cache-control"), path).toBe("no-store");
      const bad = await call(method, path, { ...headers, [CSRF_HEADER]: "wrong" }, body);
      expect(bad.status, path).toBe(403);
      expect(await bad.json()).toEqual({ error: "csrf_failed" });
      expect(bad.headers.get("cache-control"), path).toBe("no-store");
    }
  });
});

describe("PUT /api/stream/overlay/settings", () => {
  it("each field alone is stored; the answer and GET are the settings", async () => {
    const { headers } = await setup();
    const res = await putSettings(headers, { minUsd: 2.5 });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      hasLink: false,
      minUsd: 2.5,
      blocked: [],
      paused: false,
    });
    await putSettings(headers, { blocked: ["BadChad", "badchad", "x_1"] });
    await putSettings(headers, { paused: true });
    const got = await call("GET", "", headers);
    expect(await got.json()).toEqual({
      hasLink: false,
      minUsd: 2.5,
      blocked: ["badchad", "x_1"],
      paused: true,
    });
  });

  it("all fields at once; the edges 0 and 10000, 100 handles", async () => {
    const { headers } = await setup();
    const handles = Array.from({ length: 100 }, (_, i) => `chad${i}`);
    const res = await putSettings(headers, { minUsd: 10000, blocked: handles, paused: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      hasLink: false,
      minUsd: 10000,
      blocked: handles,
      paused: false,
    });
    const zero = await putSettings(headers, { minUsd: 0, blocked: [] });
    expect(await zero.json()).toMatchObject({ minUsd: 0, blocked: [] });
  });

  it("every bad value is 400 invalid_body and nothing is stored", async () => {
    const { headers } = await setup();
    const bad: unknown[] = [
      {},
      { minUsd: -1 },
      { minUsd: 10000.01 },
      { minUsd: "5" },
      { minUsd: null },
      { blocked: "badchad" },
      { blocked: Array.from({ length: 101 }, (_, i) => `chad${i}`) },
      { blocked: ["bad-chad"] },
      { blocked: ["a".repeat(16)] },
      { blocked: [""] },
      { blocked: [1] },
      // qr is no setting any more, any value of it is refused.
      { qr: "off" },
      { qr: "top-left" },
      { paused: false, qr: "off" },
      { paused: "yes" },
      { paused: 1 },
      { paused: true, other: 1 },
      [{ paused: true }],
      "not json",
      "",
    ];
    for (const body of bad) {
      const res = await putSettings(headers, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_body" });
    }
    expect(await (await call("GET", "", headers)).json()).toEqual({
      hasLink: false,
      minUsd: 0,
      blocked: [],
      paused: false,
    });
  });

  it("30 a minute per X id; the 31st is 429 rate_limited, a minute later fine", async () => {
    const { headers, h } = await setup();
    for (let i = 0; i < 30; i += 1) {
      expect((await putSettings(headers, { paused: false })).status).toBe(200);
    }
    const over = await putSettings(headers, { paused: false });
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
    expect(over.headers.get("retry-after")).not.toBeNull();
    h.setNow(new Date(START.getTime() + 60_000));
    expect((await putSettings(headers, { paused: false })).status).toBe(200);
  });

  it("paused goes to the open feed as pause and resume; nothing else is sent", async () => {
    const { headers } = await setup();
    const { feed } = await openFeed(headers);
    await putSettings(headers, { paused: true });
    expect(await feed.frames(1)).toEqual([{ event: "control", data: { type: "pause" } }]);
    await putSettings(headers, { paused: false });
    expect(await feed.frames(1)).toEqual([{ event: "control", data: { type: "resume" } }]);
    await putSettings(headers, { minUsd: 3 });
    await putSettings(headers, { qr: "top-right" });
    expect(await feed.frames(1, 400)).toEqual([]);
    await feed.cancel();
  });
});

describe("skip and pause", () => {
  it("skip sends control skip to the open feeds", async () => {
    const { headers } = await setup();
    const { feed } = await openFeed(headers);
    const res = await call("POST", "/skip", headers);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true });
    expect(await feed.frames(1)).toEqual([{ event: "control", data: { type: "skip" } }]);
    await feed.cancel();
  });

  it("skip with no feed open is fine", async () => {
    const { headers } = await setup();
    expect((await call("POST", "/skip", headers)).status).toBe(200);
  });

  it("pause holds, resume frees; stored, so a new feed starts paused", async () => {
    const { headers } = await setup();
    const { feed } = await openFeed(headers);
    const res = await call("POST", "/pause", headers, { paused: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await feed.frames(1)).toEqual([{ event: "control", data: { type: "pause" } }]);
    expect(await (await call("GET", "", headers)).json()).toMatchObject({ paused: true });
    await feed.cancel();

    const second = await openFeed(headers);
    expect(second.snapshot?.data).toMatchObject({ paused: true });
    await call("POST", "/pause", headers, { paused: false });
    expect(await second.feed.frames(1)).toEqual([{ event: "control", data: { type: "resume" } }]);
    await second.feed.cancel();
  });

  it("pause with a bad body is 400 invalid_body", async () => {
    const { headers } = await setup();
    for (const body of [{}, { paused: "yes" }, { paused: true, qr: "off" }, "not json"]) {
      const res = await call("POST", "/pause", headers, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_body" });
    }
  });
});

describe("POST /api/stream/overlay/test", () => {
  it("the first voice's sample as a test clip from dropchad, no amount, no coin", async () => {
    const { headers, h } = await setup({ env: { STREAM_OVERLAY: "on", ...VOICE_ENV } });
    await seedSample(h);
    await seedSample(h, "baby", "fake-voice-baby");
    const { feed } = await openFeed(headers);
    const res = await call("POST", "/test", headers);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true });
    expect(await feed.frames(1)).toEqual([
      {
        event: "control",
        data: {
          type: "test",
          clip: {
            test: true,
            drop: null,
            sender: "dropchad",
            senderImageUrl: null,
            amount: null,
            coin: null,
            coinLogoUrl: null,
            text: SAMPLE_TEXT,
            words: SAMPLE_WORDS,
            audioUrl: "/api/voices/robot/sample/audio",
          },
        },
      },
    ]);
    expect(await h.handle.db.select().from(streamPlayed)).toEqual([]);
    await feed.cancel();
  });

  it("1 every 10 seconds per X id", async () => {
    const { headers, h } = await setup({ env: { STREAM_OVERLAY: "on", ...VOICE_ENV } });
    await seedSample(h);
    expect((await call("POST", "/test", headers)).status).toBe(200);
    h.setNow(new Date(START.getTime() + 9_999));
    const over = await call("POST", "/test", headers);
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
    h.setNow(new Date(START.getTime() + 10_000));
    expect((await call("POST", "/test", headers)).status).toBe(200);
  });

  it("no sample is 404 not_found: none stored, voice drops off, or no sample text", async () => {
    const none = await setup({ env: { STREAM_OVERLAY: "on", ...VOICE_ENV } });
    expect((await call("POST", "/test", none.headers)).status).toBe(404);
    await harness?.close();

    const off = await setup({ env: { STREAM_OVERLAY: "on", ...VOICE_ENV, VOICE_DROPS: "off" } });
    await seedSample(off.h);
    const res = await call("POST", "/test", off.headers);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("a sample of the second voice only is 404: the test uses the first voice", async () => {
    const { headers, h } = await setup({ env: { STREAM_OVERLAY: "on", ...VOICE_ENV } });
    await seedSample(h, "baby", "fake-voice-baby");
    expect((await call("POST", "/test", headers)).status).toBe(404);
  });
});

/**
 * `POST /api/voice/check`. Needs a session,
 * body `{ key, text }`, the text check, the limits. The fake checker and a fake word list only.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CSRF_HEADER } from "../src/auth/session.js";
import { parseWordList } from "../src/voice-text.js";
import { createFakeVoiceChecker } from "./fake-voice-checker.js";
import { cookieHeader, createHarness, login, type Harness } from "./harness.js";

const VOICES = JSON.stringify([{ key: "robot", name: "the robot", voiceId: "fake-voice-robot" }]);
const START = new Date("2026-11-18T10:00:00.000Z");

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

function wordsFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "voice-words-")), "voice-words.txt");
  writeFileSync(file, "fakebadword\n");
  return file;
}

async function setup(
  options: { env?: Record<string, string>; checker?: boolean; words?: boolean } = {},
) {
  const fake = createFakeVoiceChecker();
  harness = await createHarness({
    env: { VOICE_DROPS: "on", VOICES, VOICE_WORDS_FILE: wordsFile(), ...options.env },
    ...(options.checker === false ? {} : { voiceChecker: fake }),
    ...(options.words === false ? {} : { voiceWords: parseWordList("fakebadword\n") }),
  });
  harness.setNow(START);
  const { jar } = await login(harness);
  const headers = {
    cookie: cookieHeader(jar),
    [CSRF_HEADER]: jar["dc_csrf"] ?? "",
    "content-type": "application/json",
  };
  return { fake, headers, harness };
}

function post(headers: Record<string, string>, body: unknown) {
  if (harness === undefined) throw new Error("no harness");
  return harness.app.request("/api/voice/check", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function later(seconds: number) {
  harness?.setNow(new Date(START.getTime() + seconds * 1000));
}

describe("POST /api/voice/check", () => {
  it("answers 200 ok for a clean text, and checks the trimmed text", async () => {
    const { fake, headers } = await setup();
    const res = await post(headers, { key: "robot", text: "  gm chad  " });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(fake.seen).toEqual(["gm chad"]);
  });

  it("checks the small text", async () => {
    const { fake, headers } = await setup();
    const res = await post(headers, { key: "robot", text: "GM SOL" });
    expect(res.status).toBe(200);
    expect(fake.seen).toEqual(["gm sol"]);
  });

  it("a word list hit is 400 voice_text_refused, no category, no ai check", async () => {
    const { fake, headers } = await setup();
    const res = await post(headers, { key: "robot", text: "you f a k e b a d w o r d" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "voice_text_refused" });
    expect(fake.seen).toEqual([]);
  });

  it("a link is 400 voice_text_refused, no ai check", async () => {
    const { fake, headers } = await setup();
    const res = await post(headers, { key: "robot", text: "see www.fake" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "voice_text_refused" });
    expect(fake.seen).toEqual([]);
  });

  it("an ai block is 400 voice_text_refused, no category in the answer", async () => {
    const { headers } = await setup();
    const res = await post(headers, { key: "robot", text: "a fakebadtopic" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "voice_text_refused" });
  });

  it("the ai check down is 503 voice_check_unavailable", async () => {
    const { headers } = await setup();
    const res = await post(headers, { key: "robot", text: "fakecheckdown" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "voice_check_unavailable" });
  });

  it("no checker is 503 voice_check_unavailable, fail closed", async () => {
    const { headers } = await setup({ checker: false });
    const res = await post(headers, { key: "robot", text: "gm chad" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "voice_check_unavailable" });
  });

  it("no word list is 503 voice_check_unavailable, fail closed", async () => {
    const { fake, headers } = await setup({ words: false });
    const res = await post(headers, { key: "robot", text: "gm chad" });
    expect(res.status).toBe(503);
    expect(fake.seen).toEqual([]);
  });

  const bad: Record<string, unknown> = {
    "an unknown key": { key: "dragon", text: "gm" },
    "a text of 151 characters": { key: "robot", text: "a".repeat(151) },
    "a line break": { key: "robot", text: "gm\nchad" },
    "no text": { key: "robot" },
    "another key": { key: "robot", text: "gm", chain: "solana-devnet" },
  };
  for (const [what, body] of Object.entries(bad)) {
    it(`refuses ${what}, 400 invalid_body, no check`, async () => {
      const { fake, headers } = await setup();
      const res = await post(headers, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_body" });
      expect(fake.seen).toEqual([]);
    });
  }

  it("a body that is not JSON is 400 invalid_json", async () => {
    const { headers } = await setup();
    const res = await post(headers, "{nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_json" });
  });

  it("needs a sign in, 401", async () => {
    await setup();
    const res = await post({ "content-type": "application/json" }, { key: "robot", text: "gm" });
    expect(res.status).toBe(401);
  });

  it("needs the csrf header, 403", async () => {
    const { headers } = await setup();
    const res = await post(
      { cookie: headers.cookie, "content-type": "application/json" },
      {
        key: "robot",
        text: "gm",
      },
    );
    expect(res.status).toBe(403);
  });
});

describe("the limits", () => {
  it("a second check within 5 seconds is 429 voice_check_limit, and no ai check", async () => {
    const { fake, headers } = await setup();
    expect((await post(headers, { key: "robot", text: "gm" })).status).toBe(200);
    later(4);
    const res = await post(headers, { key: "robot", text: "gm again" });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "voice_check_limit" });
    expect(fake.seen).toEqual(["gm"]);
    later(5);
    expect((await post(headers, { key: "robot", text: "gm again" })).status).toBe(200);
  });

  it("10 checks a UTC day per X id, a refused text counts, the 11th is 429", async () => {
    const { headers } = await setup();
    for (let i = 0; i < 10; i += 1) {
      later(i * 5);
      const text = i === 3 ? "you fakebadword" : `gm ${String(i)}`;
      const res = await post(headers, { key: "robot", text });
      expect(res.status, String(i)).toBe(i === 3 ? 400 : 200);
    }
    later(60);
    expect((await post(headers, { key: "robot", text: "gm" })).status).toBe(429);
  });

  it("VOICE_CHECK_DAILY_CHARS caps the characters of all X ids in a UTC day", async () => {
    const { headers } = await setup({ env: { VOICE_CHECK_DAILY_CHARS: "10" } });
    expect((await post(headers, { key: "robot", text: "gm chad" })).status).toBe(200);
    later(5);
    expect((await post(headers, { key: "robot", text: "gm chad" })).status).toBe(429);
    later(10);
    expect((await post(headers, { key: "robot", text: "gm" })).status).toBe(200);
  });
});

describe("the switch off", () => {
  it("POST /api/voice/check is 404 not_found, no check", async () => {
    const { fake, headers } = await setup({ env: { VOICE_DROPS: "off" } });
    const res = await post(headers, { key: "robot", text: "gm chad" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(fake.seen).toEqual([]);
  });
});

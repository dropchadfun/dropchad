/**
 * 3, 4 and 11, build piece V5: the voice inside `POST /api/drops`.
 * - switch off: a `voice` field is `400 invalid_body`; without it the create is as before
 * - switch on: `voice: { key, text }` on a handle drop only; the text check after the body
 *   checks, before the X lookup and the on chain create; a refused text refuses the create
 * - a created drop with a voice gets one `voice_clips` row, `waiting`, with the text
 * The fake checker and a fake word list only.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CSRF_HEADER } from "../src/auth/session.js";
import { singleAdapter } from "../src/chain/adapter.js";
import { drops, voiceClips } from "../src/db/schema.js";
import { parseWordList } from "../src/voice-text.js";
import { createFakeChain, evmAdapterFor, type FakeChain } from "./fake-chain.js";
import { createFakeVoiceChecker } from "./fake-voice-checker.js";
import { cookieHeader, createHarness, login, type Harness } from "./harness.js";
import { TEST_BINDER_ENV } from "./test-binders.js";

const REFUND = "0xdddddDDddDdDdddddDdDdDDdDDdDddDdDdDdddDD";
const A = "0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa";
const ALICE = { id: "44196397", username: "alice", name: "alice" };
/** The signed in user of the harness X stub. */
const SELF = { id: "1234567890", username: "dropchadfun", name: "dropchad" };
const VOICES = JSON.stringify([{ key: "robot", name: "the robot", voiceId: "fake-voice-robot" }]);

let harness: Harness;
let chain: FakeChain;
let fake: ReturnType<typeof createFakeVoiceChecker>;

afterEach(async () => {
  await harness.close();
});

function wordsFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "voice-words-")), "voice-words.txt");
  writeFileSync(file, "fakebadword\n");
  return file;
}

async function signedIn(voice: "on" | "off"): Promise<Record<string, string>> {
  chain = createFakeChain();
  fake = createFakeVoiceChecker();
  const adapter = { ...evmAdapterFor(chain), handleModeReady: () => Promise.resolve(true) };
  harness = await createHarness({
    writeSides: singleAdapter(adapter),
    env: {
      X_BEARER_TOKEN: "test-bearer",
      ...TEST_BINDER_ENV,
      VOICE_DROPS: voice,
      VOICES,
      ...(voice === "on" ? { VOICE_WORDS_FILE: wordsFile() } : {}),
    },
    xLookup: [ALICE, SELF],
    voiceChecker: fake,
    voiceWords: parseWordList("fakebadword\n"),
  });
  const { jar } = await login(harness);
  return {
    cookie: cookieHeader(jar),
    [CSRF_HEADER]: jar["dc_csrf"] ?? "",
    "content-type": "application/json",
  };
}

const post = (headers: Record<string, string>, body: unknown) =>
  harness.app.request("/api/drops", { method: "POST", headers, body: JSON.stringify(body) });

const handleBody = (extra: Record<string, unknown> = {}) => ({
  mode: "handle",
  handles: [{ handle: "alice", amount: "10000000000000", xUserId: ALICE.id }],
  refundRecipient: REFUND,
  ...extra,
});

const multisendBody = (extra: Record<string, unknown> = {}) => ({
  mode: "address",
  receivers: [{ address: A, amount: "10000000000000" }],
  refundRecipient: REFUND,
  ...extra,
});

/** X lookups made by the create, never the login. */
const lookups = () => harness.x.calls.filter((call) => call.url.includes("/2/users/by"));

/** Nothing was written, nothing went to the chain, no X lookup. */
async function nothingCreated(): Promise<void> {
  expect(await harness.deps.db.select().from(drops)).toHaveLength(0);
  expect(await harness.deps.db.select().from(voiceClips)).toHaveLength(0);
  expect(chain.creates).toHaveLength(0);
  expect(lookups()).toHaveLength(0);
}

describe("the switch off", () => {
  it("a create without a voice works as before, no voice row, no check", async () => {
    const headers = await signedIn("off");
    const res = await post(headers, handleBody());
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await harness.deps.db.select().from(drops)).toHaveLength(1);
    expect(await harness.deps.db.select().from(voiceClips)).toHaveLength(0);
    expect(fake.seen).toEqual([]);
  });

  it("a voice field is 400 invalid_body, nothing created, no check", async () => {
    const headers = await signedIn("off");
    const res = await post(headers, handleBody({ voice: { key: "robot", text: "gm chad" } }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_body" });
    await nothingCreated();
    expect(fake.seen).toEqual([]);
  });
});

describe("the switch on", () => {
  it("stores one waiting voice row with the trimmed text, the key and the sender", async () => {
    const headers = await signedIn("on");
    const res = await post(headers, handleBody({ voice: { key: "robot", text: "  gm chad  " } }));
    expect(res.status, await res.clone().text()).toBe(201);
    const [drop] = await harness.deps.db.select().from(drops);
    const rows = await harness.deps.db.select().from(voiceClips);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      dropAddress: drop?.address,
      chainKey: drop?.chainKey,
      xId: SELF.id,
      voiceKey: "robot",
      text: "gm chad",
      state: "waiting",
      tries: 0,
      audio: null,
      words: null,
      madeAt: null,
      deleteAt: null,
    });
    expect(fake.seen).toEqual(["gm chad"]);
  });

  it("a caller who skips our page gets the small text checked and stored", async () => {
    const headers = await signedIn("on");
    const res = await post(headers, handleBody({ voice: { key: "robot", text: "Send SOL Chad" } }));
    expect(res.status, await res.clone().text()).toBe(201);
    const rows = await harness.deps.db.select().from(voiceClips);
    expect(rows[0]?.text).toBe("send sol chad");
    expect(fake.seen).toEqual(["send sol chad"]);
  });

  it("a create without a voice has no voice row and no check", async () => {
    const headers = await signedIn("on");
    expect((await post(headers, handleBody())).status).toBe(201);
    expect(await harness.deps.db.select().from(voiceClips)).toHaveLength(0);
    expect(fake.seen).toEqual([]);
  });

  it("a voice on a multisend is 400 invalid_body, nothing created, no check", async () => {
    const headers = await signedIn("on");
    const res = await post(headers, multisendBody({ voice: { key: "robot", text: "gm" } }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_body" });
    await nothingCreated();
    expect(fake.seen).toEqual([]);
  });

  const bad: Record<string, unknown> = {
    "an unknown key": { key: "dragon", text: "gm" },
    "a text of 151 characters": { key: "robot", text: "a".repeat(151) },
    "a line break": { key: "robot", text: "gm\nchad" },
    "another key": { key: "robot", text: "gm", voiceId: "fake-voice-robot" },
    "a string": "gm chad",
  };
  for (const [what, voice] of Object.entries(bad)) {
    it(`refuses ${what}, 400 invalid_body, nothing created, no check`, async () => {
      const headers = await signedIn("on");
      const res = await post(headers, handleBody({ voice }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_body" });
      await nothingCreated();
      expect(fake.seen).toEqual([]);
    });
  }

  it("a word list hit refuses the create, 400 voice_text_refused, before the X lookup", async () => {
    const headers = await signedIn("on");
    const res = await post(
      headers,
      handleBody({ voice: { key: "robot", text: "you f.a.k.e.b.a.d.w.o.r.d" } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "voice_text_refused" });
    await nothingCreated();
    expect(fake.seen).toEqual([]);
  });

  it("a link refuses the create, 400 voice_text_refused", async () => {
    const headers = await signedIn("on");
    const res = await post(headers, handleBody({ voice: { key: "robot", text: "fakesite.io" } }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "voice_text_refused" });
    await nothingCreated();
  });

  it("an ai block refuses the create, 400 voice_text_refused, before the X lookup", async () => {
    const headers = await signedIn("on");
    const res = await post(
      headers,
      handleBody({ voice: { key: "robot", text: "a fakebadtopic" } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "voice_text_refused" });
    await nothingCreated();
  });

  it("the ai check down stops the create, 503 voice_check_unavailable", async () => {
    const headers = await signedIn("on");
    const res = await post(headers, handleBody({ voice: { key: "robot", text: "fakecheckdown" } }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "voice_check_unavailable" });
    await nothingCreated();
  });
});

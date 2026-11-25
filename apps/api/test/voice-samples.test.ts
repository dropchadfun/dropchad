/**
 * Build piece V7: the samples, made once per voice at start and
 * stored in `voice_samples`, made again on a new `voiceId` or words that do not spell
 * `VOICE_SAMPLE_TEXT`, and the two sample routes. The fake speaker only: no key, no network.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { loadConfig, redactedConfig } from "../src/config.js";
import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { voiceSamples } from "../src/db/schema.js";
import {
  makeVoiceSamples,
  sampleWordsSpell,
  voiceAudioType,
  voiceSamplesAtStart,
} from "../src/voice-samples.js";
import type { VoiceSpeaker, VoiceSpeechResult } from "../src/voice-speech.js";
import type { Voice } from "../src/voices.js";
import { createFakeVoiceSpeaker, FAKE_AUDIO } from "./fake-voice-speaker.js";
import { createHarness, TEST_ENV, type Harness } from "./harness.js";

const SAMPLE = "gm chad, fake sample line";
const ROBOT: Voice = { key: "robot", name: "the robot", voiceId: "fake-voice-robot" };
const BABY: Voice = { key: "baby", name: "baby", voiceId: "fake-voice-baby" };
const VOICES_ENV = JSON.stringify([ROBOT, BABY]);

let handle: DatabaseHandle | undefined;
let harness: Harness | undefined;

afterEach(async () => {
  await handle?.close();
  handle = undefined;
  await harness?.close();
  harness = undefined;
});

async function db() {
  handle = await openAndMigrate("memory://");
  return handle.db;
}

function wordsFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "voice-words-")), "voice-words.txt");
  writeFileSync(file, "");
  return file;
}

/** A speaker that answers like the fake but fails for one voice id. */
function failingFor(voiceId: string): VoiceSpeaker & { seen: string[] } {
  const fake = createFakeVoiceSpeaker();
  const seen: string[] = [];
  return {
    seen,
    speak(id: string, text: string): Promise<VoiceSpeechResult> {
      seen.push(id);
      return id === voiceId ? Promise.resolve({ kind: "failed" }) : fake.speak(id, text);
    },
  };
}

describe("VOICE_SAMPLE_TEXT in config", () => {
  it("unset or empty means no samples", () => {
    expect(loadConfig(TEST_ENV).voiceSampleText).toBeNull();
    expect(loadConfig({ ...TEST_ENV, VOICE_SAMPLE_TEXT: "" }).voiceSampleText).toBeNull();
    expect(redactedConfig(loadConfig(TEST_ENV)).VOICE_SAMPLE_TEXT).toBe("<unset>");
  });

  it("when set, follows the voice text rules: trimmed and NFC", () => {
    const config = loadConfig({ ...TEST_ENV, VOICE_SAMPLE_TEXT: "  gm   chad  " });
    expect(config.voiceSampleText).toBe("gm   chad");
    // made small letters at start like every voice text.
    expect(loadConfig({ ...TEST_ENV, VOICE_SAMPLE_TEXT: "GM Chad" }).voiceSampleText).toBe(
      "gm chad",
    );
    const nfd = "cafe\u0301";
    expect(loadConfig({ ...TEST_ENV, VOICE_SAMPLE_TEXT: nfd }).voiceSampleText).toBe("caf\u00e9");
    expect(redactedConfig(config).VOICE_SAMPLE_TEXT).toBe("<set>");
  });

  it("stops the api at start when it breaks the text rules", () => {
    for (const bad of ["x".repeat(151), "gm\nchad", "gm\u0007chad", "   "]) {
      expect(() => loadConfig({ ...TEST_ENV, VOICE_SAMPLE_TEXT: bad })).toThrow(
        /VOICE_SAMPLE_TEXT/,
      );
    }
    expect(loadConfig({ ...TEST_ENV, VOICE_SAMPLE_TEXT: "x".repeat(150) }).voiceSampleText).toBe(
      "x".repeat(150),
    );
  });

  for (const path of [
    join(__dirname, "..", ".env.example"),
    join(__dirname, "..", "..", "..", ".env.example"),
  ]) {
    it(`${path.includes(join("apps", "api")) ? "apps/api/" : ""}.env.example names it, empty`, () => {
      expect(readFileSync(path, "utf8")).toMatch(/^VOICE_SAMPLE_TEXT=$/m);
    });
  }
});

describe("spell", () => {
  const words = [
    { w: "gm", s: 0, e: 100 },
    { w: "chad", s: 150, e: 350 },
  ];

  it("is the words joined with one space against the text with white space runs made one", () => {
    expect(sampleWordsSpell(words, "gm chad")).toBe(true);
    expect(sampleWordsSpell(words, "gm   chad")).toBe(true);
  });

  it("is false for another text, another order, a missing word or no words", () => {
    expect(sampleWordsSpell(words, "gm chat")).toBe(false);
    expect(sampleWordsSpell(words, "chad gm")).toBe(false);
    expect(sampleWordsSpell(words, "gm chad ser")).toBe(false);
    expect(sampleWordsSpell(words, "gmchad")).toBe(false);
    expect(sampleWordsSpell([], "gm chad")).toBe(false);
  });
});

describe("the audio type", () => {
  it("is audio/mpeg for an mp3_ format", () => {
    expect(voiceAudioType("mp3_22050_32")).toBe("audio/mpeg");
    expect(voiceAudioType("mp3_44100_128")).toBe("audio/mpeg");
  });

  it("is application/octet-stream for any other format", () => {
    expect(voiceAudioType("pcm_16000")).toBe("application/octet-stream");
  });
});

describe("making the samples", () => {
  it("makes each voice in list order, one call at a time, and stores it", async () => {
    const database = await db();
    const fake = createFakeVoiceSpeaker();
    let running = 0;
    let most = 0;
    const speaker: VoiceSpeaker = {
      async speak(voiceId, text) {
        running++;
        most = Math.max(most, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return fake.speak(voiceId, text);
      },
    };
    const summary = await makeVoiceSamples({
      db: database,
      voices: [ROBOT, BABY],
      sampleText: SAMPLE,
      speaker,
    });
    expect(summary).toEqual({ made: ["robot", "baby"], kept: [], failed: [] });
    expect(fake.seen).toEqual([
      { voiceId: ROBOT.voiceId, text: SAMPLE },
      { voiceId: BABY.voiceId, text: SAMPLE },
    ]);
    expect(most).toBe(1);
    const rows = await database.select().from(voiceSamples).orderBy(voiceSamples.voiceKey);
    expect(rows.map((r) => [r.voiceKey, r.voiceId])).toEqual([
      ["baby", BABY.voiceId],
      ["robot", ROBOT.voiceId],
    ]);
    expect([...rows[1]!.audio]).toEqual([...FAKE_AUDIO]);
    expect(sampleWordsSpell(rows[1]!.words, SAMPLE)).toBe(true);
  });

  it("makes nothing again on the next start when nothing changed", async () => {
    const database = await db();
    await makeVoiceSamples({
      db: database,
      voices: [ROBOT, BABY],
      sampleText: SAMPLE,
      speaker: createFakeVoiceSpeaker(),
    });
    const again = createFakeVoiceSpeaker();
    const summary = await makeVoiceSamples({
      db: database,
      voices: [ROBOT, BABY],
      sampleText: SAMPLE,
      speaker: again,
    });
    expect(summary).toEqual({ made: [], kept: ["robot", "baby"], failed: [] });
    expect(again.seen).toEqual([]);
  });

  it("makes a voice again when its voiceId changed, only that voice", async () => {
    const database = await db();
    await makeVoiceSamples({
      db: database,
      voices: [ROBOT, BABY],
      sampleText: SAMPLE,
      speaker: createFakeVoiceSpeaker(),
    });
    const newRobot = { ...ROBOT, voiceId: "fake-voice-robot-2" };
    const again = createFakeVoiceSpeaker();
    const summary = await makeVoiceSamples({
      db: database,
      voices: [newRobot, BABY],
      sampleText: SAMPLE,
      speaker: again,
    });
    expect(summary).toEqual({ made: ["robot"], kept: ["baby"], failed: [] });
    expect(again.seen).toEqual([{ voiceId: "fake-voice-robot-2", text: SAMPLE }]);
    const [row] = await database
      .select()
      .from(voiceSamples)
      .where(eq(voiceSamples.voiceKey, "robot"));
    expect(row?.voiceId).toBe("fake-voice-robot-2");
  });

  it("makes every voice again when the stored words do not spell the sample text", async () => {
    const database = await db();
    await makeVoiceSamples({
      db: database,
      voices: [ROBOT, BABY],
      sampleText: SAMPLE,
      speaker: createFakeVoiceSpeaker(),
    });
    const again = createFakeVoiceSpeaker();
    const summary = await makeVoiceSamples({
      db: database,
      voices: [ROBOT, BABY],
      sampleText: "a new fake sample line",
      speaker: again,
    });
    expect(summary).toEqual({ made: ["robot", "baby"], kept: [], failed: [] });
    const rows = await database.select().from(voiceSamples);
    for (const row of rows) {
      expect(sampleWordsSpell(row.words, "a new fake sample line")).toBe(true);
    }
  });

  it("a fail stores nothing, keeps the older row and goes on with the next voice", async () => {
    const database = await db();
    await makeVoiceSamples({
      db: database,
      voices: [ROBOT],
      sampleText: SAMPLE,
      speaker: createFakeVoiceSpeaker(),
    });
    const [before] = await database.select().from(voiceSamples);
    const newRobot = { ...ROBOT, voiceId: "fake-voice-robot-2" };
    const speaker = failingFor("fake-voice-robot-2");
    const summary = await makeVoiceSamples({
      db: database,
      voices: [newRobot, BABY],
      sampleText: SAMPLE,
      speaker,
    });
    expect(summary).toEqual({ made: ["baby"], kept: [], failed: ["robot"] });
    expect(speaker.seen).toEqual(["fake-voice-robot-2", BABY.voiceId]);
    const [robot] = await database
      .select()
      .from(voiceSamples)
      .where(eq(voiceSamples.voiceKey, "robot"));
    expect(robot).toEqual(before);
  });

  it("a speaker that throws counts as a fail and the pass goes on", async () => {
    const database = await db();
    const fake = createFakeVoiceSpeaker();
    const speaker: VoiceSpeaker = {
      speak(voiceId, text) {
        if (voiceId === ROBOT.voiceId) return Promise.reject(new Error("boom"));
        return fake.speak(voiceId, text);
      },
    };
    const summary = await makeVoiceSamples({
      db: database,
      voices: [ROBOT, BABY],
      sampleText: SAMPLE,
      speaker,
    });
    expect(summary).toEqual({ made: ["baby"], kept: [], failed: ["robot"] });
  });
});

describe("the pass at start", () => {
  function config(env: Record<string, string>) {
    return loadConfig({
      ...TEST_ENV,
      VOICE_DROPS: "on",
      VOICES: VOICES_ENV,
      VOICE_WORDS_FILE: wordsFile(),
      VOICE_SAMPLE_TEXT: SAMPLE,
      ...env,
    });
  }

  it("does nothing while the switch is off or the sample text is empty", async () => {
    const database = await db();
    const speaker = createFakeVoiceSpeaker();
    expect(
      voiceSamplesAtStart({ config: config({ VOICE_DROPS: "off" }), db: database, speaker }),
    ).toBeNull();
    expect(
      voiceSamplesAtStart({ config: config({ VOICE_SAMPLE_TEXT: "" }), db: database, speaker }),
    ).toBeNull();
    expect(speaker.seen).toEqual([]);
  });

  it("starts the pass without waiting for it", async () => {
    const database = await db();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeVoiceSpeaker();
    const speaker: VoiceSpeaker = {
      async speak(voiceId, text) {
        await gate;
        return fake.speak(voiceId, text);
      },
    };
    const pass = voiceSamplesAtStart({ config: config({}), db: database, speaker });
    expect(pass).not.toBeNull();
    expect(await database.select().from(voiceSamples)).toEqual([]);
    release();
    expect(await pass).toEqual({ made: ["robot", "baby"], kept: [], failed: [] });
  });
});

describe("the sample routes", () => {
  async function setup(env: Record<string, string> = {}, voices: Voice[] = [ROBOT, BABY]) {
    harness = await createHarness({
      env: {
        VOICE_DROPS: "on",
        VOICES: JSON.stringify(voices),
        VOICE_WORDS_FILE: wordsFile(),
        VOICE_SAMPLE_TEXT: SAMPLE,
        ...env,
      },
    });
    return harness;
  }

  async function store(h: Harness, voices: Voice[], text = SAMPLE) {
    await makeVoiceSamples({
      db: h.handle.db,
      voices,
      sampleText: text,
      speaker: createFakeVoiceSpeaker(),
    });
  }

  it("GET /api/voices/:key/sample sends { name, text, words }, no sign in", async () => {
    const h = await setup();
    await store(h, [ROBOT, BABY]);
    const response = await h.app.request("/api/voices/robot/sample");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["name", "text", "words"]);
    expect(body.name).toBe("the robot");
    expect(body.text).toBe(SAMPLE);
    expect(sampleWordsSpell(body.words as never, SAMPLE)).toBe(true);
    expect(JSON.stringify(body)).not.toContain(ROBOT.voiceId);
  });

  it("GET /api/voices/:key/sample/audio sends the bytes with the clip audio headers", async () => {
    const h = await setup();
    await store(h, [ROBOT]);
    const response = await h.app.request("/api/voices/robot/sample/audio");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...FAKE_AUDIO]);
  });

  async function both(h: Harness, key: string): Promise<[number, unknown, number, unknown]> {
    const a = await h.app.request(`/api/voices/${key}/sample`);
    const b = await h.app.request(`/api/voices/${key}/sample/audio`);
    return [a.status, await a.json(), b.status, await b.json()];
  }

  const NOT_FOUND = [404, { error: "not_found" }, 404, { error: "not_found" }];

  it("both answer 404 not_found while the switch is off, a stored sample too", async () => {
    const h = await setup({ VOICE_DROPS: "off" });
    await store(h, [ROBOT]);
    expect(await both(h, "robot")).toEqual(NOT_FOUND);
  });

  it("both answer 404 not_found for a key not in VOICES", async () => {
    const h = await setup();
    await store(h, [ROBOT, { key: "gone", name: "gone", voiceId: "fake-voice-gone" }]);
    expect(await both(h, "gone")).toEqual(NOT_FOUND);
    expect(await both(h, "ROBOT")).toEqual(NOT_FOUND);
  });

  it("both answer 404 not_found while VOICE_SAMPLE_TEXT is empty", async () => {
    const h = await setup({ VOICE_SAMPLE_TEXT: "" });
    await store(h, [ROBOT]);
    expect(await both(h, "robot")).toEqual(NOT_FOUND);
  });

  it("both answer 404 not_found when no sample is stored", async () => {
    const h = await setup();
    expect(await both(h, "robot")).toEqual(NOT_FOUND);
  });

  it("both answer 404 not_found for a sample of an older voiceId", async () => {
    const h = await setup({}, [{ ...ROBOT, voiceId: "fake-voice-robot-2" }]);
    await store(h, [ROBOT]);
    expect(await both(h, "robot")).toEqual(NOT_FOUND);
  });

  it("both answer 404 not_found when the stored words do not spell the sample text", async () => {
    const h = await setup({ VOICE_SAMPLE_TEXT: "a new fake sample line" });
    await store(h, [ROBOT], SAMPLE);
    expect(await both(h, "robot")).toEqual(NOT_FOUND);
  });

  it("each route allows 60 a minute per ip, then 429", async () => {
    const h = await setup();
    await store(h, [ROBOT]);
    for (let i = 0; i < 60; i++) {
      expect((await h.app.request("/api/voices/robot/sample")).status).toBe(200);
    }
    expect((await h.app.request("/api/voices/robot/sample")).status).toBe(429);
    for (let i = 0; i < 60; i++) {
      expect((await h.app.request("/api/voices/robot/sample/audio")).status).toBe(200);
    }
    expect((await h.app.request("/api/voices/robot/sample/audio")).status).toBe(429);
  });

  it("GET /api/voices still sends the list, never a voiceId", async () => {
    const h = await setup();
    const response = await h.app.request("/api/voices");
    expect(await response.json()).toEqual([
      { key: "robot", name: "the robot" },
      { key: "baby", name: "baby" },
    ]);
  });
});

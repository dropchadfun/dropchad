/**
 * 7 and 13, build piece V6: the ElevenLabs client behind one
 * interface, and the word times from the character times of `with-timestamps`.
 *
 * A fake `fetch` only: no key, no network. Any bad answer is a failed clip, never wrong words.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig, redactedConfig } from "../src/config.js";
import {
  createVoiceSpeaker,
  VOICE_AUDIO_MAX_BYTES,
  VOICE_MODEL_DEFAULT,
  VOICE_OUTPUT_FORMAT_DEFAULT,
  VOICE_SPEECH_URL,
  voiceWordTimes,
  type VoiceSpeechResult,
} from "../src/voice-speech.js";
import {
  createFakeVoiceSpeaker,
  FAKE_AUDIO,
  fakeAlignment,
  fakeElevenLabsApi,
  speechAnswer,
} from "./fake-voice-speaker.js";
import { TEST_ENV } from "./harness.js";

const FAKE_KEY = "fake-elevenlabs-key-0123456789";
const FAKE_VOICE = "fake-voice-robot";
const FAILED: VoiceSpeechResult = { kind: "failed" };

function speaker(fetchImpl: typeof fetch, extra: { modelId?: string; outputFormat?: string } = {}) {
  return createVoiceSpeaker({ apiKey: FAKE_KEY, fetchImpl, timeoutMs: 200, ...extra });
}

function goodBody(text: string): Record<string, unknown> {
  return {
    audio_base64: Buffer.from(FAKE_AUDIO).toString("base64"),
    alignment: fakeAlignment(text),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the word times", () => {
  it("groups the characters into words on white space, in ms, in text order", () => {
    expect(voiceWordTimes("gm chad", fakeAlignment("gm chad"))).toEqual([
      { w: "gm", s: 0, e: 100 },
      { w: "chad", s: 150, e: 350 },
    ]);
  });

  it("keeps each word as typed, signs included, and skips runs of white space", () => {
    expect(voiceWordTimes("Gm,  CHAD!", fakeAlignment("Gm,  CHAD!"))).toEqual([
      { w: "Gm,", s: 0, e: 150 },
      { w: "CHAD!", s: 250, e: 500 },
    ]);
  });

  it("rounds seconds to whole ms", () => {
    const alignment = {
      characters: ["h", "i"],
      character_start_times_seconds: [0.0104, 0.2226],
      character_end_times_seconds: [0.2225, 0.4999],
    };
    expect(voiceWordTimes("hi", alignment)).toEqual([{ w: "hi", s: 10, e: 500 }]);
  });

  it("keeps a character outside the basic plane as typed", () => {
    expect(voiceWordTimes("gm \u{1F680}", fakeAlignment("gm \u{1F680}"))).toEqual([
      { w: "gm", s: 0, e: 100 },
      { w: "\u{1F680}", s: 150, e: 200 },
    ]);
  });

  it("is null when the characters do not spell the sent text", () => {
    expect(voiceWordTimes("gm chad", fakeAlignment("gm chat"))).toBeNull();
    expect(voiceWordTimes("gm chad", fakeAlignment("gm cha"))).toBeNull();
    expect(voiceWordTimes("gm chad", fakeAlignment("GM CHAD"))).toBeNull();
  });

  it("is null when the three lists differ in length", () => {
    const a = fakeAlignment("gm");
    expect(voiceWordTimes("gm", { ...a, character_end_times_seconds: [0.05] })).toBeNull();
    expect(voiceWordTimes("gm", { ...a, character_start_times_seconds: [0] })).toBeNull();
  });

  it("is null for a time that is not a number, below 0 or not finite", () => {
    const a = fakeAlignment("gm");
    for (const bad of [
      ["0", 0.05],
      [-0.01, 0.05],
      [Number.NaN, 0.05],
      [null, 0.05],
    ]) {
      expect(voiceWordTimes("gm", { ...a, character_start_times_seconds: bad })).toBeNull();
    }
    expect(
      voiceWordTimes("gm", { ...a, character_end_times_seconds: [0.05, Infinity] }),
    ).toBeNull();
  });

  it("is null when a character ends before it starts", () => {
    const a = fakeAlignment("gm");
    expect(voiceWordTimes("gm", { ...a, character_end_times_seconds: [0.05, 0.04] })).toBeNull();
  });

  it("is null when a word starts before the word in front of it", () => {
    const alignment = {
      characters: [..."a b"],
      character_start_times_seconds: [0.5, 0.6, 0.1],
      character_end_times_seconds: [0.6, 0.7, 0.2],
    };
    expect(voiceWordTimes("a b", alignment)).toBeNull();
  });

  it("is null for an alignment that is missing, not an object or has a list missing", () => {
    expect(voiceWordTimes("gm", undefined)).toBeNull();
    expect(voiceWordTimes("gm", null)).toBeNull();
    expect(voiceWordTimes("gm", "gm")).toBeNull();
    expect(voiceWordTimes("gm", [])).toBeNull();
    const { characters: _c, ...noChars } = fakeAlignment("gm");
    expect(voiceWordTimes("gm", noChars)).toBeNull();
    expect(voiceWordTimes("gm", { ...fakeAlignment("gm"), characters: [1, 2] })).toBeNull();
  });

  it("is null when there is no word at all", () => {
    expect(voiceWordTimes(" ", fakeAlignment(" "))).toBeNull();
    expect(voiceWordTimes("", fakeAlignment(""))).toBeNull();
  });
});

describe("the request", () => {
  it("is one POST to with-timestamps, the voice id in the path, eleven_v4 and mp3_22050_32", async () => {
    const api = fakeElevenLabsApi();
    await speaker(api.fetch).speak(FAKE_VOICE, "gm chad");
    expect(api.calls).toHaveLength(1);
    const call = api.calls[0]!;
    expect(VOICE_MODEL_DEFAULT).toBe("eleven_v4");
    expect(VOICE_OUTPUT_FORMAT_DEFAULT).toBe("mp3_22050_32");
    expect(call.url).toBe(
      `${VOICE_SPEECH_URL}/${FAKE_VOICE}/with-timestamps?output_format=mp3_22050_32`,
    );
    expect(VOICE_SPEECH_URL).toBe("https://api.elevenlabs.io/v1/text-to-speech");
    expect(call.init.method).toBe("POST");
    expect(call.body).toEqual({ text: "gm chad", model_id: "eleven_v4" });
  });

  it("sends the key only in the xi-api-key header", async () => {
    const api = fakeElevenLabsApi();
    await speaker(api.fetch).speak(FAKE_VOICE, "gm chad");
    const call = api.calls[0]!;
    const headers = new Headers(call.init.headers);
    expect(headers.get("xi-api-key")).toBe(FAKE_KEY);
    expect(headers.get("content-type")).toBe("application/json");
    expect(call.url).not.toContain(FAKE_KEY);
    expect(JSON.stringify(call.body)).not.toContain(FAKE_KEY);
  });

  it("takes the model and the format from its options", async () => {
    const api = fakeElevenLabsApi();
    await speaker(api.fetch, { modelId: "eleven_flash_v2_5", outputFormat: "mp3_44100_128" }).speak(
      FAKE_VOICE,
      "gm chad",
    );
    const call = api.calls[0]!;
    expect(call.url).toMatch(/\?output_format=mp3_44100_128$/);
    expect(call.body.model_id).toBe("eleven_flash_v2_5");
  });

  it("escapes the voice id in the path", async () => {
    const api = fakeElevenLabsApi();
    await speaker(api.fetch).speak("a/b?c", "gm chad");
    expect(api.calls[0]!.url).toContain("/text-to-speech/a%2Fb%3Fc/with-timestamps?");
  });

  it("sends the text as stored, not normalized", async () => {
    const api = fakeElevenLabsApi();
    await speaker(api.fetch).speak(FAKE_VOICE, "GM Chad!!");
    expect(api.calls[0]!.body.text).toBe("GM Chad!!");
  });
});

describe("the answer", () => {
  it("is made: the audio bytes and the words", async () => {
    const api = fakeElevenLabsApi();
    const result = await speaker(api.fetch).speak(FAKE_VOICE, "gm chad");
    expect(result.kind).toBe("made");
    if (result.kind !== "made") return;
    expect([...result.audio]).toEqual([...FAKE_AUDIO]);
    expect(result.words).toEqual([
      { w: "gm", s: 0, e: 100 },
      { w: "chad", s: 150, e: 350 },
    ]);
  });

  it("reads alignment, never normalized_alignment", async () => {
    const api = fakeElevenLabsApi(() =>
      speechAnswer({
        audio_base64: Buffer.from(FAKE_AUDIO).toString("base64"),
        normalized_alignment: fakeAlignment("gm chad"),
      }),
    );
    expect(await speaker(api.fetch).speak(FAKE_VOICE, "gm chad")).toEqual(FAILED);
  });

  it("fails without alignment or with alignment null", async () => {
    for (const alignment of [undefined, null]) {
      const api = fakeElevenLabsApi(() => speechAnswer({ ...goodBody("gm"), alignment }));
      expect(await speaker(api.fetch).speak(FAKE_VOICE, "gm")).toEqual(FAILED);
    }
  });

  it("fails when the alignment does not spell the sent text", async () => {
    const api = fakeElevenLabsApi(() => speechAnswer(goodBody("gm chat")));
    expect(await speaker(api.fetch).speak(FAKE_VOICE, "gm chad")).toEqual(FAILED);
  });

  it("fails on any status but 200", async () => {
    for (const status of [201, 400, 401, 402, 422, 429, 500, 503]) {
      const api = fakeElevenLabsApi(() => speechAnswer(goodBody("gm"), status));
      expect(await speaker(api.fetch).speak(FAKE_VOICE, "gm")).toEqual(FAILED);
    }
  });

  it("fails on a body that is not JSON or not an object", async () => {
    for (const raw of ["not json", "[]", "null", '"gm"']) {
      const api = fakeElevenLabsApi(() => new Response(raw, { status: 200 }));
      expect(await speaker(api.fetch).speak(FAKE_VOICE, "gm")).toEqual(FAILED);
    }
  });

  it("fails on audio that is missing, empty, not a string or not base64", async () => {
    for (const audio of [undefined, "", 42, "not base64!", "QUJD*"]) {
      const api = fakeElevenLabsApi(() => speechAnswer({ ...goodBody("gm"), audio_base64: audio }));
      expect(await speaker(api.fetch).speak(FAKE_VOICE, "gm")).toEqual(FAILED);
    }
  });

  it("fails on audio over 1 MB, and takes it at exactly 1 MB", async () => {
    expect(VOICE_AUDIO_MAX_BYTES).toBe(1024 * 1024);
    const at = Buffer.alloc(VOICE_AUDIO_MAX_BYTES, 1).toString("base64");
    const over = Buffer.alloc(VOICE_AUDIO_MAX_BYTES + 1, 1).toString("base64");
    const ok = fakeElevenLabsApi(() => speechAnswer({ ...goodBody("gm"), audio_base64: at }));
    const big = fakeElevenLabsApi(() => speechAnswer({ ...goodBody("gm"), audio_base64: over }));
    expect((await speaker(ok.fetch).speak(FAKE_VOICE, "gm")).kind).toBe("made");
    expect(await speaker(big.fetch).speak(FAKE_VOICE, "gm")).toEqual(FAILED);
  });

  it("fails on a timeout", async () => {
    const slow: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("timed out", "TimeoutError"));
        });
      });
    const result = await createVoiceSpeaker({
      apiKey: FAKE_KEY,
      fetchImpl: slow,
      timeoutMs: 20,
    }).speak(FAKE_VOICE, "gm");
    expect(result).toEqual(FAILED);
  });

  it("fails when the service is down, and never puts the key in the result or a log", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    const down = (() => Promise.reject(new Error(`boom ${FAKE_KEY}`))) as typeof fetch;
    const result = await speaker(down).speak(FAKE_VOICE, "gm");
    expect(result).toEqual(FAILED);
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    const api = fakeElevenLabsApi(() => speechAnswer({ detail: FAKE_KEY }, 401));
    await speaker(api.fetch).speak(FAKE_VOICE, "gm");
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("sends nothing and fails without a key", async () => {
    for (const apiKey of [undefined, ""]) {
      const api = fakeElevenLabsApi();
      const result = await createVoiceSpeaker({ apiKey, fetchImpl: api.fetch }).speak(
        FAKE_VOICE,
        "gm",
      );
      expect(result).toEqual(FAILED);
      expect(api.calls).toHaveLength(0);
    }
  });
});

describe("the settings in config", () => {
  it("ELEVENLABS_API_KEY is optional and printed only as set or unset", () => {
    expect(loadConfig(TEST_ENV).ELEVENLABS_API_KEY).toBeUndefined();
    expect(redactedConfig(loadConfig(TEST_ENV)).ELEVENLABS_API_KEY).toBe("<unset>");
    const printed = redactedConfig(loadConfig({ ...TEST_ENV, ELEVENLABS_API_KEY: FAKE_KEY }));
    expect(printed.ELEVENLABS_API_KEY).toBe("<set>");
    expect(JSON.stringify(printed)).not.toContain(FAKE_KEY);
  });

  it("VOICE_MODEL_ID is eleven_v4 and VOICE_OUTPUT_FORMAT is mp3_22050_32 by default", () => {
    const config = loadConfig(TEST_ENV);
    expect(config.VOICE_MODEL_ID).toBe("eleven_v4");
    expect(config.VOICE_OUTPUT_FORMAT).toBe("mp3_22050_32");
    const set = loadConfig({
      ...TEST_ENV,
      VOICE_MODEL_ID: "eleven_flash_v2_5",
      VOICE_OUTPUT_FORMAT: "mp3_44100_128",
    });
    expect(set.VOICE_MODEL_ID).toBe("eleven_flash_v2_5");
    expect(set.VOICE_OUTPUT_FORMAT).toBe("mp3_44100_128");
  });

  it("a model or a format with other signs stops the api", () => {
    for (const bad of ["", "eleven v4", "eleven_v4/../x", "Eleven_V4"]) {
      expect(() => loadConfig({ ...TEST_ENV, VOICE_MODEL_ID: bad })).toThrow(/VOICE_MODEL_ID/);
    }
    for (const bad of ["", "mp3&x=1", "mp3 22050"]) {
      expect(() => loadConfig({ ...TEST_ENV, VOICE_OUTPUT_FORMAT: bad })).toThrow(
        /VOICE_OUTPUT_FORMAT/,
      );
    }
  });

  for (const path of [
    join(__dirname, "..", ".env.example"),
    join(__dirname, "..", "..", "..", ".env.example"),
  ]) {
    it(`${path.includes(join("apps", "api")) ? "apps/api/" : ""}.env.example names them`, () => {
      const example = readFileSync(path, "utf8");
      expect(example).toMatch(/^ELEVENLABS_API_KEY=$/m);
      expect(example).toMatch(/^VOICE_MODEL_ID=eleven_v4$/m);
      expect(example).toMatch(/^VOICE_OUTPUT_FORMAT=mp3_22050_32$/m);
    });
  }
});

describe("the fake speaker for the worker", () => {
  it("has the same interface: made with words, or failed", async () => {
    const fake = createFakeVoiceSpeaker();
    const made = await fake.speak(FAKE_VOICE, "gm chad");
    expect(made).toEqual({
      kind: "made",
      audio: FAKE_AUDIO,
      words: [
        { w: "gm", s: 0, e: 400 },
        { w: "chad", s: 600, e: 1400 },
      ],
    });
    expect(await fake.speak(FAKE_VOICE, "fakespeakdown")).toEqual(FAILED);
    expect(fake.seen).toEqual([
      { voiceId: FAKE_VOICE, text: "gm chad" },
      { voiceId: FAKE_VOICE, text: "fakespeakdown" },
    ]);
  });
});

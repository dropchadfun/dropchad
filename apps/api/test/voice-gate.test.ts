/**
 * 4 and 5, build piece V5: the voice input, the order of the text
 * check, reading the word list file and the check limits. Fake words and a fake checker only.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createVoiceCheckLimits,
  loadVoiceWords,
  parseVoiceInput,
  runVoiceTextCheck,
} from "../src/voice-gate.js";
import { parseWordList } from "../src/voice-text.js";
import { createFakeVoiceChecker } from "./fake-voice-checker.js";

const VOICES = [
  { key: "robot", name: "the robot", voiceId: "fake-voice-robot" },
  { key: "baby", name: "baby", voiceId: "fake-voice-baby" },
];
const WORDS = parseWordList("fakebadword\n");

describe("the voice input", () => {
  it("takes a known key and a text, trimmed and NFC", () => {
    expect(parseVoiceInput({ key: "robot", text: "  gm chad  " }, VOICES)).toEqual({
      key: "robot",
      text: "gm chad",
    });
  });

  const bad: Record<string, unknown> = {
    "an unknown key": { key: "dragon", text: "gm" },
    "no key": { text: "gm" },
    "no text": { key: "robot" },
    "a text of 151 characters": { key: "robot", text: "a".repeat(151) },
    "an empty text": { key: "robot", text: "   " },
    "a line break": { key: "robot", text: "gm\nchad" },
    "a key that is not a string": { key: 5, text: "gm" },
    "another key next to them": { key: "robot", text: "gm", voiceId: "fake-voice-robot" },
    "a string": "gm",
    null: null,
    "a list": [{ key: "robot", text: "gm" }],
  };
  for (const [what, raw] of Object.entries(bad)) {
    it(`refuses ${what}`, () => {
      expect(parseVoiceInput(raw, VOICES)).toBeNull();
    });
  }

  it("refuses every key when the list is empty", () => {
    expect(parseVoiceInput({ key: "robot", text: "gm" }, [])).toBeNull();
  });
});

describe("the order of the text check", () => {
  it("a word list hit is refused, and the ai check is not called", async () => {
    const fake = createFakeVoiceChecker();
    expect(await runVoiceTextCheck("you fakebadword", WORDS, fake)).toBe("refused");
    expect(fake.seen).toEqual([]);
  });

  it("a link or a wallet address is refused, and the ai check is not called", async () => {
    const fake = createFakeVoiceChecker();
    expect(await runVoiceTextCheck("see www.fake", WORDS, fake)).toBe("refused");
    expect(await runVoiceTextCheck(`0x${"ab".repeat(20)}`, WORDS, fake)).toBe("refused");
    expect(fake.seen).toEqual([]);
  });

  it("then the ai check: allow is ok, block is refused, down is unavailable", async () => {
    const fake = createFakeVoiceChecker();
    expect(await runVoiceTextCheck("gm chad", WORDS, fake)).toBe("ok");
    expect(await runVoiceTextCheck("a fakebadtopic", WORDS, fake)).toBe("refused");
    expect(await runVoiceTextCheck("fakecheckdown", WORDS, fake)).toBe("unavailable");
    expect(fake.seen).toEqual(["gm chad", "a fakebadtopic", "fakecheckdown"]);
  });

  it("fails closed with no checker or no word list", async () => {
    expect(await runVoiceTextCheck("gm chad", WORDS, undefined)).toBe("unavailable");
    const fake = createFakeVoiceChecker();
    expect(await runVoiceTextCheck("gm chad", undefined, fake)).toBe("unavailable");
    expect(fake.seen).toEqual([]);
  });
});

describe("the word list file", () => {
  it("reads the file of VOICE_WORDS_FILE, one word or phrase a line", () => {
    const file = join(mkdtempSync(join(tmpdir(), "voice-words-")), "voice-words.txt");
    writeFileSync(file, "fakebadword\r\nfake bad phrase\n");
    const list = loadVoiceWords(file);
    expect(list.size).toBe(2);
  });

  it("an empty file is an empty list", () => {
    const file = join(mkdtempSync(join(tmpdir(), "voice-words-")), "voice-words.txt");
    writeFileSync(file, "");
    expect(loadVoiceWords(file).size).toBe(0);
  });
});

describe("the check limits", () => {
  const start = new Date("2026-11-18T10:00:00.000Z");
  const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);

  it("one check every 5 seconds per X id", () => {
    const limits = createVoiceCheckLimits({ dailyChars: 100_000 });
    expect(limits.take("1", 2, at(0))).toBe(true);
    expect(limits.take("1", 2, at(4.9))).toBe(false);
    expect(limits.take("1", 2, at(5))).toBe(true);
  });

  it("another X id has its own 5 seconds", () => {
    const limits = createVoiceCheckLimits({ dailyChars: 100_000 });
    expect(limits.take("1", 2, at(0))).toBe(true);
    expect(limits.take("2", 2, at(1))).toBe(true);
  });

  it("at most 10 checks per X id per UTC day, then the next day again", () => {
    const limits = createVoiceCheckLimits({ dailyChars: 100_000 });
    for (let i = 0; i < 10; i += 1) {
      expect(limits.take("1", 2, at(i * 5)), String(i)).toBe(true);
    }
    expect(limits.take("1", 2, at(50))).toBe(false);
    expect(limits.take("1", 2, new Date("2026-11-19T00:00:00.000Z"))).toBe(true);
  });

  it("a refused take does not count", () => {
    const limits = createVoiceCheckLimits({ dailyChars: 100_000 });
    expect(limits.take("1", 2, at(0))).toBe(true);
    expect(limits.take("1", 2, at(1))).toBe(false);
    expect(limits.take("1", 2, at(2))).toBe(false);
    for (let i = 1; i < 10; i += 1) {
      expect(limits.take("1", 2, at(i * 5)), String(i)).toBe(true);
    }
    expect(limits.take("1", 2, at(60))).toBe(false);
  });

  it("all X ids together at most the daily characters, then the next day again", () => {
    const limits = createVoiceCheckLimits({ dailyChars: 10 });
    expect(limits.take("1", 6, at(0))).toBe(true);
    expect(limits.take("2", 5, at(1))).toBe(false);
    expect(limits.take("2", 4, at(2))).toBe(true);
    expect(limits.take("3", 1, at(3))).toBe(false);
    expect(limits.take("3", 1, new Date("2026-11-19T00:00:01.000Z"))).toBe(true);
  });
});

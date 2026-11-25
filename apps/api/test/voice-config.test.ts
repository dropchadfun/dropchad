/**
 * 2, 4 and 5, build piece V1: the voice switch, the voice list
 * and the voice limits in config. A bad list stops the api at start. Fake voices only.
 */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { loadConfig, redactedConfig } from "../src/config.js";
import { TEST_ENV } from "./harness.js";

const base: NodeJS.ProcessEnv = { ...TEST_ENV };

const FAKE_VOICES = JSON.stringify([
  { key: "robot", name: "the robot", voiceId: "fake-voice-robot" },
  { key: "baby-2", name: "baby", voiceId: "fake-voice-baby" },
]);

/** A readable word list file, empty, in a fresh temp folder. */
function wordsFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "voice-words-"));
  const file = join(dir, "voice-words.txt");
  writeFileSync(file, "");
  return file;
}

function voiceItems(count: number): string {
  return JSON.stringify(
    Array.from({ length: count }, (_, i) => ({
      key: `v${String(i)}`,
      name: `voice ${String(i)}`,
      voiceId: `fake-voice-${String(i)}`,
    })),
  );
}

describe("the voice switch", () => {
  it("is off by default", () => {
    expect(loadConfig(base).VOICE_DROPS).toBe("off");
  });

  it("takes on and off only", () => {
    const file = wordsFile();
    expect(loadConfig({ ...base, VOICE_DROPS: "on", VOICE_WORDS_FILE: file }).VOICE_DROPS).toBe(
      "on",
    );
    expect(() => loadConfig({ ...base, VOICE_DROPS: "yes" })).toThrow(/VOICE_DROPS/);
  });
});

describe("the voice list", () => {
  it("is empty when VOICES is unset or empty", () => {
    expect(loadConfig(base).voices).toEqual([]);
    expect(loadConfig({ ...base, VOICES: "" }).voices).toEqual([]);
  });

  it("keeps the list order, key, name and voiceId", () => {
    expect(loadConfig({ ...base, VOICES: FAKE_VOICES }).voices).toEqual([
      { key: "robot", name: "the robot", voiceId: "fake-voice-robot" },
      { key: "baby-2", name: "baby", voiceId: "fake-voice-baby" },
    ]);
  });

  it("takes 20 items and refuses 21", () => {
    expect(loadConfig({ ...base, VOICES: voiceItems(20) }).voices).toHaveLength(20);
    expect(() => loadConfig({ ...base, VOICES: voiceItems(21) })).toThrow(/VOICES/);
  });

  it("refuses a list that is not JSON, or not a list", () => {
    expect(() => loadConfig({ ...base, VOICES: "robot" })).toThrow(/VOICES/);
    expect(() => loadConfig({ ...base, VOICES: '{"key":"robot"}' })).toThrow(/VOICES/);
  });

  it("refuses a key outside a to z, 0 to 9 and -, or longer than 24", () => {
    for (const key of ["Robot", "ro bot", "ro_bot", "", "a".repeat(25), "röbot"]) {
      const voices = JSON.stringify([{ key, name: "x", voiceId: "fake-voice" }]);
      expect(() => loadConfig({ ...base, VOICES: voices }), key).toThrow(/VOICES/);
    }
    const longest = JSON.stringify([{ key: "a".repeat(24), name: "x", voiceId: "fake-voice" }]);
    expect(loadConfig({ ...base, VOICES: longest }).voices).toHaveLength(1);
  });

  it("refuses a name of 0 or more than 24 characters, counted as code points", () => {
    for (const name of ["", "n".repeat(25)]) {
      const voices = JSON.stringify([{ key: "robot", name, voiceId: "fake-voice" }]);
      expect(() => loadConfig({ ...base, VOICES: voices })).toThrow(/VOICES/);
    }
    const emoji = JSON.stringify([{ key: "robot", name: "🤖".repeat(24), voiceId: "fake-voice" }]);
    expect(loadConfig({ ...base, VOICES: emoji }).voices[0]?.name).toBe("🤖".repeat(24));
  });

  it("refuses a missing or empty voiceId, and any other key", () => {
    const noId = JSON.stringify([{ key: "robot", name: "robot" }]);
    const emptyId = JSON.stringify([{ key: "robot", name: "robot", voiceId: "" }]);
    const extra = JSON.stringify([
      { key: "robot", name: "robot", voiceId: "fake-voice", style: "loud" },
    ]);
    for (const voices of [noId, emptyId, extra]) {
      expect(() => loadConfig({ ...base, VOICES: voices })).toThrow(/VOICES/);
    }
  });

  it("refuses two items with the same key", () => {
    const twice = JSON.stringify([
      { key: "robot", name: "one", voiceId: "fake-voice-1" },
      { key: "robot", name: "two", voiceId: "fake-voice-2" },
    ]);
    expect(() => loadConfig({ ...base, VOICES: twice })).toThrow(/VOICES/);
  });

  it("checks the list with the switch off too", () => {
    expect(() => loadConfig({ ...base, VOICE_DROPS: "off", VOICES: "[1]" })).toThrow(/VOICES/);
  });
});

describe("the word list file", () => {
  it("stops the api when the switch is on and VOICE_WORDS_FILE is unset", () => {
    expect(() => loadConfig({ ...base, VOICE_DROPS: "on" })).toThrow(/VOICE_WORDS_FILE/);
  });

  it("stops the api when the switch is on and the file cannot be read", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "voice-words-")), "nothing.txt");
    expect(() => loadConfig({ ...base, VOICE_DROPS: "on", VOICE_WORDS_FILE: missing })).toThrow(
      /VOICE_WORDS_FILE/,
    );
  });

  it("starts with the switch off and no file", () => {
    expect(loadConfig({ ...base, VOICE_DROPS: "off" }).VOICE_DROPS).toBe("off");
  });

  it("the repo holds only an empty example file", () => {
    const example = join(__dirname, "..", "voice-words.example.txt");
    expect(statSync(example).size).toBe(0);
  });
});

describe("the voice limits", () => {
  it("default to 100000 check characters a day and 10 clips per X id a day", () => {
    const config = loadConfig(base);
    expect(config.VOICE_CHECK_DAILY_CHARS).toBe(100_000);
    expect(config.VOICE_CLIPS_PER_X_DAY).toBe(10);
  });

  it("take a whole number above zero and refuse anything else", () => {
    const config = loadConfig({
      ...base,
      VOICE_CHECK_DAILY_CHARS: "500",
      VOICE_CLIPS_PER_X_DAY: "3",
    });
    expect(config.VOICE_CHECK_DAILY_CHARS).toBe(500);
    expect(config.VOICE_CLIPS_PER_X_DAY).toBe(3);
    for (const value of ["0", "-1", "1.5", "ten"]) {
      expect(() => loadConfig({ ...base, VOICE_CHECK_DAILY_CHARS: value })).toThrow(
        /VOICE_CHECK_DAILY_CHARS/,
      );
      expect(() => loadConfig({ ...base, VOICE_CLIPS_PER_X_DAY: value })).toThrow(
        /VOICE_CLIPS_PER_X_DAY/,
      );
    }
  });
});

describe("the redacted config", () => {
  it("prints the switch, the voice count and the limits, never a voice id or the file", () => {
    const file = wordsFile();
    const printed = redactedConfig(
      loadConfig({ ...base, VOICE_DROPS: "on", VOICES: FAKE_VOICES, VOICE_WORDS_FILE: file }),
    );
    expect(printed.VOICE_DROPS).toBe("on");
    expect(printed.VOICES).toBe("<2 voices>");
    expect(printed.VOICE_WORDS_FILE).toBe("<set>");
    expect(printed.VOICE_CHECK_DAILY_CHARS).toBe(100_000);
    expect(printed.VOICE_CLIPS_PER_X_DAY).toBe(10);
    const text = JSON.stringify(printed);
    expect(text).not.toContain("fake-voice-robot");
    expect(text).not.toContain(file);
  });
});

describe("the example env files name every voice setting", () => {
  for (const path of [
    join(__dirname, "..", ".env.example"),
    join(__dirname, "..", "..", "..", ".env.example"),
  ]) {
    it(path.includes(join("apps", "api")) ? "apps/api/.env.example" : ".env.example", () => {
      const example = readFileSync(path, "utf8");
      expect(example).toMatch(/^VOICE_DROPS=off$/m);
      expect(example).toMatch(/^VOICES=$/m);
      expect(example).toMatch(/^VOICE_WORDS_FILE=$/m);
      expect(example).toMatch(/^VOICE_CHECK_DAILY_CHARS=100000$/m);
      expect(example).toMatch(/^VOICE_CLIPS_PER_X_DAY=10$/m);
    });
  }
});

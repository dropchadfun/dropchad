/**
 * Build piece V1: `GET /api/voices` sends `[{ key, name }]` in
 * list order, never `voiceId`. The switch off or an empty list sends `[]`. Fake voices only.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness.js";

const FAKE_VOICES = JSON.stringify([
  { key: "robot", name: "the robot", voiceId: "fake-voice-robot" },
  { key: "baby", name: "baby", voiceId: "fake-voice-baby" },
  { key: "drunk-guy", name: "drunk guy", voiceId: "fake-voice-drunk" },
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

async function voicesWith(env: Record<string, string>) {
  harness = await createHarness({ env });
  const response = await harness.app.request("/api/voices");
  return { status: response.status, body: await response.json(), response };
}

describe("GET /api/voices", () => {
  it("sends key and name in list order, never voiceId", async () => {
    const { status, body, response } = await voicesWith({
      VOICE_DROPS: "on",
      VOICES: FAKE_VOICES,
      VOICE_WORDS_FILE: wordsFile(),
    });
    expect(status).toBe(200);
    expect(body).toEqual([
      { key: "robot", name: "the robot" },
      { key: "baby", name: "baby" },
      { key: "drunk-guy", name: "drunk guy" },
    ]);
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(JSON.stringify(body)).not.toContain("fake-voice");
  });

  it("sends [] with the switch off, whatever the list holds", async () => {
    const { status, body } = await voicesWith({ VOICE_DROPS: "off", VOICES: FAKE_VOICES });
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it("sends [] by default: the switch is off unless set", async () => {
    const { status, body } = await voicesWith({ VOICES: FAKE_VOICES });
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it("sends [] with the switch on and an empty list", async () => {
    const { status, body } = await voicesWith({ VOICE_DROPS: "on", VOICE_WORDS_FILE: wordsFile() });
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });
});

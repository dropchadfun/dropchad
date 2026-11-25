/**
 * The voice field on `/create` and the `/terms` line, build piece
 * V11. Rendered with `react-dom/server`, no browser; the lines, the counter and the submit are
 * pure functions. Fake voices only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { explain } from "@/components/create/errors";
import {
  firstVoiceDraft,
  initialForm,
  reduceForm,
  voiceForSubmit,
  type FormState,
} from "@/components/create/form";
import { VoiceField, VoicePill } from "@/components/create/VoiceField";
import { ApiError, voiceSampleAudioPath, voiceSamplePath } from "@/lib/api";
import { chainPills } from "@/lib/chains";
import {
  VOICE_LINES,
  VOICE_TEXT_MAX,
  VOICE_WARNING,
  clampVoiceText,
  voiceCheckLine,
  voiceTextCount,
} from "@/lib/voice";

const SRC = join(__dirname, "..", "src");
const VOICES = [
  { key: "robot", name: "the robot" },
  { key: "baby", name: "baby" },
];

const field = (props: Partial<Parameters<typeof VoiceField>[0]> = {}) =>
  renderToStaticMarkup(
    <VoiceField
      mode="drop"
      voices={VOICES}
      value={null}
      samples={{}}
      onChange={() => {}}
      {...props}
    />,
  );

describe("the lines", () => {
  it("are the words", () => {
    expect(VOICE_WARNING).toBe(
      "swearing is fine. no racism, no religion talk, no war talk, no links.",
    );
    expect(VOICE_LINES).toEqual({
      ok: "the text is fine.",
      refused: "this text is not allowed. change it and try again.",
      down: "the voice check is down. try again, or create the drop without a voice.",
      limit: "too many checks. wait a little and try again.",
      invalid: "use 1 to 150 characters on one line.",
      signIn: "sign in with X to check the text.",
    });
  });

  it("each check answer has its line", () => {
    const fail = (status: number, code: string) => voiceCheckLine(new ApiError(status, code, null));
    expect(voiceCheckLine("ok")).toEqual({ text: VOICE_LINES.ok, tone: "ok" });
    expect(fail(400, "voice_text_refused")).toEqual({ text: VOICE_LINES.refused, tone: "error" });
    expect(fail(503, "voice_check_unavailable")).toEqual({ text: VOICE_LINES.down, tone: "error" });
    expect(fail(429, "voice_check_limit")).toEqual({ text: VOICE_LINES.limit, tone: "error" });
    expect(fail(400, "invalid_body")).toEqual({ text: VOICE_LINES.invalid, tone: "error" });
    expect(fail(401, "unauthorized")).toEqual({ text: VOICE_LINES.signIn, tone: "error" });
  });

  it("any other answer or a failed request shows the check down line", () => {
    expect(voiceCheckLine(new ApiError(500, "request_failed", null)).text).toBe(VOICE_LINES.down);
    expect(voiceCheckLine(new ApiError(404, "not_found", null)).text).toBe(VOICE_LINES.down);
    expect(voiceCheckLine(new TypeError("fetch failed")).text).toBe(VOICE_LINES.down);
  });

  it("the create's own refusals show the same two lines", () => {
    expect(explain(new ApiError(400, "voice_text_refused", null))).toBe(VOICE_LINES.refused);
    expect(explain(new ApiError(503, "voice_check_unavailable", null))).toBe(VOICE_LINES.down);
  });
});

describe("the counter", () => {
  it("counts characters to 150, an emoji is one", () => {
    expect(VOICE_TEXT_MAX).toBe(150);
    expect(voiceTextCount("")).toBe(0);
    expect(voiceTextCount("gm chad")).toBe(7);
    expect(voiceTextCount("gm \u{1F680}")).toBe(4);
  });

  it("the box never holds more than 150 characters", () => {
    expect(clampVoiceText("x".repeat(151))).toBe("x".repeat(150));
    expect(clampVoiceText("\u{1F680}".repeat(151))).toBe("\u{1F680}".repeat(150));
    expect(clampVoiceText("gm chad")).toBe("gm chad");
  });

  it("the box turns every letter into its small letter as you type", () => {
    expect(clampVoiceText("Send SOL")).toBe("send sol");
    expect(clampVoiceText("GM CHAD \u{1F680}")).toBe("gm chad \u{1F680}");
    expect(clampVoiceText("ÉCOLE")).toBe("école");
  });

  it("the counter and the 150 limit count the small text", () => {
    // `İ` becomes `i` and a combining dot: two code points, as on the server.
    expect(voiceTextCount("İ")).toBe(2);
    expect(clampVoiceText("İ".repeat(76))).toBe("i̇".repeat(75));
  });

  it("the box sends its text through the small letter clamp", () => {
    const field = readFileSync(
      join(import.meta.dirname, "..", "src", "components", "create", "VoiceField.tsx"),
      "utf8",
    );
    expect(field).toMatch(/text: clampVoiceText\(event\.target\.value/);
  });
});

describe("what the create sends", () => {
  const pills = chainPills();
  const drop = (): FormState => initialForm(pills, "drop");

  it("a picked voice and a text: { key, text }, the text trimmed", () => {
    const state = reduceForm(drop(), {
      type: "voice",
      value: { key: "robot", text: "  gm chad " },
    });
    expect(voiceForSubmit(state)).toEqual({ key: "robot", text: "gm chad" });
  });

  it("the text is sent in small letters", () => {
    const state = reduceForm(drop(), { type: "voice", value: { key: "robot", text: "GM SOL" } });
    expect(voiceForSubmit(state)).toEqual({ key: "robot", text: "gm sol" });
  });

  it("an empty text or the field closed: nothing sent", () => {
    const empty = reduceForm(drop(), { type: "voice", value: { key: "robot", text: "   " } });
    expect(voiceForSubmit(empty)).toBeUndefined();
    expect(voiceForSubmit(drop())).toBeUndefined();
    const removed = reduceForm(empty, { type: "voice", value: null });
    expect(voiceForSubmit(removed)).toBeUndefined();
  });

  it("never on a multisend, a voice set before the switch stays out", () => {
    const picked = reduceForm(drop(), { type: "voice", value: { key: "robot", text: "gm" } });
    const multisend = reduceForm(picked, { type: "mode", mode: "multisend" });
    expect(voiceForSubmit(multisend)).toBeUndefined();
  });
});

describe("the sample paths", () => {
  it("are the two sample routes, the key escaped", () => {
    expect(voiceSamplePath("robot")).toBe("/api/voices/robot/sample");
    expect(voiceSampleAudioPath("robot")).toBe("/api/voices/robot/sample/audio");
    expect(voiceSampleAudioPath("a/b")).toBe("/api/voices/a%2Fb/sample/audio");
  });
});

describe("the field", () => {
  it("shows nothing with no voices, on a multisend, or with the switch off", () => {
    expect(field({ voices: [] })).toBe("");
    expect(field({ mode: "multisend" })).toBe("");
    expect(field({ mode: "multisend", value: { key: "robot", text: "gm" } })).toBe("");
  });

  it("closed: the `voice` label and an `add a voice` button in the GIF button look", () => {
    const html = field();
    expect(html).toMatch(/<span class="type-label">voice<\/span>/);
    const gifButton =
      "card type-body interactive mt-2 flex h-10 w-full items-center rounded-lg px-3 text-chad-text-dim hover:text-chad-text";
    expect(html).toContain(`class="${gifButton}"`);
    expect(html).toMatch(/<button[^>]*>add a voice<\/button>/);
    expect(html).not.toContain(VOICE_WARNING);
  });

  it("open: every voice by name, the text box, the counter, check, the warning and remove", () => {
    const html = field({ value: { key: "robot", text: "" } });
    expect(html).toContain(">the robot<");
    expect(html).toContain(">baby<");
    expect(html).toContain('maxLength="300"');
    expect(html).toContain(">0/150<");
    expect(html).toMatch(/<button[^>]*>check<\/button>/);
    expect(html).toContain(VOICE_WARNING);
    expect(html).toMatch(/<button[^>]*>remove<\/button>/);
    expect(html).not.toContain(">add a voice<");
  });

  it("the picked voice is pressed, and the counter follows the text", () => {
    const html = field({ value: { key: "baby", text: "gm chad" } });
    expect(html).toMatch(/aria-pressed="true"[^>]*>baby</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>the robot</);
    expect(html).toContain(">7/150<");
  });

  it("a play circle only for a voice with a sample", () => {
    const open = { key: "robot", text: "" };
    const html = field({ value: open, samples: { robot: true, baby: false } });
    expect(html.match(/aria-label="play [^"]* sample"/g) ?? []).toHaveLength(1);
    expect(html).toContain('aria-label="play the robot sample"');
    expect(html).not.toContain('aria-label="play baby sample"');
    const none = field({ value: open });
    expect(none.match(/aria-label="play [^"]* sample"/g) ?? []).toHaveLength(0);
  });

  it("opens with the first voice picked, its pill with the white border", () => {
    const html = field({ value: firstVoiceDraft(VOICES) });
    expect(html).toMatch(/aria-pressed="true"[^>]*>the robot</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>baby</);
    expect(html.match(/border-chad-text/g) ?? []).toHaveLength(1);
  });

  it("never names a voice id or a key in the text", () => {
    const html = field({ value: { key: "robot", text: "" }, samples: { robot: true } });
    expect(html).not.toContain("fake-voice");
  });
});

describe("the voice pills", () => {
  const robot = { key: "robot", name: "the robot" };
  const pill = (props: Partial<Parameters<typeof VoicePill>[0]> = {}) =>
    renderToStaticMarkup(
      <VoicePill
        voice={robot}
        picked={false}
        sample
        playing={false}
        onPick={() => {}}
        onPlay={() => {}}
        {...props}
      />,
    );

  it("one round pill: the play circle on the left, then the name", () => {
    const html = pill();
    expect(html).toMatch(/^<div[^>]*class="[^"]*rounded-full/);
    const circle = html.indexOf('aria-label="play the robot sample"');
    const name = html.indexOf(">the robot<");
    expect(circle).toBeGreaterThan(-1);
    expect(name).toBeGreaterThan(circle);
    expect(html).toContain("<svg");
    expect(html).not.toContain(">play<");
  });

  it("the name picks: pressed, and the picked pill has a 1px --chad-text border", () => {
    const picked = pill({ picked: true });
    expect(picked).toMatch(/aria-pressed="true"[^>]*>the robot</);
    expect(picked).toMatch(/^<div[^>]*class="[^"]*\bborder\b[^"]*\bborder-chad-text\b/);
    const other = pill();
    expect(other).toMatch(/aria-pressed="false"[^>]*>the robot</);
    expect(other).not.toContain("border-chad-text");
  });

  it("hover: no frame inside the pill, a small brighten of the pill; a round keyboard ring", () => {
    const html = pill();
    expect(html).not.toMatch(/class="[^"]*\binteractive\b/);
    expect(html).toMatch(/^<div[^>]*class="[^"]*hover:brightness-110/);
    const buttons = html.match(/<button[^>]*class="[^"]*"/g) ?? [];
    expect(buttons).toHaveLength(2);
    for (const b of buttons) expect(b).toMatch(/focus-visible:rounded-full/);
    expect(pill({ picked: true })).not.toContain("hover:brightness");
  });

  it("while playing: a stop icon and the soft white pulse ring", () => {
    const html = pill({ playing: true });
    expect(html).toContain('aria-label="stop the robot sample"');
    expect(html).not.toContain('aria-label="play the robot sample"');
    expect(html).toContain('class="voice-pulse');
    expect(pill()).not.toContain("voice-pulse");
  });

  it("no mint in the pill", () => {
    expect(pill({ picked: true, playing: true })).not.toContain("accent");
  });

  it("a voice without a sample: the name only, no circle", () => {
    const html = pill({ sample: false });
    expect(html).not.toContain('sample"');
    expect(html).not.toContain("<svg");
    expect(html).toContain(">the robot<");
  });
});

describe("the pulse", () => {
  const css = readFileSync(join(SRC, "app", "globals.css"), "utf8");
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at) + 1);
  };

  it("one 400 ms pulse every 1.2 s, the exit easing, in --chad-text", () => {
    expect(block(".voice-pulse")).toMatch(
      /animation: voice-pulse 1200ms var\(--ease-exit\) infinite/,
    );
    const frames = css.slice(css.indexOf("@keyframes voice-pulse"));
    expect(frames).toMatch(/33\.333%/);
    expect(block(".voice-pulse")).toContain("var(--chad-text)");
    expect(block(".voice-pulse")).not.toContain("accent");
  });

  it("reduced motion: no pulse", () => {
    const reduced = css.match(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.voice-pulse \{[^}]*\}/,
    );
    expect(reduced?.[0]).toContain("display: none");
  });
});

describe("never a text without a voice", () => {
  const voiceField = readFileSync(join(SRC, "components", "create", "VoiceField.tsx"), "utf8");
  const form = readFileSync(join(SRC, "components", "create", "form.ts"), "utf8");

  it("the open draft is the first voice of the list with an empty text", () => {
    expect(firstVoiceDraft(VOICES)).toEqual({ key: "robot", text: "" });
    expect(firstVoiceDraft([{ key: "baby", name: "baby" }])).toEqual({ key: "baby", text: "" });
    expect(firstVoiceDraft([])).toBeNull();
  });

  it("`add a voice` opens with that draft, never a draft with no key", () => {
    expect(voiceField).toContain("onChange(firstVoiceDraft(voices))");
    expect(voiceField).not.toContain("key: null");
  });

  it("a voice draft always has a key", () => {
    expect(form).toMatch(/interface VoiceDraft \{\s*readonly key: string;/);
  });

  it("an open field with a text sends that text with its voice", () => {
    const draft = firstVoiceDraft(VOICES);
    const state = reduceForm(initialForm(chainPills(), "drop"), {
      type: "voice",
      value: draft === null ? null : { ...draft, text: "gm chad" },
    });
    expect(voiceForSubmit(state)).toEqual({ key: "robot", text: "gm chad" });
  });
});

describe("the create page", () => {
  const text = readFileSync(join(SRC, "components", "create", "CreateDrop.tsx"), "utf8");

  it("puts the voice field right under the GIF field", () => {
    expect(text).toContain("<VoiceField");
    expect(text.indexOf("<VoiceField")).toBeGreaterThan(text.indexOf("<GifField"));
    expect(text.indexOf("<VoiceField")).toBeLessThan(text.indexOf('htmlFor="refund"'));
  });

  it("reads the voice list and sends the voice with the create", () => {
    expect(text).toContain("listVoices(");
    expect(text).toContain("voiceForSubmit(form)");
    expect(text).toMatch(/voice: sentVoice/);
  });
});

describe("/terms", () => {
  const text = readFileSync(join(SRC, "app", "terms", "page.tsx"), "utf8");

  it("has its own `voice messages` section with the line", () => {
    expect(text).toContain('title: "voice messages"');
    expect(text).toContain(
      '"the text of a voice message is sent to ElevenLabs to make the audio."',
    );
  });

  it("after `your part` and before `no warranty`", () => {
    const at = (title: string) => text.indexOf(`title: "${title}"`);
    expect(at("voice messages")).toBeGreaterThan(at("your part"));
    expect(at("voice messages")).toBeLessThan(at("no warranty"));
  });
});

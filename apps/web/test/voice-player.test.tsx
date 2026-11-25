/**
 * The voice player, build piece V12: the made and loading
 * buttons, the words on time, the waiting reads, the glow and the pop. The word times run on
 * fake timers; the components render with `react-dom/server`, no browser. Fake clips only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VoiceBox, VoicePlayer, VoiceWords } from "@/components/drops/VoicePlayer";
import type { VoiceAnswer } from "@/lib/api";
import {
  VOICE_REREAD,
  WAVE_BARS,
  nextReadDelay,
  scheduleWords,
  waveBars,
  wordsShownAt,
} from "@/lib/voice-player";

const SRC = join(__dirname, "..", "src");
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");
const WORDS = [
  { w: "gm", s: 0, e: 280 },
  { w: "fake", s: 300, e: 700 },
  { w: "chad", s: 900, e: 1400 },
];
const MADE: VoiceAnswer = { state: "made", name: "the robot", text: "gm fake chad", words: WORDS };
const WAITING: VoiceAnswer = { state: "waiting", name: "the robot" };

afterEach(() => {
  vi.useRealTimers();
});

describe("the words on time", () => {
  it("each word shows at its s, one by one, and the ones said stay", () => {
    vi.useFakeTimers();
    const shown: number[] = [];
    scheduleWords(WORDS, (count) => shown.push(count));
    vi.advanceTimersByTime(0);
    expect(shown).toEqual([1]);
    vi.advanceTimersByTime(299);
    expect(shown).toEqual([1]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([1, 2]);
    vi.advanceTimersByTime(599);
    expect(shown).toEqual([1, 2]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([1, 2, 3]);
    vi.advanceTimersByTime(10_000);
    expect(shown).toEqual([1, 2, 3]);
  });

  it("a stop cancels the words not shown yet", () => {
    vi.useFakeTimers();
    const shown: number[] = [];
    const cancel = scheduleWords(WORDS, (count) => shown.push(count));
    vi.advanceTimersByTime(300);
    cancel();
    vi.advanceTimersByTime(10_000);
    expect(shown).toEqual([1, 2]);
  });

  it("starts again from the first word", () => {
    vi.useFakeTimers();
    const shown: number[] = [];
    scheduleWords(WORDS, (count) => shown.push(count))();
    scheduleWords(WORDS, (count) => shown.push(count));
    vi.advanceTimersByTime(900);
    expect(shown).toEqual([1, 2, 3]);
  });
});

describe("a waiting clip reads again", () => {
  it("every 3 seconds for the first minute, then every 15, and stops at 10 minutes", () => {
    expect(VOICE_REREAD).toEqual({
      fastMs: 3_000,
      fastForMs: 60_000,
      slowMs: 15_000,
      stopAfterMs: 600_000,
    });
    expect(nextReadDelay(0)).toBe(3_000);
    expect(nextReadDelay(59_999)).toBe(3_000);
    expect(nextReadDelay(60_000)).toBe(15_000);
    expect(nextReadDelay(599_999)).toBe(15_000);
    expect(nextReadDelay(600_000)).toBeNull();
    expect(nextReadDelay(900_000)).toBeNull();
  });
});

describe("the button", () => {
  const html = (answer: VoiceAnswer | null) =>
    renderToStaticMarkup(<VoicePlayer answer={answer} audioUrl="/api/drops/0xd/voice" />);

  it("null: nothing at all", () => {
    expect(html(null)).toBe("");
  });

  it("waiting: the same button, greyed and not pressable, `voice message` and `loading`", () => {
    const markup = html(WAITING);
    expect(markup).toMatch(/<button[^>]*disabled=""/);
    expect(markup).toMatch(/<span class="voice-glitch[^"]*">voice message<\/span>/);
    expect(markup).toContain("loading");
    expect(markup).not.toContain("the robot");
    expect(markup).not.toContain("ai voice");
    expect(markup).not.toContain("gm fake chad");
  });

  it("made: a play button labelled `voice message`, no voice name, no `ai voice`", () => {
    const markup = html(MADE);
    expect(markup).toMatch(/<button[^>]*aria-label="play voice message"/);
    expect(markup).not.toMatch(/disabled=""/);
    expect(markup).toMatch(/<span class="voice-glitch[^"]*">voice message<\/span>/);
    expect(markup).not.toContain("the robot");
    expect(markup).not.toContain("ai voice");
    expect(markup).not.toContain("loading");
    expect(markup).not.toContain(">gm<");
    expect(markup).not.toContain("<audio");
    expect(markup).not.toContain("/api/drops/0xd/voice");
  });
});

describe("the player box", () => {
  const box = (props: Partial<Parameters<typeof VoiceBox>[0]> = {}) =>
    renderToStaticMarkup(
      <VoiceBox
        seed="0xd0"
        state="made"
        playing={false}
        progress={0}
        onToggle={() => {}}
        {...props}
      />,
    );
  const bars = (markup: string, layer: string) => {
    const at = markup.indexOf(`class="${layer}"`);
    const end = markup.indexOf("</span>", at);
    return [...markup.slice(at, end).matchAll(/height:(\d+)%/g)].map((m) => Number(m[1]));
  };

  it("a big round mint play button on the left, `play voice message`, then the label", () => {
    const markup = box();
    expect(markup).toMatch(/^<div class="[^"]*voice-box/);
    expect(markup).toMatch(
      /<button[^>]*aria-label="play voice message"[^>]*class="[^"]*voice-play/,
    );
    expect(markup.indexOf("voice-play")).toBeLessThan(markup.indexOf(">voice message<"));
    expect(markup).toMatch(/<span class="voice-glitch[^"]*">voice message<\/span>/);
  });

  it("playing: the button is a pause button, `pause voice message`", () => {
    const markup = box({ playing: true, progress: 0.25 });
    expect(markup).toMatch(/<button[^>]*aria-label="pause voice message"/);
    expect(markup).not.toContain("play voice message");
  });

  it("the waveform: one progress bar for screen readers, the bars hidden from them", () => {
    const markup = box({ progress: 0.4 });
    expect(markup).toMatch(
      /role="progressbar" aria-label="voice message progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="40"/,
    );
    expect(markup).toMatch(/class="voice-bars" aria-hidden="true"/);
    expect(markup).toMatch(/class="voice-bars-lit" aria-hidden="true"/);
  });

  it("grey bars, and a mint copy shown from the left up to the progress", () => {
    expect(box({ progress: 0 })).toContain("clip-path:inset(0 100% 0 0)");
    expect(box({ progress: 0.25 })).toContain("clip-path:inset(0 75% 0 0)");
    expect(box({ progress: 1 })).toContain("clip-path:inset(0 0% 0 0)");
    expect(box({ progress: 3 })).toContain("clip-path:inset(0 0% 0 0)");
    expect(box({ progress: -1 })).toContain("clip-path:inset(0 100% 0 0)");
  });

  it("the bars come from the drop id: the same drop the same bars, both layers alike", () => {
    const one = box({ seed: "0xd0" });
    expect(bars(one, "voice-bars")).toHaveLength(WAVE_BARS);
    expect(bars(one, "voice-bars")).toEqual(bars(one, "voice-bars-lit"));
    expect(bars(box({ seed: "0xd0" }), "voice-bars")).toEqual(bars(one, "voice-bars"));
    expect(bars(box({ seed: "0xd1" }), "voice-bars")).not.toEqual(bars(one, "voice-bars"));
  });

  it("waiting: the same box greyed, the button not pressable, `loading`, no progress", () => {
    const markup = box({ state: "waiting" });
    expect(markup).toMatch(/^<div class="[^"]*opacity-50/);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*aria-label="voice message loading"/);
    expect(markup).toContain("loading");
    expect(markup).not.toContain("progressbar");
  });

  it("the player uses the box with the drop address, the words stay under it", () => {
    const markup = renderToStaticMarkup(
      <VoicePlayer answer={MADE} audioUrl="/api/drops/0xd/voice" address="0xd" />,
    );
    expect(markup).toContain("voice-box");
    expect(bars(markup, "voice-bars")).toEqual(bars(box({ seed: "0xd" }), "voice-bars"));
    const text = read("components", "drops", "VoicePlayer.tsx");
    expect(text.indexOf("<VoiceBox")).toBeLessThan(text.indexOf("<VoiceWords"));
  });

  it("the progress comes from the audio's own time, no audio analysis", () => {
    const text = read("components", "drops", "VoicePlayer.tsx");
    expect(text).toContain("currentTime");
    expect(text).toContain("requestAnimationFrame(");
    expect(text).not.toMatch(/AudioContext|AnalyserNode|decodeAudioData/);
  });

  it("the look: mint button with hover, pressed and focus, grey bars, mint lit bars", () => {
    const css = read("app", "globals.css");
    const block = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      return at < 0 ? "" : css.slice(at, css.indexOf("}", at) + 1);
    };
    expect(block(".voice-play")).toContain("background: var(--chad-accent)");
    expect(block(".voice-play")).toContain("color: var(--chad-accent-ink)");
    expect(block(".voice-play:hover")).toContain("var(--chad-accent-hover)");
    expect(block(".voice-play:active")).toContain("var(--chad-accent-press)");
    expect(block(".voice-play:focus-visible")).toContain("outline");
    expect(block(".voice-bars i")).toContain("var(--chad-text-mute)");
    expect(block(".voice-bars-lit i")).toContain("var(--chad-accent)");
  });
});

describe("the bars", () => {
  it("a fixed pattern per drop id, each bar between 25% and 100%", () => {
    const a = waveBars("0xd0");
    expect(a).toHaveLength(WAVE_BARS);
    expect(waveBars("0xd0")).toEqual(a);
    expect(waveBars("0xd1")).not.toEqual(a);
    for (const h of [...a, ...waveBars("So1anaDrop1111")]) {
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(25);
      expect(h).toBeLessThanOrEqual(100);
    }
    expect(new Set(a).size).toBeGreaterThan(5);
  });
});

describe("pause and play on", () => {
  it("the words said by a time", () => {
    expect(wordsShownAt(WORDS, 0)).toBe(1);
    expect(wordsShownAt(WORDS, 299)).toBe(1);
    expect(wordsShownAt(WORDS, 300)).toBe(2);
    expect(wordsShownAt(WORDS, 5_000)).toBe(3);
  });

  it("play on from a time: the words said show at once, the rest on time", () => {
    vi.useFakeTimers();
    const shown: number[] = [];
    scheduleWords(WORDS, (count) => shown.push(count), 400);
    vi.advanceTimersByTime(0);
    expect(shown).toEqual([1, 2]);
    vi.advanceTimersByTime(499);
    expect(shown).toEqual([1, 2]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([1, 2, 3]);
  });
});

describe("the words", () => {
  it("the shown words in the h2 size with the glow, each one popping in", () => {
    const markup = renderToStaticMarkup(<VoiceWords words={WORDS} shown={2} />);
    expect(markup).toMatch(/<p class="[^"]*type-h2[^"]*voice-words[^"]*"/);
    expect(markup.match(/class="voice-word"/g) ?? []).toHaveLength(2);
    expect(markup).toContain(">gm<");
    expect(markup).toContain(">fake<");
    expect(markup).not.toContain(">chad<");
  });

  it("nothing before the first word", () => {
    expect(renderToStaticMarkup(<VoiceWords words={WORDS} shown={0} />)).toBe("");
  });

  it("no `ai voice` line under the words: only the words", () => {
    const markup = renderToStaticMarkup(<VoiceWords words={WORDS} shown={3} />);
    expect(markup).toMatch(/^<p class="[^"]*voice-words[^"]*">.*<\/p>$/);
    expect(markup.match(/<p /g) ?? []).toHaveLength(1);
    expect(markup).not.toContain("ai voice");
  });

  it("no ai note on the drop page, the claim card or the create page sample", () => {
    for (const file of [
      ["components", "drops", "VoicePlayer.tsx"],
      ["components", "create", "VoiceField.tsx"],
    ]) {
      const text = read(...file);
      expect(text).not.toContain("ai voice");
      expect(text).not.toContain("aiNote");
    }
    const markup = renderToStaticMarkup(
      <VoicePlayer answer={MADE} audioUrl="/api/drops/0xd/voice" address="0xd" />,
    );
    expect(markup).not.toContain("ai voice");
  });

  it("white words with a white glow, a 240 ms pop with the enter easing, none under reduced motion", () => {
    const css = read("app", "globals.css");
    const words = css.slice(
      css.indexOf(".voice-words {"),
      css.indexOf("}", css.indexOf(".voice-words {")),
    );
    expect(words).toContain("color: var(--chad-text)");
    expect(words).toContain("text-shadow");
    expect(words).toContain("var(--chad-text)");
    expect(words).not.toMatch(/#[0-9a-fA-F]{3,8}|--chad-accent/);
    const word = css.slice(
      css.indexOf(".voice-word {"),
      css.indexOf("}", css.indexOf(".voice-word {")),
    );
    expect(word).toContain("animation: voice-pop 240ms var(--ease-enter)");
    const pop = css.slice(css.indexOf("@keyframes voice-pop"), css.indexOf(".voice-word {"));
    expect(pop).toMatch(/opacity/);
    expect(pop).toMatch(/transform/);
    expect(pop).not.toMatch(/\btop\b|\bleft\b/);
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.voice-word \{\s*animation: none;/,
    );
  });
});

describe("the glitch", () => {
  const css = read("app", "globals.css");
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at) + 1);
  };
  const frames = () => {
    const at = css.indexOf("@keyframes voice-glitch");
    return at < 0 ? "" : css.slice(at, css.indexOf("\n}\n", at) + 2);
  };

  it("once when it shows, then every 3 seconds", () => {
    expect(block(".voice-glitch")).toMatch(/animation: voice-glitch 3000ms [^;]*infinite/);
  });

  it("under 400 ms: every move sits in the first 10%, 300 ms of the 3 s", () => {
    const stops = [...frames().matchAll(/^\s*(\d+(?:\.\d+)?)%\s*[{,]/gm)].map((m) => Number(m[1]));
    expect(stops.length).toBeGreaterThan(2);
    const moving = stops.filter((stop) => stop > 0 && stop < 100);
    expect(Math.max(...moving)).toBeLessThanOrEqual(10);
    expect(frames()).toMatch(/10%,\s*100% \{\s*opacity: 1;\s*transform: none;\s*clip-path: none;/);
  });

  it("a shake and a broken signal: transform, opacity and clip only, no mint, no new colour", () => {
    const text = frames();
    expect(text).toContain("transform:");
    expect(text).toContain("clip-path:");
    expect(text).toContain("opacity:");
    expect(text).not.toMatch(/#[0-9a-fA-F]{3,8}|accent|\btop\b|\bleft\b/);
    const colours = [...text.matchAll(/var\((--[a-z-]+)\)/g)].map((m) => m[1]);
    for (const colour of colours) expect(["--chad-text", "--chad-text-dim"]).toContain(colour);
  });

  it("reduced motion: no glitch, the label stays still", () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.voice-glitch \{\s*animation: none;/,
    );
  });
});

describe("where it shows", () => {
  it("the drop page, live and after: under the sender row", () => {
    for (const file of ["LiveView.tsx", "AfterView.tsx"]) {
      const text = read("components", "drops", file);
      expect(text).toContain("<VoicePlayer");
      expect(text.indexOf("<VoicePlayer")).toBeGreaterThan(text.indexOf("<AfterPicture"));
    }
  });

  it("the claim page's open drop card: under the sender row; never the list rows", () => {
    const text = read("components", "drops", "ClaimView.tsx");
    expect(text.match(/<VoicePlayer/g) ?? []).toHaveLength(1);
    expect(text.indexOf("<VoicePlayer")).toBeGreaterThan(
      text.indexOf("from @${item.sender.handle}"),
    );
  });

  it("a waiting clip reads the drop again through the drop route", () => {
    const text = read("components", "drops", "VoicePlayer.tsx");
    expect(text).toContain("nextReadDelay(");
    expect(text).toContain("getDrop(");
  });

  it("the create page sample uses the same player, the words under the voice list", () => {
    const text = read("components", "create", "VoiceField.tsx");
    expect(text).toContain("useVoicePlayback(");
    expect(text).toContain("<VoiceWords");
    expect(text).toContain("getVoiceSample(");
  });
});

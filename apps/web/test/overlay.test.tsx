/**
 * The overlay page `/overlay` for OBS, build piece: the secret
 * from the fragment only, a ticket then the feed, one clip at a time oldest first, 4 seconds
 * after the last word, skip, pause, resume and the test clip from `control`, a new ticket when
 * the feed drops. No QR on this page since; the clip card nearly solid dark. Rendered with `react-dom/server`; `fetch` stubbed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VoiceWords } from "@/components/drops/VoicePlayer";
import { OverlayView } from "@/components/profile/OverlayStage";
import { getOverlayTicket, markOverlayPlayed, overlayLivePath } from "@/lib/api";
import {
  CLIP_TAIL_MS,
  clipEndDelayMs,
  coinLogoOf,
  initialOverlay,
  overlayReducer,
  playedDropOf,
  reconnectDelayMs,
  secretFromHash,
  type OverlayClip,
  type OverlayEvent,
  type OverlayState,
} from "@/lib/overlay";
import { proxy } from "@/proxy";

const SECRET = "Zq8vR2kLmN4pXw7sT1uYb3cDe5fGh6jK9aB0oP_-Qz1";
const WORDS = [
  { w: "gm", s: 0, e: 300 },
  { w: "streamer", s: 350, e: 1200 },
];

function clip(drop: string, extra: Partial<OverlayClip> = {}): OverlayClip {
  return {
    drop,
    sender: "chad",
    senderImageUrl: "https://pbs.twimg.com/profile_images/1/a.png",
    amount: "0.001",
    coin: "ETH",
    coinLogoUrl: null,
    text: "gm streamer",
    words: WORDS,
    ...extra,
  };
}

const TEST_CLIP: OverlayClip = {
  test: true,
  drop: null,
  sender: "dropchad",
  senderImageUrl: null,
  amount: null,
  coin: null,
  coinLogoUrl: null,
  text: "gm this is a sample",
  words: WORDS,
  audioUrl: "/api/voices/robot/sample/audio",
};

const run = (events: OverlayEvent[], from: OverlayState = initialOverlay) =>
  events.reduce(overlayReducer, from);

const snapshot = (clips: OverlayClip[], paused = false): OverlayEvent => ({
  type: "snapshot",
  handle: "moon_fren",
  paused,
  clips,
});

describe("the secret, from the fragment only", () => {
  it("reads k from the hash", () => {
    expect(secretFromHash(`#k=${SECRET}`)).toBe(SECRET);
    expect(secretFromHash(`#x=1&k=${SECRET}`)).toBe(SECRET);
  });

  it("no k, an empty k or a bad shape is null", () => {
    for (const hash of ["", "#", "#k=", "#k=a b", `#k=${"a".repeat(129)}`, "#k=%00"]) {
      expect(secretFromHash(hash), hash).toBeNull();
    }
  });
});

describe("the api calls: the secret only in a body, never in a url", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(answer: unknown) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        calls.push({ url: url.replace(/^https?:\/\/[^/]+/, ""), init });
        return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
      }),
    );
    return calls;
  }

  it("the ticket: POST /api/overlay/ticket with { k }", async () => {
    const calls = stub({ ticket: "t1" });
    expect(await getOverlayTicket(SECRET)).toEqual({ ticket: "t1" });
    expect(calls[0]?.url).toBe("/api/overlay/ticket");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({ k: SECRET });
    expect(calls[0]?.init?.referrerPolicy).toBe("no-referrer");
  });

  it("played: POST /api/overlay/played with { k, drop }", async () => {
    const calls = stub({ ok: true });
    await markOverlayPlayed(SECRET, "0xabc");
    expect(calls[0]?.url).toBe("/api/overlay/played");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({ k: SECRET, drop: "0xabc" });
    for (const call of calls) expect(call.url).not.toContain(SECRET);
  });

  it("the feed url carries the ticket only", () => {
    expect(overlayLivePath("a+b/c")).toBe("/api/overlay/live?t=a%2Bb%2Fc");
  });
});

describe("the queue", () => {
  it("the snapshot: oldest first, the first one plays", () => {
    const state = run([snapshot([clip("0x1"), clip("0x2")])]);
    expect(state.current?.drop).toBe("0x1");
    expect(state.queue.map((c) => c.drop)).toEqual(["0x2"]);
    expect(state).toMatchObject({ handle: "moon_fren", paused: false });
  });

  it("one at a time: a voice waits until done, then plays", () => {
    const state = run([snapshot([clip("0x1")]), { type: "voice", clip: clip("0x2") }]);
    expect(state.current?.drop).toBe("0x1");
    const next = overlayReducer(state, { type: "done" });
    expect(next.current?.drop).toBe("0x2");
    expect(next.playing).toBe(state.playing + 1);
    expect(overlayReducer(next, { type: "done" }).current).toBeNull();
  });

  it("each clip once: a repeat voice or a reconnect snapshot adds nothing", () => {
    const state = run([
      snapshot([clip("0x1")]),
      { type: "voice", clip: clip("0x1") },
      { type: "voice", clip: clip("0x2") },
      snapshot([clip("0x1"), clip("0x2"), clip("0x3")]),
    ]);
    expect(state.current?.drop).toBe("0x1");
    expect(state.queue.map((c) => c.drop)).toEqual(["0x2", "0x3"]);
  });

  it("pause holds the next clip, the one playing goes on; resume frees it", () => {
    const paused = run([
      snapshot([clip("0x1"), clip("0x2")]),
      { type: "control", control: { type: "pause" } },
    ]);
    expect(paused.current?.drop).toBe("0x1");
    const held = overlayReducer(paused, { type: "done" });
    expect(held.current).toBeNull();
    expect(held.queue).toHaveLength(1);
    const resumed = overlayReducer(held, { type: "control", control: { type: "resume" } });
    expect(resumed.current?.drop).toBe("0x2");
  });

  it("a paused snapshot holds from the start", () => {
    const state = run([snapshot([clip("0x1")], true)]);
    expect(state.current).toBeNull();
    expect(state.paused).toBe(true);
  });

  it("skip ends the clip playing now; the next one starts", () => {
    const state = run([
      snapshot([clip("0x1"), clip("0x2")]),
      { type: "control", control: { type: "skip" } },
    ]);
    expect(state.current?.drop).toBe("0x2");
  });

  it("the test clip goes first in line and plays even while paused", () => {
    const state = run([
      snapshot([clip("0x1"), clip("0x2")]),
      { type: "control", control: { type: "test", clip: TEST_CLIP } },
    ]);
    expect(state.queue.map((c) => c.drop)).toEqual([null, "0x2"]);
    const paused = run([
      snapshot([], true),
      { type: "control", control: { type: "test", clip: TEST_CLIP } },
    ]);
    expect(paused.current?.test).toBe(true);
  });

  it("played is marked for a drop clip that ends or is skipped, never for the test clip", () => {
    const state = run([snapshot([clip("0x1")])]);
    expect(playedDropOf(state, { type: "done" })).toBe("0x1");
    expect(playedDropOf(state, { type: "control", control: { type: "skip" } })).toBe("0x1");
    expect(playedDropOf(state, { type: "control", control: { type: "pause" } })).toBeNull();
    const test = run([
      snapshot([]),
      { type: "control", control: { type: "test", clip: TEST_CLIP } },
    ]);
    expect(playedDropOf(test, { type: "done" })).toBeNull();
    expect(playedDropOf(initialOverlay, { type: "done" })).toBeNull();
  });
});

describe("the timing", () => {
  it("a clip ends 4 seconds after its last word ends", () => {
    expect(CLIP_TAIL_MS).toBe(4_000);
    expect(clipEndDelayMs(WORDS)).toBe(5_200);
    expect(clipEndDelayMs([])).toBe(4_000);
  });

  it("a dropped feed is tried again: 1, 2, 5, 10, then every 30 seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(reconnectDelayMs)).toEqual([
      1_000, 2_000, 5_000, 10_000, 30_000, 30_000, 30_000,
    ]);
  });
});

describe("the coin logo", () => {
  it("the token's logo, else the chain coin's own mark", () => {
    expect(coinLogoOf(clip("0x1", { coinLogoUrl: "/api/tokens/x/logo?chain=solana" }))).toBe(
      "/api/tokens/x/logo?chain=solana",
    );
    expect(coinLogoOf(clip("0x1", { coin: "ETH" }))).toBe("/chains/ethereum.svg");
    expect(coinLogoOf(clip("0x1", { coin: "SOL" }))).toBe("/chains/solana.svg");
    expect(coinLogoOf(clip("0x1", { coin: "FAKE" }))).toBeNull();
    expect(coinLogoOf(TEST_CLIP)).toBeNull();
  });
});

describe("the view", () => {
  const playing = run([snapshot([clip("0x1")])]);

  it("a clip: the sender picture and name, the amount with the coin logo, the words said", () => {
    const html = renderToStaticMarkup(<OverlayView state={playing} shown={1} />);
    expect(html).toContain('src="https://pbs.twimg.com/profile_images/1/a.png"');
    expect(html).toContain("@chad");
    expect(html).toContain("0.001 ETH");
    expect(html).toContain('src="/chains/ethereum.svg"');
    expect(html).toContain("voice-word");
    expect(html).toContain(">gm<");
    expect(html).not.toContain(">streamer<");
    expect(html).toContain("overlay-pop");
  });

  it("the test clip: dropchad, a test label, no amount", () => {
    const test = run([
      snapshot([]),
      { type: "control", control: { type: "test", clip: TEST_CLIP } },
    ]);
    const html = renderToStaticMarkup(<OverlayView state={test} shown={0} />);
    expect(html).toContain("@dropchad");
    expect(html).toContain(">test<");
    expect(html).not.toContain("ETH");
  });

  it("nothing playing: no clip card", () => {
    const html = renderToStaticMarkup(<OverlayView state={run([snapshot([])])} shown={0} />);
    expect(html).not.toContain("overlay-pop");
  });

  it("no QR on the overlay any more", () => {
    const html = renderToStaticMarkup(<OverlayView state={playing} shown={0} />);
    expect(html).not.toContain("data-corner");
    expect(html).not.toContain("qr code");
    expect(html).not.toContain("dropchad.com/@");
  });

  it("the clip card: nearly solid dark, so the words read on any game", () => {
    const html = renderToStaticMarkup(<OverlayView state={playing} shown={0} />);
    expect(html).not.toContain("bg-chad-surface/90");
    const css = readFileSync(join(__dirname, "../src/app/globals.css"), "utf8");
    const card = /\.overlay-card \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(card).toMatch(/background:\s*color-mix\(in srgb, var\(--chad-bg\) 94%, transparent\)/);
  });

  it("a line when the link is not valid", () => {
    const html = renderToStaticMarkup(
      <OverlayView state={initialOverlay} shown={0} problem="bad_link" />,
    );
    expect(html).toContain(
      "this overlay link is not valid. make a new one on dropchad.com/stream.",
    );
  });

  it("big for a 1080p stream: the words, the name and the card, on the overlay only", () => {
    const html = renderToStaticMarkup(<OverlayView state={playing} shown={2} />);
    expect(html).toContain("overlay-card");
    expect(html).toContain('width="72"');
    expect(html).toMatch(/class="[^"]*overlay-name[^"]*"[^>]*>@chad</);
    const css = readFileSync(join(__dirname, "../src/app/globals.css"), "utf8");
    const words = /\.overlay-card \.voice-words \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(words).toMatch(/font-size:\s*2\.75rem/);
    const name = /\.overlay-name \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(name).toMatch(/font-size:\s*2rem/);
  });

  it("the drop page player keeps its own size", () => {
    const html = renderToStaticMarkup(<VoiceWords words={WORDS} shown={2} />);
    expect(html).toContain('class="type-h2 voice-words mt-3"');
    expect(html).not.toContain("overlay");
  });

  it("reduced motion: no pop", () => {
    const css = readFileSync(join(__dirname, "../src/app/globals.css"), "utf8");
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.overlay-pop \{\s*animation: none;/,
    );
  });
});

describe("the page", () => {
  const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");

  it("noindex, no referrer, and not found while the switch is off", () => {
    const page = read("src/app/overlay/page.tsx");
    expect(page).toMatch(/index:\s*false/);
    expect(page).toMatch(/referrer:\s*"no-referrer"/);
    expect(page).toContain("overlaySwitchOn");
    expect(page).toContain("notFound()");
  });

  it("the secret is never logged or stored, and read from the fragment only", () => {
    const stage = read("src/components/profile/OverlayStage.tsx");
    expect(stage).not.toMatch(/console\.|localStorage|sessionStorage|indexedDB|document\.cookie/);
    expect(stage).toContain("window.location.hash");
    expect(stage).not.toMatch(/location\.(search|href)/);
  });

  it("next.config sends Referrer-Policy no-referrer on /overlay, after the site rule", async () => {
    const config = (await import("../next.config")).default;
    const rules = (await config.headers?.()) ?? [];
    const site = rules.findIndex((rule) => rule.source === "/(.*)");
    const overlay = rules.findIndex((rule) => rule.source === "/overlay");
    expect(overlay).toBeGreaterThan(site);
    expect(rules[overlay]?.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
  });

  it("the proxy marks /overlay bare for the layout, and only /overlay", () => {
    const bare = (path: string, sent?: string) => {
      const request = new NextRequest(`https://dropchad.com${path}`, {
        headers: sent === undefined ? {} : { "x-dc-bare": sent },
      });
      return proxy(request).headers.get("x-middleware-request-x-dc-bare");
    };
    expect(bare("/overlay")).toBe("overlay");
    expect(bare("/stream")).toBeNull();
    // A visitor cannot ask for the bare layout on another page.
    expect(bare("/", "overlay")).toBeNull();
  });

  it("the layout draws only the page while bare: no header, footer or popups", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain('get("x-dc-bare") === "overlay"');
    expect(layout).toMatch(/if \(bare\)/);
  });
});

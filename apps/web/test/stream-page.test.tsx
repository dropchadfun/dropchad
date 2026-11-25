/**
 * The stream page `/stream`, build piece: the overlay
 * link shown once, the chat link with its ready line and QR code, the QR page link for OBS
 * the settings with pause,
 * skip and test. Rendered with `react-dom/server`, no browser; the api is a stubbed `fetch`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StreamPageView, type StreamPageViewProps } from "@/components/profile/StreamPage";
import {
  CHAT_LINE_PREFIX,
  QR_PAGE_LINE,
  actionLine,
  chatLine,
  chatLink,
  linkLine,
  overlaySwitchOn,
  parseBlocked,
  parseMinUsd,
  qrPageLink,
  settingsForm,
} from "@/components/profile/stream-page";
import {
  getStreamOverlay,
  makeOverlayLink,
  pauseOverlay,
  saveOverlaySettings,
  skipOverlayClip,
  testOverlay,
  type OverlaySettings,
} from "@/lib/api";

const SETTINGS: OverlaySettings = {
  hasLink: true,
  minUsd: 2.5,
  blocked: ["badchad", "spam_1"],
  paused: false,
};
const LINK = `https://dropchad.com/overlay#k=${"A".repeat(43)}`;

describe("the api calls", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(answer: unknown = { ok: true }) {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        // No window in the test: the url carries the api origin; the path is what counts.
        calls.push({ url: url.replace(/^https?:\/\/[^/]+/, ""), init });
        return Promise.resolve(new Response(JSON.stringify(answer), { status: 200 }));
      }),
    );
    return calls;
  }

  const header = (init: RequestInit | undefined, name: string) =>
    (init?.headers as Record<string, string> | undefined)?.[name];

  it("GET /api/stream/overlay with the CSRF pair", async () => {
    const calls = stub(SETTINGS);
    expect(await getStreamOverlay("tok")).toEqual(SETTINGS);
    expect(calls[0]?.url).toBe("/api/stream/overlay");
    expect(calls[0]?.init?.method ?? "GET").toBe("GET");
    expect(header(calls[0]?.init, "x-dropchad-csrf")).toBe("tok");
  });

  it("POST /api/stream/overlay makes the link", async () => {
    const calls = stub({ link: LINK });
    expect(await makeOverlayLink("tok")).toEqual({ link: LINK });
    expect(calls[0]?.url).toBe("/api/stream/overlay");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(header(calls[0]?.init, "x-dropchad-csrf")).toBe("tok");
  });

  it("PUT /api/stream/overlay/settings sends the change as JSON", async () => {
    const calls = stub(SETTINGS);
    await saveOverlaySettings({ minUsd: 2.5, blocked: ["badchad"] }, "tok");
    expect(calls[0]?.url).toBe("/api/stream/overlay/settings");
    expect(calls[0]?.init?.method).toBe("PUT");
    expect(header(calls[0]?.init, "content-type")).toBe("application/json");
    expect(header(calls[0]?.init, "x-dropchad-csrf")).toBe("tok");
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      minUsd: 2.5,
      blocked: ["badchad"],
    });
  });

  it("skip, pause and test", async () => {
    const calls = stub();
    await skipOverlayClip("tok");
    await pauseOverlay(true, "tok");
    await testOverlay("tok");
    expect(calls.map((call) => `${String(call.init?.method)} ${call.url}`)).toEqual([
      "POST /api/stream/overlay/skip",
      "POST /api/stream/overlay/pause",
      "POST /api/stream/overlay/test",
    ]);
    expect(JSON.parse(calls[1]?.init?.body as string)).toEqual({ paused: true });
    for (const call of calls) expect(header(call.init, "x-dropchad-csrf")).toBe("tok");
  });
});

describe("the chat link", () => {
  it("is dropchad.com/@handle, with the ready line", () => {
    expect(chatLink("Moon_fren")).toBe("https://dropchad.com/@Moon_fren");
    expect(chatLine("Moon_fren")).toBe("drop me a voice on dropchad, dropchad.com/@Moon_fren");
    expect(CHAT_LINE_PREFIX).toBe("drop me a voice on dropchad, ");
  });
});

describe("the settings inputs", () => {
  it("minimum usd: a number from 0 to 10000, empty is 0", () => {
    expect(parseMinUsd("")).toBe(0);
    expect(parseMinUsd(" 2.5 ")).toBe(2.5);
    expect(parseMinUsd("0")).toBe(0);
    expect(parseMinUsd("10000")).toBe(10000);
    expect(parseMinUsd("$5")).toBe(5);
    for (const bad of ["-1", "10000.01", "abc", "1e3", "1,5", "Infinity"]) {
      expect(parseMinUsd(bad), bad).toBeNull();
    }
  });

  it("block list: handles by space, comma or line, @ dropped, small letters, each once", () => {
    expect(parseBlocked("")).toEqual({ ok: true, handles: [] });
    expect(parseBlocked("@BadChad, spam_1\nbadchad  x")).toEqual({
      ok: true,
      handles: ["badchad", "spam_1", "x"],
    });
  });

  it("block list: a bad handle or more than 100 names the problem", () => {
    expect(parseBlocked("ok bad-chad")).toEqual({ ok: false, line: "not an X handle: bad-chad" });
    expect(parseBlocked("a".repeat(16))).toEqual({
      ok: false,
      line: `not an X handle: ${"a".repeat(16)}`,
    });
    const many = Array.from({ length: 101 }, (_, i) => `chad${i}`).join(" ");
    expect(parseBlocked(many)).toEqual({ ok: false, line: "at most 100 names." });
  });

  it("the form starts from the stored settings", () => {
    expect(settingsForm(SETTINGS)).toEqual({ minUsd: "2.5", blocked: "badchad spam_1" });
    expect(settingsForm({ ...SETTINGS, minUsd: 0, blocked: [] })).toEqual({
      minUsd: "",
      blocked: "",
    });
  });
});

describe("the QR page link", () => {
  it("is dropchad.com/qr/<handle>, with the OBS line", () => {
    expect(qrPageLink("Moon_fren")).toBe("https://dropchad.com/qr/Moon_fren");
    expect(QR_PAGE_LINE).toBe(
      "add it as a second browser source in OBS, then move and resize it there.",
    );
  });
});

describe("the lines for api answers", () => {
  it("the new link", () => {
    expect(linkLine("rate_limited")).toBe("too many new links. try again in an hour.");
    expect(linkLine("other")).toBe("that did not work. try again.");
  });

  it("skip, pause, test and save", () => {
    expect(actionLine("test", "not_found")).toBe("no test voice yet.");
    expect(actionLine("test", "rate_limited")).toBe("one test every 10 seconds.");
    expect(actionLine("save", "rate_limited")).toBe("too many saves. wait a minute.");
    expect(actionLine("save", "invalid_body")).toBe("check the settings and save again.");
    expect(actionLine("skip", "other")).toBe("that did not work. try again.");
  });
});

describe("the switch", () => {
  it("only a 404 from the api is off; a 401, an error or no answer keeps the page", () => {
    expect(overlaySwitchOn(404)).toBe(false);
    expect(overlaySwitchOn(401)).toBe(true);
    expect(overlaySwitchOn(200)).toBe(true);
    expect(overlaySwitchOn(500)).toBe(true);
    expect(overlaySwitchOn(null)).toBe(true);
  });

  it("the page asks the api first and answers not found when the switch is off", () => {
    const source = readFileSync(join(__dirname, "../src/app/stream/page.tsx"), "utf8");
    expect(source).toContain("/api/stream/overlay");
    expect(source).toContain("overlaySwitchOn");
    expect(source).toContain("notFound()");
    expect(source).toMatch(/index:\s*false/);
  });
});

function view(props: Partial<StreamPageViewProps> = {}): string {
  const noop = () => {};
  return renderToStaticMarkup(
    <StreamPageView
      signedIn
      handle="Moon_fren"
      settings={SETTINGS}
      link={null}
      linkError={null}
      qrDataUrl="data:image/png;base64,AAAA"
      form={settingsForm(SETTINGS)}
      formError={null}
      line={null}
      busy={false}
      onNewLink={noop}
      onForm={noop}
      onSave={noop}
      onPause={noop}
      onSkip={noop}
      onTest={noop}
      {...props}
    />,
  );
}

describe("the page", () => {
  it("signed out: sign in with X, nothing else", () => {
    const html = view({ signedIn: false, settings: null });
    expect(html).toContain("sign in with X");
    // The login return keeps /stream.
    expect(html).toContain('href="/api/auth/x/start?next=%2Fstream"');
    expect(html).not.toContain("overlay link");
    expect(html).not.toContain("dropchad.com/@");
  });

  it("the overlay link right after it is made: shown once, with copy", () => {
    const html = view({ link: LINK });
    expect(html).toContain(LINK);
    expect(html).toContain("shown once");
    expect(html).toContain("copy");
    expect(html).toContain("make a new link");
  });

  it("a link made before: never shown again, only make a new link", () => {
    const html = view();
    expect(html).not.toContain("#k=");
    expect(html).toContain("make a new link");
    expect(html).toContain("the old link stops");
  });

  it("no link yet: make the overlay link", () => {
    const html = view({ settings: { ...SETTINGS, hasLink: false } });
    expect(html).toContain("make the overlay link");
    expect(html).not.toContain("make a new link");
  });

  it("the chat link, the ready line, both with copy, and the QR code", () => {
    const html = view();
    expect(html).toContain("https://dropchad.com/@Moon_fren");
    expect(html).toContain("drop me a voice on dropchad, dropchad.com/@Moon_fren");
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('alt="qr code for dropchad.com/@Moon_fren"');
    expect(html.match(/copy/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("the QR page link with copy and the OBS line", () => {
    const html = view();
    expect(html).toContain("https://dropchad.com/qr/Moon_fren");
    expect(html).toContain(QR_PAGE_LINE);
    expect(html.match(/>copy</g)?.length ?? 0).toBe(3);
  });

  it("the settings form: minimum usd, block list, save; no qr corner any more", () => {
    const html = view();
    expect(html).toContain("minimum usd");
    expect(html).toContain('value="2.5"');
    expect(html).toContain("block list");
    expect(html).toContain("badchad spam_1");
    expect(html).toContain(">save<");
    expect(html).not.toContain("qr on stream");
    expect(html).not.toContain("bottom right");
  });

  it("pause, skip and test; paused shows resume", () => {
    expect(view()).toMatch(/>pause</);
    expect(view()).toMatch(/>skip</);
    expect(view()).toMatch(/>test</);
    const paused = view({ settings: { ...SETTINGS, paused: true } });
    expect(paused).toMatch(/>resume</);
    expect(paused).not.toMatch(/>pause</);
  });

  it("a form error and an answer line are shown", () => {
    expect(view({ formError: "not an X handle: bad-chad" })).toContain("not an X handle: bad-chad");
    expect(view({ line: "no test voice yet." })).toContain("no test voice yet.");
    expect(view({ linkError: "too many new links. try again in an hour." })).toContain(
      "too many new links",
    );
  });

  it("busy: the buttons are off", () => {
    const html = view({ busy: true });
    expect(html.match(/disabled=""/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
  });

  it("while the settings load: the title only", () => {
    const html = view({ settings: null });
    expect(html).toContain("stream");
    expect(html).not.toContain("minimum usd");
  });

  it("small letters: no capital in the page text but X and OBS, product names", () => {
    const text = view({ link: LINK })
      .replace(/<[^>]*>/g, " ")
      .replaceAll(LINK, "")
      .replaceAll("Moon_fren", "");
    expect(text.replace(/\b(X|OBS)\b/g, "")).not.toMatch(/[A-Z]/);
  });
});

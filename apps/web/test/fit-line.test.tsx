/**
 * The `@name` on the overlay card and the line under the QR page
 * stay on one line, never cut and never `…`; they shrink until they fit, a 15 character handle
 * included. The measuring runs in the browser; here the step choice and the markup.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OverlayView } from "@/components/profile/OverlayStage";
import { QrCard } from "@/components/profile/QrCard";
import { FitLine, fitFontPx } from "@/components/site/FitLine";
import { initialOverlay, overlayReducer, type OverlayClip } from "@/lib/overlay";

const LONG = "abcdefghijklmno";
const WIDE = "WWWWWWWWWWWWWWW";

describe("fitFontPx", () => {
  /** A fake measure: each character is `ratio` of the font size wide. */
  const fitsIn = (box: number, chars: number, ratio: number) => (px: number) =>
    chars * px * ratio <= box;

  it("the biggest size that fits, one px at a time", () => {
    expect(fitFontPx(fitsIn(1000, 10, 0.6), 32, 12)).toBe(32);
    // `dropchad.com/@` and 15 letters, 29 characters, under a 320px QR.
    expect(fitFontPx(fitsIn(320, 29, 0.6), 24, 10)).toBe(18);
    expect(fitFontPx(fitsIn(320, 29, 0.95), 24, 10)).toBe(11);
  });

  it("nothing fits: the floor, never below it", () => {
    expect(fitFontPx(() => false, 32, 14)).toBe(14);
  });
});

describe("FitLine", () => {
  it("one line, never cut: no wrap, no ellipsis, the first size before measuring", () => {
    const html = renderToStaticMarkup(<FitLine text={`@${LONG}`} maxPx={32} minPx={14} />);
    expect(html).toContain("whitespace-nowrap");
    expect(html).not.toMatch(/truncate|text-ellipsis|…/);
    expect(html).toContain("font-size:32px");
    expect(html).toContain(`>@${LONG}<`);
  });
});

describe("where it is used, a 15 character handle", () => {
  it("the QR page line: one line, as wide as the QR at most", () => {
    const html = renderToStaticMarkup(<QrCard handle={WIDE} qrDataUrl="data:x" />);
    expect(html).toContain(`>dropchad.com/@${WIDE}<`);
    expect(html).toMatch(/class="[^"]*w-80[^"]*"[^>]*><span[^>]*whitespace-nowrap/);
    expect(html).not.toMatch(/truncate|text-ellipsis/);
  });

  it("the overlay @name: one line, no truncate", () => {
    const clip: OverlayClip = {
      drop: "0x1",
      sender: WIDE,
      senderImageUrl: null,
      amount: "0.001",
      coin: "ETH",
      coinLogoUrl: null,
      text: "gm",
      words: [{ w: "gm", s: 0, e: 100 }],
    };
    const state = overlayReducer(initialOverlay, {
      type: "snapshot",
      handle: "moon_fren",
      paused: false,
      clips: [clip],
    });
    const html = renderToStaticMarkup(<OverlayView state={state} shown={0} />);
    expect(html).toMatch(/class="[^"]*overlay-name[^"]*whitespace-nowrap[^"]*"[^>]*>@W{15}</);
    expect(html).not.toMatch(/overlay-name[^"]*truncate/);
  });
});

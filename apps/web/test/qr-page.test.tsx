/**
 * The QR page `/qr/<handle>`, for a second OBS browser
 * source: public, a clear background, no header and no footer, only the QR code of
 * `https://dropchad.com/@<handle>` and the line `dropchad.com/@<handle>` under it. Nothing
 * secret, noindex; a handle outside the X shape is not found. Rendered without a browser.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { QrCard } from "@/components/profile/QrCard";
import { isQrHandle, qrSvgDataUrl } from "@/components/profile/stream-page";
import { proxy } from "@/proxy";

describe("the handle", () => {
  it("the X handle shape only", () => {
    for (const good of ["a", "Moon_fren", "chad_1", "A".repeat(15)])
      expect(isQrHandle(good)).toBe(true);
    for (const bad of [
      "",
      "a".repeat(16),
      "bad-chad",
      "@moon_fren",
      "moon_fren/x",
      "moon_fren%20",
      "é",
    ]) {
      expect(isQrHandle(bad), bad).toBe(false);
    }
  });
});

describe("the QR, made on the server", () => {
  it("an svg data url of the chat link, black on white", async () => {
    const url = await qrSvgDataUrl("Moon_fren");
    expect(url).toMatch(/^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(url.slice(url.indexOf(",") + 1), "base64").toString("utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("#000000");
    expect(svg).toContain("#ffffff");
  });

  it("another handle gives another QR", async () => {
    expect(await qrSvgDataUrl("Moon_fren")).not.toBe(await qrSvgDataUrl("chad_1"));
  });
});

describe("the card", () => {
  const html = renderToStaticMarkup(
    <QrCard handle="Moon_fren" qrDataUrl="data:image/svg+xml;base64,AAAA" />,
  );

  it("only the QR and dropchad.com/@<handle> under it", () => {
    expect(html).toContain('src="data:image/svg+xml;base64,AAAA"');
    expect(html).toContain('alt="qr code for dropchad.com/@Moon_fren"');
    expect(html).toContain(">dropchad.com/@Moon_fren<");
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html.replace(/<[^>]*>/g, "").trim()).toBe("dropchad.com/@Moon_fren");
  });

  it("a dark solid card, so it reads on any game", () => {
    expect(html).toContain("qr-card");
    const css = readFileSync(join(__dirname, "../src/app/globals.css"), "utf8");
    const card = /\.qr-card \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(card).toMatch(/background:\s*color-mix\(in srgb, var\(--chad-bg\) 94%, transparent\)/);
  });
});

describe("the page", () => {
  const page = readFileSync(join(__dirname, "../src/app/qr/[handle]/page.tsx"), "utf8");

  it("noindex, not found for a bad handle, no api call and no secret", () => {
    expect(page).toMatch(/index:\s*false/);
    expect(page).toContain("isQrHandle");
    expect(page).toContain("notFound()");
    expect(page).not.toMatch(/fetch\(|apiOrigin|overlaySwitchOn/);
  });

  it("the proxy draws /qr/<handle> bare, as /overlay; not other pages", () => {
    const bare = (path: string) =>
      proxy(new NextRequest(`https://dropchad.com${path}`)).headers.get(
        "x-middleware-request-x-dc-bare",
      );
    expect(bare("/qr/Moon_fren")).toBe("overlay");
    expect(bare("/overlay")).toBe("overlay");
    expect(bare("/qr")).toBeNull();
    expect(bare("/qrx/Moon_fren")).toBeNull();
    expect(bare("/stream")).toBeNull();
  });
});

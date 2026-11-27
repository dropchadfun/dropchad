/**
 * report a bug or idea. The two links (the profile picture menu, the
 * footer), the page `/report?from=<path>`, the box `report a bug or suggestion` with a pick, up to
 * 2000 characters and `send`, signed in only, a thank you line after. Rendered with
 * `react-dom/server`, no browser; the api is a stubbed `fetch`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReportLink, ReportView, type ReportViewProps } from "@/components/site/ReportBox";
import {
  reportFrom,
  reportHref,
  reportLine,
  reportLoginHref,
  REPORT_TEXT_MAX,
} from "@/components/site/report";
import { sendReport } from "@/lib/api";

describe("the api call", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("POST /api/report with the CSRF pair and { kind, text, path }", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        calls.push({ url: url.replace(/^https?:\/\/[^/]+/, ""), init });
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }),
    );
    expect(await sendReport({ kind: "bug", text: "broke", path: "/stream" }, "tok")).toEqual({
      ok: true,
    });
    expect(calls[0]?.url).toBe("/api/report");
    expect(calls[0]?.init?.method).toBe("POST");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers["x-dropchad-csrf"]).toBe("tok");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      kind: "bug",
      text: "broke",
      path: "/stream",
    });
  });

  it("no path: the body leaves it out", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(init?.body as string));
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }),
    );
    await sendReport({ kind: "idea", text: "x", path: null }, "tok");
    expect(bodies).toEqual([{ kind: "idea", text: "x" }]);
  });
});

describe("the link and the page path", () => {
  it("the link carries the page path; the report page itself and nothing give /report", () => {
    expect(reportHref("/stream")).toBe("/report?from=%2Fstream");
    expect(reportHref("/d/0xabc")).toBe("/report?from=%2Fd%2F0xabc");
    expect(reportHref(null)).toBe("/report");
    expect(reportHref("/report")).toBe("/report");
  });

  it("from is read back only as a site path, else none", () => {
    expect(reportFrom("/stream")).toBe("/stream");
    for (const bad of [undefined, "", "stream", "/a b", "/a?b", "/a#b", `/${"a".repeat(200)}`]) {
      expect(reportFrom(bad), String(bad)).toBeNull();
    }
    expect(reportFrom(["/a", "/b"])).toBeNull();
  });

  it("the profile picture menu has the item above log out", () => {
    const header = readFileSync(join(__dirname, "../src/components/site/Header.tsx"), "utf8");
    const item = header.indexOf("report a bug or idea");
    expect(item).toBeGreaterThan(header.indexOf("your multisends"));
    expect(item).toBeLessThan(header.indexOf("log out"));
    expect(header).toContain("reportHref(pathname)");
  });

  it("both links are rel nofollow", () => {
    expect(renderToStaticMarkup(<ReportLink className="x" />)).toMatch(
      /^<a [^>]*rel="nofollow"[^>]*>report a bug or idea<\/a>$/,
    );
    const header = readFileSync(join(__dirname, "../src/components/site/Header.tsx"), "utf8");
    const start = header.lastIndexOf("<Link", header.indexOf("href={reportHref(pathname)}"));
    const tag = header.slice(start, header.indexOf(">", header.indexOf("className=", start)));
    expect(tag).toContain('rel="nofollow"');
  });

  it("the menu has stream overlay to /stream, above report a bug or idea", () => {
    const header = readFileSync(join(__dirname, "../src/components/site/Header.tsx"), "utf8");
    const stream = header.indexOf("stream overlay");
    expect(stream).toBeGreaterThan(header.indexOf("your multisends"));
    expect(stream).toBeLessThan(header.indexOf("report a bug or idea"));
    expect(header).toContain('href="/stream"');
  });

  it("sign in comes back to the report page, with the page path", () => {
    expect(reportLoginHref("/stream")).toBe(
      `/api/auth/x/start?next=${encodeURIComponent("/report?from=%2Fstream")}`,
    );
    expect(reportLoginHref(null)).toBe("/api/auth/x/start?next=%2Freport");
  });
});

function view(props: Partial<ReportViewProps> = {}): string {
  const noop = () => {};
  return renderToStaticMarkup(
    <ReportView
      signedIn
      from={null}
      kind={null}
      text=""
      busy={false}
      sent={false}
      error={null}
      onKind={noop}
      onText={noop}
      onSend={noop}
      {...props}
    />,
  );
}

describe("the box", () => {
  it("signed out: sign in with X first, no box", () => {
    const html = view({ signedIn: false, from: "/stream" });
    expect(html).toContain("sign in with X first");
    expect(html).toContain(`href="${reportLoginHref("/stream")}"`);
    expect(html).not.toContain("<textarea");
  });

  it("the title, the pick, the text with its counter, send", () => {
    const html = view();
    expect(html).toContain("report a bug or suggestion");
    expect(html).toMatch(/aria-pressed="false"[^>]*>bug</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>idea</);
    expect(html).toContain(`maxLength="${String(REPORT_TEXT_MAX)}"`);
    expect(REPORT_TEXT_MAX).toBe(2000);
    expect(html).toContain("0 / 2000");
    expect(html).toMatch(/disabled=""[^>]*>send</);
  });

  it("send only with a pick and some text", () => {
    expect(view({ kind: "bug", text: "   " })).toMatch(/disabled=""[^>]*>send</);
    expect(view({ kind: null, text: "x" })).toMatch(/disabled=""[^>]*>send</);
    const ready = view({ kind: "idea", text: "more voices" });
    expect(ready).toMatch(/aria-pressed="true"[^>]*>idea</);
    expect(ready).not.toMatch(/disabled=""[^>]*>send</);
    expect(ready).toContain("11 / 2000");
  });

  it("after a send: the thank you line, no form", () => {
    const html = view({ sent: true });
    expect(html).toContain("thanks, we read every report.");
    expect(html).not.toContain("<textarea");
  });

  it("an error keeps the text and shows one line", () => {
    const html = view({
      kind: "bug",
      text: "kept",
      error: "too many reports. try again in an hour.",
    });
    expect(html).toContain(">kept</textarea>");
    expect(html).toContain("too many reports. try again in an hour.");
  });

  it("small letters, but X", () => {
    const text = view().replace(/<[^>]*>/g, " ");
    expect(text.replace(/\bX\b/g, "")).not.toMatch(/[A-Z]/);
  });
});

describe("the lines for api answers", () => {
  it("rate limited, unavailable, anything else", () => {
    expect(reportLine("rate_limited")).toBe("too many reports. try again in an hour.");
    expect(reportLine("report_unavailable")).toBe("reports are not open right now. try later.");
    expect(reportLine("other")).toBe("that did not work. try again.");
  });
});

describe("the page", () => {
  it("noindex, from read back only as a path", () => {
    const page = readFileSync(join(__dirname, "../src/app/report/page.tsx"), "utf8");
    expect(page).toMatch(/index:\s*false/);
    expect(page).toContain("reportFrom(");
  });
});

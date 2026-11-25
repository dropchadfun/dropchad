/**
 * report a bug or idea, `POST /api/report`. A live session and the CSRF
 * pair, `no-store` on every answer, `{ kind, text, path }` checked, 5 an hour per X id, plain
 * text to the private alert chat with a `REPORT` title, the pick, the X handle, the path and the
 * text, nothing else. The sender is a fake; nothing reaches Telegram.
 */
import { afterEach, describe, expect, it } from "vitest";

import { CSRF_HEADER } from "../src/auth/session.js";
import { sendPrivateAlert } from "../src/telegram/alert-send.js";
import { cookieHeader, createHarness, login, type Harness } from "./harness.js";

const START = new Date("2026-11-21T10:00:00.000Z");

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function setup(options: { send?: ((text: string) => Promise<string | null>) | null } = {}) {
  const sent: string[] = [];
  const send =
    options.send === undefined
      ? (text: string) => {
          sent.push(text);
          return Promise.resolve(null);
        }
      : options.send;
  harness = await createHarness(send === null ? {} : { report: send });
  harness.setNow(START);
  const { jar } = await login(harness);
  const headers = {
    cookie: cookieHeader(jar),
    [CSRF_HEADER]: jar["dc_csrf"] ?? "",
    "content-type": "application/json",
  };
  return { headers, sent, h: harness, jar };
}

function report(headers: Record<string, string>, body: unknown) {
  if (harness === undefined) throw new Error("no harness");
  return harness.app.request("/api/report", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("who may send", () => {
  it("no session is 401, a bad CSRF pair is 403 csrf_failed, both no-store, nothing sent", async () => {
    const { headers, sent } = await setup();
    const body = { kind: "bug", text: "it broke", path: "/" };
    const none = await report({ "content-type": "application/json" }, body);
    expect(none.status).toBe(401);
    expect(none.headers.get("cache-control")).toBe("no-store");
    const bad = await report({ ...headers, [CSRF_HEADER]: "wrong" }, body);
    expect(bad.status).toBe(403);
    expect(await bad.json()).toEqual({ error: "csrf_failed" });
    expect(bad.headers.get("cache-control")).toBe("no-store");
    expect(sent).toEqual([]);
  });
});

describe("the message", () => {
  it("a bug: the REPORT title, the pick, the X handle, the path, then the text", async () => {
    const { headers, sent } = await setup();
    const res = await report(headers, {
      kind: "bug",
      text: "the skip button does nothing",
      path: "/stream",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true });
    expect(sent).toEqual([
      "📝 REPORT, BUG\nfrom @dropchadfun\npage /stream\n\nthe skip button does nothing",
    ]);
  });

  it("an idea with no path: page unknown", async () => {
    const { headers, sent } = await setup();
    expect((await report(headers, { kind: "idea", text: "dark mode for the qr" })).status).toBe(
      200,
    );
    expect(sent).toEqual([
      "📝 REPORT, IDEA\nfrom @dropchadfun\npage unknown\n\ndark mode for the qr",
    ]);
  });

  it("the text as written: trimmed, line breaks kept, markup untouched, control characters out", async () => {
    const { headers, sent } = await setup();
    const text = "  <b>bold</b> *star* [link](https://x.y)\n\tline two\u0000\u0007\u001b end  ";
    expect((await report(headers, { kind: "bug", text, path: "/" })).status).toBe(200);
    expect(sent[0]?.split("\n\n").slice(1).join("\n\n")).toBe(
      "<b>bold</b> *star* [link](https://x.y)\n\tline two end",
    );
  });

  it("2000 characters is fine", async () => {
    const { headers, sent } = await setup();
    expect((await report(headers, { kind: "idea", text: "a".repeat(2000) })).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("never the X id, the session, the CSRF token or a wallet", async () => {
    const { headers, sent, jar } = await setup();
    await report(headers, { kind: "bug", text: "hello", path: "/claim" });
    const all = sent.join("\n");
    expect(all).not.toContain("1234567890");
    for (const value of Object.values(jar)) if (value.length > 8) expect(all).not.toContain(value);
    expect(all.split("\n")).toHaveLength(5);
  });

  it("the alert sender sends plain text: no parse_mode, link previews off", async () => {
    const bodies: unknown[] = [];
    const fetchFake = ((_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init?.body as string));
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }) as typeof fetch;
    const text = "📝 REPORT, BUG\nfrom @a\npage /\n\n<b>x</b>";
    expect(await sendPrivateAlert({ fetch: fetchFake, token: "t", chatId: "1" }, text)).toBeNull();
    expect(bodies).toEqual([{ chat_id: "1", text, link_preview_options: { is_disabled: true } }]);
  });
});

describe("the body", () => {
  it("anything else is 400 invalid_body and nothing is sent", async () => {
    const { headers, sent } = await setup();
    const bad: unknown[] = [
      {},
      { kind: "bug" },
      { kind: "bug", text: "" },
      { kind: "bug", text: "   \n\t  " },
      { kind: "bug", text: "a".repeat(2001) },
      { kind: "bug", text: 5 },
      { kind: "other", text: "x" },
      { kind: "BUG", text: "x" },
      { kind: "bug", text: "x", path: "stream" },
      { kind: "bug", text: "x", path: "/a b" },
      { kind: "bug", text: "x", path: "/a?b=1" },
      { kind: "bug", text: "x", path: "/a#b" },
      { kind: "bug", text: "x", path: `/${"a".repeat(200)}` },
      { kind: "bug", text: "x", path: 1 },
      { kind: "bug", text: "x", extra: 1 },
      [{ kind: "bug", text: "x" }],
      "not json",
    ];
    for (const body of bad) {
      const res = await report(headers, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_body" });
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(sent).toEqual([]);
  });
});

describe("the limit and the chat", () => {
  it("5 an hour per X id; the 6th is 429; bad bodies not counted; an hour later fine", async () => {
    const { headers, sent, h } = await setup();
    for (let i = 0; i < 3; i += 1) expect((await report(headers, {})).status).toBe(400);
    for (let i = 0; i < 5; i += 1) {
      expect((await report(headers, { kind: "idea", text: `idea ${String(i)}` })).status).toBe(200);
    }
    const over = await report(headers, { kind: "idea", text: "one more" });
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
    expect(over.headers.get("retry-after")).not.toBeNull();
    expect(sent).toHaveLength(5);
    h.setNow(new Date(START.getTime() + 3_600_000));
    expect((await report(headers, { kind: "idea", text: "later" })).status).toBe(200);
  });

  it("no private chat set up: 503 report_unavailable", async () => {
    const { headers } = await setup({ send: null });
    const res = await report(headers, { kind: "bug", text: "x" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "report_unavailable" });
  });

  it("Telegram not answering: 503 report_unavailable", async () => {
    const { headers } = await setup({ send: () => Promise.resolve("http 502") });
    const res = await report(headers, { kind: "bug", text: "x" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "report_unavailable" });
  });
});

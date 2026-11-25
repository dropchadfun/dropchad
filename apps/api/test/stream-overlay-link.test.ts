/**
 * 4 and 7, build piece: make and replace the overlay link,
 * `POST /api/stream/overlay`, and read the settings, `GET /api/stream/overlay`. Only the SHA-256
 * of the secret is stored; the secret is answered once and never stored or logged.
 */
import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CSRF_HEADER } from "../src/auth/session.js";
import { streamOverlays } from "../src/db/schema.js";
import { cookieHeader, createHarness, login, type Harness } from "./harness.js";

const X_USER_ID = "1234567890";
const START = new Date("2026-11-21T10:00:00.000Z");
const LINK = /^http:\/\/localhost:3000\/overlay#k=([A-Za-z0-9_-]{43})$/;

let harness: Harness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

async function setup(env: Record<string, string> = { STREAM_OVERLAY: "on" }) {
  harness = await createHarness({ env });
  harness.setNow(START);
  const { jar } = await login(harness);
  const headers = { cookie: cookieHeader(jar), [CSRF_HEADER]: jar["dc_csrf"] ?? "" };
  return { headers, h: harness };
}

function make(headers: Record<string, string>) {
  if (harness === undefined) throw new Error("no harness");
  return harness.app.request("/api/stream/overlay", { method: "POST", headers });
}

function read(headers: Record<string, string>) {
  if (harness === undefined) throw new Error("no harness");
  return harness.app.request("/api/stream/overlay", { headers });
}

async function rows(h: Harness) {
  return h.deps.db.select().from(streamOverlays).where(eq(streamOverlays.xUserId, X_USER_ID));
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function secretOf(link: string): string {
  const match = LINK.exec(link);
  if (match?.[1] === undefined) throw new Error(`not an overlay link: ${link}`);
  return match[1];
}

describe("the switch", () => {
  it("off: both routes answer 404 not_found and nothing is written", async () => {
    const { headers, h } = await setup({});
    for (const res of [await make(headers), await read(headers)]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect(await rows(h)).toHaveLength(0);
  });
});

describe("POST /api/stream/overlay", () => {
  it("makes a link with a 32 byte secret, answered once as { link }", async () => {
    const { headers } = await setup();
    const res = await make(headers);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { link: string };
    expect(Object.keys(body)).toEqual(["link"]);
    expect(body.link).toMatch(LINK);
    expect(Buffer.from(secretOf(body.link), "base64url")).toHaveLength(32);
  });

  it("stores only the SHA-256 of the secret, never the secret", async () => {
    const { headers, h } = await setup();
    const secret = secretOf(((await (await make(headers)).json()) as { link: string }).link);
    const [row] = await rows(h);
    expect(row?.linkHash).toBe(sha256(secret));
    expect(JSON.stringify(row)).not.toContain(secret);
    const dump = await h.deps.db.execute("SELECT * FROM stream_overlays");
    expect(JSON.stringify(dump)).not.toContain(secret);
  });

  it("a new link replaces the old one: a new secret, the old hash gone", async () => {
    const { headers, h } = await setup();
    const first = secretOf(((await (await make(headers)).json()) as { link: string }).link);
    const second = secretOf(((await (await make(headers)).json()) as { link: string }).link);
    expect(second).not.toBe(first);
    const all = await rows(h);
    expect(all).toHaveLength(1);
    expect(all[0]?.linkHash).toBe(sha256(second));
  });

  it("keeps the settings when the link is replaced", async () => {
    const { headers, h } = await setup();
    await make(headers);
    await h.deps.db
      .update(streamOverlays)
      .set({ minUsd: "5", blocked: ["spammer"], qr: "top-left", paused: true })
      .where(eq(streamOverlays.xUserId, X_USER_ID));
    await make(headers);
    expect((await rows(h))[0]).toMatchObject({
      minUsd: "5",
      blocked: ["spammer"],
      qr: "top-left",
      paused: true,
    });
  });

  it("5 an hour per X id: the sixth is 429 and keeps the link, an hour later it works", async () => {
    const { headers, h } = await setup();
    let last = "";
    for (let i = 0; i < 5; i += 1) {
      const res = await make(headers);
      expect(res.status, `make ${String(i + 1)}`).toBe(200);
      last = secretOf(((await res.json()) as { link: string }).link);
    }
    const over = await make(headers);
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
    expect((await rows(h))[0]?.linkHash).toBe(sha256(last));

    h.setNow(new Date(START.getTime() + 3_600_000));
    expect((await make(headers)).status).toBe(200);
  });

  it("needs a sign in, 401, and writes nothing", async () => {
    const { h } = await setup();
    const res = await make({});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(await rows(h)).toHaveLength(0);
  });

  it("needs the csrf pair, 403 csrf_failed, and writes nothing", async () => {
    const { headers, h } = await setup();
    const res = await make({ cookie: headers.cookie ?? "" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "csrf_failed" });
    expect(await rows(h)).toHaveLength(0);
  });

  it("never logs the secret or its hash", async () => {
    const lines: string[] = [];
    for (const name of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, name).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const { headers } = await setup();
    const secret = secretOf(((await (await make(headers)).json()) as { link: string }).link);
    const text = lines.join("\n");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(sha256(secret));
  });
});

describe("GET /api/stream/overlay", () => {
  it("no row: no link and the defaults", async () => {
    const { headers } = await setup();
    const res = await read(headers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      hasLink: false,
      minUsd: 0,
      blocked: [],
      paused: false,
    });
  });

  it("after a link: hasLink true, the settings, never the secret, its hash or qr", async () => {
    const { headers, h } = await setup();
    const secret = secretOf(((await (await make(headers)).json()) as { link: string }).link);
    await h.deps.db
      .update(streamOverlays)
      .set({ minUsd: "12.5", blocked: ["spammer"], qr: "bottom-right", paused: true })
      .where(eq(streamOverlays.xUserId, X_USER_ID));
    const res = await read(headers);
    const text = await res.text();
    // The qr column is kept but never read.
    expect(JSON.parse(text)).toEqual({
      hasLink: true,
      minUsd: 12.5,
      blocked: ["spammer"],
      paused: true,
    });
    expect(text).not.toContain(secret);
    expect(text).not.toContain(sha256(secret));
  });

  it("needs a sign in, 401, and the csrf pair, 403", async () => {
    const { headers } = await setup();
    expect((await read({})).status).toBe(401);
    const res = await read({ cookie: headers.cookie ?? "" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "csrf_failed" });
  });
});

describe("Cache-Control no-store", () => {
  it("every answer of both routes once the switch is on: 200, 429, 401, 403", async () => {
    const { headers } = await setup();
    const answers = [await make(headers), await read(headers), await make({}), await read({})];
    answers.push(await make({ cookie: headers.cookie ?? "" }));
    answers.push(await read({ cookie: headers.cookie ?? "" }));
    for (let i = 0; i < 4; i += 1) await make(headers);
    answers.push(await make(headers));
    expect(answers.map((res) => res.status)).toEqual([200, 200, 401, 401, 403, 403, 429]);
    for (const res of answers) expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("the switch off: the 404 is as if the route did not exist, no extra header", async () => {
    const { headers } = await setup({});
    for (const res of [await make(headers), await read(headers)]) {
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBeNull();
    }
  });
});

/**
 * The stream overlay link and its settings.
 *
 * - `POST /api/stream/overlay`: makes a secret, or replaces the old one, and answers it once as
 *   `{ link }`. Only its SHA-256 is stored. 5 an hour per X id.
 * - `GET /api/stream/overlay`: `{ hasLink, minUsd, blocked, paused }`, never the secret or its
 *   hash.
 * - `PUT /api/stream/overlay/settings`: any of `minUsd` (0 to 10000), `blocked` (at most 100 X
 *   handles, kept small letters), `paused`; answers the settings. A bad value or any other key
 *   is `400 invalid_body`. 30 a minute per X id. The `qr` column is kept but unused.
 * - `POST /api/stream/overlay/skip`, `POST /api/stream/overlay/pause` with `{ paused }`, and
 *   `POST /api/stream/overlay/test`: a `control` event to the open feeds, `200 { ok: true }`. The
 *   test clip is the first voice's sample, 1 every 10 seconds per X id; no sample is
 *   `404 not_found`.
 *
 * Every route: signed in with the CSRF pair, `401` / `403 csrf_failed`. Every answer with the
 * switch on sends `Cache-Control: no-store`. The switch `STREAM_OVERLAY` off:
 * `404 not_found`, as if they did not exist. Controls reach the feeds through the shared
 * `OverlayHub`.
 */
import { eq, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";

import type { AppEnv } from "../app.js";
import type { Database } from "../db/client.js";
import { streamOverlays } from "../db/schema.js";
import { requireSessionAndCsrf } from "../middleware/require-auth.js";
import {
  createOverlayLinkLimit,
  newOverlaySecret,
  overlayLink,
  overlayLinkHash,
  type OverlayHub,
} from "../stream-overlay.js";
import { readVoiceSample } from "../voice-samples.js";

/** */
const SETTINGS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
const TEST_EVERY_MS = 10_000;
const MIN_USD_MAX = 10_000;
const BLOCKED_MAX = 100;
/** The X handle shape. */
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const SETTING_KEYS = new Set(["minUsd", "blocked", "paused"]);

interface SettingsChange {
  minUsd?: string;
  blocked?: string[];
  paused?: boolean;
}

/** The switch, the no-store header and the session with the CSRF pair, or the answer to send. */
async function guard(c: Context<AppEnv>): Promise<{ xUserId: string } | Response> {
  if (c.var.deps.config.STREAM_OVERLAY !== "on") return c.json({ error: "not_found" }, 404);
  // The link and the settings are never kept by a cache.
  c.header("cache-control", "no-store");
  const auth = await requireSessionAndCsrf(c);
  if (auth.kind === "unauthorized") return c.json({ error: "unauthorized" }, 401);
  if (auth.kind === "csrf_failed") return c.json({ error: "csrf_failed" }, 403);
  return { xUserId: auth.session.xUserId };
}

/** A JSON object body, or `null`. */
async function objectBody(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return null;
  }
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

/** The checked change of a settings body, or `null` for any bad value or key. */
function parseSettings(body: Record<string, unknown> | null): SettingsChange | null {
  if (body === null) return null;
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some((key) => !SETTING_KEYS.has(key))) return null;
  const change: SettingsChange = {};
  if ("minUsd" in body) {
    const value = body["minUsd"];
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    if (value < 0 || value > MIN_USD_MAX) return null;
    change.minUsd = String(value);
  }
  if ("blocked" in body) {
    const value = body["blocked"];
    if (!Array.isArray(value) || value.length > BLOCKED_MAX) return null;
    const handles: string[] = [];
    for (const handle of value) {
      if (typeof handle !== "string" || !HANDLE.test(handle)) return null;
      const small = handle.toLowerCase();
      if (!handles.includes(small)) handles.push(small);
    }
    change.blocked = handles;
  }
  if ("paused" in body) {
    const value = body["paused"];
    if (typeof value !== "boolean") return null;
    change.paused = value;
  }
  return change;
}

/** Writes the change on the streamer's row, made when there is none. */
async function saveSettings(
  db: Database,
  xUserId: string,
  change: SettingsChange,
  now: Date,
): Promise<void> {
  await db
    .insert(streamOverlays)
    .values({ xUserId, ...change, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: streamOverlays.xUserId, set: { ...change, updatedAt: now } });
}

/** The settings answer of `GET`, never the secret or its hash. */
async function settingsOf(db: Database, xUserId: string) {
  const [row] = await db
    .select()
    .from(streamOverlays)
    .where(eq(streamOverlays.xUserId, xUserId))
    .limit(1);
  return {
    hasLink: row?.linkHash !== undefined && row.linkHash !== null,
    minUsd: Number(row?.minUsd ?? 0),
    blocked: row?.blocked ?? [],
    paused: row?.paused ?? false,
  };
}

function rateLimited(c: Context<AppEnv>, retryAfterSeconds: number) {
  c.header("retry-after", String(retryAfterSeconds));
  return c.json({ error: "rate_limited", retryAfterSeconds }, 429);
}

export function createStreamOverlayRoutes(hub: OverlayHub): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  // One of each per app, so one per api process.
  const linkLimit = createOverlayLinkLimit();
  const settingsLimit = createOverlayLinkLimit(SETTINGS_PER_MINUTE, MINUTE_MS);
  const testLimit = createOverlayLinkLimit(1, TEST_EVERY_MS);

  routes.post("/overlay", async (c) => {
    const auth = await guard(c);
    if (auth instanceof Response) return auth;
    const deps = c.var.deps;

    const now = deps.now();
    const taken = linkLimit.take(auth.xUserId, now);
    if (!taken.ok) return rateLimited(c, taken.retryAfterSeconds);

    const secret = newOverlaySecret();
    const linkHash = overlayLinkHash(secret);
    await deps.db
      .insert(streamOverlays)
      .values({ xUserId: auth.xUserId, linkHash, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: streamOverlays.xUserId,
        set: { linkHash: sql`excluded.link_hash`, updatedAt: now },
      });

    // The old secret stops at once, its tickets and open feeds end.
    hub.endStreamer(auth.xUserId);

    return c.json({ link: overlayLink(deps.config.APP_URL, secret) });
  });

  routes.get("/overlay", async (c) => {
    const auth = await guard(c);
    if (auth instanceof Response) return auth;
    return c.json(await settingsOf(c.var.deps.db, auth.xUserId));
  });

  routes.put("/overlay/settings", async (c) => {
    const auth = await guard(c);
    if (auth instanceof Response) return auth;
    const deps = c.var.deps;

    const now = deps.now();
    const taken = settingsLimit.take(auth.xUserId, now);
    if (!taken.ok) return rateLimited(c, taken.retryAfterSeconds);

    const change = parseSettings(await objectBody(c));
    if (change === null) return c.json({ error: "invalid_body" }, 400);

    await saveSettings(deps.db, auth.xUserId, change, now);
    // The overlay hears only the hold. The clip filter reads `minUsd` and `blocked` fresh
    // for every clip.
    if (change.paused !== undefined) {
      hub.control(auth.xUserId, { type: change.paused ? "pause" : "resume" });
    }
    return c.json(await settingsOf(deps.db, auth.xUserId));
  });

  routes.post("/overlay/skip", async (c) => {
    const auth = await guard(c);
    if (auth instanceof Response) return auth;
    hub.control(auth.xUserId, { type: "skip" });
    return c.json({ ok: true });
  });

  routes.post("/overlay/pause", async (c) => {
    const auth = await guard(c);
    if (auth instanceof Response) return auth;
    const deps = c.var.deps;

    const body = await objectBody(c);
    const keys = body === null ? [] : Object.keys(body);
    const paused = body?.["paused"];
    if (keys.length !== 1 || typeof paused !== "boolean") {
      return c.json({ error: "invalid_body" }, 400);
    }
    await saveSettings(deps.db, auth.xUserId, { paused }, deps.now());
    hub.control(auth.xUserId, { type: paused ? "pause" : "resume" });
    return c.json({ ok: true });
  });

  routes.post("/overlay/test", async (c) => {
    const auth = await guard(c);
    if (auth instanceof Response) return auth;
    const { config, db } = c.var.deps;

    // The first voice's sample; the same cases as its route are `404`.
    const voice = config.voices[0];
    const text = config.voiceSampleText;
    if (config.VOICE_DROPS !== "on" || voice === undefined || text === null) {
      return c.json({ error: "not_found" }, 404);
    }
    const sample = await readVoiceSample(db, voice, text);
    if (sample === null) return c.json({ error: "not_found" }, 404);

    const taken = testLimit.take(auth.xUserId, c.var.deps.now());
    if (!taken.ok) return rateLimited(c, taken.retryAfterSeconds);

    hub.control(auth.xUserId, {
      type: "test",
      clip: {
        test: true,
        drop: null,
        sender: "dropchad",
        senderImageUrl: null,
        amount: null,
        coin: null,
        coinLogoUrl: null,
        text,
        words: sample.words,
        audioUrl: `/api/voices/${encodeURIComponent(voice.key)}/sample/audio`,
      },
    });
    return c.json({ ok: true });
  });

  return routes;
}

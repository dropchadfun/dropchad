/**
 * The overlay ticket and feed.
 *
 * - `POST /api/overlay/ticket`, body `{ k }`, no sign in: a known secret answers `200 { ticket }`,
 *   a random ticket good for one feed for 60 seconds; anything else `404 not_found`. 30 a minute
 *   per ip, the client ip of. The answer sends `Cache-Control: no-store`.
 * - `GET /api/overlay/live?t=<ticket>`: Server Sent Events, like `GET /api/drops/:address/live`.
 *   A used, old or unknown ticket, or one from before a new link, is `404 not_found`. On connect
 *   a `snapshot`, then a `heartbeat` after each quiet time. At most 2 open feeds per streamer, a
 *   third closes the oldest; a new link closes them all. The snapshot holds the clips that pass the
 *   streamer's filter, made in the last 10 minutes and not played, oldest first; each `voice_made` on the bus for
 *   this streamer that passes the filter is one `voice` event. Skip, pause, resume and the test
 *   clip come as `control` events, in the order sent.
 * - `POST /api/overlay/played`, body `{ k, drop }`, no sign in: marks the clip played for this
 *   streamer, `200 { ok: true }`. A wrong secret or a bad body is `404 not_found`. 60 a minute
 *   per ip.
 *
 * The secret is read only from the request body and the ticket only from the query; neither is
 * logged.
 */
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { streamSSE } from "hono/streaming";

import type { AppEnv } from "../app.js";
import { profiles, streamOverlays } from "../db/schema.js";
import type { Database } from "../db/client.js";
import { rateLimit } from "../middleware/rate-limit.js";
import { clipsFor, markPlayed } from "../stream-clips.js";
import { overlayLinkHash, type OverlayControl, type OverlayHub } from "../stream-overlay.js";
import { noTransform } from "./sse.js";

/** A secret is 43 characters; a longer body value is never hashed. */
const SECRET_MAX = 128;
/** A drop key is at most 44 characters, a `0x` address or a base58 key. */
const DROP_MAX = 64;

/** The fields of a JSON object body, or `null` for no JSON or no object. */
async function objectBody(c: {
  req: { json(): Promise<unknown> };
}): Promise<Record<string, unknown> | null> {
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

/** A well formed secret, else `null`. */
function secretOf(body: Record<string, unknown> | null): string | null {
  const k = body?.["k"];
  return typeof k === "string" && k.length > 0 && k.length <= SECRET_MAX ? k : null;
}

/** The streamer whose current link has this hash, else `undefined`. */
async function streamerOf(db: Database, linkHash: string): Promise<string | undefined> {
  const [row] = await db
    .select({ xUserId: streamOverlays.xUserId })
    .from(streamOverlays)
    .where(eq(streamOverlays.linkHash, linkHash))
    .limit(1);
  return row?.xUserId;
}

export function createOverlayFeedRoutes(hub: OverlayHub): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  // The switch off: `404` before any limit, as if the routes did not exist.
  const switchOn: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (c.var.deps.config.STREAM_OVERLAY !== "on") return c.json({ error: "not_found" }, 404);
    await next();
    return undefined;
  };

  routes.post("/ticket", switchOn, rateLimit({ limit: 30, windowSeconds: 60 }), async (c) => {
    const deps = c.var.deps;
    // A ticket is never kept by a cache.
    c.header("cache-control", "no-store");
    const k = secretOf(await objectBody(c));
    if (k === null) return c.json({ error: "not_found" }, 404);

    const linkHash = overlayLinkHash(k);
    const xUserId = await streamerOf(deps.db, linkHash);
    if (xUserId === undefined) return c.json({ error: "not_found" }, 404);

    return c.json({ ticket: hub.issueTicket(xUserId, linkHash, deps.now()) });
  });

  routes.post("/played", switchOn, rateLimit({ limit: 60, windowSeconds: 60 }), async (c) => {
    const deps = c.var.deps;
    const body = await objectBody(c);
    const k = secretOf(body);
    const drop = body?.["drop"];
    if (k === null || typeof drop !== "string" || drop.length === 0 || drop.length > DROP_MAX) {
      return c.json({ error: "not_found" }, 404);
    }
    const xUserId = await streamerOf(deps.db, overlayLinkHash(k));
    if (xUserId === undefined) return c.json({ error: "not_found" }, 404);

    await markPlayed(deps.db, xUserId, drop, deps.now());
    return c.json({ ok: true });
  });

  routes.get("/live", switchOn, async (c) => {
    const deps = c.var.deps;
    const ticket = c.req.query("t");
    const found = ticket === undefined ? null : hub.redeemTicket(ticket, deps.now());
    if (found === null) return c.json({ error: "not_found" }, 404);

    const [row] = await deps.db
      .select({
        linkHash: streamOverlays.linkHash,
        paused: streamOverlays.paused,
        handle: profiles.handle,
      })
      .from(streamOverlays)
      .innerJoin(profiles, eq(profiles.xUserId, streamOverlays.xUserId))
      .where(eq(streamOverlays.xUserId, found.xUserId))
      .limit(1);
    // The link was replaced after the ticket was made: that secret is dead.
    if (row?.linkHash !== found.linkHash) return c.json({ error: "not_found" }, 404);

    const xUserId = found.xUserId;
    const response = streamSSE(c, async (stream) => {
      let closed = false;
      let wake: (() => void) | null = null;
      const stop = () => {
        closed = true;
        wake?.();
      };
      // Listen before the snapshot is read, so a clip made in between is never lost.
      const queued: string[] = [];
      const unsubscribe = deps.events.subscribeReceiver(xUserId, (event) => {
        if (event.type !== "voice_made") return;
        queued.push(event.drop);
        wake?.();
      });
      // Skip, pause, resume, settings and test, in the order sent.
      const controls: OverlayControl[] = [];
      const remove = hub.addFeed(xUserId, {
        close: stop,
        send: (control) => {
          controls.push(control);
          wake?.();
        },
      });
      stream.onAbort(stop);
      // Each clip once per feed, the snapshot included.
      const sent = new Set<string>();

      try {
        const clips = await clipsFor(deps.db, { xUserId, now: deps.now() });
        for (const clip of clips) sent.add(clip.drop);
        await stream.writeSSE({
          event: "snapshot",
          data: JSON.stringify({ handle: row.handle, paused: row.paused, clips }),
        });

        while (!closed) {
          if (queued.length === 0 && controls.length === 0) {
            let timer: NodeJS.Timeout | undefined;
            const quiet = await new Promise<boolean>((resolve) => {
              wake = () => resolve(false);
              timer = setTimeout(() => resolve(true), hub.heartbeatMs);
            });
            if (timer !== undefined) clearTimeout(timer);
            wake = null;
            if (closed) break;
            if (quiet) {
              await stream.writeSSE({
                event: "heartbeat",
                data: JSON.stringify({ at: deps.now().toISOString() }),
              });
              continue;
            }
          }
          const control = controls.shift();
          if (control !== undefined) {
            await stream.writeSSE({ event: "control", data: JSON.stringify(control) });
            continue;
          }
          const drop = queued.shift();
          if (drop === undefined || sent.has(drop)) continue;
          const [clip] = await clipsFor(deps.db, { xUserId, now: deps.now(), drop });
          if (clip === undefined || closed) continue;
          sent.add(clip.drop);
          await stream.writeSSE({ event: "voice", data: JSON.stringify(clip) });
        }
      } finally {
        unsubscribe();
        remove();
      }
    });
    return noTransform(response);
  });

  return routes;
}

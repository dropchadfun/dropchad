/**
 * `DELETE /api/admin/voice/:address`: the fast delete of one voice
 * clip, for one X id, `VOICE_ADMIN_X_ID`, with an X login in the last 10 minutes.
 *
 * The checks, in this order:
 * 1. the session: none, another X id, a login older than 10 minutes, or no admin id set is
 *    `404 not_found`, so the route never shows it exists;
 * 2. the CSRF pair, as for every signed in write: `403 csrf_failed`;
 * 3. the address: not a drop address is `400 invalid_address`.
 * Then any row but `removed` goes to `removed`, with no text, audio or words. The answer is
 * `200 { removed: true }`, also with nothing to remove. The switch does not change the route.
 * One log line per removal, with the drop address only.
 */
import { and, eq, ne } from "drizzle-orm";
import { Hono } from "hono";

import type { AppEnv } from "../app.js";
import { readSessionCookie } from "../auth/cookies.js";
import { readSession } from "../auth/session.js";
import { canonicalAddress, looksLikeDropAddress } from "../chain/address.js";
import { voiceClips } from "../db/schema.js";
import { requireSessionAndCsrf } from "../middleware/require-auth.js";

/** The admin needs an X login in the last 10 minutes. Fixed in code, not a setting. */
export const VOICE_ADMIN_FRESH_LOGIN_MS = 10 * 60 * 1000;

export function createVoiceAdminRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.delete("/:address", async (c) => {
    const { db, config, now } = c.var.deps;
    const notFound = () => c.json({ error: "not_found" }, 404);

    // 1. The session, before anything else answers.
    const adminId = config.VOICE_ADMIN_X_ID;
    const sessionId = readSessionCookie(c);
    if (adminId === undefined || sessionId === undefined) return notFound();
    const nowDate = now();
    const session = await readSession(db, {
      secret: config.SESSION_SECRET,
      sessionId,
      now: nowDate,
    });
    if (session === null || session.xUserId !== adminId) return notFound();
    if (nowDate.getTime() - session.loggedInAt.getTime() > VOICE_ADMIN_FRESH_LOGIN_MS) {
      return notFound();
    }

    // 2. The CSRF pair.
    const auth = await requireSessionAndCsrf(c);
    if (auth.kind === "unauthorized") return notFound();
    if (auth.kind === "csrf_failed") return c.json({ error: "csrf_failed" }, 403);

    // 3. The address.
    const raw = c.req.param("address");
    if (!looksLikeDropAddress(raw)) return c.json({ error: "invalid_address" }, 400);
    const address = canonicalAddress(raw);

    const removed = await db
      .update(voiceClips)
      .set({ state: "removed", text: null, audio: null, words: null })
      .where(and(eq(voiceClips.dropAddress, address), ne(voiceClips.state, "removed")))
      .returning({ dropAddress: voiceClips.dropAddress });
    if (removed.length > 0) {
      console.log(`voice removed for ${address}`);
    }
    return c.json({ removed: true });
  });

  return routes;
}

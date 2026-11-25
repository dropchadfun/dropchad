/**
 * `POST /api/voice/check`. Needs a session, body `{ key, text }` by the
 * voice text rules. It runs the text check and answers `200 { ok: true }` or the refusal. No
 * ElevenLabs call. The switch off: `404 not_found`, as if the route did not exist.
 */
import { Hono } from "hono";

import type { AppEnv } from "../app.js";
import { requireSessionAndCsrf } from "../middleware/require-auth.js";
import { createVoiceCheckLimits, parseVoiceInput, runVoiceTextCheck } from "../voice-gate.js";

export function createVoiceCheckRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  // One per app, so one per api process. Built on the first request, from that config.
  let limits: ReturnType<typeof createVoiceCheckLimits> | undefined;

  routes.post("/check", async (c) => {
    const deps = c.var.deps;
    if (deps.config.VOICE_DROPS !== "on") {
      return c.json({ error: "not_found" }, 404);
    }

    const auth = await requireSessionAndCsrf(c);
    if (auth.kind === "unauthorized") return c.json({ error: "unauthorized" }, 401);
    if (auth.kind === "csrf_failed") return c.json({ error: "csrf_failed" }, 403);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const input = parseVoiceInput(body, deps.config.voices);
    if (input === null) {
      return c.json(
        { error: "invalid_body", issues: [{ path: "", message: "a voice is { key, text }" }] },
        400,
      );
    }

    limits ??= createVoiceCheckLimits({ dailyChars: deps.config.VOICE_CHECK_DAILY_CHARS });
    if (!limits.take(auth.session.xUserId, [...input.text].length, deps.now())) {
      return c.json({ error: "voice_check_limit" }, 429);
    }

    const verdict = await runVoiceTextCheck(input.text, deps.voiceWords, deps.voiceChecker);
    if (verdict === "refused") return c.json({ error: "voice_text_refused" }, 400);
    if (verdict === "unavailable") return c.json({ error: "voice_check_unavailable" }, 503);
    return c.json({ ok: true });
  });

  return routes;
}

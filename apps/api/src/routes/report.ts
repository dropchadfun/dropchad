/**
 * Report a bug or idea. `POST /api/report`, a live session and the CSRF
 * pair; every answer sends `Cache-Control: no-store`.
 *
 * Body `{ kind, text, path }`: `kind` `bug` or `idea`; `text` 1 to 2000 characters after control
 * characters (but a line break or a tab) are taken out and the ends trimmed; `path` a site path,
 * or left out. Anything else is `400 invalid_body`. 5 an hour per X id, wrong bodies not counted.
 *
 * The message goes to the private alert chat of the relayer alert as plain text, never markup:
 * the `REPORT` title with the pick, the X handle, the path and the text. Nothing else, nothing stored, nothing
 * logged: the text belongs to the sender.
 */
import { eq } from "drizzle-orm";
import { Hono } from "hono";

import type { AppEnv } from "../app.js";
import { profiles } from "../db/schema.js";
import { requireSessionAndCsrf } from "../middleware/require-auth.js";
import { createOverlayLinkLimit } from "../stream-overlay.js";

const TEXT_MAX = 2000;
/** A raw body text longer than this is refused before any work. */
const RAW_TEXT_MAX = 8000;
const REPORTS_PER_HOUR = 5;
/** A site path: a `/` and at most 200 characters, no space, `?` or `#`. */
const PATH = /^\/[^\s?#]{0,199}$/;
const KEYS = new Set(["kind", "text", "path"]);

interface Report {
  readonly kind: "bug" | "idea";
  readonly text: string;
  readonly path: string | null;
}

/** Control characters out, but a line break or a tab; the ends trimmed. */
export function cleanReportText(raw: string): string {
  return raw.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : "")).trim();
}

function parseReport(body: unknown): Report | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const fields = body as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !KEYS.has(key))) return null;
  const { kind, text, path } = fields;
  if (kind !== "bug" && kind !== "idea") return null;
  if (typeof text !== "string" || text.length > RAW_TEXT_MAX) return null;
  const clean = cleanReportText(text);
  if (clean.length === 0 || clean.length > TEXT_MAX) return null;
  if (path !== undefined && (typeof path !== "string" || !PATH.test(path))) return null;
  return { kind, text: clean, path: path ?? null };
}

/** The report message, plain text. */
export function reportMessage(report: Report, handle: string): string {
  return [
    `📝 REPORT, ${report.kind.toUpperCase()}`,
    `from @${handle}`,
    `page ${report.path ?? "unknown"}`,
    "",
    report.text,
  ].join("\n");
}

export function createReportRoutes(): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  // One per app, so one per api process, as the other limits.
  const limit = createOverlayLinkLimit(REPORTS_PER_HOUR);

  routes.post("/", async (c) => {
    const deps = c.var.deps;
    // A report answer is never kept by a cache.
    c.header("cache-control", "no-store");
    const auth = await requireSessionAndCsrf(c);
    if (auth.kind === "unauthorized") return c.json({ error: "unauthorized" }, 401);
    if (auth.kind === "csrf_failed") return c.json({ error: "csrf_failed" }, 403);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_body" }, 400);
    }
    const report = parseReport(body);
    if (report === null) return c.json({ error: "invalid_body" }, 400);
    if (deps.report === undefined) return c.json({ error: "report_unavailable" }, 503);

    const taken = limit.take(auth.session.xUserId, deps.now());
    if (!taken.ok) {
      c.header("retry-after", String(taken.retryAfterSeconds));
      return c.json({ error: "rate_limited", retryAfterSeconds: taken.retryAfterSeconds }, 429);
    }

    const [profile] = await deps.db
      .select({ handle: profiles.handle })
      .from(profiles)
      .where(eq(profiles.xUserId, auth.session.xUserId))
      .limit(1);
    if (profile === undefined) return c.json({ error: "unauthorized" }, 401);

    const failed = await deps.report(reportMessage(report, profile.handle));
    if (failed !== null) return c.json({ error: "report_unavailable" }, 503);
    return c.json({ ok: true });
  });

  return routes;
}

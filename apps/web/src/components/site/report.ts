/**
 * Report a bug or idea: the link, the page path and the lines. No React
 * here, so the tests read them without a browser.
 */

export const REPORT_TEXT_MAX = 2000;

/** A site path: a `/` and at most 200 characters, no space, `?` or `#`; the api's own rule. */
const PATH = /^\/[^\s?#]{0,199}$/;

/** `/report?from=<path>` for the page the link is on; the report page itself and none: `/report`. */
export function reportHref(pathname: string | null): string {
  if (pathname === null || pathname === "/report" || !PATH.test(pathname)) return "/report";
  return `/report?from=${encodeURIComponent(pathname)}`;
}

/**
 * Sign in that comes back here: `next` is `/report?from=<path>`, the path written with
 * `encodeURIComponent` as the api expects, or `/report`.
 */
export function reportLoginHref(from: string | null): string {
  const next = from === null ? "/report" : `/report?from=${encodeURIComponent(from)}`;
  return `/api/auth/x/start?next=${encodeURIComponent(next)}`;
}

/** `from` read back from the url only as a site path, else `null`. */
export function reportFrom(raw: string | string[] | undefined): string | null {
  return typeof raw === "string" && PATH.test(raw) ? raw : null;
}

/** The line after a failed send. */
export function reportLine(code: string): string {
  if (code === "rate_limited") return "too many reports. try again in an hour.";
  if (code === "report_unavailable") return "reports are not open right now. try later.";
  return "that did not work. try again.";
}

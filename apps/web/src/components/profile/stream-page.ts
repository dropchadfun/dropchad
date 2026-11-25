/**
 * The words and the input rules of the stream page `/stream`  and
 * 7. No React here, so the tests read them without a browser.
 */
import QRCode from "qrcode";

import type { OverlaySettings } from "@/lib/api";

/** The chat link always names the main site. */
const CHAT_HOST = "dropchad.com";

export const CHAT_LINE_PREFIX = "drop me a voice on dropchad, ";

/** `https://dropchad.com/@<handle>`, the link a viewer taps. */
export function chatLink(handle: string): string {
  return `https://${CHAT_HOST}/@${handle}`;
}

/** The one ready line for chat. */
export function chatLine(handle: string): string {
  return `${CHAT_LINE_PREFIX}${CHAT_HOST}/@${handle}`;
}

/** `https://dropchad.com/qr/<handle>`, the QR page, for a second OBS source. */
export function qrPageLink(handle: string): string {
  return `https://${CHAT_HOST}/qr/${handle}`;
}

export const QR_PAGE_LINE =
  "add it as a second browser source in OBS, then move and resize it there.";

/** The X handle shape, for the QR page. */
export function isQrHandle(text: string): boolean {
  return HANDLE.test(text);
}

/** The QR of the chat link as an svg data url, black on white; made where it is called. */
export async function qrSvgDataUrl(handle: string): Promise<string> {
  const svg = await QRCode.toString(chatLink(handle), {
    type: "svg",
    margin: 1,
    color: { dark: "#000000", light: "#ffffff" },
  });
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

const MIN_USD_MAX = 10_000;
const BLOCKED_MAX = 100;
/** The X handle shape. */
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

/** The minimum usd as typed: empty is 0, a leading `$` is fine. `null` outside 0 to 10000. */
export function parseMinUsd(text: string): number | null {
  const plain = text.trim().replace(/^\$/, "").trim();
  if (plain === "") return 0;
  if (!/^\d+(\.\d+)?$/.test(plain)) return null;
  const value = Number(plain);
  return value <= MIN_USD_MAX ? value : null;
}

/** The block list as typed: by space, comma or line, a leading `@` dropped, small letters. */
export function parseBlocked(
  text: string,
):
  | { readonly ok: true; readonly handles: string[] }
  | { readonly ok: false; readonly line: string } {
  const handles: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    if (raw === "") continue;
    const handle = raw.replace(/^@/, "");
    if (!HANDLE.test(handle)) return { ok: false, line: `not an X handle: ${handle}` };
    const small = handle.toLowerCase();
    if (!handles.includes(small)) handles.push(small);
  }
  if (handles.length > BLOCKED_MAX) return { ok: false, line: "at most 100 names." };
  return { ok: true, handles };
}

/** What the form holds: the typed text. */
export interface StreamForm {
  readonly minUsd: string;
  readonly blocked: string;
}

/** The form at the stored settings: a minimum of 0 is an empty box. */
export function settingsForm(settings: OverlaySettings): StreamForm {
  return {
    minUsd: settings.minUsd === 0 ? "" : String(settings.minUsd),
    blocked: settings.blocked.join(" "),
  };
}

const TRY_AGAIN = "that did not work. try again.";

/** The line under the overlay link after a failed `make a new link`. */
export function linkLine(code: string): string {
  return code === "rate_limited" ? "too many new links. try again in an hour." : TRY_AGAIN;
}

/** The line after a failed save, skip, pause or test. */
export function actionLine(action: "save" | "skip" | "pause" | "test", code: string): string {
  if (action === "test" && code === "not_found") return "no test voice yet.";
  if (action === "test" && code === "rate_limited") return "one test every 10 seconds.";
  if (action === "save" && code === "rate_limited") return "too many saves. wait a minute.";
  if (action === "save" && code === "invalid_body") return "check the settings and save again.";
  return TRY_AGAIN;
}

/**
 * Item 1: the switch off answers `404` on `GET /api/stream/overlay` before any sign in check,
 * so only a `404` hides the page. Any other answer, or none, keeps it; the browser then asks
 * again with the session.
 */
export function overlaySwitchOn(status: number | null): boolean {
  return status !== 404;
}

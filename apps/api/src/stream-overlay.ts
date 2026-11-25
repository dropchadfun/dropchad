/**
 * The stream overlay link. The secret is 32 random bytes,
 * base64url, answered once in the link. Only its SHA-256 is stored, `stream_overlays.link_hash`.
 * Nothing here logs the secret or its hash.
 */
import { createHash, randomBytes } from "node:crypto";

/** 5 new links an hour per X id. */
export const OVERLAY_LINKS_PER_HOUR = 5;
const HOUR_MS = 3_600_000;
/** Bounded memory, as in the other rate limits. */
const MAX_KEYS = 10_000;

/** A new overlay secret: 32 random bytes, base64url, 43 characters. */
export function newOverlaySecret(): string {
  return randomBytes(32).toString("base64url");
}

/** What is stored: the SHA-256 of the secret text, hex. */
export function overlayLinkHash(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** `<APP_URL>/overlay#k=<secret>`: the secret after `#`, so it never reaches a server log. */
export function overlayLink(appUrl: string, secret: string): string {
  return `${appUrl.replace(/\/+$/, "")}/overlay#k=${secret}`;
}

/**
 * A limit per X id, in the memory of the one api process like the other limits. A window of
 * `windowMs` from the first take in it; by default the link limit, 5 an hour.
 */
export function createOverlayLinkLimit(limit = OVERLAY_LINKS_PER_HOUR, windowMs = HOUR_MS) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    /** Takes one link for this X id at `now`; `retryAfterSeconds` when over the limit. */
    take(xUserId: string, now: Date): { ok: true } | { ok: false; retryAfterSeconds: number } {
      const at = now.getTime();
      const window = windows.get(xUserId);
      if (window === undefined || window.resetAt <= at) {
        windows.delete(xUserId);
        if (windows.size >= MAX_KEYS) {
          const oldest = windows.keys().next();
          if (oldest.done !== true) windows.delete(oldest.value);
        }
        windows.set(xUserId, { count: 1, resetAt: at + windowMs });
        return { ok: true };
      }
      if (window.count >= limit) {
        return {
          ok: false,
          retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - at) / 1000)),
        };
      }
      window.count += 1;
      return { ok: true };
    },
  };
}

/** A ticket is good for one feed for 60 seconds. */
export const OVERLAY_TICKET_MS = 60_000;
/** At most 2 open feeds per streamer; a third closes the oldest. */
export const OVERLAY_MAX_FEEDS = 2;
/** A heartbeat after 15 seconds of quiet, as the drop live stream. */
export const OVERLAY_HEARTBEAT_MS = 15_000;

interface Ticket {
  readonly xUserId: string;
  readonly linkHash: string;
  readonly expiresAt: number;
}

/** The test clip: the first voice's sample, never marked played. */
export interface OverlayTestClip {
  readonly test: true;
  readonly drop: null;
  readonly sender: "dropchad";
  readonly senderImageUrl: null;
  readonly amount: null;
  readonly coin: null;
  readonly coinLogoUrl: null;
  readonly text: string;
  readonly words: readonly { readonly w: string; readonly s: number; readonly e: number }[];
  /** The sample audio route. */
  readonly audioUrl: string;
}

/** A `control` event on the overlay feed. */
export type OverlayControl =
  | { readonly type: "skip" }
  | { readonly type: "pause" }
  | { readonly type: "resume" }
  | { readonly type: "test"; readonly clip: OverlayTestClip };

/** One open feed: `close` ends its stream from the server side, `send` queues a control. */
export interface OverlayFeed {
  readonly close: () => void;
  readonly send: (control: OverlayControl) => void;
}

/**
 * The tickets and the open feeds, in the memory of the one api process. One hub
 * per app: the link route drops a streamer's tickets and closes its feeds when a new link is
 * made, the ticket and feed routes use the rest.
 */
export interface OverlayHub {
  readonly heartbeatMs: number;
  /** A new one use ticket for this streamer and this link. */
  issueTicket(xUserId: string, linkHash: string, now: Date): string;
  /** The ticket's streamer and link, once; `null` when unknown, used or past its 60 seconds. */
  redeemTicket(ticket: string, now: Date): { xUserId: string; linkHash: string } | null;
  /** Adds an open feed; past the limit the oldest of this streamer is closed. */
  addFeed(xUserId: string, feed: OverlayFeed): () => void;
  /** A new link: every ticket and every open feed of this streamer ends. */
  endStreamer(xUserId: string): void;
  /** One control to every open feed of this streamer. */
  control(xUserId: string, control: OverlayControl): void;
}

export function createOverlayHub(
  options: { heartbeatMs?: number; ticketMs?: number; maxFeeds?: number } = {},
): OverlayHub {
  const ticketMs = options.ticketMs ?? OVERLAY_TICKET_MS;
  const maxFeeds = options.maxFeeds ?? OVERLAY_MAX_FEEDS;
  const tickets = new Map<string, Ticket>();
  const feeds = new Map<string, OverlayFeed[]>();

  const sweep = (at: number) => {
    // Every ticket lives as long, so the map is in expiry order.
    for (const [key, ticket] of tickets) {
      if (ticket.expiresAt > at) break;
      tickets.delete(key);
    }
  };

  return {
    heartbeatMs: options.heartbeatMs ?? OVERLAY_HEARTBEAT_MS,

    issueTicket(xUserId, linkHash, now) {
      const at = now.getTime();
      sweep(at);
      if (tickets.size >= MAX_KEYS) {
        const oldest = tickets.keys().next();
        if (oldest.done !== true) tickets.delete(oldest.value);
      }
      const ticket = randomBytes(32).toString("base64url");
      tickets.set(ticket, { xUserId, linkHash, expiresAt: at + ticketMs });
      return ticket;
    },

    redeemTicket(ticket, now) {
      const found = tickets.get(ticket);
      if (found === undefined) return null;
      tickets.delete(ticket);
      if (found.expiresAt <= now.getTime()) return null;
      return { xUserId: found.xUserId, linkHash: found.linkHash };
    },

    addFeed(xUserId, feed) {
      const open = feeds.get(xUserId) ?? [];
      open.push(feed);
      feeds.set(xUserId, open);
      while (open.length > maxFeeds) open.shift()?.close();
      return () => {
        const list = feeds.get(xUserId);
        if (list === undefined) return;
        const at = list.indexOf(feed);
        if (at >= 0) list.splice(at, 1);
        if (list.length === 0) feeds.delete(xUserId);
      };
    },

    endStreamer(xUserId) {
      for (const [key, ticket] of tickets) {
        if (ticket.xUserId === xUserId) tickets.delete(key);
      }
      const open = feeds.get(xUserId) ?? [];
      feeds.delete(xUserId);
      for (const feed of open) feed.close();
    },

    control(xUserId, control) {
      for (const feed of feeds.get(xUserId) ?? []) feed.send(control);
    },
  };
}

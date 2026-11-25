/**
 * The api, as the web app sees it.
 *
 * Every call goes to **this origin**: `/api/...`. In dev Next rewrites that to `apps/api` on
 * 4000, in production both sit behind one host. The browser never learns another origin, so the
 * session cookie and the CSRF cookie are always in scope.
 *
 * On the server (a server component) there is no origin to be relative to, so `apiUrl` uses
 * `API_ORIGIN` directly. Server calls carry no cookies, which is fine: everything a server
 * component reads here is public.
 *
 * The shapes below are written by hand from `apps/api/src/routes/*.ts` and the indexer's
 * `src/api/index.ts`. They are a contract, not a copy: if the api changes a field, this file
 * changes with it in the same commit.
 */

import type { ShareCardData } from "@/components/drops/share-card";
import type { ClaimsAnswer } from "@/components/drops/claim";
import { apiOrigin } from "@/lib/api-origin";
import type { DroppedItem } from "@/lib/format";
import type { Giphy } from "@/lib/giphy";
import type { ProfileTag } from "@/lib/tags";

const API_ORIGIN = apiOrigin();

function apiUrl(path: string): string {
  return typeof window === "undefined" ? `${API_ORIGIN}${path}` : path;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: unknown,
  ) {
    super(`${code} (${String(status)})`);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), { cache: "no-store", ...init });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      typeof body === "object" &&
      body !== null &&
      typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : "request_failed";
    throw new ApiError(response.status, code, body);
  }
  return body as T;
}

// ---------------------------------------------------------------------------
// profiles
// ---------------------------------------------------------------------------

export interface Profile {
  readonly xUserId: string;
  readonly handle: string;
  readonly displayName: string;
  readonly profileImageUrl: string | null;
  /** Derived by the api from the main tag, `chad` by default. A label, never proof. */
  readonly kind: ProfileKind;
  /**
   * One to three self picked tags, `lib/tags.ts`, the main tag first: the one rows and boards
   * show. Empty when never picked; a saved set is never emptied.
   */
  readonly tags: ProfileTag[];
  /** ISO. The last save plus 30 days, past or future. Null when never saved. */
  readonly tagLockedUntil: string | null;
  /** Earned, never picked. Empty until the proofs behind them exist. */
  readonly badges: ProfileBadge[];
  /**
   * The linked Kick and Twitch channels, Kick first. Optional: an older
   * api or a fixture has none.
   */
  readonly streams?: readonly ProfileStream[];
}

export type StreamPlatform = "kick" | "twitch";

/** One linked channel: the Kick `slug` or the Twitch `login`. */
export interface ProfileStream {
  readonly platform: StreamPlatform;
  readonly channel: string;
}

export const PROFILE_KINDS = ["chad", "kol", "project"] as const;
export type ProfileKind = (typeof PROFILE_KINDS)[number];

export const PROFILE_BADGES = ["project", "cto", "streamer"] as const;
export type ProfileBadge = (typeof PROFILE_BADGES)[number];
export type { ProfileTag };

export interface Me {
  readonly profile: Profile | null;
  readonly session?: { readonly expiresAt: string };
  /** Which connect buttons work: a platform with empty env values on the api is off. */
  readonly streamConnect?: Readonly<Record<StreamPlatform, boolean>>;
}

/** `GET /api/chains`. The chains this api can make drops on, with the fee each charges now. */
export interface ChainInfo {
  readonly key: string;
  readonly chainId: number;
  readonly family: "evm" | "svm";
  readonly nativeSymbol: string;
  readonly decimals: number;
  /** Basis points. `null` when the chain did not answer. */
  readonly defaultFeeBps: number | null;
  /** The flat minimum fee in base units, a decimal string. `null` when the chain did not answer. */
  readonly minFee: string | null;
  /**
   * since api: the minimum fee per receiver in base units, zero is off. `null` when
   * the chain did not answer; absent from an older api.
   */
  readonly minFeePerReceiver?: string | null;
  /** since api: the max fee per drop in base units, zero is no cap. */
  readonly maxFee?: string | null;
  /**
   * Whether a handle drop can be made here now. `false` greys `drop` out on
   * `/create` and shows the paused line.
   */
  readonly handleMode: boolean;
  /**
   * new drops possible here now. `false` by the api switch or the program pause, `null`
   * when the api could not read the pause; absent from an older api. The pause banner.
   */
  readonly createsOn?: boolean | null;
  readonly offBy?: "api" | "program" | null;
  /**
   * The token drop fee in usd by people: `upTo` the last number of
   * people in the tier, `usd` as written in config. `null` on a chain without token drops;
   * absent from an api before 5b. `/create` shows `fee $15, paid in SOL` from it.
   */
  readonly tokenFeeTiers?:
    | readonly {
        readonly upTo: number;
        readonly usd: string;
        /** The api's SOL estimate at its price; `null` with no price, absent before. */
        readonly lamports?: string | null;
        /** Robinhood: the ETH estimate, rounded up to 0.00001 ETH by the api. */
        readonly wei?: string | null;
      }[]
    | null;
  /**
   * The launchpads that count right now, `["pons"]`; `[]` with
   * none; `null` when the api could not read them; absent from an older api. Read by the `/how` page.
   */
  readonly launchpads?: readonly string[] | null;
}

export function getChains(): Promise<{ chains: ChainInfo[] }> {
  return request("/api/chains");
}

export function getMe(): Promise<Me> {
  return request<Me>("/api/me");
}

/**
 * `PATCH /api/me`. Your one to three tags, the main tag first, nothing else is editable. The
 * api derives the kind from the main tag, and answers `409 tag_locked` with `until` inside the 30
 * days.
 */
export function setMyTags(
  tags: readonly ProfileTag[],
  csrfToken: string,
): Promise<{ profile: Profile }> {
  return request("/api/me", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify({ tags }),
  });
}

/** Unlink a Kick or Twitch channel: the session and the CSRF pair. */
export function unlinkStream(platform: StreamPlatform, csrfToken: string): Promise<{ ok: true }> {
  return request(`/api/me/streams/${platform}`, {
    method: "DELETE",
    headers: { "x-dropchad-csrf": csrfToken },
  });
}

// ---------------------------------------------------------------------------
// stats
// ---------------------------------------------------------------------------

/** One chain's numbers inside `/api/stats`. `droppedTotal` is in that chain's base units. */
export interface ChainTotal {
  readonly chainKey: string;
  readonly family: "evm" | "svm" | "tvm";
  readonly symbol: string;
  readonly decimals: number;
  readonly droppedTotal: string;
  readonly dropCount: number;
  readonly uniqueReceivers: number;
  readonly claimCount: number;
  readonly available: boolean;
  /** Usd from the prices frozen at activation, native coin only. `null` when it could not be read. */
  readonly usd: number | null;
}

export interface Stats {
  readonly chain: string;
  /** EVM wei only, as it always was. Every chain is in `totals`. */
  readonly droppedTotalWei: string;
  readonly dropCount: number;
  readonly uniqueReceivers: number;
  readonly claimCount: number;
  /** Usd summed across the chains in scope. `null` if any chain could not be read. */
  readonly usd: number | null;
  readonly finality: "final";
  readonly totals: ChainTotal[];
  /** The coin line under the tile: what moved, per coin, tokens last. `droppedLine` shows it. */
  readonly dropped: DroppedItem[];
}

export function getStats(chain = "all"): Promise<Stats> {
  return request<Stats>(`/api/stats?chain=${encodeURIComponent(chain)}`);
}

/** Lowercase is the canonical spelling of a `0x` address; a base58 key is left alone. */
function pathAddress(address: string): string {
  return address.startsWith("0x") ? address.toLowerCase() : address;
}

// ---------------------------------------------------------------------------
// drops
// ---------------------------------------------------------------------------

/**
 * A token drop's token: on the drop rows, the drop page,
 * the share card and the claim list; `null` on a SOL or ETH drop. `apps/api/src/drops/token-info.ts`.
 */
export interface TokenInfo {
  readonly mint: string;
  /** The ticker, `null` when the token has none (devnet USDC). The web shows the short mint. */
  readonly symbol: string | null;
  readonly name: string | null;
  readonly decimals: number;
  readonly tokenProgram: string;
  /** Always our own logo route; it answers `404 no_logo` when there is none. */
  readonly logoUrl: string;
  /**
   * Where it launched, kept at create; `null` or absent when not known. An id of
   * `lib/launchpads`; an id not in that list shows nothing.
   */
  readonly launchpad?: string | null;
  /**
   * The token's X link, kept at create: the api rebuilt it on `x.com`. `null` or
   * absent when none; always none on Robinhood.
   */
  readonly xUrl?: string | null;
}

/** Our side of a drop. `apps/api/src/drops/card.ts`. */
export interface OwnDropCard {
  readonly address: string;
  readonly chainId: number;
  readonly asset: string;
  /** The token of a token drop, `null` on a SOL or ETH drop; absent from an api before 4f. */
  readonly token?: TokenInfo | null;
  readonly title: string | null;
  readonly state: OwnState;
  /** `handle` is a drop, `address` a multisend. */
  readonly mode: "address" | "handle";
  readonly totalEntitlementsWei: string;
  readonly leafCount: number;
  readonly paidCount: number;
  readonly failedIndexes: readonly number[];
  readonly createTxHash: string;
  readonly activateTxHash: string | null;
  readonly lastTxHash: string | null;
  readonly fundingDeadline: string;
  readonly createdAt: string;
  /** Always `null` for a multisend: the api never names its sender. */
  readonly creator: Profile | null;
  /** A voice to show in a list row; absent from the drop page and an older api. */
  readonly hasVoice?: boolean;
}

export type OwnState =
  | "created"
  | "funded"
  | "active"
  | "paying"
  | "finished"
  | "failed"
  | "funding_expired"
  | "claims_expired";

/** The indexed drop row. `apps/indexer/src/api/index.ts`, `dropShape`. Amounts are wei strings. */
export interface IndexedDrop {
  readonly address: string;
  readonly chainId: number;
  readonly status: "Created" | "Active" | "Finalized" | "Cancelled";
  readonly asset: string;
  readonly creatorCommitment: string;
  readonly totalEntitlements: string;
  readonly leafCount: number;
  readonly totalClaimed: string;
  readonly claimedCount: number;
  readonly claimDeadline: string | null;
  readonly fundingDeadline: string;
  readonly verified: boolean;
  /** Unix seconds. */
  readonly createdAt: string;
  readonly transactionHash: string;
  readonly finality: "seen" | "final";
  readonly statusFinality: "seen" | "final";
  /** `indexer` for an EVM row, `rpc` for a Solana one. */
  readonly source?: "indexer" | "rpc";
  readonly chainKey?: string;
  /**
   * ETH a refund address did not take, still in the drop.
   * `null` when none; absent on a Solana row and from an older indexer.
   */
  readonly nativeWaiting?: NativeWaiting | null;
}

export interface NativeWaiting {
  readonly to: string;
  /** Wei, a decimal string. */
  readonly amount: string;
  readonly swept: boolean;
  readonly transactionHash: string;
  readonly sweptTransactionHash: string | null;
}

export interface DropListEntry extends IndexedDrop {
  readonly dropchad: OwnDropCard | null;
}

export function listDrops(limit = 50, chain = "all"): Promise<{ drops: DropListEntry[] }> {
  return request(`/api/drops?limit=${String(limit)}&chain=${encodeURIComponent(chain)}`);
}

/** One page of the drops list. */
export interface DropsPage {
  readonly drops: DropListEntry[];
  /** The page the api answered, 1 based. */
  readonly page: number;
  readonly pageSize: number;
  /** Every listed drop of that chain, on every page. */
  readonly total: number;
}

/** Page `page` of the drops list, 10 a page, newest first, filtered by `chain` in the api. */
export function listDropsPage(page: number, chain = "all"): Promise<DropsPage> {
  return request(`/api/drops?page=${String(page)}&chain=${encodeURIComponent(chain)}`);
}

export interface IndexedClaim {
  readonly index: number;
  /**
   * `null` on a Solana handle drop: the bitmap says a leaf is paid, not to which address, and a
   * handle leaf names an X id, never an address. Bug found live.
   */
  readonly recipient: string | null;
  readonly amount: string;
  /** `null` on Solana: the bitmap says paid, not which transaction paid. */
  readonly transactionHash: string | null;
  readonly timestamp?: string;
  readonly finality: "seen" | "final";
}

export interface DropDetail {
  readonly address: string;
  readonly chain: {
    readonly source: "indexer" | "rpc";
    readonly available: boolean;
    readonly indexed: boolean;
    readonly data: {
      readonly drop: IndexedDrop;
      readonly claims: IndexedClaim[];
      readonly events: {
        readonly kind: string;
        readonly transactionHash: string;
        readonly timestamp: string;
      }[];
    } | null;
  };
  readonly ours: {
    readonly source: "dropchad_api";
    readonly known: boolean;
    readonly data:
      | (Omit<OwnDropCard, "createdAt" | "fundingDeadline"> & {
          readonly grossRequiredWei: string;
          readonly feeAmountWei: string;
          readonly refundRecipient: string;
          /** The drop's GIF; `null` without one, absent from an older api. */
          readonly giphy?: Giphy | null;
          /** The voice message; `null` without one, absent from an older api. */
          readonly voice?: VoiceAnswer | null;
          readonly merkleRoot: string;
          /** `null` where the manifest does not answer: a multisend, not the sender. */
          readonly manifestUrl: string | null;
          /**
           * A multisend's receivers, option B: every row for the sender, the paid rows
           * for everyone else. `null` on a handle drop; absent from an older api.
           */
          readonly receivers?:
            | readonly {
                readonly index: number;
                readonly recipient: string;
                readonly amount: string;
              }[]
            | null;
          readonly fundingDeadline: string;
          readonly lastError: string | null;
          readonly createdAt: string;
          /**
           * The session cookie is the X account that made this drop. Only true when the browser
           * asked: a server component sends no cookie. Absent from an api.
           */
          readonly yours?: boolean;
          /**
           * While the drop is `created`, the same funding as the create answer
           * `null` after that or with no write side; absent from an api before 4f.
           */
          readonly funding?: Funding | null;
          /**
           * Who got fed, by handle: each paid leaf of a handle drop with a known X
           * account, by leaf index. `null` on a multisend; absent from an api before.
           */
          readonly fed?: readonly FedPerson[] | null;
        })
      | null;
  };
}

/** One paid receiver of a handle drop. The picture is X's small `_normal` size. */
export interface FedPerson {
  readonly index: number;
  readonly handle: string;
  readonly profileImageUrl: string | null;
}

export function getDrop(address: string): Promise<DropDetail> {
  return request(`/api/drops/${pathAddress(address)}`);
}

/**
 * The share card facts, `GET /api/drops/:address/share`. The sender only, once the drop
 * is live; anyone else gets 401, 403 or 409. The browser sends the cookie, so call it from the
 * browser only.
 */
export function getShareCard(address: string): Promise<ShareCardData> {
  return request(`/api/drops/${pathAddress(address)}/share`);
}

/**
 * What `/create` sends. `mode` is required by the api since: `handle` takes
 * `@handle amount` lines, `address` the multisend list, never both.
 */
export type CreateDropInput = {
  /** A `packages/chains` key. Absent means the api's default chain. */
  readonly chain?: string;
  readonly refundRecipient: string;
  readonly title?: string;
} & (
  | {
      readonly mode: "address";
      readonly receivers: readonly { address: string; amount: string }[];
    }
  | {
      readonly mode: "handle";
      /** `xUserId`: the X id the sender saw on step 2, required. */
      readonly handles: readonly { handle: string; amount: string; xUserId: string }[];
      /** The drop's GIF, the id and the kind only. */
      readonly giphy?: Giphy;
      /** The voice message: a key from `GET /api/voices` and the text. */
      readonly voice?: VoiceInput;
      /** `native`, the default, or a token's mint: a token drop, Solana only. */
      readonly asset?: string;
    }
);

/**
 * `GET /api/tokens/:mint?chain=solana`, the token check; `?chain=robinhood`
 * for a `0x` address since. `ok: false`
 * carries one plain reason. `logoUrl` is our own route, `null` when there is no logo.
 */
export interface TokenCheck {
  readonly mint: string;
  readonly tokenProgram: string | null;
  readonly name: string | null;
  readonly symbol: string | null;
  readonly decimals: number | null;
  readonly logoUrl: string | null;
  /** The api is fetching the logo in the background; absent on older answers. */
  readonly logoPending?: boolean;
  /** `pons` on Robinhood when a Pons adapter accepted the token. */
  readonly launchpad: "pump.fun" | "pons" | null;
  /** Robinhood: the Pons factory; absent for a listed token and on Solana. */
  readonly tokenFactory?: string;
  readonly ok: boolean;
  readonly reason: string | null;
}

export function getTokenCheck(
  mint: string,
  chain: "solana" | "robinhood" = "solana",
): Promise<TokenCheck> {
  return request(`/api/tokens/${encodeURIComponent(mint)}?chain=${chain}`);
}

/** `POST /api/handles/resolve`: names and avatars before the drop is made. */
export interface ResolvedHandles {
  readonly found: readonly {
    readonly handle: string;
    readonly xUserId: string;
    readonly displayName: string;
    readonly profileImageUrl: string | null;
  }[];
  readonly missing: readonly string[];
}

export interface CreatedDrop {
  readonly drop: {
    readonly address: string;
    readonly chainId: number;
    readonly chainKey: string;
    readonly family: "evm" | "svm";
    readonly totalEntitlementsWei: string;
    readonly feeAmountWei: string;
    readonly grossRequiredWei: string;
    readonly leafCount: number;
    readonly refundRecipient: string;
    readonly title: string | null;
    readonly createTxHash: string;
  };
  readonly funding: Funding;
  readonly warnings: string[];
}

/**
 * What to send, `apps/api/src/chain/adapter.ts` `FundingInstructions`: the create answer, and
 * the drop page while the drop is `created`. On a token drop the top fields are the
 * SOL part (the fee and the receivers' token accounts) and `token` the tokens, both to the same
 * drop address.
 */
export interface Funding {
  readonly address: string;
  readonly chainId: number;
  readonly asset: "native";
  readonly family: "evm" | "svm";
  readonly symbol: string;
  readonly decimals: number;
  readonly amountBaseUnits: string;
  readonly amountDisplay: string;
  readonly amountWei: string;
  readonly amountEth: string;
  /** EIP 681 on an EVM chain, Solana Pay on Solana. */
  readonly paymentUri: string;
  readonly fundingDeadline: string;
  /** A token drop only: the tokens to send. */
  readonly token?: TokenFunding;
}

/** The token part of a token drop's funding. */
export interface TokenFunding {
  readonly mint: string;
  /** The drop's token account. Shown, since some wallets warn about the drop address. */
  readonly vault: string;
  readonly tokenProgram: string;
  readonly name: string | null;
  readonly symbol: string | null;
  readonly decimals: number;
  readonly amountBaseUnits: string;
  readonly amountDisplay: string;
  /** Solana Pay with `spl-token`, to the drop address. */
  readonly paymentUri: string;
}

// ---------------------------------------------------------------------------
// the voice message
// ---------------------------------------------------------------------------

/** One voice of `GET /api/voices`: the key and the name, never the voice id. */
export interface VoiceItem {
  readonly key: string;
  readonly name: string;
}

/** What the create and the check send. */
export interface VoiceInput {
  readonly key: string;
  readonly text: string;
}

/** `GET /api/voices`. `[]` while the switch is off or the list is empty. */
export function listVoices(): Promise<VoiceItem[]> {
  return request("/api/voices");
}

/**
 * `POST /api/voice/check`: a session and the CSRF pair. `{ ok: true }`, or an `ApiError`
 * with `voice_text_refused`, `voice_check_unavailable`, `voice_check_limit` or another code.
 */
export function checkVoice(input: VoiceInput, csrfToken: string): Promise<{ ok: true }> {
  return request("/api/voice/check", {
    method: "POST",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify({ key: input.key, text: input.text }),
  });
}

/** `GET /api/drops/:address/voice`: the clip's audio bytes, fetched only on play. */
export function dropVoiceAudioPath(address: string): string {
  return `/api/drops/${encodeURIComponent(address)}/voice`;
}

/** `GET /api/voices/:key/sample`: `{ name, text, words }` or `404`. */
export function voiceSamplePath(key: string): string {
  return `/api/voices/${encodeURIComponent(key)}/sample`;
}

/** `GET /api/voices/:key/sample/audio`: the sample's audio bytes. */
export function voiceSampleAudioPath(key: string): string {
  return `${voiceSamplePath(key)}/audio`;
}

/** One word of a clip and when it is said, in milliseconds. */
export interface VoiceWord {
  readonly w: string;
  readonly s: number;
  readonly e: number;
}

/** The voice of a drop: loading while waiting, the words when made. */
export type VoiceAnswer =
  | { readonly state: "waiting"; readonly name: string }
  | {
      readonly state: "made";
      readonly name: string;
      readonly text: string;
      readonly words: readonly VoiceWord[];
    };

/** `GET /api/voices/:key/sample`, as a made answer; `null` on a `404` or any failure. */
export async function getVoiceSample(key: string): Promise<VoiceAnswer | null> {
  try {
    const sample = await request<{ name: string; text: string; words: VoiceWord[] }>(
      voiceSamplePath(key),
    );
    return { state: "made", name: sample.name, text: sample.text, words: sample.words };
  } catch {
    return null;
  }
}

/** True when the voice has a stored sample; a `404` or any failure is false. */
export async function hasVoiceSample(key: string): Promise<boolean> {
  try {
    await request(voiceSamplePath(key));
    return true;
  } catch {
    return false;
  }
}

export function createDrop(input: CreateDropInput, csrfToken: string): Promise<CreatedDrop> {
  return request("/api/drops", {
    method: "POST",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify({ asset: "native", ...input }),
  });
}

/**
 * `POST /api/drops/check`: the step 1 amount check. A session and CSRF, 30 a minute.
 * The amounts only, one a person after merging; a refusal is an `ApiError` with the create code.
 */
export function checkDrop(
  body: {
    readonly mode: "handle" | "address";
    readonly chain: string;
    readonly asset: string;
    readonly amounts: readonly string[];
  },
  csrfToken: string,
): Promise<{ ok: true }> {
  return request("/api/drops/check", {
    method: "POST",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify(body),
  });
}

/**
 * The receiver's list, `GET /api/claims`. Signed in; the browser
 * sends the cookie, so this is only ever called from the browser.
 */
export function getClaims(): Promise<ClaimsAnswer> {
  return request("/api/claims");
}

/**
 * `GET /api/me/multisends`: the signed in sender's own multisends,
 * newest first, at most 100. No handle, no name, no X id. The browser call carries the cookie.
 */
export interface MyMultisend {
  readonly address: string;
  readonly chainKey: string;
  readonly title: string | null;
  readonly asset: string;
  readonly tokenSymbol: string | null;
  readonly tokenDecimals: number | null;
  /** Base units, a decimal string. */
  readonly totalEntitlements: string;
  readonly leafCount: number;
  readonly paidCount: number;
  readonly state: OwnState;
  /** ISO. */
  readonly createdAt: string;
}

export function getMyMultisends(): Promise<{ multisends: MyMultisend[] }> {
  return request("/api/me/multisends");
}

/**
 * `POST /api/drops/:address/bind`: the pasted address, after the confirm screen. The api
 * checks the login age, the address and handle mode; the binder signs and the relayer claims.
 */
export function bindDrop(address: string, recipient: string, csrfToken: string): Promise<unknown> {
  return request(`/api/drops/${pathAddress(address)}/bind`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify({ recipient }),
  });
}

/**
 * The one paid lookup on `next` in drop mode: a cent of X API per handle not yet cached.
 * Signed in and CSRF checked, 20 a minute per session.
 */
export function resolveHandles(
  handles: readonly string[],
  csrfToken: string,
): Promise<ResolvedHandles> {
  return request("/api/handles/resolve", {
    method: "POST",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify({ handles }),
  });
}

export function logout(csrfToken: string): Promise<unknown> {
  return request("/api/auth/logout", {
    method: "POST",
    headers: { "x-dropchad-csrf": csrfToken },
  });
}

// ---------------------------------------------------------------------------
// live stream
// ---------------------------------------------------------------------------

/** `apps/api/src/worker/events.ts` plus the snapshot the stream opens with. */
export type LiveEvent =
  | {
      readonly type: "snapshot";
      readonly state: OwnState;
      readonly paidCount: number;
      readonly leafCount: number;
      readonly failedIndexes: readonly number[];
      readonly grossRequiredWei: string;
    }
  | { readonly type: "funding_seen"; readonly balanceWei: string }
  | { readonly type: "activated"; readonly txHash: string | null; readonly claimDeadline: string }
  | {
      readonly type: "claim_paid";
      readonly index: number;
      readonly recipient: string;
      /** On a handle leaf; `null` or absent otherwise. */
      readonly handle?: string | null;
      readonly profileImageUrl?: string | null;
      readonly amountWei: string;
      readonly txHash: string;
      readonly paidCount: number;
      readonly leafCount: number;
    }
  | {
      readonly type: "finished";
      readonly state: OwnState;
      readonly paidCount: number;
      readonly leafCount: number;
      readonly failedIndexes: readonly number[];
    };

/**
 * Open the SSE stream for a drop. Browser only. Returns the close function.
 *
 * The stream is a notification, never the truth: on `finished` the caller re-reads the drop.
 */
export function openLive(address: string, onEvent: (event: LiveEvent) => void): () => void {
  const source = new EventSource(`/api/drops/${pathAddress(address)}/live`);
  const names = ["snapshot", "funding_seen", "activated", "claim_paid", "finished"] as const;
  for (const name of names) {
    source.addEventListener(name, (raw) => {
      const data = JSON.parse((raw as MessageEvent<string>).data) as Record<string, unknown>;
      onEvent({ ...data, type: name } as LiveEvent);
    });
  }
  return () => source.close();
}

// ---------------------------------------------------------------------------
// boards and users
// ---------------------------------------------------------------------------

/** The last 24 hours, the last 7 days, or every drop. */
export type BoardRange = "day" | "week" | "all";
export type BoardKind = "all" | ProfileKind;

/** One chad on one chain, in that chain's base unit. */
export interface BoardChainTotals {
  readonly chainKey: string;
  readonly total: string;
  readonly biggestDrop: string;
  readonly dropCount: number;
  readonly uniqueReceivers: number;
  /** Payouts on this chain, every final claim. */
  readonly claimCount: number;
  /** Usd from the prices frozen at activation. Unpriced drops count zero. */
  readonly usd: number;
}

export interface BoardRow {
  readonly rank: number;
  readonly profile: Profile;
  /** The selected chain's total in its unit; EVM wei on the all chains view. */
  readonly totalWei: string;
  readonly dropCount: number;
  readonly uniqueReceivers: number;
  /** Payouts, every final claim, the chains added up. */
  readonly claimCount: number;
  readonly biggestDropWei: string;
  readonly lastDropAt: number;
  /** Usd across every chain, the prices frozen at activation. Unpriced drops count zero. */
  readonly usd: number;
  readonly byChain: BoardChainTotals[];
  /** Different tokens dropped, by mint; absent from an older api. */
  readonly tokens?: number;
  /** `best token`: the token that paid the most people; `null` on the others. */
  readonly topToken?: TokenInfo | null;
}

/**
 * What the api takes, the three tabs. `fed` and `project` rank by people paid;
 * `dropper` ranks by usd dropped.
 */
export const BOARD_TYPES = ["fed", "dropper", "project"] as const;
export type BoardType = (typeof BOARD_TYPES)[number];

export interface Board {
  readonly range: BoardRange;
  readonly kind: BoardKind;
  readonly board: BoardType;
  /** A pill key, or `all`. */
  readonly chain: string;
  readonly rankedBy: "totalWei" | "uniqueReceivers" | "usd";
  /** `false` would mean a board that cannot be built; `note` says why. Always true today. */
  readonly available: boolean;
  readonly note?: string;
  readonly finality: "final";
  /** The page these rows are, 1 based; absent from an older api. */
  readonly page?: number;
  /** Rows per page, 10. */
  readonly pageSize?: number;
  /** Every ranked row of this board, on every page. */
  readonly total?: number;
  readonly rows: BoardRow[];
}

/** One page of a board. Page 1 sends no `page`, the api's default. */
export function getBoard(
  range: BoardRange,
  board: BoardType,
  chain: string,
  page = 1,
): Promise<Board> {
  const paged = page > 1 ? `&page=${String(page)}` : "";
  return request(
    `/api/boards?range=${range}&board=${board}&chain=${encodeURIComponent(chain)}${paged}`,
  );
}

/** One trending card: up to 3 items, best first. */
export interface TrendingCard<T> {
  /** Always `day`, the last 24 hours. */
  readonly range: "day";
  readonly items: readonly T[];
}

/** Chad of the day: people paid, SOL and ETH drops only. */
export interface TrendingChad {
  readonly profile: Profile;
  readonly people: number;
  readonly drops: number;
  /** Unix seconds. */
  readonly lastDropAt: number;
  /** The chain with the most people paid: its badge and its amount. */
  readonly chainKey: string;
  /** Claimed on that chain, base units. */
  readonly amount: string;
}

/** Top coin: one sender with one coin. Never a price. */
export interface TrendingCoin {
  readonly token: TokenInfo;
  readonly chainKey: string;
  readonly drops: number;
  readonly people: number;
  readonly sender: Profile;
  /** The card's link: the sender's newest drop of it. */
  readonly newestDrop: string;
  /** What the sender's drops of it paid out, final claims only, base units. */
  readonly total: string;
}

/** Top coin with no item: the newest counted token drop ever, one drop. */
export interface TrendingNewestCoin extends TrendingCoin {
  /** The drop's creation time, unix seconds. */
  readonly createdAt: number;
}

/** Just dropped: one funded drop, the newest funding first. */
export interface TrendingDrop {
  readonly address: string;
  readonly chainKey: string;
  readonly sender: Profile;
  readonly receivers: number;
  /** The drop's total in its own unit, base units. */
  readonly total: string;
  readonly token: TokenInfo | null;
  /** The chain's funding time, unix seconds. */
  readonly fundedAt: number;
}

export interface Trending {
  readonly chain: string;
  readonly finality: "final";
  /** `false` when a chain could not be read; the cards are empty then. */
  readonly available: boolean;
  readonly chad: TrendingCard<TrendingChad>;
  readonly coin: TrendingCard<TrendingCoin> & {
    /** Set only when `items` is empty; absent from an older api. */
    readonly newest?: TrendingNewestCoin | null;
  };
  /** No window, so no `range`. */
  readonly drop: { readonly items: readonly TrendingDrop[] };
}

export function getTrending(chain: string): Promise<Trending> {
  return request(`/api/trending?chain=${encodeURIComponent(chain)}`);
}

export interface UserPage {
  readonly profile: Profile;
  readonly totals:
    | {
        readonly available: true;
        readonly finality: "final";
        readonly totalWei: string;
        readonly dropCount: number;
        readonly uniqueReceivers: number;
        /** Payouts, every final claim. */
        readonly claimCount: number;
        readonly biggestDropWei: string;
        /** Usd from the prices frozen at activation, two decimals. Unpriced drops count zero. */
        readonly usd: number;
        /** Each coin apart. `totalWei` above is EVM wei only. */
        readonly byChain: BoardChainTotals[];
        /** The coin line under `dropped`, the same rule as the front page. */
        readonly dropped: DroppedItem[];
      }
    | { readonly available: false; readonly finality: "final" };
  /** The paid handle drops this person received, newest first, at most 50. */
  readonly received:
    { readonly available: true; readonly items: ReceivedItem[] } | { readonly available: false };
  readonly drops: OwnDropCard[];
}

/** One paid handle drop received. Never another receiver, the address paid or usd. */
export interface ReceivedItem {
  readonly address: string;
  readonly chainKey: string;
  readonly title: string | null;
  readonly createdAt: string;
  /** The leaf's amount, base units, a decimal string, in the token's unit on a token drop. */
  readonly amount: string;
  readonly token: TokenInfo | null;
  readonly sender: Profile;
  /** A voice to show in the row; absent from an older api. */
  readonly hasVoice?: boolean;
}

export function getUser(handle: string): Promise<UserPage> {
  return request(`/api/users/${encodeURIComponent(handle)}`);
}

// ---------------------------------------------------------------------------
// the stream overlay
// ---------------------------------------------------------------------------

/** `GET /api/stream/overlay`: never the secret or its hash. */
export interface OverlaySettings {
  readonly hasLink: boolean;
  readonly minUsd: number;
  readonly blocked: readonly string[];
  readonly paused: boolean;
}

/** `PUT /api/stream/overlay/settings`: any of these. */
export interface OverlaySettingsChange {
  readonly minUsd?: number;
  readonly blocked?: readonly string[];
  readonly paused?: boolean;
}

/** Signed in, the CSRF pair. `404 not_found` while the switch is off. */
export function getStreamOverlay(csrfToken: string): Promise<OverlaySettings> {
  return request("/api/stream/overlay", { headers: { "x-dropchad-csrf": csrfToken } });
}

/** A new overlay link, answered once; the old one stops. `429 rate_limited` past 5 an hour. */
export function makeOverlayLink(csrfToken: string): Promise<{ link: string }> {
  return request("/api/stream/overlay", {
    method: "POST",
    headers: { "x-dropchad-csrf": csrfToken },
  });
}

export function saveOverlaySettings(
  change: OverlaySettingsChange,
  csrfToken: string,
): Promise<OverlaySettings> {
  return request("/api/stream/overlay/settings", {
    method: "PUT",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify(change),
  });
}

/** Stops the clip playing now on the overlay. */
export function skipOverlayClip(csrfToken: string): Promise<{ ok: true }> {
  return request("/api/stream/overlay/skip", {
    method: "POST",
    headers: { "x-dropchad-csrf": csrfToken },
  });
}

/** Holds or frees the overlay queue. */
export function pauseOverlay(paused: boolean, csrfToken: string): Promise<{ ok: true }> {
  return request("/api/stream/overlay/pause", {
    method: "POST",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify({ paused }),
  });
}

/** Plays the first voice's sample on the overlay. `404` with no sample, 1 every 10 seconds. */
export function testOverlay(csrfToken: string): Promise<{ ok: true }> {
  return request("/api/stream/overlay/test", {
    method: "POST",
    headers: { "x-dropchad-csrf": csrfToken },
  });
}

/**
 * The overlay page. No session: the secret of the overlay link is the
 * key. It goes only in a request body, never in a url; no referrer is sent.
 */
export function getOverlayTicket(secret: string): Promise<{ ticket: string }> {
  return request("/api/overlay/ticket", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ k: secret }),
    referrerPolicy: "no-referrer",
  });
}

/** Marks a clip played for the overlay's streamer, also after a skip. */
export function markOverlayPlayed(secret: string, drop: string): Promise<{ ok: true }> {
  return request("/api/overlay/played", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ k: secret, drop }),
    referrerPolicy: "no-referrer",
  });
}

/** The feed, Server Sent Events: the one use ticket only, never the secret. */
export function overlayLivePath(ticket: string): string {
  return `/api/overlay/live?t=${encodeURIComponent(ticket)}`;
}

// ---------------------------------------------------------------------------
// report a bug or idea
// ---------------------------------------------------------------------------

export type ReportKind = "bug" | "idea";

/**
 * `POST /api/report`, signed in with the CSRF pair: the pick, the text and the page path, left
 * out when there is none. `{ ok: true }`, or an `ApiError` such as `rate_limited`.
 */
export function sendReport(
  report: { readonly kind: ReportKind; readonly text: string; readonly path: string | null },
  csrfToken: string,
): Promise<{ ok: true }> {
  return request("/api/report", {
    method: "POST",
    headers: { "content-type": "application/json", "x-dropchad-csrf": csrfToken },
    body: JSON.stringify(
      report.path === null
        ? { kind: report.kind, text: report.text }
        : { kind: report.kind, text: report.text, path: report.path },
    ),
  });
}

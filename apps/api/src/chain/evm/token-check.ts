/**
 * The Robinhood token check. Someone pastes a token
 * address; this reads it from the chain and says whether it can be dropped, with its name and
 * ticker. Read only, no key. `DropFactoryV3` checks the list again at `createDrop`.
 *
 * - **The rules, in order; the first that fails gives the one reason.** No code or no
 *   `decimals`: `not a token`. A proxy (an EIP-1967 implementation, beacon or admin slot set, or
 *   the EIP-1167 clone code), except the exact addresses of `PROXY_EXCEPTION_TOKENS`: `it can be
 *   changed later`. Then `allowedToken` on the factory; else a launchpad entry that
 *   counts (allowed with our adapter, read live) and whose adapter says yes: `launchpad` and
 *   `tokenFactory`. On neither list: `only pons coins and listed tokens can be dropped
 *   here` while a Pons entry counts, else `it is not on our list yet`.
 * - **What a check cannot see:** a tax, a pause or a blocklist inside a token's code. Only reading
 *   the source finds them, so the list is the real decision and these
 *   reads are a second guard.
 * - **Name and ticker** are untrusted text, cut to 32 and 10 characters, `null` when absent.
 * - **The logo**: only the token's own `logo`, one read only call, only for a
 *   token that passes. A revert, an empty string or more than `LOGO_LINK_MAX` characters is no
 *   logo and no fetch. Fetched in the background through `../svm/token-logo.ts` with the same
 *   rules as Solana; the kept bytes are served by `GET /api/tokens/:address/logo?chain=robinhood`.
 *   No other source; `socials()` is never read, so `xUrl` stays `null`.
 * - Never a price, a usd value or a market cap. The answer is kept 60 seconds per token.
 */
import type { LaunchpadFactory } from "@dropchad/chains";
import { getAddress, type Address, type Hex, type PublicClient } from "viem";

import type { TokenCheck, TokenChecker } from "../svm/token-check.js";
import {
  LOGO_FAIL_MAX,
  LOGO_FAIL_TTL_MS,
  LOGO_MAX_RUNNING,
  logoPath,
  type LogoFetcher,
  type LogoStore,
} from "../svm/token-logo.js";

/** The longest `logo` link that is fetched. */
export const LOGO_LINK_MAX = 200;

/** Everything the check reads from the chain. `createViemErc20Reads` is the real one. */
export interface Erc20Reads {
  /** The token's code, `0x` when there is none. */
  code(token: Address): Promise<Hex>;
  slot(token: Address, slot: Hex): Promise<bigint>;
  /** `null` when the call fails or answers something that is not a `uint8`. */
  decimals(token: Address): Promise<number | null>;
  name(token: Address): Promise<string | null>;
  symbol(token: Address): Promise<string | null>;
  /** `allowedToken(token)` on `DropFactoryV3`. */
  allowedToken(token: Address): Promise<boolean>;
  /** `allowedTokenFactory(factory)` on the drop factory. */
  allowedTokenFactory(factory: Address): Promise<boolean>;
  /** `tokenFactoryAdapter(factory)` on the drop factory, zero when none is set. */
  tokenFactoryAdapter(factory: Address): Promise<Address>;
  /** `isTokenFromFactory(token)` on a launchpad adapter; `null` when the call reverts. */
  isTokenFromFactory(adapter: Address, token: Address): Promise<boolean | null>;
  /**
   * The token's own `logo`; `null` when the call reverts or answers no string.
   * Absent: no logo is read.
   */
  logo?(token: Address): Promise<string | null>;
}

/** A launchpad factory from the registry with its adapter and the name the check gives. */
export interface LaunchpadEntry {
  readonly name: "pons";
  readonly factory: Address;
  readonly adapter: Address;
}

/** The registry keys the api knows, and the launchpad name each one gives. */
const LAUNCHPAD_NAMES: Readonly<Record<string, "pons">> = {
  "pons-v2": "pons",
  "pons-v1": "pons",
};

/**
 * The registry's `launchpadFactories`, in order, as the check uses them. An entry with a key the
 * api does not know, or with no adapter, is never used.
 */
export function launchpadEntries(registry: readonly LaunchpadFactory[]): LaunchpadEntry[] {
  return registry.flatMap((entry) => {
    const name = LAUNCHPAD_NAMES[entry.key];
    if (name === undefined || entry.adapter === null) return [];
    return [{ name, factory: getAddress(entry.address), adapter: getAddress(entry.adapter) }];
  });
}

/** The Robinhood checker, with the launchpads that count right now. */
export interface EvmTokenChecker extends TokenChecker {
  /** The names of the counting entries, each once. Throws when the chain cannot be read. */
  launchpads(): Promise<string[]>;
}

/** The `logo` answer as a link to fetch, or `null`. */
function logoLink(raw: string | null): string | null {
  if (raw === null) return null;
  const link = raw.replace(/\0+$/, "");
  return link.length === 0 || link.length > LOGO_LINK_MAX ? null : link;
}

/** The refusal for a token on neither list. */
export const REFUSED_PONS_ON = "only pons coins and listed tokens can be dropped here";
export const REFUSED_PONS_OFF = "it is not on our list yet";

/** The three EIP-1967 storage slots. Any of them set means the token can be changed. */
export const EIP1967_SLOTS = {
  implementation: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
} as const satisfies Record<string, Hex>;

/**
 * proxies accepted by exact address, lower case. USDG on Robinhood mainnet and
 * testnet: the verified testnet source was read, and the mainnet implementation and
 * facets match the testnet code byte for byte. USDC and USDT go here when they
 * exist on Robinhood, after their source is read.
 */
export const PROXY_EXCEPTION_TOKENS: ReadonlySet<string> = new Set<string>([
  "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  "0x7e955252e15c84f5768b83c41a71f9eba181802f",
]);

const MINIMAL_PROXY_PREFIX = "0x363d3d373d3d3d363d73";
const MINIMAL_PROXY_SUFFIX = "5af43d82803e903d91602b57fd5bf3";

/** The 45 byte EIP-1167 clone: the prefix, a 20 byte implementation, the suffix. */
export function isMinimalProxy(code: Hex): boolean {
  const lower = code.toLowerCase();
  return (
    lower.length === 2 + 45 * 2 &&
    lower.startsWith(MINIMAL_PROXY_PREFIX) &&
    lower.endsWith(MINIMAL_PROXY_SUFFIX)
  );
}

const NAME_MAX = 32;
const SYMBOL_MAX = 10;

/** Zero padding off the end, then at most `max` characters, never half an emoji. */
function clean(text: string | null, max: number): string | null {
  if (text === null) return null;
  const trimmed = text.replace(/\0+$/, "");
  if (trimmed.length === 0) return null;
  return Array.from(trimmed).slice(0, max).join("");
}

const notAToken = (mint: string): TokenCheck => ({
  mint,
  tokenProgram: null,
  name: null,
  symbol: null,
  decimals: null,
  logoUrl: null,
  logoPending: false,
  launchpad: null,
  xUrl: null,
  ok: false,
  reason: "not a token",
});

/**
 * The entries that count right now, in order. An entry counts only while the drop
 * factory allows its factory **and** has our adapter for it. Read live, never stored.
 */
async function countingEntries(
  reads: Erc20Reads,
  entries: readonly LaunchpadEntry[],
): Promise<LaunchpadEntry[]> {
  const counting: LaunchpadEntry[] = [];
  for (const entry of entries) {
    if (!(await reads.allowedTokenFactory(entry.factory))) continue;
    if (getAddress(await reads.tokenFactoryAdapter(entry.factory)) !== entry.adapter) continue;
    counting.push(entry);
  }
  return counting;
}

/** Every read for one token. Throws when the chain cannot be read. */
async function judge(
  reads: Erc20Reads,
  entries: readonly LaunchpadEntry[],
  token: Address,
): Promise<TokenCheck> {
  const code = await reads.code(token);
  if (code === "0x" || code.length <= 2) return notAToken(token);
  const decimals = await reads.decimals(token);
  if (decimals === null) return notAToken(token);

  const [name, symbol, implementation, beacon, admin] = await Promise.all([
    reads.name(token),
    reads.symbol(token),
    reads.slot(token, EIP1967_SLOTS.implementation),
    reads.slot(token, EIP1967_SLOTS.beacon),
    reads.slot(token, EIP1967_SLOTS.admin),
  ]);
  const base = {
    mint: token,
    tokenProgram: "erc20",
    name: clean(name, NAME_MAX),
    symbol: clean(symbol, SYMBOL_MAX),
    decimals,
    logoUrl: null,
    logoPending: false,
    launchpad: null,
    // No X link on Robinhood: `socials` is never read.
    xUrl: null,
  } as const;

  const proxy = implementation !== 0n || beacon !== 0n || admin !== 0n || isMinimalProxy(code);
  if (proxy && !PROXY_EXCEPTION_TOKENS.has(token.toLowerCase())) {
    return { ...base, ok: false, reason: "it can be changed later" };
  }
  // The address list first; `createDrop` then passes `tokenFactory` zero.
  if (await reads.allowedToken(token)) return { ...base, ok: true, reason: null };
  const counting = await countingEntries(reads, entries);
  for (const entry of counting) {
    if ((await reads.isTokenFromFactory(entry.adapter, token)) === true) {
      return {
        ...base,
        launchpad: entry.name,
        tokenFactory: entry.factory,
        ok: true,
        reason: null,
      };
    }
  }
  const ponsOn = counting.some((entry) => entry.name === "pons");
  return { ...base, ok: false, reason: ponsOn ? REFUSED_PONS_ON : REFUSED_PONS_OFF };
}

/**
 * The `logo` link of a token that passes, `null` for any other. A read that
 * fails is no logo; it never changes `ok` or `reason`.
 */
async function readLogoLink(reads: Erc20Reads, token: Address): Promise<string | null> {
  if (reads.logo === undefined) return null;
  try {
    return logoLink(await reads.logo(token));
  } catch {
    return null;
  }
}

export function createEvmTokenChecker(options: {
  readonly reads: Erc20Reads;
  /** The registry's launchpad entries, `launchpadEntries`; none by default. */
  readonly launchpads?: readonly LaunchpadEntry[];
  readonly now?: () => Date;
  /** How long one token's answer is reused. */
  readonly cacheMs?: number;
  /**
   * The logo fetch and the bytes kept; the store is the one Solana uses. Absent:
   * `logo()` is not read and `logoUrl` is always `null`.
   */
  readonly logos?: {
    readonly fetcher: LogoFetcher;
    readonly store: LogoStore;
    readonly maxRunning?: number;
    readonly failTtlMs?: number;
    readonly failMax?: number;
  };
}): EvmTokenChecker & {
  /** Resolves once no logo fetch runs or waits. For tests. */
  idle(): Promise<void>;
} {
  const now = options.now ?? (() => new Date());
  const cacheMs = options.cacheMs ?? 60_000;
  const entries = options.launchpads ?? [];
  const logos = options.logos;
  const maxRunning = logos?.maxRunning ?? LOGO_MAX_RUNNING;
  const failTtlMs = logos?.failTtlMs ?? LOGO_FAIL_TTL_MS;
  const failMax = logos?.failMax ?? LOGO_FAIL_MAX;
  /** The judged check without its logo fields, and its `logo()` link. */
  const cache = new Map<
    string,
    { readonly at: number; readonly value: TokenCheck; readonly link: string | null }
  >();

  // --- the background fetch, the same rules as Solana -----------------------------

  const running = new Set<string>();
  const waiting: { readonly token: string; readonly link: string }[] = [];
  /** When each failed token failed; a Map keeps the order, so the first key is the oldest. */
  const failed = new Map<string, number>();
  let idleWaiters: (() => void)[] = [];

  const isPending = (token: string) => running.has(token) || waiting.some((w) => w.token === token);

  function failedRecently(token: string): boolean {
    const at = failed.get(token);
    if (at === undefined) return false;
    if (now().getTime() - at < failTtlMs) return true;
    failed.delete(token);
    return false;
  }

  function rememberFailure(token: string) {
    failed.delete(token);
    failed.set(token, now().getTime());
    while (failed.size > failMax) {
      const oldest = failed.keys().next();
      if (oldest.done === true) break;
      failed.delete(oldest.value);
    }
  }

  function wakeIdle() {
    if (running.size > 0 || waiting.length > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const wake of waiters) wake();
  }

  function pump() {
    while (logos !== undefined && running.size < maxRunning && waiting.length > 0) {
      const job = waiting.shift();
      if (job === undefined) break;
      running.add(job.token);
      void run(logos, job.token, job.link);
    }
    wakeIdle();
  }

  /** One fetch; the logo kept, or the failure remembered. Never throws. */
  async function run(kit: NonNullable<typeof logos>, token: string, link: string) {
    try {
      const logo = await kit.fetcher.image(link);
      if (logo === null) rememberFailure(token);
      else kit.store.put(token, logo);
    } catch {
      rememberFailure(token);
    } finally {
      running.delete(token);
      pump();
    }
  }

  /** Start the fetch of a token unless it is kept, running, waiting or failed lately. */
  function start(token: string, link: string) {
    if (logos === undefined) return;
    if (logos.store.get(token) !== undefined) return;
    if (isPending(token) || failedRecently(token)) return;
    waiting.push({ token, link });
    pump();
  }

  /** The answer: the judged check with the logo fields of what is kept now. */
  function answer(token: string, value: TokenCheck, link: string | null): TokenCheck {
    if (link === null || logos === undefined) return value;
    start(token, link);
    const kept = logos.store.get(token);
    return {
      ...value,
      logoUrl: kept === undefined ? null : logoPath(token, "robinhood"),
      logoPending: isPending(token),
    };
  }

  async function check(text: string): Promise<TokenCheck> {
    const token = getAddress(text);
    const at = now().getTime();
    const hit = cache.get(token);
    if (hit !== undefined && at - hit.at < cacheMs) return answer(token, hit.value, hit.link);
    const value = await judge(options.reads, entries, token);
    // `logo` only for a token that passes, and only when logos are on.
    const link = value.ok && logos !== undefined ? await readLogoLink(options.reads, token) : null;
    // A cheap sweep keeps the map to live answers only.
    for (const [key, entry] of cache) if (at - entry.at >= cacheMs) cache.delete(key);
    cache.set(token, { at, value, link });
    return answer(token, value, link);
  }

  return {
    async launchpads() {
      const counting = await countingEntries(options.reads, entries);
      return [...new Set(counting.map((entry) => entry.name))];
    },
    check,
    async logo(text) {
      if (logos === undefined) return null;
      const token = getAddress(text);
      const kept = logos.store.get(token);
      if (kept !== undefined) return kept;
      const hit = cache.get(token);
      if (hit !== undefined && now().getTime() - hit.at < cacheMs) {
        // A fresh check: start the fetch the store let go, never wait for it.
        if (hit.link !== null) start(token, hit.link);
      } else {
        await check(token);
      }
      return logos.store.get(token) ?? null;
    },
    idle() {
      if (running.size === 0 && waiting.length === 0) return Promise.resolve();
      return new Promise<void>((resolve) => idleWaiters.push(resolve));
    },
  };
}

const erc20ViewAbi = [
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint8" }],
  },
  {
    type: "function",
    name: "name",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
] as const;

const allowedTokenAbi = [
  {
    type: "function",
    name: "allowedToken",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "allowedTokenFactory",
    stateMutability: "view",
    inputs: [{ name: "tokenFactory", type: "address" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "tokenFactoryAdapter",
    stateMutability: "view",
    inputs: [{ name: "tokenFactory", type: "address" }],
    outputs: [{ type: "address" }],
  },
] as const;

/** The token's own `logo`: a Pons coin has it; most ERC20s revert. */
const logoAbi = [
  {
    type: "function",
    name: "logo",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
] as const;

/** `ITokenFactoryAdapter.isTokenFromFactory`. */
const adapterAbi = [
  {
    type: "function",
    name: "isTokenFromFactory",
    stateMutability: "view",
    inputs: [{ name: "token", type: "address" }],
    outputs: [{ type: "bool" }],
  },
] as const;

/**
 * The real reads, over the api's read client. `factory` is the factory new drops are made on.
 * A token or adapter call that reverts is `null`, never an error: that is a token without that
 * field, or an adapter's no. Anything else, like the RPC being down, throws.
 */
export function createViemErc20Reads(options: {
  readonly client: PublicClient;
  readonly factory: Address;
}): Erc20Reads {
  const { client, factory } = options;
  const view = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      // viem names a revert `ContractFunctionExecutionError`; that is an answer, not an outage.
      if (error instanceof Error && error.name === "ContractFunctionExecutionError") return null;
      throw error;
    }
  };
  return {
    code: async (token) => (await client.getCode({ address: token })) ?? "0x",
    slot: async (token, slot) =>
      BigInt((await client.getStorageAt({ address: token, slot })) ?? "0x0"),
    decimals: (token) =>
      view(() =>
        client.readContract({ address: token, abi: erc20ViewAbi, functionName: "decimals" }),
      ),
    name: (token) =>
      view(() => client.readContract({ address: token, abi: erc20ViewAbi, functionName: "name" })),
    symbol: (token) =>
      view(() =>
        client.readContract({ address: token, abi: erc20ViewAbi, functionName: "symbol" }),
      ),
    allowedToken: (token) =>
      client.readContract({
        address: factory,
        abi: allowedTokenAbi,
        functionName: "allowedToken",
        args: [token],
      }),
    allowedTokenFactory: (tokenFactory) =>
      client.readContract({
        address: factory,
        abi: allowedTokenAbi,
        functionName: "allowedTokenFactory",
        args: [tokenFactory],
      }),
    tokenFactoryAdapter: (tokenFactory) =>
      client.readContract({
        address: factory,
        abi: allowedTokenAbi,
        functionName: "tokenFactoryAdapter",
        args: [tokenFactory],
      }),
    isTokenFromFactory: (adapter, token) =>
      view(() =>
        client.readContract({
          address: adapter,
          abi: adapterAbi,
          functionName: "isTokenFromFactory",
          args: [token],
        }),
      ),
    logo: (token) =>
      view(() => client.readContract({ address: token, abi: logoAbi, functionName: "logo" })),
  };
}

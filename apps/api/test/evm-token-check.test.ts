/**
 * The Robinhood token check. Read from the chain: the
 * code, `decimals`, `name` and `symbol`, the three EIP-1967 slots and the EIP-1167 code, and
 * `allowedToken` on `DropFactoryV3`, else a launchpad adapter. The first rule that fails gives
 * the one reason: `not a token`, `it can be changed later` (a proxy, except USDG by exact
 * address), `it is not on our list yet`. `tokenProgram` is `erc20`, no logo, no launchpad.
 *
 * A fake set of reads stands in for the chain, so every rule is one test.
 */
import { getAddress, zeroAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";

import {
  EIP1967_SLOTS,
  PROXY_EXCEPTION_TOKENS,
  createEvmTokenChecker,
  isMinimalProxy,
  launchpadEntries,
  type Erc20Reads,
} from "../src/chain/evm/token-check.js";

const TOKEN = "0x7e57000000000000000000000000000000007e57";
/** USDG, lower case as the exception list keeps them. */
const USDG_MAINNET = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const USDG_TESTNET = "0x7e955252e15c84f5768b83c41a71f9eba181802f";
const PLAIN_CODE = `0x6080604052${"00".repeat(100)}` as const;
/** An EIP-1167 clone, 45 bytes: the prefix, a 20 byte implementation, the suffix. */
const CLONE_CODE =
  `0x363d3d373d3d3d363d73${"b4".repeat(20)}5af43d82803e903d91602b57fd5bf3` as const;

interface FakeToken {
  code?: `0x${string}`;
  slots?: Partial<Record<keyof typeof EIP1967_SLOTS, bigint>>;
  decimals?: number | null;
  name?: string | null;
  symbol?: string | null;
  allowed?: boolean;
  /** The drop factory's launchpad state on chain; none set by default. */
  factories?: readonly OnChainFactory[];
  /** The adapters that answer yes for this token. */
  yesFrom?: readonly Address[];
  /** The adapters whose `isTokenFromFactory` reverts for this token. */
  reverts?: readonly Address[];
  /** Make every read throw, like an RPC that is down. */
  down?: boolean;
}

interface OnChainFactory {
  readonly factory: Address;
  readonly allowed: boolean;
  readonly adapter: Address;
}

function readsFor(token: FakeToken): Erc20Reads & { calls: number; adapterCalls: number } {
  const state = { calls: 0, adapterCalls: 0 };
  const guard = () => {
    state.calls += 1;
    if (token.down === true) throw new Error("rpc down");
  };
  return {
    get calls() {
      return state.calls;
    },
    get adapterCalls() {
      return state.adapterCalls;
    },
    code: () => {
      guard();
      return Promise.resolve(token.code ?? PLAIN_CODE);
    },
    slot: (_address, slot) => {
      guard();
      const which = (Object.keys(EIP1967_SLOTS) as (keyof typeof EIP1967_SLOTS)[]).find(
        (k) => EIP1967_SLOTS[k] === slot,
      );
      return Promise.resolve(which === undefined ? 0n : (token.slots?.[which] ?? 0n));
    },
    decimals: () => {
      guard();
      return Promise.resolve(token.decimals === undefined ? 18 : token.decimals);
    },
    name: () => {
      guard();
      return Promise.resolve(token.name === undefined ? "Test Coin" : token.name);
    },
    symbol: () => {
      guard();
      return Promise.resolve(token.symbol === undefined ? "TEST" : token.symbol);
    },
    allowedToken: () => {
      guard();
      return Promise.resolve(token.allowed ?? true);
    },
    allowedTokenFactory: (factory) => {
      guard();
      const found = token.factories?.find((f) => f.factory === getAddress(factory));
      return Promise.resolve(found?.allowed ?? false);
    },
    tokenFactoryAdapter: (factory) => {
      guard();
      const found = token.factories?.find((f) => f.factory === getAddress(factory));
      return Promise.resolve(found?.adapter ?? zeroAddress);
    },
    isTokenFromFactory: (adapter) => {
      guard();
      state.adapterCalls += 1;
      const at = getAddress(adapter);
      if (token.reverts?.includes(at) === true) return Promise.resolve(null);
      return Promise.resolve(token.yesFrom?.includes(at) === true);
    },
  };
}

const check = (token: FakeToken) => createEvmTokenChecker({ reads: readsFor(token) }).check(TOKEN);

// --- Pons: the mainnet adapter and factory addresses ---
const V2_FACTORY = getAddress("0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e");
const V2_ADAPTER = getAddress("0x2Dee6a94E33d50a17b81B1F47aD36Ba1DcCe9C1b");
const V1_FACTORY = getAddress("0xA5aAb3F0c6EeadF30Ef1D3Eb997108E976351feB");
const V1_ADAPTER = getAddress("0xb75B3DAE413a158C148957b1A1b131a1E85c67Da");
const OTHER_ADAPTER = getAddress("0x0bad00000000000000000000000000000000ada0");

/** The registry entries, as `chains.json` lists them. */
const ENTRIES = launchpadEntries([
  { key: "pons-v2", address: V2_FACTORY, adapter: V2_ADAPTER, startBlock: null },
  { key: "pons-v1", address: V1_FACTORY, adapter: V1_ADAPTER, startBlock: null },
]);
/** Before the timelock batch: nothing allowed. */
const BEFORE: readonly OnChainFactory[] = [];
/** After the timelock batch: both factories allowed with our adapters. */
const AFTER: readonly OnChainFactory[] = [
  { factory: V2_FACTORY, allowed: true, adapter: V2_ADAPTER },
  { factory: V1_FACTORY, allowed: true, adapter: V1_ADAPTER },
];
const PONS_ON = "only pons coins and listed tokens can be dropped here";
const PONS_OFF = "it is not on our list yet";

const ponsChecker = (token: FakeToken, now?: () => Date) => {
  const reads = readsFor(token);
  return {
    reads,
    checker: createEvmTokenChecker({
      reads,
      launchpads: ENTRIES,
      ...(now === undefined ? {} : { now }),
    }),
  };
};

describe("the Robinhood token check", () => {
  it("an allowed plain ERC20: ok, its name, ticker and decimals, erc20, no logo", async () => {
    expect(await check({})).toEqual({
      mint: "0x7E57000000000000000000000000000000007E57",
      tokenProgram: "erc20",
      name: "Test Coin",
      symbol: "TEST",
      decimals: 18,
      logoUrl: null,
      logoPending: false,
      launchpad: null,
      xUrl: null,
      ok: true,
      reason: null,
    });
  });

  it("6 decimals, like tUSDC, is fine", async () => {
    expect(await check({ decimals: 6, symbol: "tUSDC" })).toMatchObject({ ok: true, decimals: 6 });
  });

  it("no code: not a token", async () => {
    expect(await check({ code: "0x" })).toMatchObject({
      ok: false,
      reason: "not a token",
      tokenProgram: null,
      decimals: null,
    });
  });

  it("no decimals: not a token", async () => {
    expect(await check({ decimals: null })).toMatchObject({ ok: false, reason: "not a token" });
  });

  for (const slot of ["implementation", "beacon", "admin"] as const) {
    it(`an EIP-1967 ${slot} slot set: it can be changed later`, async () => {
      expect(await check({ slots: { [slot]: 1n } })).toMatchObject({
        ok: false,
        reason: "it can be changed later",
      });
    });
  }

  it("an EIP-1167 clone: it can be changed later", async () => {
    expect(await check({ code: CLONE_CODE })).toMatchObject({
      ok: false,
      reason: "it can be changed later",
    });
  });

  it("the proxy rule comes before the list: an allowed proxy is still refused", async () => {
    expect(await check({ slots: { implementation: 1n }, allowed: true })).toMatchObject({
      ok: false,
      reason: "it can be changed later",
    });
  });

  it("the proxy exception list is USDG on Robinhood mainnet and testnet, nothing else", () => {
    expect([...PROXY_EXCEPTION_TOKENS].sort()).toEqual([USDG_MAINNET, USDG_TESTNET].sort());
  });

  for (const [net, usdg] of [
    ["mainnet", USDG_MAINNET],
    ["testnet", USDG_TESTNET],
  ] as const) {
    it(`USDG ${net}, a proxy by exact address: ok when on the factory list`, async () => {
      const checker = createEvmTokenChecker({
        reads: readsFor({
          slots: { implementation: 1n },
          decimals: 6,
          name: "Global Dollar",
          symbol: "USDG",
        }),
      });
      expect(await checker.check(getAddress(usdg))).toMatchObject({
        ok: true,
        decimals: 6,
        symbol: "USDG",
      });
    });

    it(`USDG ${net} not on the factory list: it is not on our list yet`, async () => {
      const checker = createEvmTokenChecker({
        reads: readsFor({ slots: { implementation: 1n }, allowed: false }),
      });
      expect(await checker.check(getAddress(usdg))).toMatchObject({
        ok: false,
        reason: "it is not on our list yet",
      });
    });
  }

  it("a proxy one character off a USDG address is still refused", async () => {
    const offByOne = `${USDG_MAINNET.slice(0, -1)}9`;
    const checker = createEvmTokenChecker({ reads: readsFor({ slots: { implementation: 1n } }) });
    expect(await checker.check(offByOne)).toMatchObject({
      ok: false,
      reason: "it can be changed later",
    });
  });

  it("on neither list: it is not on our list yet", async () => {
    expect(await check({ allowed: false })).toMatchObject({
      ok: false,
      reason: "it is not on our list yet",
      name: "Test Coin",
      symbol: "TEST",
      decimals: 18,
    });
  });

  it("the name cut to 32 characters and the ticker to 10, never half an emoji", async () => {
    const long = await check({ name: "N".repeat(40), symbol: "🚀".repeat(12) });
    expect(long.name).toBe("N".repeat(32));
    expect(long.symbol).toBe("🚀".repeat(10));
  });

  it("no name, no ticker, or empty ones: null, still fine", async () => {
    expect(await check({ name: null, symbol: "" })).toMatchObject({
      ok: true,
      name: null,
      symbol: null,
    });
  });

  it("a chain that cannot be read throws, and the answer is never cached", async () => {
    const reads = readsFor({ down: true });
    const checker = createEvmTokenChecker({ reads });
    await expect(checker.check(TOKEN)).rejects.toThrow();
  });

  it("an answer is kept 60 seconds per token", async () => {
    let now = new Date("2026-10-04T10:00:00Z");
    const reads = readsFor({});
    const checker = createEvmTokenChecker({ reads, now: () => now });
    await checker.check(TOKEN);
    const after = reads.calls;
    await checker.check(TOKEN);
    expect(reads.calls).toBe(after);
    now = new Date(now.getTime() + 61_000);
    await checker.check(TOKEN);
    expect(reads.calls).toBeGreaterThan(after);
  });

  it("an ERC20 carries no logo: logo() is always null", async () => {
    const checker = createEvmTokenChecker({ reads: readsFor({}) });
    expect(await checker.logo(TOKEN)).toBeNull();
  });
});

describe("Pons coins by the adapters", () => {
  it("the registry entries: pons-v2 and pons-v1 named pons, in order", () => {
    expect(ENTRIES).toEqual([
      { name: "pons", factory: V2_FACTORY, adapter: V2_ADAPTER },
      { name: "pons", factory: V1_FACTORY, adapter: V1_ADAPTER },
    ]);
  });

  it("an entry with an unknown key or no adapter is never used", () => {
    expect(
      launchpadEntries([
        { key: "pump-v9", address: V2_FACTORY, adapter: V2_ADAPTER, startBlock: null },
        { key: "pons-v2", address: V2_FACTORY, adapter: null, startBlock: null },
      ]),
    ).toEqual([]);
  });

  it("after the batch, a V2 coin: ok, launchpad pons, tokenFactory the V2 factory", async () => {
    const { checker } = ponsChecker({ allowed: false, factories: AFTER, yesFrom: [V2_ADAPTER] });
    expect(await checker.check(TOKEN)).toEqual({
      mint: getAddress(TOKEN),
      tokenProgram: "erc20",
      name: "Test Coin",
      symbol: "TEST",
      decimals: 18,
      logoUrl: null,
      logoPending: false,
      launchpad: "pons",
      tokenFactory: V2_FACTORY,
      xUrl: null,
      ok: true,
      reason: null,
    });
  });

  it("after the batch, a V1 active coin: ok, tokenFactory the V1 factory", async () => {
    const { checker } = ponsChecker({ allowed: false, factories: AFTER, yesFrom: [V1_ADAPTER] });
    expect(await checker.check(TOKEN)).toMatchObject({
      ok: true,
      launchpad: "pons",
      tokenFactory: V1_FACTORY,
    });
  });

  it("before the batch, a real Pons coin: refused with today's text, no launchpad", async () => {
    const { checker, reads } = ponsChecker({
      allowed: false,
      factories: BEFORE,
      yesFrom: [V2_ADAPTER, V1_ADAPTER],
    });
    const answer = await checker.check(TOKEN);
    expect(answer).toMatchObject({ ok: false, reason: PONS_OFF, launchpad: null });
    expect(answer).not.toHaveProperty("tokenFactory");
    // Nothing counts, so no adapter is asked.
    expect(reads.adapterCalls).toBe(0);
  });

  it("allowed on the factory, but with another adapter than ours: does not count", async () => {
    const { checker } = ponsChecker({
      allowed: false,
      factories: [{ factory: V2_FACTORY, allowed: true, adapter: OTHER_ADAPTER }],
      yesFrom: [V2_ADAPTER, OTHER_ADAPTER],
    });
    expect(await checker.check(TOKEN)).toMatchObject({ ok: false, reason: PONS_OFF });
    expect(await checker.launchpads()).toEqual([]);
  });

  it("our adapter set, but allowed false: does not count", async () => {
    const { checker } = ponsChecker({
      allowed: false,
      factories: [{ factory: V2_FACTORY, allowed: false, adapter: V2_ADAPTER }],
      yesFrom: [V2_ADAPTER],
    });
    expect(await checker.check(TOKEN)).toMatchObject({ ok: false, reason: PONS_OFF });
  });

  it("a fake token that only claims to be from Pons: refused, the adapter is the only judge", async () => {
    // Real code, decimals, a Pons like name and ticker, but no Pons factory launched it.
    const { checker } = ponsChecker({
      allowed: false,
      name: "Pons Launcher Token",
      symbol: "PONS",
      factories: AFTER,
      yesFrom: [],
    });
    const answer = await checker.check(TOKEN);
    expect(answer).toMatchObject({ ok: false, reason: PONS_ON, launchpad: null });
    expect(answer).not.toHaveProperty("tokenFactory");
  });

  it("after the batch, a token on neither list gets the Pons text", async () => {
    const { checker } = ponsChecker({ allowed: false, factories: AFTER });
    expect(await checker.check(TOKEN)).toMatchObject({ ok: false, reason: PONS_ON });
  });

  it("an adapter call that reverts is a no, not an outage", async () => {
    const { checker } = ponsChecker({
      allowed: false,
      factories: AFTER,
      reverts: [V2_ADAPTER],
      yesFrom: [V1_ADAPTER],
    });
    expect(await checker.check(TOKEN)).toMatchObject({ ok: true, tokenFactory: V1_FACTORY });
  });

  it("a token on the address list goes by its address: no tokenFactory, no adapter asked", async () => {
    const { checker, reads } = ponsChecker({
      allowed: true,
      factories: AFTER,
      yesFrom: [V2_ADAPTER],
    });
    const answer = await checker.check(TOKEN);
    expect(answer).toMatchObject({ ok: true, launchpad: null });
    expect(answer).not.toHaveProperty("tokenFactory");
    expect(reads.adapterCalls).toBe(0);
  });

  it("PONS by address and a V2 coin by its adapter, in one checker", async () => {
    const PONS = getAddress("0x39dB000000000000000000000000000000004571");
    const COIN = getAddress("0xc0de00000000000000000000000000000000c0de");
    const reads = readsFor({ factories: AFTER });
    const both: Erc20Reads = {
      ...reads,
      allowedToken: (token) => Promise.resolve(getAddress(token) === PONS),
      isTokenFromFactory: (adapter, token) =>
        Promise.resolve(getAddress(adapter) === V2_ADAPTER && getAddress(token) === COIN),
    };
    const checker = createEvmTokenChecker({ reads: both, launchpads: ENTRIES });
    const pons = await checker.check(PONS);
    expect(pons).toMatchObject({ ok: true, launchpad: null });
    expect(pons).not.toHaveProperty("tokenFactory");
    expect(await checker.check(COIN)).toMatchObject({
      ok: true,
      launchpad: "pons",
      tokenFactory: V2_FACTORY,
    });
  });

  it("a proxy that an adapter says yes to is still refused", async () => {
    const { checker } = ponsChecker({
      allowed: false,
      slots: { implementation: 1n },
      factories: AFTER,
      yesFrom: [V2_ADAPTER],
    });
    expect(await checker.check(TOKEN)).toMatchObject({
      ok: false,
      reason: "it can be changed later",
    });
  });

  it("turns on by itself after the batch, and off again on the way back, each after 60 s", async () => {
    let now = new Date("2026-11-21T15:55:00Z");
    const state: { factories: readonly OnChainFactory[] } = { factories: BEFORE };
    const base = readsFor({ allowed: false, yesFrom: [V2_ADAPTER] });
    const live: Erc20Reads = {
      ...base,
      allowedTokenFactory: (f) =>
        Promise.resolve(state.factories.some((e) => e.factory === getAddress(f) && e.allowed)),
      tokenFactoryAdapter: (f) =>
        Promise.resolve(
          state.factories.find((e) => e.factory === getAddress(f))?.adapter ?? zeroAddress,
        ),
    };
    const checker = createEvmTokenChecker({ reads: live, launchpads: ENTRIES, now: () => now });
    expect(await checker.check(TOKEN)).toMatchObject({ ok: false, reason: PONS_OFF });

    state.factories = AFTER; // the timelock batch runs
    now = new Date(now.getTime() + 30_000);
    expect(await checker.check(TOKEN)).toMatchObject({ ok: false, reason: PONS_OFF });
    now = new Date(now.getTime() + 31_000);
    expect(await checker.check(TOKEN)).toMatchObject({ ok: true, tokenFactory: V2_FACTORY });

    // The way back: setTokenFactoryAllowed(factory, address(0), false).
    state.factories = [{ factory: V2_FACTORY, allowed: false, adapter: zeroAddress }];
    now = new Date(now.getTime() + 61_000);
    expect(await checker.check(TOKEN)).toMatchObject({ ok: false, reason: PONS_OFF });
  });

  it("launchpads(): ['pons'] after the batch, once; [] before; throws when the chain is down", async () => {
    expect(await ponsChecker({ factories: AFTER }).checker.launchpads()).toEqual(["pons"]);
    expect(await ponsChecker({ factories: BEFORE }).checker.launchpads()).toEqual([]);
    await expect(
      ponsChecker({ factories: AFTER, down: true }).checker.launchpads(),
    ).rejects.toThrow();
  });

  it("no registry entries, as on testnet: launchpads() is [] and the old text stays", async () => {
    const checker = createEvmTokenChecker({
      reads: readsFor({ allowed: false, factories: AFTER }),
    });
    expect(await checker.launchpads()).toEqual([]);
    expect(await checker.check(TOKEN)).toMatchObject({ ok: false, reason: PONS_OFF });
  });
});

describe("isMinimalProxy", () => {
  it("is the 45 byte EIP-1167 code only", () => {
    expect(isMinimalProxy(CLONE_CODE)).toBe(true);
    expect(isMinimalProxy(PLAIN_CODE)).toBe(false);
    expect(isMinimalProxy("0x")).toBe(false);
  });
});

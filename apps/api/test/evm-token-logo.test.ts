/**
 * The Robinhood token logo.
 *
 * - The only source is the token's own `logo()`, one read only call, only for a token that
 *   passes. A revert, an empty string or more than 200 characters: no logo and no fetch.
 * - The link points to the image itself; a JSON object's `image` is followed, as on Solana.
 * - The same background fetch, IPFS list, checks and memory as Solana; the image at most 4 MB on
 *   Robinhood, 2 MB on Solana as before. One memory of 64 MB for both chains.
 * - `logoUrl` is `/api/tokens/<address>/logo?chain=robinhood` once kept; the logo route sends
 *   the kept bytes. `xUrl` stays `null`: the contract's `socials()` is never read.
 *
 * No socket is opened: `test/fake-web.ts` stands in for DNS and HTTPS.
 */
import { getAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";

import {
  createEvmTokenChecker,
  LOGO_LINK_MAX,
  type Erc20Reads,
} from "../src/chain/evm/token-check.js";
import {
  createLogoFetcher,
  createLogoStore,
  EVM_IMAGE_MAX_BYTES,
  IMAGE_MAX_BYTES,
  JSON_MAX_BYTES,
  LOGO_STORE_MAX_BYTES,
  logoPath,
} from "../src/chain/svm/token-logo.js";
import { createSafeFetch } from "../src/net/safe-fetch.js";
import { fakeWeb, JPEG, padTo, PNG, SVG, WEBP } from "./fake-web.js";
import { createHarness } from "./harness.js";

const MB = 1024 * 1024;
/** PONS on Robinhood mainnet; its `logo` read on chain. */
const PONS = getAddress("0x39dbed3a2bd333467115de45665cc57f813c4571");
const PONS_CID = "bafybeiehcgbqotmir6tqi76eorpihucphlry53cx3mmnxgmqjjxpwherwq";
/** CASHCAT, the same day: a WebP behind `ipfs://`. */
const CASHCAT = getAddress("0x020bfC650A365f8BB26819deAAbF3E21291018b4");
const CASHCAT_CID = "bafkreifyjim5p5ojyekkvrdhsab5uagx6epq4fxkui75m7srhucdrakxe4";
const FILEBASE = "https://ipfs.filebase.io/ipfs/";
const PINATA = "https://gateway.pinata.cloud/ipfs/";
const robinhoodPath = (address: string) => `/api/tokens/${address}/logo?chain=robinhood`;

interface FakeCoin {
  /** What `logo()` answers; `null` is a revert. */
  logo?: string | null;
  /** On the address list; a refused coin when false. */
  allowed?: boolean;
}

/** Fake reads for a set of coins; counts the `logo()` calls. */
function readsFor(coins: ReadonlyMap<string, FakeCoin>) {
  const state = { logoCalls: 0, socialsCalls: 0 };
  const coin = (token: Address) => coins.get(getAddress(token)) ?? {};
  const reads: Erc20Reads = {
    code: () => Promise.resolve(`0x6080604052${"00".repeat(100)}` as const),
    slot: () => Promise.resolve(0n),
    decimals: () => Promise.resolve(18),
    name: () => Promise.resolve("Pons"),
    symbol: () => Promise.resolve("PONS"),
    allowedToken: (token) => Promise.resolve(coin(token).allowed ?? true),
    allowedTokenFactory: () => Promise.resolve(false),
    tokenFactoryAdapter: () => Promise.resolve("0x0000000000000000000000000000000000000000"),
    isTokenFromFactory: () => Promise.resolve(null),
    logo: (token) => {
      state.logoCalls += 1;
      const value = coin(token).logo;
      return Promise.resolve(value === undefined ? null : value);
    },
  };
  return { reads, state };
}

function world(coins: Record<string, FakeCoin> = {}, options: { storeMaxBytes?: number } = {}) {
  const web = fakeWeb();
  web.host("ipfs.io", "1.1.1.1");
  web.host("ipfs.filebase.io", "1.1.1.2");
  web.host("gateway.pinata.cloud", "1.1.1.3");
  web.host("cdn.example", "93.184.216.34");
  const now = { at: new Date("2026-11-19T17:00:00.000Z") };
  const clock = () => now.at;
  const store = createLogoStore({
    now: clock,
    ...(options.storeMaxBytes === undefined ? {} : { maxBytes: options.storeMaxBytes }),
  });
  const fetcher = createLogoFetcher({
    fetch: createSafeFetch(web.deps),
    imageMaxBytes: EVM_IMAGE_MAX_BYTES,
  });
  const map = new Map(Object.entries(coins).map(([k, v]) => [getAddress(k), v]));
  const { reads, state } = readsFor(map);
  const checker = createEvmTokenChecker({ reads, now: clock, logos: { fetcher, store } });
  return {
    web,
    store,
    fetcher,
    checker,
    state,
    advance: (ms: number) => {
      now.at = new Date(now.at.getTime() + ms);
    },
  };
}

describe("the limits", () => {
  it("the image at most 4 MB on Robinhood, 2 MB on Solana; one memory of 64 MB", () => {
    expect(EVM_IMAGE_MAX_BYTES).toBe(4 * MB);
    expect(IMAGE_MAX_BYTES).toBe(2 * MB);
    expect(LOGO_STORE_MAX_BYTES).toBe(64 * MB);
    expect(LOGO_LINK_MAX).toBe(200);
  });

  it("our own route on Robinhood, the Solana one as before", () => {
    expect(logoPath(PONS, "robinhood")).toBe(robinhoodPath(PONS));
    expect(logoPath("So11111111111111111111111111111111111111112")).toBe(
      "/api/tokens/So11111111111111111111111111111111111111112/logo?chain=solana",
    );
  });
});

describe("the image link: the image itself, or a JSON with an image", () => {
  it("a link that is the image: kept with the type read from its bytes", async () => {
    const w = world();
    w.web.page("https://cdn.example/a.webp", { body: WEBP, headers: { "content-type": "x/y" } });
    const logo = await w.fetcher.image("https://cdn.example/a.webp");
    expect(logo?.contentType).toBe("image/webp");
    expect(logo?.bytes).toEqual(WEBP);
  });

  it("an ipfs:// link goes to ipfs.filebase.io first, then gateway.pinata.cloud", async () => {
    const w = world();
    w.web.page(`${FILEBASE}${PONS_CID}`, { status: 500 });
    w.web.page(`${PINATA}${PONS_CID}`, { body: PNG });
    expect((await w.fetcher.image(`ipfs://${PONS_CID}`))?.contentType).toBe("image/png");
    expect(w.web.log.connects.map((c) => c.host)).toEqual([
      "ipfs.filebase.io",
      "gateway.pinata.cloud",
    ]);
  });

  it("a JSON object instead: its image is followed, as on Solana", async () => {
    const w = world();
    w.web.page("https://cdn.example/m.json", { body: '{"image":"https://cdn.example/a.jpg"}' });
    w.web.page("https://cdn.example/a.jpg", { body: JPEG });
    expect((await w.fetcher.image("https://cdn.example/m.json"))?.contentType).toBe("image/jpeg");
  });

  it("a JSON over 64 KB, SVG, or a JSON that points to another JSON: no logo", async () => {
    const w = world();
    const big = JSON.stringify({
      image: "https://cdn.example/a.jpg",
      pad: "x".repeat(JSON_MAX_BYTES),
    });
    w.web.page("https://cdn.example/big.json", { body: big });
    w.web.page("https://cdn.example/a.jpg", { body: JPEG });
    w.web.page("https://cdn.example/s.svg", { body: SVG });
    w.web.page("https://cdn.example/one.json", {
      body: '{"image":"https://cdn.example/two.json"}',
    });
    w.web.page("https://cdn.example/two.json", { body: '{"image":"https://cdn.example/a.jpg"}' });
    expect(await w.fetcher.image("https://cdn.example/big.json")).toBeNull();
    expect(await w.fetcher.image("https://cdn.example/s.svg")).toBeNull();
    expect(await w.fetcher.image("https://cdn.example/one.json")).toBeNull();
  });

  it("the image at most 4 MB here, counted as the bytes arrive", async () => {
    const w = world();
    w.web.page("https://cdn.example/ok.png", { body: padTo(PNG, 4 * MB) });
    w.web.page("https://cdn.example/big.png", { body: padTo(PNG, 4 * MB + 1) });
    expect((await w.fetcher.image("https://cdn.example/ok.png"))?.bytes).toHaveLength(4 * MB);
    expect(await w.fetcher.image("https://cdn.example/big.png")).toBeNull();
  });

  it("the Solana fetcher keeps 2 MB for the same link", async () => {
    const web = fakeWeb();
    web.host("cdn.example", "93.184.216.34");
    web.page("https://cdn.example/big.png", { body: padTo(PNG, 2 * MB + 1) });
    const solana = createLogoFetcher({ fetch: createSafeFetch(web.deps) });
    expect(await solana.image("https://cdn.example/big.png")).toBeNull();
  });

  it("a link inside our network or on http: no logo, never a connection", async () => {
    const w = world();
    w.web.host("inside.example", "10.0.0.5");
    expect(await w.fetcher.image("https://inside.example/a.png")).toBeNull();
    expect(await w.fetcher.image("http://cdn.example/a.png")).toBeNull();
    expect(w.web.log.connects).toEqual([]);
  });
});

describe("the Robinhood check with the logo", () => {
  it("PONS: logo() read once, the fetch in the background, then our own route", async () => {
    const w = world({ [PONS]: { logo: `ipfs://${PONS_CID}` } });
    w.web.page(`${FILEBASE}${PONS_CID}`, { body: padTo(PNG, 2_387_806) });
    const first = await w.checker.check(PONS);
    expect(first).toMatchObject({ ok: true, reason: null, logoUrl: null, logoPending: true });
    await w.checker.idle();
    const second = await w.checker.check(PONS);
    expect(second).toMatchObject({
      ok: true,
      reason: null,
      logoUrl: robinhoodPath(PONS),
      logoPending: false,
      xUrl: null,
    });
    expect(w.state.logoCalls).toBe(1);
    expect((await w.checker.logo(PONS))?.bytes).toHaveLength(2_387_806);
  });

  it("CASHCAT: a WebP behind ipfs://", async () => {
    const w = world({ [CASHCAT]: { logo: `ipfs://${CASHCAT_CID}` } });
    w.web.page(`${FILEBASE}${CASHCAT_CID}`, { body: WEBP });
    await w.checker.check(CASHCAT);
    await w.checker.idle();
    expect((await w.checker.check(CASHCAT)).logoUrl).toBe(robinhoodPath(CASHCAT));
    expect((await w.checker.logo(CASHCAT))?.contentType).toBe("image/webp");
  });

  it("logo() reverts, is empty or longer than 200: no logo and no fetch", async () => {
    const long = `https://cdn.example/${"a".repeat(LOGO_LINK_MAX)}`;
    const atMax = `https://cdn.example/${"b".repeat(LOGO_LINK_MAX - 20)}`;
    expect(atMax).toHaveLength(LOGO_LINK_MAX);
    const w = world({
      "0x1000000000000000000000000000000000000001": { logo: null },
      "0x1000000000000000000000000000000000000002": { logo: "" },
      "0x1000000000000000000000000000000000000003": { logo: long },
      "0x1000000000000000000000000000000000000004": { logo: atMax },
    });
    for (const n of [1, 2, 3]) {
      const answer = await w.checker.check(`0x100000000000000000000000000000000000000${n}`);
      expect(answer, String(n)).toMatchObject({ ok: true, logoUrl: null, logoPending: false });
    }
    await w.checker.idle();
    expect(w.web.log.connects).toEqual([]);
    expect(await w.checker.check("0x1000000000000000000000000000000000000004")).toMatchObject({
      logoPending: true,
    });
    await w.checker.idle();
  });

  it("a refused token: logo() is never read and nothing is fetched", async () => {
    const w = world({ [PONS]: { logo: `ipfs://${PONS_CID}`, allowed: false } });
    const answer = await w.checker.check(PONS);
    expect(answer).toMatchObject({ ok: false, logoUrl: null, logoPending: false });
    await w.checker.idle();
    expect(w.state.logoCalls).toBe(0);
    expect(w.web.log.connects).toEqual([]);
  });

  it("a logo that fails keeps ok and reason, and is not fetched again for 1 hour", async () => {
    const w = world({ [PONS]: { logo: "https://cdn.example/gone.png" } });
    expect(await w.checker.check(PONS)).toMatchObject({ ok: true, reason: null });
    await w.checker.idle();
    w.advance(61_000);
    expect(await w.checker.check(PONS)).toMatchObject({
      ok: true,
      reason: null,
      logoUrl: null,
      logoPending: false,
    });
    expect(w.web.log.connects).toHaveLength(1);
  });

  it("without logos: logoUrl null and logo() not read, as before", async () => {
    const coins = new Map([[PONS, { logo: `ipfs://${PONS_CID}` }]]);
    const { reads, state } = readsFor(coins);
    const checker = createEvmTokenChecker({ reads });
    expect(await checker.check(PONS)).toMatchObject({
      ok: true,
      logoUrl: null,
      logoPending: false,
    });
    expect(await checker.logo(PONS)).toBeNull();
    expect(state.logoCalls).toBe(0);
  });
});

describe("one memory for both chains, 64 MB in all", () => {
  it("a Robinhood logo and a Solana logo share the cap; the oldest goes first", async () => {
    const w = world({ [PONS]: { logo: "https://cdn.example/p.png" } }, { storeMaxBytes: 3 * MB });
    w.web.page("https://cdn.example/p.png", { body: padTo(PNG, 2 * MB) });
    const mint = "So11111111111111111111111111111111111111112";
    w.store.put(mint, { bytes: padTo(PNG, 2 * MB), contentType: "image/png" });
    await w.checker.check(PONS);
    await w.checker.idle();
    expect(w.store.get(mint)).toBeUndefined();
    expect(w.store.get(PONS)).toBeDefined();
  });
});

describe("GET /api/tokens/:address/logo?chain=robinhood", () => {
  async function routeWorld() {
    const w = world({ [PONS]: { logo: `ipfs://${PONS_CID}` } });
    w.web.page(`${FILEBASE}${PONS_CID}`, { body: PNG });
    const harness = await createHarness({ evmTokenChecker: w.checker });
    return { w, harness };
  }

  it("404 no_logo at once, the fetch in the background, then 200 with our own headers", async () => {
    const { w, harness } = await routeWorld();
    const first = await harness.app.request(robinhoodPath(PONS));
    expect(first.status).toBe(404);
    expect(await first.json()).toEqual({ error: "no_logo" });
    await w.checker.idle();
    const response = await harness.app.request(robinhoodPath(PONS.toLowerCase()));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(response.headers.get("location")).toBeNull();
    await harness.close();
  });

  it("the check answers our own logo link once it is kept", async () => {
    const { w, harness } = await routeWorld();
    await harness.app.request(`/api/tokens/${PONS}?chain=robinhood`);
    await w.checker.idle();
    const response = await harness.app.request(`/api/tokens/${PONS}?chain=robinhood`);
    expect(await response.json()).toMatchObject({
      logoUrl: robinhoodPath(PONS),
      logoPending: false,
      xUrl: null,
    });
    await harness.close();
  });

  it("the chain down on a miss: 503 robinhood_unavailable", async () => {
    const web = fakeWeb();
    const reads = readsFor(new Map()).reads;
    const down: Erc20Reads = { ...reads, code: () => Promise.reject(new Error("rpc down")) };
    const checker = createEvmTokenChecker({
      reads: down,
      logos: {
        fetcher: createLogoFetcher({ fetch: createSafeFetch(web.deps) }),
        store: createLogoStore(),
      },
    });
    const harness = await createHarness({ evmTokenChecker: checker });
    const response = await harness.app.request(robinhoodPath(PONS));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "robinhood_unavailable" });
    await harness.close();
  });
});

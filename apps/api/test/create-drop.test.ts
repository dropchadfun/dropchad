/**
 * `POST /api/drops` and `GET /api/drops/:address/manifest`.
 *
 * The chain is the fake factory in `test/fake-chain.ts`, which recomputes the salt and the CREATE2
 * address for real and emits a real `DropCreated` log. So these tests exercise the api's own
 * address prediction, its event decoding and its refusal to trust a chain that disagrees with it.
 */
import { getAddress, keccak256, toHex } from "viem";
import { beforeEach, describe, expect, it } from "vitest";

import { computeSalt, creatorCommitment } from "../src/chain/predict.js";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, createSession } from "../src/auth/session.js";
import { SESSION_TTL_SECONDS } from "../src/config.js";
import { dropJobs, drops } from "../src/db/schema.js";
import {
  FAKE_CHAIN_ID,
  FAKE_FACTORY,
  FAKE_RELAYER,
  createFakeChain,
  type FakeChain,
} from "./fake-chain.js";
import { cookieHeader, createHarness, login, type Harness } from "./harness.js";

const A = "0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa";
const B = "0xBbBbBBBbbBBBbbBbbBbbbbbBBbBbbbbBbBbbBBbB";
const C = "0xCcCcCCCcCCCCcCCCCCcCcCccCcCCCcCcccccCCcC";
const REFUND = "0xdddddDDddDdDdddddDdDdDDdDDdDddDdDdDdddDD";

/** The stubbed X user in `harness.ts`. */
const X_USER_ID = 1234567890n;

/** lifted, for the tests of the quota alone. */
const NO_WAITING_LIMIT = 100;

async function signedIn(
  chain?: FakeChain,
  randomBlind?: () => `0x${string}`,
  waitingDropsMax?: number,
): Promise<{
  harness: Harness;
  chain: FakeChain;
  headers: Record<string, string>;
}> {
  const fake = chain ?? createFakeChain();
  const harness = await createHarness({
    writeSide: { chain: fake, chainName: "Robinhood Chain Testnet" },
    ...(randomBlind === undefined ? {} : { randomBlind }),
    ...(waitingDropsMax === undefined ? {} : { waitingDropsMax }),
  });
  const { jar } = await login(harness);
  return {
    harness,
    chain: fake,
    headers: {
      cookie: cookieHeader(jar),
      [CSRF_HEADER]: jar["dc_csrf"] ?? "",
      "content-type": "application/json",
    },
  };
}

function body(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    mode: "address",
    receivers: [
      { address: A, amount: "100000000000000" },
      { address: B, amount: "100000000000000" },
      { address: C, amount: "100000000000000" },
    ],
    refundRecipient: REFUND,
    ...overrides,
  });
}

describe("POST /api/drops, before it gets anywhere near the chain", () => {
  it("answers 503 when there is no relayer key", async () => {
    const harness = await createHarness();
    const { jar } = await login(harness);
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers: {
        cookie: cookieHeader(jar),
        [CSRF_HEADER]: jar["dc_csrf"] ?? "",
        "content-type": "application/json",
      },
      body: body(),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "relayer_not_configured" });
    await harness.close();
  });

  it("answers 401 when nobody is signed in", async () => {
    const harness = await createHarness({
      writeSide: { chain: createFakeChain(), chainName: "Robinhood Chain Testnet" },
    });
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body(),
    });
    expect(response.status).toBe(401);
    await harness.close();
  });

  it("answers 403 without a CSRF header", async () => {
    const { harness, headers } = await signedIn();
    const { [CSRF_HEADER]: _dropped, ...withoutCsrf } = headers;
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers: withoutCsrf,
      body: body(),
    });
    expect(response.status).toBe(403);
    await harness.close();
  });

  it("answers 403 when the CSRF token is somebody else's", async () => {
    const { harness, headers } = await signedIn();
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers: { ...headers, [CSRF_HEADER]: "a".repeat(43) },
      body: body(),
    });
    expect(response.status).toBe(403);
    await harness.close();
  });
});

describe("POST /api/drops, the body", () => {
  let harness: Harness;
  let headers: Record<string, string>;

  beforeEach(async () => {
    ({ harness, headers } = await signedIn());
    return () => harness.close();
  });

  it("refuses a receiver that is not an address", async () => {
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({ receivers: [{ address: "not-an-address", amount: "1" }] }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_body" });
  });

  it("refuses a zero amount", async () => {
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({ receivers: [{ address: A, amount: "0" }] }),
    });
    expect(response.status).toBe(400);
  });

  it("refuses the zero address as a receiver, before the tree", async () => {
    const zero = "0x0000000000000000000000000000000000000000";
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({
        receivers: [
          { address: A, amount: "100000000000000" },
          { address: zero, amount: "100000000000000" },
        ],
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "invalid_receivers",
      message: "the zero address would burn the payout",
    });
    expect(await harness.deps.db.select().from(drops)).toHaveLength(0);
    expect(await harness.deps.db.select().from(dropJobs)).toHaveLength(0);
  });

  it("refuses an amount that is not whole wei", async () => {
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({ receivers: [{ address: A, amount: "0.5" }] }),
    });
    expect(response.status).toBe(400);
  });

  it("refuses more than MAX_LEAVES receivers", async () => {
    const receivers = Array.from({ length: 10_001 }, () => ({ address: A, amount: "1" }));
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({ receivers }),
    });
    expect(response.status).toBe(400);
  });

  it("refuses a title over 80 characters", async () => {
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({ title: "x".repeat(81) }),
    });
    expect(response.status).toBe(400);
  });

  it("refuses a meme image url, http and https", async () => {
    for (const link of ["http://example.com/a.png", "https://example.com/a.png"]) {
      const response = await harness.app.request("/api/drops", {
        method: "POST",
        headers,
        body: body({ memeImageUrl: link }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_body" });
    }
  });

  it("refuses a body that is not json", async () => {
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: "not json",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_json" });
  });

  it("refuses an asset that is not native, because ERC20 drops are blocked on", async () => {
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({ asset: "erc20" }),
    });
    expect(response.status).toBe(400);
  });
});

describe("POST /api/drops, the happy path", () => {
  it("creates the drop, returns funding instructions, and writes one row and one job", async () => {
    const { harness, chain, headers } = await signedIn();

    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({ title: "gm trenches" }),
    });
    expect(response.status).toBe(201);

    const payload = (await response.json()) as {
      drop: Record<string, unknown>;
      funding: Record<string, unknown>;
      warnings: string[];
    };

    const address = payload.drop["address"] as string;
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(payload.drop["chainId"]).toBe(FAKE_CHAIN_ID);
    expect(payload.drop["leafCount"]).toBe(3);
    expect(payload.drop["totalEntitlementsWei"]).toBe("300000000000000");
    // v1 runs at zero fee, so gross equals the entitlements.
    expect(payload.drop["grossRequiredWei"]).toBe("300000000000000");
    expect(payload.drop["title"]).toBe("gm trenches");

    // EIP 681, with the chain id pinned so a wallet cannot send on the wrong chain.
    expect(payload.funding["paymentUri"]).toBe(`ethereum:${address}@46630?value=300000000000000`);
    expect(payload.funding["address"]).toBe(address);
    expect(payload.funding["amountEth"]).toBe("0.0003");

    // The refund warning has to name the address and say the exchange thing out loud.
    // Checksummed, because that is the form the api hands back and the form a user copies.
    expect(payload.warnings.join(" ")).toContain(getAddress(REFUND));
    expect(payload.warnings.join(" ").toLowerCase()).toContain("exchange");

    // The address the api predicted is the address the factory deployed.
    expect(chain.creates).toHaveLength(1);

    const rows = await harness.deps.db.select().from(drops);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.address).toBe(address.toLowerCase());
    expect(rows[0]?.state).toBe("created");
    expect(rows[0]?.xUserId).toBe("1234567890");
    // The column stays and is never written.
    expect(rows[0]?.memeImageUrl).toBeNull();

    const jobs = await harness.deps.db.select().from(dropJobs);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.kind).toBe("watch_funding");
    expect(jobs[0]?.state).toBe("ready");

    await harness.close();
  });

  it("merges a duplicated address into one leaf", async () => {
    const { harness, headers } = await signedIn();
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body({
        receivers: [
          { address: A, amount: "10000000000000" },
          { address: A.toLowerCase(), amount: "20000000000000" },
          { address: B, amount: "30000000000000" },
        ],
      }),
    });
    expect(response.status).toBe(201);
    const payload = (await response.json()) as { drop: Record<string, unknown> };
    // two lines for one address become one leaf with the amounts added.
    expect(payload.drop["leafCount"]).toBe(2);
    expect(payload.drop["totalEntitlementsWei"]).toBe("60000000000000");
    await harness.close();
  });

  it("moves the nonce forward when the salt is already used on chain", async () => {
    // This is the case where our database was wiped but the chain remembers. The
    // blind is fixed here so the test can know the taken salt; one blind per drop
    // so the retry at nonce 1 keeps it.
    const blind = `0x${"b1".repeat(32)}` as const;
    const takenSalt = computeSalt({
      chainId: FAKE_CHAIN_ID,
      factory: FAKE_FACTORY,
      creator: FAKE_RELAYER,
      creatorCommitment: creatorCommitment(X_USER_ID, 0n, blind),
      nonce: 0n,
    });
    const chain = createFakeChain({ usedSalts: [takenSalt] });
    const { harness, headers } = await signedIn(chain, () => blind);

    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(response.status).toBe(201);
    expect(chain.creates[0]?.nonce).toBe(1n);
    expect(chain.creates[0]?.creatorCommitment).toBe(creatorCommitment(X_USER_ID, 1n, blind));
    await harness.close();
  });

  it("gives each drop of the same creator its own address", async () => {
    const { harness, headers } = await signedIn();
    const first = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    const second = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    const one = (await first.json()) as { drop: { address: string } };
    const two = (await second.json()) as { drop: { address: string } };
    expect(one.drop.address).not.toBe(two.drop.address);
    await harness.close();
  });
});

describe("the create rate limit", () => {
  it("allows five drops an hour and refuses the sixth", async () => {
    const { harness, headers } = await signedIn(undefined, undefined, NO_WAITING_LIMIT);

    for (let i = 0; i < 5; i += 1) {
      const ok = await harness.app.request("/api/drops", { method: "POST", headers, body: body() });
      expect(ok.status).toBe(201);
    }

    const sixth = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get("retry-after")).toBe("3600");
    expect(await sixth.json()).toMatchObject({ error: "rate_limited" });

    await harness.close();
  });

  it("lets the same creator through again once the hour has passed", async () => {
    const { harness, headers } = await signedIn(undefined, undefined, NO_WAITING_LIMIT);
    for (let i = 0; i < 5; i += 1) {
      await harness.app.request("/api/drops", { method: "POST", headers, body: body() });
    }
    expect(
      (await harness.app.request("/api/drops", { method: "POST", headers, body: body() })).status,
    ).toBe(429);

    harness.setNow(new Date("2026-09-09T02:00:00.000Z"));
    expect(
      (await harness.app.request("/api/drops", { method: "POST", headers, body: body() })).status,
    ).toBe(201);

    await harness.close();
  });
});

/** A fake chain whose `createDrop` takes a while, so parallel creates overlap. */
function slowChain(options: Parameters<typeof createFakeChain>[0] = {}): FakeChain {
  const chain = createFakeChain(options);
  const send = chain.createDrop.bind(chain);
  return Object.assign(chain, {
    createDrop: async (params: Parameters<FakeChain["createDrop"]>[0]) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return send(params);
    },
  });
}

/** A second signed in X user on the same harness, straight through the session helper. */
async function secondUser(harness: Harness): Promise<Record<string, string>> {
  const session = await createSession(harness.handle.db, {
    secret: harness.config.SESSION_SECRET,
    user: { id: "987654321", username: "otherchad", name: "other", profileImageUrl: null },
    ttlSeconds: SESSION_TTL_SECONDS,
    now: new Date("2026-09-09T00:00:00.000Z"),
  });
  return {
    cookie: `${SESSION_COOKIE}=${session.sessionId}; ${CSRF_COOKIE}=${session.csrfToken}`,
    [CSRF_HEADER]: session.csrfToken,
    "content-type": "application/json",
  };
}

describe("the create quota under parallel creates", () => {
  it("12 parallel creates for one X id allow at most 5", async () => {
    const { harness, chain, headers } = await signedIn(slowChain(), undefined, NO_WAITING_LIMIT);
    const statuses = (
      await Promise.all(
        Array.from({ length: 12 }, async () =>
          harness.app.request("/api/drops", { method: "POST", headers, body: body() }),
        ),
      )
    ).map((r) => r.status);

    expect(statuses.filter((s) => s === 201)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
    expect(chain.creates).toHaveLength(5);
    expect(await harness.handle.db.select().from(drops)).toHaveLength(5);
    await harness.close();
  });

  it("another X id is not blocked by the first one's creates", async () => {
    const { harness, headers } = await signedIn(slowChain(), undefined, NO_WAITING_LIMIT);
    const other = await secondUser(harness);
    const [mine, theirs] = await Promise.all([
      Promise.all(
        Array.from({ length: 6 }, async () =>
          harness.app.request("/api/drops", { method: "POST", headers, body: body() }),
        ),
      ),
      harness.app.request("/api/drops", { method: "POST", headers: other, body: body() }),
    ]);
    expect(mine.filter((r) => r.status === 201)).toHaveLength(5);
    expect(mine.filter((r) => r.status === 429)).toHaveLength(1);
    expect(theirs.status).toBe(201);
    await harness.close();
  });

  it("a create that fails before the chain create frees its slot", async () => {
    const { harness, headers } = await signedIn(slowChain(), undefined, NO_WAITING_LIMIT);
    const zero = "0x0000000000000000000000000000000000000000";
    for (let i = 0; i < 5; i += 1) {
      const bad = await harness.app.request("/api/drops", {
        method: "POST",
        headers,
        body: body({ refundRecipient: zero }),
      });
      expect(bad.status).toBe(400);
    }
    for (let i = 0; i < 5; i += 1) {
      const ok = await harness.app.request("/api/drops", { method: "POST", headers, body: body() });
      expect(ok.status).toBe(201);
    }
    const sixth = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(sixth.status).toBe(429);
    await harness.close();
  });

  it("a create that fails from the chain create on keeps counting for the hour", async () => {
    let failures = 2;
    const failCreate = (() => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("the rpc went away");
      }
    }) as () => never;
    const { harness, headers } = await signedIn(
      slowChain({ failCreate }),
      undefined,
      NO_WAITING_LIMIT,
    );
    const ask = () => harness.app.request("/api/drops", { method: "POST", headers, body: body() });

    for (let i = 0; i < 2; i += 1) {
      const failed = await ask();
      expect(failed.status).not.toBe(201);
      expect(failed.status).not.toBe(429);
    }
    for (let i = 0; i < 3; i += 1) expect((await ask()).status).toBe(201);
    expect((await ask()).status).toBe(429);

    harness.setNow(new Date("2026-09-09T02:00:00.000Z"));
    expect((await ask()).status).toBe(201);
    await harness.close();
  });
});

describe("when the chain does not agree", () => {
  it("refuses before createDrop when the factory predicts another address at send time", async () => {
    const chain = createFakeChain();
    const realPredict = chain.predictDrop.bind(chain);
    let calls = 0;
    let moved = true;
    // The first read agrees; the read right before the send names another address.
    chain.predictDrop = (commitment, nonce) => {
      calls += 1;
      if (moved && calls > 1) {
        return Promise.resolve("0x000000000000000000000000000000000000bEEF" as const);
      }
      return realPredict(commitment, nonce);
    };
    const { harness, headers } = await signedIn(chain);
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "chain_disagreed" });
    expect(calls).toBe(2);
    expect(chain.creates).toHaveLength(0);
    expect(await harness.deps.db.select().from(drops)).toHaveLength(0);

    // Nothing was sent, so the sender can start again at once.
    moved = false;
    const again = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(again.status).toBe(201);
    expect(chain.creates).toHaveLength(1);
    await harness.close();
  });

  it("refuses to write a row when DropCreated names another address", async () => {
    const chain = createFakeChain({
      tamperEvent: (event) => ({
        ...event,
        drop: "0x000000000000000000000000000000000000dead",
      }),
    });
    const { harness, headers } = await signedIn(chain);
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "chain_disagreed" });
    // Nothing was written. A sender must never be shown an address the chain did not confirm.
    expect(await harness.deps.db.select().from(drops)).toHaveLength(0);
    await harness.close();
  });

  it("refuses when DropCreated carries a different merkle root", async () => {
    const chain = createFakeChain({
      tamperEvent: (event) => ({ ...event, merkleRoot: `0x${"99".repeat(32)}` }),
    });
    const { harness, headers } = await signedIn(chain);
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(response.status).toBe(500);
    expect(await harness.deps.db.select().from(drops)).toHaveLength(0);
    await harness.close();
  });

  it("refuses when DropCreated carries a different manifest hash", async () => {
    const chain = createFakeChain({
      tamperEvent: (event) => ({ ...event, manifestHash: `0x${"98".repeat(32)}` }),
    });
    const { harness, headers } = await signedIn(chain);
    const response = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    expect(response.status).toBe(500);
    await harness.close();
  });
});

describe("GET /api/drops/:address/manifest", () => {
  it("serves the exact bytes the manifest hash was taken over", async () => {
    const { harness, headers } = await signedIn();
    const created = await harness.app.request("/api/drops", {
      method: "POST",
      headers,
      body: body(),
    });
    const payload = (await created.json()) as { drop: { address: string; manifestHash: string } };

    // A multisend's manifest goes to its sender only: this session made it.
    const response = await harness.app.request(
      `/api/drops/${payload.drop.address.toLowerCase()}/manifest`,
      { headers: { cookie: headers["cookie"] ?? "" } },
    );
    expect(response.status).toBe(200);

    const text = await response.text();
    // This is the whole point of the manifest hash: anybody can hash the body themselves and get the number
    // that is stored in the drop. No envelope, no reformatting.
    expect(keccak256(toHex(text))).toBe(payload.drop.manifestHash);
    expect(response.headers.get("x-dropchad-manifest-hash")).toBe(payload.drop.manifestHash);

    const manifest = JSON.parse(text) as { entries: unknown[]; drop: string; leafCount: number };
    expect(manifest.entries).toHaveLength(3);
    expect(manifest.leafCount).toBe(3);
    expect(manifest.drop.toLowerCase()).toBe(payload.drop.address.toLowerCase());

    await harness.close();
  });

  it("is a 404 for a drop we did not create", async () => {
    const { harness } = await signedIn();
    const response = await harness.app.request(
      "/api/drops/0x000000000000000000000000000000000000dead/manifest",
    );
    expect(response.status).toBe(404);
    await harness.close();
  });

  it("is a 400 for a junk address", async () => {
    const { harness } = await signedIn();
    const response = await harness.app.request("/api/drops/nope/manifest");
    expect(response.status).toBe(400);
    await harness.close();
  });
});

/**
 * The head reader core. A fake rpc only:
 * nothing leaves the machine. The reader reads `eth_getLogs` from the cursor to the head minus the
 * depth, in steps of the chain's range, keeps only logs of the registry factories and our own
 * drops that decode, checks a new drop's code, stores rows and the cursor in one
 * transaction, keeps the cursor on a failed round, and deletes rows at or below the indexer's
 * block. Off unless `HEAD_READER=on`, and only on `robinhood`.
 */
import { getChain } from "@dropchad/chains";
import { dropFactoryV7Abi, dropV7Abi } from "@dropchad/shared";
import { eq } from "drizzle-orm";
import {
  concatHex,
  encodeAbiParameters,
  encodeEventTopics,
  getAbiItem,
  getAddress,
  getCreate2Address,
  keccak256,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadConfig, redactedConfig } from "../src/config.js";
import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { drops, headLogs, headReaderCursor, profiles } from "../src/db/schema.js";
import {
  createHeadReader,
  headReaderChain,
  headReaderRound,
  headReaderSetting,
  startHeadReader,
  type HeadRpc,
  type RawLog,
} from "../src/indexer/head-reader.js";
import { TEST_ENV } from "./harness.js";

const CHAIN = headReaderChain(getChain("robinhood"));
const FACTORY = getAddress("0x6988AC05CB7cc0e638331CEB9608a728ACf708Af");
const IMPL = getAddress("0xa4a5A7284a24eD227D548D54dd854db9D8a8950c");
const STRANGER = getAddress("0x00000000000000000000000000000000000bad01");
const NOW = new Date("2026-11-21T12:00:00Z");
const PUBLIC_RPC = "https://rpc.mainnet.chain.robinhood.com";

const clone = (impl: Address): Hex =>
  concatHex([
    "0x363d3d373d3d3d363d73",
    impl.toLowerCase() as Hex,
    "0x5af43d82803e903d91602b57fd5bf3",
  ]);
const cloneAt = (salt: Hex, impl = IMPL, factory = FACTORY): Address =>
  getCreate2Address({
    from: factory,
    salt,
    bytecodeHash: keccak256(
      concatHex([
        "0x3d602d80600a3d3981f3363d3d373d3d3d363d73",
        impl.toLowerCase() as Hex,
        "0x5af43d82803e903d91602b57fd5bf3",
      ]),
    ),
  });

const SALT_A: Hex = `0x${"a1".repeat(32)}`;
const SALT_B: Hex = `0x${"b2".repeat(32)}`;
/** A drop of ours: in the api's rows. */
const SALT_OURS: Hex = `0x${"0c".repeat(32)}`;
const OURS = cloneAt(SALT_OURS);
/** A drop a `DropCreated` of the factory makes. */
const NEW_DROP = cloneAt(SALT_A);

let n = 0;
function log(address: Address, topics: Hex[], data: Hex, block: number): RawLog {
  n += 1;
  return {
    address: address.toLowerCase() as Hex,
    topics,
    data,
    blockNumber: toHex(block),
    blockHash: keccak256(toHex(block)),
    transactionHash: keccak256(toHex(n * 7919)),
    logIndex: toHex(n),
    removed: false,
  };
}

function dropCreated(
  from: Address,
  block: number,
  o: { drop?: Address; salt?: Hex; implementation?: Address } = {},
): RawLog {
  const salt = o.salt ?? SALT_A;
  const drop = o.drop ?? cloneAt(salt);
  const item = getAbiItem({ abi: dropFactoryV7Abi, name: "DropCreated" });
  const topics = encodeEventTopics({
    abi: dropFactoryV7Abi,
    eventName: "DropCreated",
    args: {
      drop,
      creatorCommitment: `0x${"11".repeat(32)}`,
      asset: "0x0000000000000000000000000000000000000000",
    },
  });
  const data = encodeAbiParameters(
    item.inputs.filter((i) => !i.indexed),
    [
      `0x${"22".repeat(32)}`,
      `0x${"33".repeat(32)}`,
      1000n,
      10n,
      1010n,
      FACTORY,
      FACTORY,
      1_800_000_000n,
      259_200,
      3,
      o.implementation ?? IMPL,
      salt,
      `0x${"44".repeat(32)}`,
    ],
  );
  return log(from, topics as Hex[], data, block);
}

function claimed(from: Address, block: number, index = 1n): RawLog {
  const topics = encodeEventTopics({
    abi: dropV7Abi,
    eventName: "Claimed",
    args: { index, recipient: "0x00000000000000000000000000000000000000aa" },
  });
  return log(from, topics as Hex[], encodeAbiParameters([{ type: "uint256" }], [5n]), block);
}

function pausedSet(block: number): RawLog {
  const topics = encodeEventTopics({ abi: dropFactoryV7Abi, eventName: "PausedSet" });
  return log(FACTORY, topics as Hex[], encodeAbiParameters([{ type: "bool" }], [true]), block);
}

interface FakeRpc extends HeadRpc {
  head: number;
  pool: RawLog[];
  code: Map<string, Hex>;
  calls: { from: number; to: number; address: string[]; topics: Hex[] }[];
  failLogsAt: number | null;
  /** The blocks whose time was asked, in order. */
  timeCalls: number[];
  failTime: boolean;
}

/** The time of block `n` in the fake chain: unix seconds. */
const timeOf = (block: number) => 1_795_000_000 + block;

/** Answers every log of the pool in the range, whatever the address: a bad rpc on purpose. */
function fakeRpc(head: number): FakeRpc {
  const rpc: FakeRpc = {
    head,
    pool: [],
    code: new Map([[OURS.toLowerCase(), clone(IMPL)]]),
    calls: [],
    failLogsAt: null,
    timeCalls: [],
    failTime: false,
    blockNumber: () => Promise.resolve(BigInt(rpc.head)),
    blockTime: (block) => {
      rpc.timeCalls.push(Number(block));
      if (rpc.failTime) {
        const error = new Error("request to https://rpc.example/secret-key failed");
        error.name = "HttpRequestError";
        return Promise.reject(error);
      }
      return Promise.resolve(timeOf(Number(block)));
    },
    getLogs: (filter) => {
      const from = Number(filter.fromBlock);
      const to = Number(filter.toBlock);
      rpc.calls.push({ from, to, address: [...filter.address], topics: [...filter.topics] });
      if (rpc.failLogsAt !== null && rpc.calls.length >= rpc.failLogsAt) {
        const error = new Error("request to https://rpc.example/secret-key failed");
        error.name = "HttpRequestError";
        return Promise.reject(error);
      }
      return Promise.resolve(
        rpc.pool.filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to),
      );
    },
    getCode: (address) => Promise.resolve(rpc.code.get(address.toLowerCase())),
  };
  return rpc;
}

let handle: DatabaseHandle;
let lines: string[];
let indexerBlock: number | Error;

beforeEach(async () => {
  handle = await openAndMigrate("memory://");
  lines = [];
  indexerBlock = 1_000;
  n = 0;
  await handle.db
    .insert(profiles)
    .values({ xUserId: "1", handle: "host", displayName: "host", profileImageUrl: null });
  await handle.db.insert(drops).values({
    address: OURS.toLowerCase(),
    mode: "handle",
    chainId: 4663,
    chainKey: "robinhood",
    xUserId: "1",
    nonce: 0n,
    creatorCommitment: `0x${"11".repeat(32)}`,
    salt: `0x${"0c".repeat(32)}`,
    asset: "0x0000000000000000000000000000000000000000",
    merkleRoot: `0x${"33".repeat(32)}`,
    manifestHash: `0x${"44".repeat(32)}`,
    manifestJson: "{}",
    totalEntitlements: "1000",
    feeAmount: "0",
    grossRequired: "1000",
    leafCount: 3,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: 1_800_000_000n,
    claimPeriod: 259_200,
    state: "active",
    paidCount: 0,
    createTxHash: `0x${"55".repeat(32)}`,
    title: "a drop",
    createdAt: NOW,
  });
});

afterEach(async () => {
  await handle.close();
});

function reader(rpc: FakeRpc, o: { range?: number; depth?: number } = {}) {
  return createHeadReader({
    db: handle.db,
    chain: { ...CHAIN, range: o.range ?? CHAIN.range, depth: o.depth ?? CHAIN.depth },
    rpc,
    indexerBlock: () =>
      indexerBlock instanceof Error ? Promise.reject(indexerBlock) : Promise.resolve(indexerBlock),
    now: () => NOW,
    log: (line) => lines.push(line),
  });
}

const stored = async () =>
  (await handle.db.select().from(headLogs)).sort((a, b) => a.blockNumber - b.blockNumber);
const cursor = async () =>
  (
    await handle.db
      .select()
      .from(headReaderCursor)
      .where(eq(headReaderCursor.chainKey, "robinhood"))
  )[0];

describe("the setting", () => {
  it("off unless HEAD_READER=on, and only on robinhood", () => {
    expect(headReaderSetting({ HEAD_READER: undefined, CHAIN_KEY: "robinhood" })).toEqual({
      on: false,
      reason: "HEAD_READER is not on",
    });
    expect(headReaderSetting({ HEAD_READER: "off", CHAIN_KEY: "robinhood" }).on).toBe(false);
    expect(headReaderSetting({ HEAD_READER: "on", CHAIN_KEY: "robinhood-testnet" })).toEqual({
      on: false,
      reason: "only on robinhood",
    });
    const on = headReaderSetting({
      HEAD_READER: "on",
      CHAIN_KEY: "robinhood",
      HEAD_READER_RPC_URL: PUBLIC_RPC,
    });
    expect(on).toEqual({ on: true, rpcUrl: PUBLIC_RPC });
  });

  it("the url only from HEAD_READER_RPC_URL: missing or empty keeps it off", () => {
    for (const url of [undefined, ""]) {
      expect(
        headReaderSetting({ HEAD_READER: "on", CHAIN_KEY: "robinhood", HEAD_READER_RPC_URL: url }),
      ).toEqual({ on: false, reason: "no HEAD_READER_RPC_URL" });
    }
  });

  it("never the chain's own rpc url or its fallback, even when both are set", () => {
    const env = {
      HEAD_READER: "on",
      CHAIN_KEY: "robinhood",
      ROBINHOOD_MAINNET_RPC_URL: "https://keyed.example/v2/secret",
      RPC_URL_ROBINHOOD_FALLBACK: "https://fallback.example/secret",
    };
    expect(headReaderSetting(env)).toEqual({ on: false, reason: "no HEAD_READER_RPC_URL" });
  });

  it("the env line HEAD_READER_RPC_URL: empty is unset, a url is kept, never printed", () => {
    expect(
      loadConfig({ ...TEST_ENV, HEAD_READER_RPC_URL: "" }).HEAD_READER_RPC_URL,
    ).toBeUndefined();
    const set = loadConfig({ ...TEST_ENV, HEAD_READER_RPC_URL: PUBLIC_RPC });
    expect(set.HEAD_READER_RPC_URL).toBe(PUBLIC_RPC);
    expect(() => loadConfig({ ...TEST_ENV, HEAD_READER_RPC_URL: "not a url" })).toThrow();
    const printed = JSON.stringify(redactedConfig(set));
    expect(printed).toContain('"HEAD_READER_RPC_URL":"<set>"');
    expect(printed).not.toContain("rpc.mainnet.chain.robinhood.com");
  });

  it("the reader is built with that url and no other", () => {
    let given: string | undefined;
    const started = startHeadReader(
      headReaderSetting({
        HEAD_READER: "on",
        CHAIN_KEY: "robinhood",
        HEAD_READER_RPC_URL: PUBLIC_RPC,
      }),
      (rpcUrl) => {
        given = rpcUrl;
        const r = reader(fakeRpc(2_000));
        return { ...r, start: () => undefined };
      },
    );
    expect(started).not.toBeNull();
    expect(given).toBe(PUBLIC_RPC);
  });

  it("the env line: empty is off, on and off are taken, anything else stops the start", () => {
    expect(loadConfig({ ...TEST_ENV, HEAD_READER: "" }).HEAD_READER).toBe("off");
    expect(loadConfig({ ...TEST_ENV }).HEAD_READER).toBe("off");
    expect(loadConfig({ ...TEST_ENV, HEAD_READER: "on" }).HEAD_READER).toBe("on");
    expect(() => loadConfig({ ...TEST_ENV, HEAD_READER: "yes" })).toThrow();
  });

  it("robinhood: depth 64 (no finalityDepth in the registry), range 15,000, the V7 factory", () => {
    expect(CHAIN.key).toBe("robinhood");
    expect(CHAIN.depth).toBe(64);
    expect(CHAIN.range).toBe(15_000);
    expect(CHAIN.factories).toEqual([{ factory: FACTORY, implementation: IMPL }]);
  });

  it("nothing starts when off: no round, no rpc call", () => {
    const rpc = fakeRpc(2_000);
    let built = 0;
    const started = startHeadReader(
      headReaderSetting({ HEAD_READER: "off", CHAIN_KEY: "robinhood" }),
      () => {
        built += 1;
        return reader(rpc);
      },
    );
    expect(started).toBeNull();
    expect(built).toBe(0);
    expect(rpc.calls).toHaveLength(0);
  });
});

describe("a round", () => {
  it("the first cursor is the indexer's block; reads to the head minus the depth, no further", async () => {
    const rpc = fakeRpc(1_100);
    const r = reader(rpc);
    expect(await r.round()).toEqual({ kind: "read", from: 1_001, to: 1_036, stored: 0 });
    expect(rpc.calls).toEqual([expect.objectContaining({ from: 1_001, to: 1_036 })]);
    expect(await cursor()).toMatchObject({ blockNumber: 1_036, readAt: NOW });
    // The head did not move: nothing to read, no getLogs, the round time still written.
    expect(await r.round()).toEqual({ kind: "idle", at: 1_036 });
    expect(rpc.calls).toHaveLength(1);
    for (const call of rpc.calls) expect(call.to).toBeLessThanOrEqual(rpc.head - 64);
  });

  it("asks for the factories and our own drops, and the topics of 11.1 and 11.2", async () => {
    const rpc = fakeRpc(1_100);
    await reader(rpc).round();
    const call = rpc.calls[0];
    expect(call?.address.map((a) => getAddress(a)).sort()).toEqual([FACTORY, OURS].sort());
    const claimedTopic = encodeEventTopics({ abi: dropV7Abi, eventName: "Claimed" })[0];
    const createdTopic = encodeEventTopics({ abi: dropFactoryV7Abi, eventName: "DropCreated" })[0];
    expect(call?.topics).toContain(claimedTopic);
    expect(call?.topics).toContain(createdTopic);
  });

  it("the range is kept: a big gap is read in steps, one after another, each at most the range", async () => {
    const rpc = fakeRpc(1_000 + 250 + 64);
    expect(await reader(rpc, { range: 100 }).round()).toMatchObject({ from: 1_001, to: 1_250 });
    expect(rpc.calls.map((c) => [c.from, c.to])).toEqual([
      [1_001, 1_100],
      [1_101, 1_200],
      [1_201, 1_250],
    ]);
  });

  it("stores a verified new drop, its claim, our own drop's claim and a factory admin event", async () => {
    const rpc = fakeRpc(1_200);
    rpc.code.set(NEW_DROP.toLowerCase(), clone(IMPL));
    rpc.pool.push(dropCreated(FACTORY, 1_010), claimed(NEW_DROP, 1_011), claimed(OURS, 1_012));
    rpc.pool.push(pausedSet(1_013));
    // The new drop is not in the first ask: one more ask for it alone, over the same blocks.
    expect(await reader(rpc).round()).toMatchObject({ stored: 4 });
    expect(rpc.calls.map((c) => [c.from, c.to, c.address.map((a) => getAddress(a))])).toEqual([
      [1_001, 1_136, expect.arrayContaining([FACTORY, OURS])],
      [1_001, 1_136, [NEW_DROP]],
    ]);
    const rows = await stored();
    expect(rows.map((r) => [r.eventName, getAddress(r.address)])).toEqual([
      ["DropCreated", FACTORY],
      ["Claimed", NEW_DROP],
      ["Claimed", OURS],
      ["PausedSet", FACTORY],
    ]);
    expect(rows[0]).toMatchObject({ chainKey: "robinhood", blockNumber: 1_010 });
    expect((rows[0]?.args as Record<string, unknown>)["drop"]).toBe(NEW_DROP);
    expect((rows[1]?.args as Record<string, unknown>)["amount"]).toBe("5");
  });
});

describe("what is refused", () => {
  it("a log of a stranger's address is not stored, even when the rpc sends it", async () => {
    const rpc = fakeRpc(1_200);
    rpc.code.set(STRANGER.toLowerCase(), clone(IMPL));
    rpc.pool.push(claimed(STRANGER, 1_010));
    expect(await reader(rpc).round()).toMatchObject({ stored: 0 });
    expect(await stored()).toEqual([]);
  });

  it("a stray DropCreated: from a drop, not the factory, is not stored", async () => {
    const rpc = fakeRpc(1_200);
    rpc.pool.push(dropCreated(OURS, 1_010, { salt: SALT_B }));
    await reader(rpc).round();
    expect(await stored()).toEqual([]);
  });

  it("a DropCreated of the factory that fails the code check is not stored, nor its drop's logs", async () => {
    const rpc = fakeRpc(1_200);
    const wrongImpl = getAddress("0x00000000000000000000000000000000000beef1");
    // Another implementation, an address that is not the CREATE2 clone, and code that differs.
    rpc.pool.push(
      dropCreated(FACTORY, 1_010, {
        salt: SALT_B,
        implementation: wrongImpl,
        drop: cloneAt(SALT_B, wrongImpl),
      }),
    );
    rpc.pool.push(dropCreated(FACTORY, 1_011, { salt: SALT_B, drop: STRANGER }));
    const saltC: Hex = `0x${"c3".repeat(32)}`;
    const badCode = cloneAt(saltC);
    rpc.code.set(badCode.toLowerCase(), clone(wrongImpl));
    rpc.pool.push(dropCreated(FACTORY, 1_012, { salt: saltC }));
    rpc.pool.push(claimed(badCode, 1_013));
    await reader(rpc).round();
    expect(await stored()).toEqual([]);
  });

  it("our own drop whose code is not a clone of an approved implementation: its logs are not stored", async () => {
    const rpc = fakeRpc(1_200);
    rpc.code.set(OURS.toLowerCase(), "0x6001600055");
    rpc.pool.push(claimed(OURS, 1_010));
    await reader(rpc).round();
    expect(await stored()).toEqual([]);
  });

  it("a log that does not decode with our ABI is not stored", async () => {
    const rpc = fakeRpc(1_200);
    rpc.pool.push(log(FACTORY, [`0x${"99".repeat(32)}`], "0x", 1_010));
    await reader(rpc).round();
    expect(await stored()).toEqual([]);
  });
});

describe("a failed round", () => {
  it("stores nothing and keeps the cursor; the log has the error type only, never the url", async () => {
    const rpc = fakeRpc(1_100);
    const r = reader(rpc, { range: 20 });
    await r.round();
    expect((await cursor())?.blockNumber).toBe(1_036);

    rpc.head = 1_200;
    rpc.pool.push(claimed(OURS, 1_040));
    rpc.failLogsAt = rpc.calls.length + 2;
    expect(await r.round()).toEqual({ kind: "failed", error: "HttpRequestError" });
    expect(await stored()).toEqual([]);
    expect((await cursor())?.blockNumber).toBe(1_036);
    expect(lines.join("\n")).toContain("head reader robinhood: HttpRequestError");
    expect(lines.join("\n")).not.toMatch(/https?:|secret/);

    rpc.failLogsAt = null;
    expect(await r.round()).toMatchObject({ kind: "read", from: 1_037, to: 1_136, stored: 1 });
  });

  it("no cursor and no indexer answer: the round fails, nothing is read", async () => {
    indexerBlock = new Error("down");
    const rpc = fakeRpc(1_100);
    expect(await reader(rpc).round()).toEqual({ kind: "failed", error: "Error" });
    expect(rpc.calls).toHaveLength(0);
    expect(await cursor()).toBeUndefined();
  });
});

describe("the block time", () => {
  it("each kept row has its block time, one read per block with a kept log", async () => {
    const rpc = fakeRpc(1_200);
    rpc.pool.push(claimed(OURS, 1_010, 1n), claimed(OURS, 1_010, 2n), claimed(OURS, 1_020, 3n));
    rpc.pool.push(claimed(STRANGER, 1_015));
    await reader(rpc).round();
    expect((await stored()).map((row) => [row.blockNumber, row.blockTime])).toEqual([
      [1_010, timeOf(1_010)],
      [1_010, timeOf(1_010)],
      [1_020, timeOf(1_020)],
    ]);
    expect(rpc.timeCalls).toEqual([1_010, 1_020]);
  });

  it("no kept log, no time read", async () => {
    const rpc = fakeRpc(1_200);
    await reader(rpc).round();
    expect(rpc.timeCalls).toEqual([]);
  });

  it("a failed time read fails the round: nothing stored, the cursor kept", async () => {
    const rpc = fakeRpc(1_200);
    rpc.pool.push(claimed(OURS, 1_010));
    rpc.failTime = true;
    expect(await reader(rpc).round()).toEqual({ kind: "failed", error: "HttpRequestError" });
    expect(await stored()).toEqual([]);
    expect(await cursor()).toBeUndefined();
  });
});

describe("the round for alert 7", () => {
  it("no cursor row: no round", async () => {
    expect(await headReaderRound(handle.db, "robinhood")).toBeNull();
  });

  it("after a round: the cursor block and read_at in unix seconds", async () => {
    await reader(fakeRpc(1_100)).round();
    expect(await headReaderRound(handle.db, "robinhood")).toEqual({
      block: 1_036,
      time: Math.floor(NOW.getTime() / 1000),
    });
  });

  it("a failed round keeps the last good round", async () => {
    const rpc = fakeRpc(1_100);
    const r = reader(rpc);
    await r.round();
    rpc.head = 1_200;
    rpc.failLogsAt = rpc.calls.length + 1;
    expect((await r.round()).kind).toBe("failed");
    expect(await headReaderRound(handle.db, "robinhood")).toEqual({
      block: 1_036,
      time: Math.floor(NOW.getTime() / 1000),
    });
  });

  it("only the row of the chain asked for", async () => {
    await handle.db
      .insert(headReaderCursor)
      .values({ chainKey: "robinhood-testnet", blockNumber: 5, readAt: NOW });
    expect(await headReaderRound(handle.db, "robinhood")).toBeNull();
  });
});

describe("the cleanup", () => {
  it("each round deletes the rows at or below the indexer's block, and keeps the rest", async () => {
    indexerBlock = 1_000;
    const rpc = fakeRpc(1_200);
    rpc.pool.push(claimed(OURS, 1_010, 1n), claimed(OURS, 1_020, 2n), claimed(OURS, 1_030, 3n));
    const r = reader(rpc);
    await r.round();
    expect((await stored()).map((row) => row.blockNumber)).toEqual([1_010, 1_020, 1_030]);
    indexerBlock = 1_020;
    await r.round();
    expect((await stored()).map((row) => row.blockNumber)).toEqual([1_030]);
  });

  it("an indexer that does not answer later: no cleanup, the reading goes on", async () => {
    const rpc = fakeRpc(1_100);
    const r = reader(rpc);
    await r.round();
    indexerBlock = new Error("down");
    rpc.head = 1_150;
    rpc.pool.push(claimed(OURS, 1_050));
    expect(await r.round()).toMatchObject({ kind: "read", stored: 1 });
  });
});

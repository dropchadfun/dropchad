/**
 * The merge of the head reader's rows, in one
 * place: the api's indexer client, `getDrop`. A reader row is used only for a block above the
 * indexer's `/status` block; rows at or below it come from the indexer; one event never counts
 * twice; a down indexer still answers as before, the reader does not stand in. The drop list and
 * the drop page with who claimed. The boards, the profile and the stats have their own tests.
 */
import { getAddress } from "viem";
import { afterEach, describe, expect, it } from "vitest";

import { drops, dropHandleLeaves, headLogs, profiles, xUsers } from "../src/db/schema.js";
import {
  IndexerUnavailableError,
  type BoardDrop,
  type IndexerClient,
} from "../src/indexer/client.js";
import { createMergedIndexerClient } from "../src/indexer/merge.js";
import {
  createHarness,
  createIndexerStub,
  type Harness,
  type IndexerStubOptions,
} from "./harness.js";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const NOW_S = Math.floor(NOW.getTime() / 1000);
const DAY = 86_400;
const CHAIN_KEY = "robinhood-testnet";
const CHAIN_ID = 46630;
const DROP = "0x0000000000000000000000000000000000000a11";
const FACTORY = getAddress("0x0000000000000000000000000000000000fac707");
const COMMITMENT = `0x${"11".repeat(32)}`;
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** The keys of the indexer's drop answer, `apps/indexer/src/api/index.ts` `dropShape`. */
const DROP_KEYS = [
  "activatedAt",
  "activationBalance",
  "address",
  "asset",
  "blockHash",
  "blockNumber",
  "chainId",
  "claimDeadline",
  "claimPeriod",
  "claimedCount",
  "codeHashChecked",
  "createdAt",
  "creatorCommitment",
  "feeAmount",
  "feePaid",
  "feeRecipient",
  "finality",
  "fundingDeadline",
  "grossRequired",
  "leafCount",
  "manifestHash",
  "merkleRoot",
  "nativeWaiting",
  "refundRecipient",
  "refunded",
  "status",
  "statusFinality",
  "totalClaimed",
  "totalEntitlements",
  "transactionHash",
  "verificationError",
  "verified",
];

interface HeadRow {
  readonly block: number;
  readonly event: string;
  readonly args: Record<string, unknown>;
  readonly address?: string;
  readonly tx?: string;
  readonly logIndex?: number;
  /** Unix seconds of the block. */
  readonly time?: number;
}

const created = (block: number, time?: number): HeadRow => ({
  block,
  ...(time === undefined ? {} : { time }),
  event: "DropCreated",
  address: FACTORY,
  tx: tx(block),
  args: {
    drop: getAddress(DROP),
    creatorCommitment: COMMITMENT,
    asset: "0x0000000000000000000000000000000000000000",
    merkleRoot: `0x${"33".repeat(32)}`,
    manifestHash: `0x${"44".repeat(32)}`,
    totalEntitlements: "10000",
    feeAmount: "100",
    grossRequired: "10100",
    feeRecipient: FACTORY,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: "1800000000",
    claimPeriod: 259200,
    leafCount: 3,
    implementation: FACTORY,
    salt: `0x${"55".repeat(32)}`,
    configHash: `0x${"66".repeat(32)}`,
  },
});
const activated = (block: number, txHash = tx(block)): HeadRow => ({
  block,
  event: "Activated",
  tx: txHash,
  args: {
    activatedAt: "1795000000",
    balance: "10100",
    claimDeadline: "1795259200",
    feePaid: "100",
  },
});
const handleClaimed = (block: number, index: number, txHash = tx(block)): HeadRow => ({
  block,
  event: "HandleClaimed",
  tx: txHash,
  args: {
    index: String(index),
    xId: "77",
    recipient: "0x00000000000000000000000000000000000000Aa",
    amount: "5000",
  },
});

async function seedHead(db: Harness["deps"]["db"], rows: readonly HeadRow[]) {
  for (const row of rows) {
    await db.insert(headLogs).values({
      chainKey: CHAIN_KEY,
      blockNumber: row.block,
      blockHash: `0x${row.block.toString(16).padStart(64, "0")}`,
      txHash: row.tx ?? tx(row.block),
      logIndex: row.logIndex ?? 0,
      address: row.address ?? getAddress(DROP),
      eventName: row.event,
      args: row.args,
      // The block time, a minute before now unless the row says otherwise.
      blockTime: row.time ?? NOW_S - 60,
    });
  }
}

const merged = (inner: IndexerClient, db: Harness["deps"]["db"]) =>
  createMergedIndexerClient(inner, { db, chainKey: CHAIN_KEY, chainId: CHAIN_ID });

async function world(indexer: IndexerStubOptions, head: readonly HeadRow[]) {
  harness = await createHarness({ indexer, wrapIndexer: merged });
  harness.setNow(NOW);
  const db = harness.deps.db;
  await db
    .insert(profiles)
    .values({ xUserId: "1", handle: "alice", displayName: "Alice", profileImageUrl: null });
  await db.insert(drops).values({
    address: DROP,
    mode: "handle",
    chainId: CHAIN_ID,
    chainKey: CHAIN_KEY,
    xUserId: "1",
    nonce: 1n,
    creatorCommitment: COMMITMENT,
    salt: `0x${"55".repeat(32)}`,
    asset: "0x0000000000000000000000000000000000000000",
    merkleRoot: `0x${"33".repeat(32)}`,
    manifestHash: `0x${"44".repeat(32)}`,
    manifestJson: "{}",
    totalEntitlements: "10000",
    feeAmount: "100",
    grossRequired: "10100",
    leafCount: 3,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: 1_800_000_000n,
    claimPeriod: 259_200,
    state: "active",
    paidCount: 1,
    createTxHash: tx(1010),
    createdAt: new Date(NOW.getTime() - 60_000),
  });
  await db
    .insert(xUsers)
    .values({ xUserId: "77", handle: "bobfed", displayName: "Bob", profileImageUrl: null });
  await db
    .insert(profiles)
    .values({ xUserId: "77", handle: "bobfed", displayName: "Bob", profileImageUrl: null });
  await db
    .insert(dropHandleLeaves)
    .values({ dropAddress: DROP, leafIndex: 0, xUserId: "77", amount: "5000" });
  await seedHead(db, head);
  return harness;
}

const ONLY_READER = [created(1_010), activated(1_011), handleClaimed(1_012, 0)];

describe("a drop only the reader knows", () => {
  it("shows in the drop list, Active, with its claim counted", async () => {
    const h = await world({ status: { block: 1_000, time: 0 } }, ONLY_READER);
    const response = await h.app.request("/api/drops");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      drops: { address: string; status: string; claimedCount: number; totalClaimed: string }[];
    };
    expect(body.drops.map((d) => d.address)).toEqual([DROP]);
    expect(body.drops[0]).toMatchObject({
      status: "Active",
      claimedCount: 1,
      totalClaimed: "5000",
    });
  });

  it("shows on the drop page, indexed, with who claimed", async () => {
    const h = await world({ status: { block: 1_000, time: 0 } }, ONLY_READER);
    const response = await h.app.request(`/api/drops/${DROP}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      chain: { available: boolean; indexed: boolean; data: { claims: { index: number }[] } };
    };
    expect(body.chain).toMatchObject({ available: true, indexed: true });
    expect(body.chain.data.claims.map((c) => c.index)).toEqual([0]);
    expect(JSON.stringify(body)).toContain("bobfed");
  });

  it("the same answer shape as the indexer's: every drop field, a claim and an event", async () => {
    const h = await world({ status: { block: 1_000, time: 0 } }, ONLY_READER);
    const answer = (await h.deps.indexer.getDrop(DROP)) as {
      drop: Record<string, unknown>;
      claims: Record<string, unknown>[];
      events: Record<string, unknown>[];
    };
    expect(Object.keys(answer.drop).sort()).toEqual(DROP_KEYS);
    expect(answer.drop).toMatchObject({
      address: DROP,
      chainId: CHAIN_ID,
      status: "Active",
      creatorCommitment: COMMITMENT,
      totalEntitlements: "10000",
      leafCount: 3,
      activatedAt: "1795000000",
      claimDeadline: "1795259200",
      verified: true,
      finality: "final",
      statusFinality: "final",
    });
    expect(Object.keys(answer.claims[0] ?? {}).sort()).toEqual([
      "amount",
      "blockHash",
      "blockNumber",
      "finality",
      "index",
      "kind",
      "recipient",
      "timestamp",
      "transactionHash",
      "xId",
    ]);
    expect(answer.claims[0]).toMatchObject({ index: 0, kind: "handle", xId: "77", amount: "5000" });
    expect(answer.events.map((e) => e["kind"])).toEqual(["Activated"]);
  });
});

/** An indexer answer for the drop, with these claims and events. */
function indexerAnswer(
  claims: { index: number; tx: string }[],
  events: { kind: string; tx: string }[],
) {
  return {
    drop: {
      address: DROP,
      chainId: CHAIN_ID,
      status: "Active",
      totalClaimed: String(claims.length * 5000),
      claimedCount: claims.length,
      refunded: "0",
      asset: "0x0000000000000000000000000000000000000000",
      nativeWaiting: null,
      finality: "final",
      statusFinality: "final",
    },
    claims: claims.map((c) => ({
      index: c.index,
      recipient: "0x00000000000000000000000000000000000000aa",
      amount: "5000",
      kind: "handle",
      xId: "77",
      blockNumber: "1012",
      blockHash: `0x${"00".repeat(32)}`,
      transactionHash: c.tx,
      timestamp: "1795000100",
      finality: "final",
    })),
    events: events.map((e) => ({
      kind: e.kind,
      amount: "10100",
      amount2: "100",
      account: null,
      blockNumber: "1011",
      transactionHash: e.tx,
      timestamp: "1795000000",
      finality: "final",
    })),
  };
}

async function clientWith(answer: unknown, status: number, head: readonly HeadRow[]) {
  harness = await createHarness();
  await seedHead(harness.deps.db, head);
  const stub = createIndexerStub({ status: { block: status, time: 0 } });
  return merged({ ...stub, getDrop: () => Promise.resolve(answer) }, harness.deps.db);
}

describe("one event never counts twice", () => {
  it("a claim and an activation the indexer already has, read again by the reader, count once", async () => {
    // The indexer moved past its /status block between the two reads: both have the claim.
    const answer = indexerAnswer(
      [{ index: 0, tx: tx(1_012) }],
      [{ kind: "Activated", tx: tx(1_011) }],
    );
    const client = await clientWith(answer, 1_000, [
      activated(1_011),
      handleClaimed(1_012, 0),
      handleClaimed(1_013, 1),
    ]);
    const got = (await client.getDrop(DROP)) as {
      drop: { claimedCount: number; totalClaimed: string };
      claims: { index: number }[];
      events: { kind: string }[];
    };
    expect(got.claims.map((c) => c.index)).toEqual([0, 1]);
    expect(got.drop).toMatchObject({ claimedCount: 2, totalClaimed: "10000" });
    expect(got.events.map((e) => e.kind)).toEqual(["Activated"]);
  });
});

describe("at or below the indexer's block the indexer answers", () => {
  it("a reader row at or below the /status block is not used; one above it is", async () => {
    const answer = indexerAnswer([], [{ kind: "Activated", tx: tx(1_011) }]);
    const client = await clientWith(answer, 1_020, [
      handleClaimed(1_015, 1),
      handleClaimed(1_020, 2),
      handleClaimed(1_025, 3),
    ]);
    const got = (await client.getDrop(DROP)) as {
      drop: { claimedCount: number };
      claims: { index: number }[];
    };
    expect(got.claims.map((c) => c.index)).toEqual([3]);
    expect(got.drop.claimedCount).toBe(1);
  });

  it("no reader row for the drop: the indexer's answer as it is, no /status read", async () => {
    harness = await createHarness();
    let statusReads = 0;
    const stub = createIndexerStub();
    const answer = indexerAnswer([{ index: 0, tx: tx(9) }], []);
    const client = merged(
      {
        ...stub,
        getDrop: () => Promise.resolve(answer),
        getStatus: () => {
          statusReads += 1;
          return stub.getStatus();
        },
      },
      harness.deps.db,
    );
    expect(await client.getDrop(DROP)).toEqual(answer);
    expect(statusReads).toBe(0);
  });
});

describe("a down indexer", () => {
  it("getDrop still fails as down, with reader rows there", async () => {
    harness = await createHarness();
    await seedHead(harness.deps.db, ONLY_READER);
    const client = merged(createIndexerStub({ down: true }), harness.deps.db);
    await expect(client.getDrop(DROP)).rejects.toBeInstanceOf(IndexerUnavailableError);
  });

  it("the drop list still answers 503", async () => {
    const h = await world({ down: true }, ONLY_READER);
    const response = await h.app.request("/api/drops");
    expect(response.status).toBe(503);
  });
});

// ---------------------------------------------------------------------------------------------
// ListBoardDrops, so the boards, the profile and the stats see the head
// ---------------------------------------------------------------------------------------------

describe("a reader only drop on the boards, the profile and the stats", () => {
  it("counts on the boards, all time and in the day window", async () => {
    const h = await world({ status: { block: 1_000, time: 0 } }, ONLY_READER);
    for (const range of ["all", "day"]) {
      const response = await h.app.request(`/api/boards?range=${range}`);
      expect(response.status, range).toBe(200);
      const body = (await response.json()) as {
        rows: {
          profile: { handle: string };
          dropCount: number;
          totalWei: string;
          uniqueReceivers: number;
        }[];
      };
      expect(body.rows, range).toHaveLength(1);
      expect(body.rows[0], range).toMatchObject({
        profile: { handle: "alice" },
        dropCount: 1,
        totalWei: "5000",
        uniqueReceivers: 1,
      });
    }
  });

  it("the window reads the block time: made two days ago, on the all time board only", async () => {
    const old = NOW_S - 2 * DAY;
    const h = await world({ status: { block: 1_000, time: 0 } }, [
      created(1_010, old),
      activated(1_011),
      handleClaimed(1_012, 0),
    ]);
    const rows = async (range: string) =>
      ((await (await h.app.request(`/api/boards?range=${range}`)).json()) as { rows: unknown[] })
        .rows;
    expect(await rows("all")).toHaveLength(1);
    expect(await rows("day")).toHaveLength(0);
  });

  it("counts on the sender's profile and in the receiver's received list", async () => {
    const h = await world({ status: { block: 1_000, time: 0 } }, ONLY_READER);
    const alice = (await (await h.app.request("/api/users/alice")).json()) as {
      totals: { dropCount: number; totalWei: string; claimCount: number };
    };
    expect(alice.totals).toMatchObject({ dropCount: 1, totalWei: "5000", claimCount: 1 });
    const bob = (await (await h.app.request("/api/users/bobfed")).json()) as {
      received: { items: { address: string }[] };
    };
    expect(bob.received.items.map((item) => item.address.toLowerCase())).toEqual([DROP]);
  });

  it("counts in the stats", async () => {
    const h = await world({ status: { block: 1_000, time: 0 } }, ONLY_READER);
    const response = await h.app.request("/api/stats?chain=all");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      totals: { chainKey: string; droppedTotal: string; dropCount: number; claimCount: number }[];
    };
    expect(body.totals.find((t) => t.chainKey === CHAIN_KEY)).toMatchObject({
      droppedTotal: "5000",
      dropCount: 1,
      claimCount: 1,
    });
  });
});

/** The indexer's board row of the drop, with these claimed indexes, each 5000 to one wallet. */
function boardRow(indexes: number[], createdAt = NOW_S - 60): BoardDrop {
  return {
    address: DROP,
    creatorCommitment: COMMITMENT,
    createdAt: String(createdAt),
    claimedFinalWei: String(indexes.length * 5000),
    claimedCountFinal: indexes.length,
    recipients: indexes.length === 0 ? [] : ["0x00000000000000000000000000000000000000aa"],
    claimedIndexes: indexes,
  };
}

async function boardClient(board: BoardDrop[], status: number, head: readonly HeadRow[]) {
  harness = await createHarness();
  await seedHead(harness.deps.db, head);
  return merged(
    createIndexerStub({ boardDrops: board, status: { block: status, time: 0 } }),
    harness.deps.db,
  );
}

describe("listBoardDrops counts once, and the indexer answers at or below its block", () => {
  it("a claim both have counts once; a new one above the block is added", async () => {
    const client = await boardClient([boardRow([0])], 1_000, [
      handleClaimed(1_012, 0),
      handleClaimed(1_013, 1),
    ]);
    const { drops: rows } = await client.listBoardDrops(null);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      address: DROP,
      claimedFinalWei: "10000",
      claimedCountFinal: 2,
      claimedIndexes: [0, 1],
      recipients: ["0x00000000000000000000000000000000000000aa"],
    });
  });

  it("a drop both know is one row, not two", async () => {
    const client = await boardClient([boardRow([0])], 1_000, ONLY_READER);
    const { drops: rows } = await client.listBoardDrops(null);
    expect(rows.map((r) => r.address)).toEqual([DROP]);
    expect(rows[0]?.claimedCountFinal).toBe(1);
  });

  it("a reader claim at or below the /status block is not used; one above it is", async () => {
    const client = await boardClient([boardRow([0])], 1_020, [
      handleClaimed(1_015, 1),
      handleClaimed(1_020, 2),
      handleClaimed(1_025, 3),
    ]);
    const { drops: rows } = await client.listBoardDrops(null);
    expect(rows[0]?.claimedIndexes).toEqual([0, 3]);
    expect(rows[0]?.claimedCountFinal).toBe(2);
  });

  it("a reader only drop has the board row shape, its block time as createdAt, and the window", async () => {
    const client = await boardClient([], 1_000, ONLY_READER);
    const all = await client.listBoardDrops(null);
    expect(all).toEqual({
      finality: "final",
      drops: [
        {
          address: DROP,
          creatorCommitment: COMMITMENT,
          createdAt: String(NOW_S - 60),
          claimedFinalWei: "5000",
          claimedCountFinal: 1,
          recipients: ["0x00000000000000000000000000000000000000aa"],
          claimedIndexes: [0],
        },
      ],
    });
    expect((await client.listBoardDrops(NOW_S - 30)).drops).toEqual([]);
    expect((await client.listBoardDrops(NOW_S - 90)).drops).toHaveLength(1);
  });

  it("a down indexer still fails as down, with reader rows there", async () => {
    harness = await createHarness();
    await seedHead(harness.deps.db, ONLY_READER);
    const client = merged(createIndexerStub({ down: true }), harness.deps.db);
    await expect(client.listBoardDrops(null)).rejects.toBeInstanceOf(IndexerUnavailableError);
  });
});

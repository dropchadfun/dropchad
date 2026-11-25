/**
 * Copies inside an attempt
 * - the same signed bytes are sent again every second status read (2 s at a 1 s poll) while the
 *   signature has no status and the blockhash can still land; the first copy goes through
 *   `sendTransaction`, the others through `sendCopy`, every second one to the backup url
 * - one signature lands at most once; an error on a copy is ignored; copies stop at the first
 *   status; a landed program error is the result and is never sent again
 * - a new attempt only after every copy of the last one is dead, as before
 * - one budget reservation and one `relayer_txs` row per attempt, never per copy
 */
import { buildDropTree, type Receiver } from "@dropchad/shared";
import { getChain } from "@dropchad/chains";
import { toHex } from "viem";
import { afterEach, describe, expect, it } from "vitest";

import type { ChainAdapter } from "../src/chain/adapter.js";
import { GasBudgetExceededError, type GasBudget } from "../src/chain/relayer.js";
import { unblindedCommitment } from "../src/chain/predict.js";
import { createSvmAdapter } from "../src/chain/svm/adapter.js";
import { randomSigner } from "../src/chain/svm/keypair.js";
import { pubkeyFromBase58, pubkeyToBase58 } from "../src/chain/svm/pubkey.js";
import {
  SimulationFailedError,
  TransactionExpiredError,
  TransactionFailedError,
  createSvmRelayer,
} from "../src/chain/svm/relayer.js";
import { createSvmRpc } from "../src/chain/svm/rpc.js";
import { createSvmDbRecorder, type ProgramChain } from "../src/chain/svm/write-side.js";
import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { relayerTxs } from "../src/db/schema.js";
import {
  FakeSvm,
  createFakeSvmRpc,
  decodeTransaction,
  rentFor,
  type FakeSend,
  type FakeSvmRpcOptions,
} from "./fake-svm.js";

const CHAIN = getChain("solana-devnet") as ProgramChain;
const ONE_SOL = 1_000_000_000n;
const LEAF = 10_000_000n;
const REFUND = "HPDRfuSB9afEJv69hWe78rskDTMWmqmyg17TjNNE8YDH";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";

interface Budget {
  reserved: bigint[];
  settled: [bigint, bigint][];
}

function memoryBudget(limit: bigint): Budget & GasBudget {
  let spent = 0n;
  const state = {
    reserved: [] as bigint[],
    settled: [] as [bigint, bigint][],
    reserve(max: bigint) {
      if (spent + max > limit)
        return Promise.reject(new GasBudgetExceededError(spent + max, limit, "lamports"));
      spent += max;
      state.reserved.push(max);
      return Promise.resolve();
    },
    settle(reserved: bigint, actual: bigint) {
      spent = spent - reserved + actual;
      state.settled.push([reserved, actual]);
      return Promise.resolve();
    },
  };
  return state;
}

interface World {
  svm: FakeSvm;
  adapter: ChainAdapter;
  budget: Budget;
  sends: FakeSend[];
  log: string[];
  lines: string[];
  db: DatabaseHandle;
}

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
});

/** A relayer over the fake cluster, a 10 block step per empty status read: 15 reads per hash. */
async function world(rpc: FakeSvmRpcOptions = {}): Promise<World> {
  const signer = randomSigner();
  const svm = new FakeSvm({ relayer: signer.publicKey });
  const sends: FakeSend[] = [];
  const log: string[] = [];
  const lines: string[] = [];
  const fake = createFakeSvmRpc(svm, { log, sends, heightStep: 10, ...rpc });
  const budget = memoryBudget(ONE_SOL);
  const db = await openAndMigrate("memory://");
  handles.push(db);
  const relayer = createSvmRelayer({
    rpc: fake,
    signer,
    isKnownDrop: () => Promise.resolve(true),
    budget,
    caps: {
      maxComputeUnits: 400_000,
      priorityFeeMicroLamports: 200_000n,
      priorityFeeMaxMicroLamports: 1_000_000n,
    },
    rentForCreate: () => Promise.resolve(rentFor(424) + rentFor(1291)),
    commitment: "confirmed",
    sleep: () => Promise.resolve(),
    pollMs: 1_000,
    recorder: createSvmDbRecorder(db.db, CHAIN),
    log: (line) => lines.push(line),
  });
  const adapter = createSvmAdapter({ rpc: fake, relayer, chain: CHAIN });
  return { svm, adapter, budget, sends, log, lines, db };
}

const receivers: Receiver<string>[] = [
  { recipient: "CVDFLCAjXhVWiPXH9nTCTpCgVzmDVoiPzNJYuccr1dqB", amount: LEAF },
  { recipient: "DdqGmK5uamYN5vmuZrzpQhKeehLdwtPLVJdhu5P2iJKC", amount: LEAF },
];

/** A two leaf SOL drop through the adapter, the way `create.ts` does it. */
async function createDrop(w: World) {
  const commitment = unblindedCommitment(1234567890n, 0n);
  const prediction = await w.adapter.predictDrop(commitment, 0n);
  const tree = buildDropTree({ family: "svm", drop: prediction.address, chainId: 103, receivers });
  return w.adapter.createDrop({
    merkleRoot: tree.root,
    manifestHash: `0x${"11".repeat(32)}`,
    totalEntitlements: tree.totalEntitlements,
    leafCount: tree.leafCount,
    refundRecipient: REFUND,
    creatorCommitment: commitment,
    nonce: 0n,
    fundingPeriod: 7 * 86_400,
    claimPeriod: 30 * 86_400,
  });
}

function priceOf(bytes: Uint8Array): bigint | null {
  const { message } = decodeTransaction(bytes);
  for (const ix of message.instructions) {
    const program = pubkeyToBase58(message.accountKeys[ix.programIdIndex] as Uint8Array);
    if (program !== COMPUTE_BUDGET || ix.data[0] !== 3) continue;
    return new DataView(ix.data.buffer, ix.data.byteOffset + 1, 8).getBigUint64(0, true);
  }
  return null;
}

const distinct = (sends: readonly FakeSend[]) => [...new Set(sends.map((s) => s.signature))];

/** The `relayer_txs` rows by signature: `sent`, `success` or `reverted`. */
async function rows(w: World): Promise<Map<string, string>> {
  const all = await w.db.db.select().from(relayerTxs);
  return new Map(all.map((row) => [row.txHash, row.status]));
}

describe("copies inside an attempt", () => {
  it("the first copies are lost and the same signature lands: one attempt, one fee, one row", async () => {
    const w = await world({ loseCopies: 2 });
    const created = await createDrop(w);
    expect(w.svm.drop(pubkeyFromBase58(created.drop))).not.toBeNull();
    // The first send, then a copy every second status read, the backup taking every second one.
    expect(w.sends.map((s) => [s.how, s.copy])).toEqual([
      ["send", 1],
      ["backup", 2],
      ["main", 3],
    ]);
    expect(distinct(w.sends)).toHaveLength(1);
    // Every copy is the same signed bytes.
    const bytes = w.svm.sent.map((tx) => toHex(tx));
    expect(new Set(bytes).size).toBe(1);
    expect(w.svm.sent.map(priceOf)).toEqual([200_000n, 200_000n, 200_000n]);
    expect(w.svm.executed.filter((name) => name === "create_drop")).toHaveLength(1);
    expect(w.budget.reserved).toHaveLength(1);
    expect(w.budget.settled).toHaveLength(1);
    expect(w.budget.settled[0]?.[1]).toBeGreaterThan(0n);
    expect([...(await rows(w)).values()]).toEqual(["success"]);
  });

  it("no copy while the first send is still fresh: a quick landing is one send", async () => {
    const w = await world();
    await createDrop(w);
    expect(w.sends.map((s) => s.how)).toEqual(["send"]);
  });

  it("copies stop at the first status, even before it is confirmed", async () => {
    const w = await world({ processedReads: 5 });
    await createDrop(w);
    expect(w.sends.map((s) => s.how)).toEqual(["send"]);
  });

  it("an error on a copy is ignored; the next copy goes out and lands", async () => {
    const w = await world({ loseCopies: 1, failCopies: [1, 2] });
    const created = await createDrop(w);
    expect(w.svm.drop(pubkeyFromBase58(created.drop))).not.toBeNull();
    expect(w.log.filter((entry) => entry.startsWith("copy-failed"))).toHaveLength(2);
    expect(distinct(w.sends)).toHaveLength(1);
    expect([...(await rows(w)).values()]).toEqual(["success"]);
  });

  it("a copy that lands with a program error is the result: no more copies, no new attempt", async () => {
    const w = await world({ loseCopies: 1, failLandedAttempts: [1] });
    await expect(createDrop(w)).rejects.toThrow(TransactionFailedError);
    expect(w.sends.map((s) => [s.how, s.copy])).toEqual([
      ["send", 1],
      ["backup", 2],
    ]);
    expect(distinct(w.sends)).toHaveLength(1);
    expect([...(await rows(w)).values()]).toEqual(["reverted"]);
  });

  it("a simulation that fails sends nothing at all", async () => {
    const w = await world();
    await createDrop(w);
    const before = w.sends.length;
    await expect(createDrop(w)).rejects.toThrow(SimulationFailedError);
    expect(w.sends).toHaveLength(before);
  });

  it("the log names the attempt and the copies of a transaction that landed", async () => {
    const w = await world({ loseCopies: 2 });
    await createDrop(w);
    expect(w.lines).toContain("solana relayer create_drop confirmed, attempt 1, copies 3");
  });
});

describe("a new attempt only when every copy is dead", () => {
  it("attempt 1 is lost on every copy; attempt 2 lands at twice the price", async () => {
    const w = await world({ loseAttempts: 1 });
    const created = await createDrop(w);
    expect(w.svm.drop(pubkeyFromBase58(created.drop))).not.toBeNull();
    const [first, second] = distinct(w.sends) as [string, string];
    const ofFirst = w.sends.filter((s) => s.signature === first);
    expect(ofFirst.length).toBeGreaterThan(2);
    expect(ofFirst.every((s) => s.attempt === 1)).toBe(true);
    // The new attempt comes only after the finalized height passed the old blockhash's end.
    const firstSendOfTwo = w.log.indexOf("send", w.log.indexOf("send") + 1);
    expect(w.log.slice(0, firstSendOfTwo)).toContain("height:finalized");
    const prices = w.svm.sent.map(priceOf);
    expect(prices[0]).toBe(200_000n);
    expect(prices.at(-1)).toBe(400_000n);
    expect(w.budget.reserved).toHaveLength(2);
    expect(w.budget.settled.map(([, actual]) => actual > 0n)).toEqual([false, true]);
    const status = await rows(w);
    expect(status.get(first)).toBe("reverted");
    expect(status.get(second)).toBe("success");
  });

  it("a late landing of attempt 1 is the result; no second transaction is ever made", async () => {
    const w = await world({ landLate: true });
    const created = await createDrop(w);
    expect(w.svm.drop(pubkeyFromBase58(created.drop))).not.toBeNull();
    expect(distinct(w.sends)).toHaveLength(1);
    expect(w.sends.every((s) => s.attempt === 1)).toBe(true);
    expect(w.svm.executed.filter((name) => name === "create_drop")).toHaveLength(1);
    expect([...(await rows(w)).values()]).toEqual(["success"]);
  });

  it("three attempts at most, every copy lost: TransactionExpiredError, every reservation back", async () => {
    const w = await world({ loseAttempts: 99 });
    await expect(createDrop(w)).rejects.toThrow(TransactionExpiredError);
    expect(distinct(w.sends)).toHaveLength(3);
    expect(w.svm.executed).toEqual([]);
    expect(w.budget.reserved).toHaveLength(3);
    expect(w.budget.settled.map(([, actual]) => actual)).toEqual([0n, 0n, 0n]);
    expect([...(await rows(w)).values()]).toEqual(["reverted", "reverted", "reverted"]);
  });
});

describe("the copy call", () => {
  const MAIN = "https://main.invalid/main-key-123";
  const BACKUP = "https://backup.invalid/backup-key-456";
  const TX = new Uint8Array([1, 2, 3]);

  function script(answers: ReadonlyArray<() => Promise<Response>>) {
    const calls: { url: string; body: { method: string; params: unknown[] } }[] = [];
    const fetchImpl = ((url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) as { method: string; params: unknown[] } });
      const next = answers[calls.length - 1];
      if (next === undefined) throw new Error("more calls than answers");
      return next();
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }
  const signature = () =>
    Promise.resolve(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "sig" })));
  const http503 = () => Promise.resolve(new Response("", { status: 503 }));

  it("the first send keeps the preflight and asks for no node retries", async () => {
    const { fetchImpl, calls } = script([signature]);
    await createSvmRpc({ url: [MAIN, BACKUP], fetchImpl }).sendTransaction(TX, "confirmed");
    expect(calls[0]?.url).toBe(MAIN);
    expect(calls[0]?.body.params[1]).toMatchObject({ skipPreflight: false, maxRetries: 0 });
  });

  it("a copy skips the preflight, asks for no node retries, and goes to the url it names", async () => {
    const { fetchImpl, calls } = script([signature, signature]);
    const rpc = createSvmRpc({ url: [MAIN, BACKUP], fetchImpl });
    await rpc.sendCopy(TX, "backup");
    await rpc.sendCopy(TX, "main");
    expect(calls.map((c) => c.url)).toEqual([BACKUP, MAIN]);
    for (const call of calls) {
      expect(call.body.method).toBe("sendTransaction");
      expect(call.body.params[1]).toMatchObject({ skipPreflight: true, maxRetries: 0 });
    }
  });

  it("with no backup set, a backup copy goes to the main url", async () => {
    const { fetchImpl, calls } = script([signature]);
    await createSvmRpc({ url: MAIN, fetchImpl }).sendCopy(TX, "backup");
    expect(calls.map((c) => c.url)).toEqual([MAIN]);
  });

  it("a copy that fails never moves to the other url, and names no url", async () => {
    const { fetchImpl, calls } = script([http503]);
    const error = await createSvmRpc({ url: [MAIN, BACKUP], fetchImpl })
      .sendCopy(TX, "backup")
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(Error);
    expect(calls.map((c) => c.url)).toEqual([BACKUP]);
    expect(String((error as Error).message)).not.toContain("backup.invalid");
    expect(String((error as Error).message)).not.toContain("main.invalid");
  });
});

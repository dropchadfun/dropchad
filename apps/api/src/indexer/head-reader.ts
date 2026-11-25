/**
 * The head reader: the api's own log reader for the
 * head of `robinhood`, so the site does not wait for the indexer. Inside the api process. Off
 * unless `HEAD_READER=on`.
 *
 * A round every 5 s: `eth_blockNumber`, then `eth_getLogs` from the cursor + 1 to the head minus
 * the depth, at most the chain's range per call. The address list is every factory of the
 * chain in the registry and every drop of the chain in our own rows; the topics are the events of
 * A log counts only when its address is in that list and it decodes with our
 * ABI; a `DropCreated` only from a registry factory, and a drop only after the code check,
 * one `eth_getCode`. Rows and the cursor are written in one transaction; a round that fails writes
 * nothing and keeps the cursor. Each round deletes the rows at or below the indexer's block.
 *
 * Read only: no transaction on chain, no key. Its url is `HEAD_READER_RPC_URL` only, never the
 * chain's own; it is never logged, only an error's type.
 * The api's indexer client merges these rows, `src/indexer/merge.ts`.
 */
import {
  hasFeeModelContracts,
  hasHandleContracts,
  hasRefundSafeContracts,
  hasTokenDropContracts,
  hasV6Contracts,
  hasV7Contracts,
  isDeployed,
  type Chain,
} from "@dropchad/chains";
import {
  dropFactoryV1Abi,
  dropFactoryV2Abi,
  dropFactoryV3Abi,
  dropFactoryV4Abi,
  dropFactoryV5Abi,
  dropFactoryV6Abi,
  dropFactoryV7Abi,
  dropV1Abi,
  dropV2Abi,
  dropV3Abi,
  dropV5Abi,
  dropV6Abi,
  dropV7Abi,
} from "@dropchad/shared";
import { and, eq, lte, sql } from "drizzle-orm";
import {
  concatHex,
  decodeEventLog,
  getAddress,
  getCreate2Address,
  isAddress,
  keccak256,
  toEventSelector,
  toHex,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import type { Database } from "../db/client.js";
import { drops, headLogs, headReaderCursor } from "../db/schema.js";

/** */
export const HEAD_READER_EVERY_MS = 5_000;
/** The depth when the registry has no `finalityDepth`, the same as the indexer. */
const DEFAULT_DEPTH = 64;
/** The fixed `eth_getLogs` block range per chain. The same table as the indexer's. */
const RANGES: Readonly<Record<string, number>> = {
  "robinhood-testnet": 50_000,
  robinhood: 15_000,
};

/** The events of a drop. */
const DROP_EVENTS = new Set([
  "Activated",
  "Claimed",
  "Refunded",
  "CancelledUnfunded",
  "Finalized",
  "Swept",
  "HandleClaimed",
  "NativeReturnFailed",
]);
/** `DropCreated` and 11.2, the factory admin events. */
const FACTORY_EVENTS = new Set([
  "DropCreated",
  "PausedSet",
  "DefaultFeeBpsSet",
  "FeeRecipientSet",
  "TokenFactoryAllowed",
  "CreatorAllowed",
  "ImplementationSet",
  "MinFeeAmountSet",
  "MinFeePerReceiverSet",
  "MaxFeeAmountSet",
  "PauseGuardianSet",
]);

/** Every event of these ABIs with one of the names, one per selector. */
function eventsOf(abis: readonly Abi[], names: ReadonlySet<string>): AbiEvent[] {
  const bySelector = new Map<Hex, AbiEvent>();
  for (const abi of abis) {
    for (const item of abi) {
      if (item.type !== "event" || !names.has(item.name)) continue;
      bySelector.set(toEventSelector(item), item);
    }
  }
  return [...bySelector.values()];
}

const FACTORY_ABI: AbiEvent[] = eventsOf(
  [
    dropFactoryV1Abi,
    dropFactoryV2Abi,
    dropFactoryV3Abi,
    dropFactoryV4Abi,
    dropFactoryV5Abi,
    dropFactoryV6Abi,
    dropFactoryV7Abi,
  ],
  FACTORY_EVENTS,
);
const DROP_ABI: AbiEvent[] = eventsOf(
  [dropV1Abi, dropV2Abi, dropV3Abi, dropV5Abi, dropV6Abi, dropV7Abi],
  DROP_EVENTS,
);
/** The topic 0 list of every `eth_getLogs`. */
const TOPICS: Hex[] = [...new Set([...FACTORY_ABI, ...DROP_ABI].map((e) => toEventSelector(e)))];

// ---------------------------------------------------------------------------------------------
// The chain and the setting
// ---------------------------------------------------------------------------------------------

export interface HeadFactory {
  readonly factory: Address;
  /** The implementation this factory may clone. */
  readonly implementation: Address;
}

export interface HeadReaderChain {
  readonly key: string;
  /** Blocks below the head the reader stops at: `finalityDepth`, else 64. */
  readonly depth: number;
  /** At most this many blocks per `eth_getLogs`. */
  readonly range: number;
  readonly factories: readonly HeadFactory[];
}

/** Every factory of the chain in the registry, each with its own implementation. */
function registryFactories(chain: Chain): HeadFactory[] {
  const out: HeadFactory[] = [];
  const add = (factory: string, implementation: string) =>
    out.push({ factory: getAddress(factory), implementation: getAddress(implementation) });
  if (isDeployed(chain)) add(chain.contracts.factory, chain.contracts.implementation);
  if (hasHandleContracts(chain)) add(chain.contracts.factoryV2, chain.contracts.implementationV2);
  if (hasTokenDropContracts(chain))
    add(chain.contracts.factoryV3, chain.contracts.implementationV3);
  if (hasFeeModelContracts(chain)) add(chain.contracts.factoryV4, chain.contracts.implementationV4);
  if (hasRefundSafeContracts(chain)) {
    add(chain.contracts.factoryV5, chain.contracts.implementationV5);
  }
  if (hasV6Contracts(chain)) add(chain.contracts.factoryV6, chain.contracts.implementationV6);
  if (hasV7Contracts(chain)) add(chain.contracts.factoryV7, chain.contracts.implementationV7);
  return out;
}

export function headReaderChain(chain: Chain): HeadReaderChain {
  const range = RANGES[chain.key];
  if (range === undefined) throw new Error(`chain "${chain.key}" has no eth_getLogs range`);
  return {
    key: chain.key,
    depth: chain.finalityDepth ?? DEFAULT_DEPTH,
    range,
    factories: registryFactories(chain),
  };
}

export type HeadReaderSetting =
  { readonly on: true; readonly rpcUrl: string } | { readonly on: false; readonly reason: string };

/**
 * off unless `HEAD_READER=on`, only for `robinhood`, and only with its own url,
 * `HEAD_READER_RPC_URL`. Never the chain's `rpcEnv`, which the relayer uses, or
 * its fallback: this reads no other name.
 */
export function headReaderSetting(input: {
  readonly HEAD_READER: string | undefined;
  readonly CHAIN_KEY: string;
  readonly HEAD_READER_RPC_URL?: string | undefined;
}): HeadReaderSetting {
  if (input.HEAD_READER !== "on") return { on: false, reason: "HEAD_READER is not on" };
  if (input.CHAIN_KEY !== "robinhood") return { on: false, reason: "only on robinhood" };
  const rpcUrl = input.HEAD_READER_RPC_URL;
  if (rpcUrl === undefined || rpcUrl === "") return { on: false, reason: "no HEAD_READER_RPC_URL" };
  return { on: true, rpcUrl };
}

// ---------------------------------------------------------------------------------------------
// The rpc
// ---------------------------------------------------------------------------------------------

/** One log as `eth_getLogs` answers it. */
export interface RawLog {
  readonly address: Hex;
  readonly topics: readonly Hex[];
  readonly data: Hex;
  readonly blockNumber: Hex;
  readonly blockHash: Hex;
  readonly transactionHash: Hex;
  readonly logIndex: Hex;
  readonly removed?: boolean;
}

/** The four reads the reader makes. Tests give a fake; the api gives `viemHeadRpc`. */
export interface HeadRpc {
  blockNumber(): Promise<bigint>;
  /** Unix seconds of the block. Read once per block with a kept log, for the board windows. */
  blockTime(block: bigint): Promise<number>;
  getLogs(filter: {
    readonly address: readonly Address[];
    readonly fromBlock: bigint;
    readonly toBlock: bigint;
    /** Topic 0, any of these. */
    readonly topics: readonly Hex[];
  }): Promise<readonly RawLog[]>;
  /** `undefined` when there is no code. */
  getCode(address: Address): Promise<Hex | undefined>;
}

/** Over a viem client of the chain's primary url only. */
export function viemHeadRpc(client: PublicClient): HeadRpc {
  return {
    blockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    blockTime: async (block) => Number((await client.getBlock({ blockNumber: block })).timestamp),
    getLogs: async (filter) =>
      (await client.request({
        method: "eth_getLogs",
        params: [
          {
            address: [...filter.address],
            fromBlock: toHex(filter.fromBlock),
            toBlock: toHex(filter.toBlock),
            topics: [[...filter.topics]],
          },
        ],
      })) as unknown as RawLog[],
    getCode: (address) => client.getCode({ address }),
  };
}

// ---------------------------------------------------------------------------------------------
// The code check
// ---------------------------------------------------------------------------------------------

const cloneRuntime = (implementation: Address): Hex =>
  concatHex([
    "0x363d3d373d3d3d363d73",
    implementation.toLowerCase() as Hex,
    "0x5af43d82803e903d91602b57fd5bf3",
  ]);

const cloneInitHash = (implementation: Address): Hex =>
  keccak256(
    concatHex([
      "0x3d602d80600a3d3981f3363d3d373d3d3d363d73",
      implementation.toLowerCase() as Hex,
      "0x5af43d82803e903d91602b57fd5bf3",
    ]),
  );

// ---------------------------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------------------------

export type HeadRoundResult =
  | { readonly kind: "read"; readonly from: number; readonly to: number; readonly stored: number }
  | { readonly kind: "idle"; readonly at: number }
  | { readonly kind: "failed"; readonly error: string };

export interface HeadReaderDeps {
  readonly db: Database;
  readonly chain: HeadReaderChain;
  readonly rpc: HeadRpc;
  /** The indexer's `/status` block. */
  readonly indexerBlock: () => Promise<number>;
  readonly now: () => Date;
  readonly log: (line: string) => void;
}

export interface HeadReader {
  /** One round. Never throws: a failure is a result and one log line. */
  round(): Promise<HeadRoundResult>;
  /** A round now, then one 5 s after each round ends, until `stop`. */
  start(everyMs?: number): void;
  stop(): void;
}

type Row = typeof headLogs.$inferInsert;

/** Whole numbers as decimal strings, so the row is plain JSON. */
function plain(args: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries((args ?? {}) as Record<string, unknown>)) {
    out[name] = typeof value === "bigint" ? value.toString() : value;
  }
  return out;
}

export function createHeadReader(deps: HeadReaderDeps): HeadReader {
  const { db, chain, rpc } = deps;
  const factories = new Map(chain.factories.map((f) => [f.factory, f]));
  /** The code hash a drop of any registry factory may have. */
  const cloneHashes = new Set(
    chain.factories.map((f) => keccak256(cloneRuntime(f.implementation))),
  );
  /** Drops whose code was checked in this process. A restart checks again, one call each. */
  const verified = new Set<Address>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  /** Our own drops of this chain, and the drops of `DropCreated` rows the reader kept. */
  async function ownDrops(): Promise<Address[]> {
    const rows = await db
      .select({ address: drops.address })
      .from(drops)
      .where(eq(drops.chainKey, chain.key));
    const created = await db
      .select({ drop: sql<string>`${headLogs.args}->>'drop'` })
      .from(headLogs)
      .where(and(eq(headLogs.chainKey, chain.key), eq(headLogs.eventName, "DropCreated")));
    const all = [...rows.map((r) => r.address), ...created.map((r) => r.drop)];
    return [
      ...new Set(all.filter((a) => isAddress(a, { strict: false })).map((a) => getAddress(a))),
    ];
  }

  async function readRange(address: readonly Address[], from: number, to: number) {
    const out: RawLog[] = [];
    for (let start = from; start <= to; start += chain.range) {
      const end = Math.min(to, start + chain.range - 1);
      out.push(
        ...(await rpc.getLogs({
          address,
          fromBlock: BigInt(start),
          toBlock: BigInt(end),
          topics: TOPICS,
        })),
      );
    }
    return out;
  }

  /** A drop seen without its `DropCreated`: its code must be a clone of an approved one. */
  async function codeIsClone(drop: Address): Promise<boolean> {
    if (verified.has(drop)) return true;
    const code = await rpc.getCode(drop);
    if (code === undefined || code === "0x" || !cloneHashes.has(keccak256(code))) return false;
    verified.add(drop);
    return true;
  }

  /** A `DropCreated`: the approved implementation, the CREATE2 address, the code. */
  async function createdIsOurs(factory: HeadFactory, args: Record<string, unknown>) {
    const drop = args["drop"];
    const implementation = args["implementation"];
    const salt = args["salt"];
    if (
      typeof drop !== "string" ||
      typeof implementation !== "string" ||
      typeof salt !== "string"
    ) {
      return null;
    }
    if (getAddress(implementation) !== factory.implementation) return null;
    const predicted = getCreate2Address({
      from: factory.factory,
      salt: salt as Hex,
      bytecodeHash: cloneInitHash(factory.implementation),
    });
    if (predicted !== getAddress(drop)) return null;
    const code = await rpc.getCode(predicted);
    if (code === undefined || keccak256(code) !== keccak256(cloneRuntime(factory.implementation))) {
      return null;
    }
    verified.add(predicted);
    return predicted;
  }

  /** The rows of these logs that count; the drops their `DropCreated` rows made. */
  async function keep(
    logs: readonly RawLog[],
    known: ReadonlySet<Address>,
    from: number,
    to: number,
    rows: Map<string, Row>,
  ): Promise<Address[]> {
    const made: Address[] = [];
    const sorted = [...logs].sort(
      (a, b) =>
        Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex),
    );
    for (const log of sorted) {
      if (log.removed === true) continue;
      const block = Number(log.blockNumber);
      if (!Number.isSafeInteger(block) || block < from || block > to) continue;
      if (!isAddress(log.address, { strict: false })) continue;
      const address = getAddress(log.address);
      const factory = factories.get(address);
      const isDrop = known.has(address) || made.includes(address);
      if (factory === undefined && !isDrop) continue;

      let decoded: { eventName: string; args: unknown };
      try {
        decoded = decodeEventLog({
          abi: factory === undefined ? DROP_ABI : FACTORY_ABI,
          data: log.data,
          topics: log.topics as [Hex, ...Hex[]],
          strict: true,
        });
      } catch {
        continue;
      }
      const args = plain(decoded.args);

      if (factory !== undefined && decoded.eventName === "DropCreated") {
        const drop = await createdIsOurs(factory, args);
        if (drop === null) continue;
        args["drop"] = drop;
        if (!known.has(drop) && !made.includes(drop)) made.push(drop);
      } else if (factory === undefined && !(await codeIsClone(address))) {
        continue;
      }

      const row: Row = {
        chainKey: chain.key,
        blockNumber: block,
        blockHash: log.blockHash,
        txHash: log.transactionHash,
        logIndex: Number(log.logIndex),
        address,
        eventName: decoded.eventName,
        args,
      };
      rows.set(`${row.txHash}:${String(row.logIndex)}`, row);
    }
    return made;
  }

  async function round(): Promise<HeadRoundResult> {
    try {
      let indexerAt: number | null = null;
      let indexerError: unknown = null;
      try {
        indexerAt = await deps.indexerBlock();
      } catch (error) {
        indexerError = error;
      }

      const [saved] = await db
        .select()
        .from(headReaderCursor)
        .where(eq(headReaderCursor.chainKey, chain.key));
      let start: number;
      if (saved !== undefined) start = saved.blockNumber;
      else if (indexerAt !== null) start = indexerAt;
      else throw indexerError;

      const head = Number(await rpc.blockNumber());
      const target = head - chain.depth;
      const now = deps.now();
      const rows = new Map<string, Row>();
      const from = start + 1;

      if (target > start) {
        const own = await ownDrops();
        const known = new Set(own);
        const address = [...chain.factories.map((f) => f.factory), ...own];
        const made = await keep(await readRange(address, from, target), known, from, target, rows);
        if (made.length > 0) {
          // A drop made in this round: its own logs of the same blocks, in one more ask.
          const more = new Set([...known, ...made]);
          await keep(await readRange(made, from, target), more, from, target, rows);
        }
        // The block time of each kept row, one read per block. A failed read fails the round.
        const times = new Map<number, number>();
        for (const row of rows.values()) {
          let time = times.get(row.blockNumber);
          if (time === undefined) {
            time = await rpc.blockTime(BigInt(row.blockNumber));
            times.set(row.blockNumber, time);
          }
          row.blockTime = time;
        }
      }

      const cursorAt = Math.max(start, target);
      await db.transaction(async (tx) => {
        if (rows.size > 0) {
          await tx
            .insert(headLogs)
            .values([...rows.values()])
            .onConflictDoNothing();
        }
        await tx
          .insert(headReaderCursor)
          .values({ chainKey: chain.key, blockNumber: cursorAt, readAt: now })
          .onConflictDoUpdate({
            target: headReaderCursor.chainKey,
            set: { blockNumber: cursorAt, readAt: now },
          });
        if (indexerAt !== null) {
          await tx
            .delete(headLogs)
            .where(and(eq(headLogs.chainKey, chain.key), lte(headLogs.blockNumber, indexerAt)));
        }
      });
      return target > start
        ? { kind: "read", from, to: target, stored: rows.size }
        : { kind: "idle", at: start };
    } catch (error) {
      const name = error instanceof Error ? error.name : "unknown";
      deps.log(`head reader ${chain.key}: ${name}`);
      return { kind: "failed", error: name };
    }
  }

  return {
    round,
    start(everyMs = HEAD_READER_EVERY_MS) {
      stopped = false;
      const loop = async () => {
        if (stopped) return;
        await round();
        if (!stopped) {
          timer = setTimeout(() => void loop(), everyMs);
          timer.unref();
        }
      };
      void loop();
    },
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

/** Builds and starts the reader only when the setting is on, with its url; else `null`. */
export function startHeadReader(
  setting: HeadReaderSetting,
  build: (rpcUrl: string) => HeadReader,
): HeadReader | null {
  if (!setting.on) return null;
  const reader = build(setting.rpcUrl);
  reader.start();
  return reader;
}

/**
 * The last good round for alert 7: the cursor row's block and its
 * `read_at` in unix seconds; `null` when the chain has no row.
 */
export async function headReaderRound(
  db: Database,
  chainKey: string,
): Promise<{ block: number; time: number } | null> {
  const [row] = await db
    .select({ block: headReaderCursor.blockNumber, readAt: headReaderCursor.readAt })
    .from(headReaderCursor)
    .where(eq(headReaderCursor.chainKey, chainKey));
  if (row === undefined) return null;
  return { block: row.block, time: Math.floor(row.readAt.getTime() / 1000) };
}

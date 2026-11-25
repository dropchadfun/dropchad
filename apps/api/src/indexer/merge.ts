/**
 * The merge of the head reader's rows, in one place:
 * the api's indexer client. `getDrop` merges for the drop list and the drop page with who
 * claimed; `listBoardDrops` for the boards, the profile totals and received list and the stats
 * (`/api/stats` is built from it). Every other call passes through unchanged: `getStats` has no
 * caller in the api.
 *
 * - A reader row is used only for a block **above** the indexer's `/status` block. At or below
 *   it, the indexer answers alone.
 * - One event never counts twice. The indexer's answer carries no log index, and it may
 *   have moved past its `/status` block between the two reads, so a claim is one per index, as
 *   the contract pays a leaf once, and any other event one per kind and transaction.
 * - Reader rows are read at the finality depth, so they are `final`.
 * - A drop the indexer does not know is built from the reader's `DropCreated` and the rows after
 *   it, in the indexer's answer shape. `createdAt` and a row's `timestamp` are the block time the
 *   reader stored (migration 0031), `null` on a row from before it.
 * - A down indexer answers as before, `IndexerUnavailableError`: the reader does not stand in.
 */
import { and, asc, eq, or, sql } from "drizzle-orm";

import type { Database } from "../db/client.js";
import { headLogs } from "../db/schema.js";
import type { BoardDrop, BoardDropsResponse, IndexerClient } from "./client.js";

type Json = Record<string, unknown>;
type HeadRow = typeof headLogs.$inferSelect;

const ZERO = "0x0000000000000000000000000000000000000000";
const FINAL = "final";

export interface MergeDeps {
  readonly db: Database;
  /** The chain the indexer follows, the reader's rows of it. */
  readonly chainKey: string;
  readonly chainId: number;
}

const lower = (value: unknown): unknown =>
  typeof value === "string" ? value.toLowerCase() : value;
/** A stored number or string as the decimal text the indexer sends; anything else `null`. */
const text = (value: unknown): string | null =>
  typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? String(value)
    : null;
const big = (value: unknown): bigint => {
  const t = text(value);
  if (t === null) return 0n;
  try {
    return BigInt(t);
  } catch {
    return 0n;
  }
};

/** The drop of a `DropCreated` row, in the indexer's `dropShape`. */
function dropFromCreated(row: HeadRow, chainId: number): Json {
  const a = row.args;
  return {
    address: lower(a["drop"]),
    chainId,
    status: "Created",
    asset: lower(a["asset"]),
    creatorCommitment: a["creatorCommitment"],
    merkleRoot: a["merkleRoot"],
    manifestHash: a["manifestHash"],
    totalEntitlements: text(a["totalEntitlements"]),
    grossRequired: text(a["grossRequired"]),
    feeAmount: text(a["feeAmount"]),
    feeRecipient: lower(a["feeRecipient"]),
    refundRecipient: lower(a["refundRecipient"]),
    leafCount: Number(a["leafCount"]),
    fundingDeadline: text(a["fundingDeadline"]),
    claimPeriod: Number(a["claimPeriod"]),
    activatedAt: null,
    claimDeadline: null,
    activationBalance: null,
    feePaid: null,
    totalClaimed: "0",
    claimedCount: 0,
    refunded: "0",
    nativeWaiting: null,
    // The check passed before the row was kept.
    verified: true,
    verificationError: null,
    codeHashChecked: true,
    createdAt: text(row.blockTime),
    blockNumber: String(row.blockNumber),
    blockHash: row.blockHash,
    transactionHash: row.txHash,
    finality: FINAL,
    statusFinality: FINAL,
  };
}

interface Answer {
  drop: Json;
  claims: Json[];
  events: Json[];
}

function asAnswer(value: unknown): Answer | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as { drop?: unknown; claims?: unknown; events?: unknown };
  if (typeof v.drop !== "object" || v.drop === null) return null;
  return {
    drop: { ...(v.drop as Json) },
    claims: Array.isArray(v.claims) ? [...(v.claims as Json[])] : [],
    events: Array.isArray(v.events) ? [...(v.events as Json[])] : [],
  };
}

/** The reader rows on top of an answer, oldest first. One event never counts twice. */
function apply(answer: Answer, rows: readonly HeadRow[]): Answer {
  const { drop, claims, events } = answer;
  const claimed = new Set(claims.map((c) => Number(c["index"])));
  const seen = new Set(
    events.map((e) => `${String(e["kind"])}:${String(lower(e["transactionHash"]))}`),
  );
  const native = String(lower(drop["asset"])) === ZERO;

  const event = (
    row: HeadRow,
    kind: string,
    amount: unknown,
    amount2: unknown,
    account: unknown,
  ) => {
    const key = `${kind}:${row.txHash.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    events.push({
      kind,
      amount: text(amount),
      amount2: text(amount2),
      account: account === null ? null : lower(account),
      blockNumber: String(row.blockNumber),
      transactionHash: row.txHash,
      timestamp: text(row.blockTime),
      finality: FINAL,
    });
    return true;
  };

  for (const row of rows) {
    const a = row.args;
    switch (row.eventName) {
      case "Activated":
        if (
          event(row, "Activated", a["balance"], a["feePaid"], null) &&
          drop["status"] === "Created"
        ) {
          Object.assign(drop, {
            status: "Active",
            activatedAt: text(a["activatedAt"]),
            claimDeadline: text(a["claimDeadline"]),
            activationBalance: text(a["balance"]),
            feePaid: text(a["feePaid"]),
            statusFinality: FINAL,
          });
        }
        break;
      case "Claimed":
      case "HandleClaimed": {
        const index = Number(a["index"]);
        if (claimed.has(index)) break;
        claimed.add(index);
        const handle = row.eventName === "HandleClaimed";
        claims.push({
          index,
          recipient: lower(a["recipient"]),
          amount: text(a["amount"]),
          kind: handle ? "handle" : "address",
          xId: handle ? text(a["xId"]) : null,
          blockNumber: String(row.blockNumber),
          blockHash: row.blockHash,
          transactionHash: row.txHash,
          timestamp: text(row.blockTime),
          finality: FINAL,
        });
        drop["totalClaimed"] = (big(drop["totalClaimed"]) + big(a["amount"])).toString();
        drop["claimedCount"] = Number(drop["claimedCount"] ?? 0) + 1;
        break;
      }
      case "Refunded":
      case "CancelledUnfunded":
        if (event(row, row.eventName, a["amount"], null, a["refundRecipient"])) {
          drop["status"] = row.eventName === "Refunded" ? "Finalized" : "Cancelled";
          drop["refunded"] = (big(drop["refunded"]) + big(a["amount"])).toString();
          drop["statusFinality"] = FINAL;
        }
        break;
      case "Finalized":
        event(row, "Finalized", a["totalClaimed"], a["claimedCount"], null);
        break;
      case "NativeReturnFailed":
        if (drop["nativeWaiting"] === null || drop["nativeWaiting"] === undefined) {
          drop["nativeWaiting"] = {
            to: lower(a["to"]),
            amount: text(a["amount"]),
            swept: false,
            transactionHash: row.txHash,
            sweptTransactionHash: null,
          };
          // ETH that waits in a native drop is not refunded yet.
          if (native) drop["refunded"] = (big(drop["refunded"]) - big(a["amount"])).toString();
        }
        break;
      case "Swept": {
        if (!event(row, "Swept", a["amount"], null, a["to"])) break;
        const waiting = drop["nativeWaiting"] as Json | null | undefined;
        if (String(lower(a["token"])) === ZERO && waiting != null && waiting["swept"] !== true) {
          drop["nativeWaiting"] = { ...waiting, swept: true, sweptTransactionHash: row.txHash };
          if (native)
            drop["refunded"] = (big(drop["refunded"]) + big(waiting["amount"])).toString();
        }
        break;
      }
      default:
        break;
    }
  }
  claims.sort((x, y) => Number(x["index"]) - Number(y["index"]));
  events.sort((x, y) => Number(x["blockNumber"]) - Number(y["blockNumber"]));
  return { drop, claims, events };
}

export function createMergedIndexerClient(inner: IndexerClient, deps: MergeDeps): IndexerClient {
  const { db } = deps;

  /** The reader rows of one drop: its own logs and its `DropCreated`, oldest first. */
  async function rowsOf(address: string): Promise<HeadRow[]> {
    const wanted = address.toLowerCase();
    return db
      .select()
      .from(headLogs)
      .where(
        and(
          eq(headLogs.chainKey, deps.chainKey),
          or(
            sql`lower(${headLogs.address}) = ${wanted}`,
            and(
              eq(headLogs.eventName, "DropCreated"),
              sql`lower(${headLogs.args}->>'drop') = ${wanted}`,
            ),
          ),
        ),
      )
      .orderBy(asc(headLogs.blockNumber), asc(headLogs.logIndex));
  }

  /** Every reader row of the chain, oldest first. */
  async function chainRows(): Promise<HeadRow[]> {
    return db
      .select()
      .from(headLogs)
      .where(eq(headLogs.chainKey, deps.chainKey))
      .orderBy(asc(headLogs.blockNumber), asc(headLogs.logIndex));
  }

  /**
   * The board rows with the reader's rows above the indexer's block on top. The indexer's list is
   * read **before** its `/status` block, so no row above that block is in it; a claim still counts
   * once per index. A drop only the reader knows gets a row from its `DropCreated`, its block
   * time as `createdAt`, inside the same `since` window.
   */
  async function listBoardDrops(since: number | null): Promise<BoardDropsResponse> {
    const all = await chainRows();
    if (all.length === 0) return inner.listBoardDrops(since);
    const answer = await inner.listBoardDrops(since);
    const { block } = await inner.getStatus();
    const above = all.filter((row) => row.blockNumber > block);
    if (above.length === 0) return answer;

    const out: { -readonly [K in keyof BoardDrop]: BoardDrop[K] }[] = answer.drops.map((d) => ({
      ...d,
      recipients: [...d.recipients],
      claimedIndexes: [...(d.claimedIndexes ?? [])],
    }));
    const byAddress = new Map(out.map((d) => [d.address.toLowerCase(), d]));

    for (const row of above) {
      if (row.eventName !== "DropCreated") continue;
      const address = String(lower(row.args["drop"]));
      if (byAddress.has(address)) continue;
      const createdAt = row.blockTime;
      if (since !== null && (createdAt === null || createdAt < since)) continue;
      const fresh = {
        address,
        creatorCommitment: String(row.args["creatorCommitment"]),
        createdAt: String(createdAt ?? 0),
        claimedFinalWei: "0",
        claimedCountFinal: 0,
        recipients: [] as string[],
        claimedIndexes: [] as number[],
      };
      out.push(fresh);
      byAddress.set(address, fresh);
    }

    for (const row of above) {
      if (row.eventName !== "Claimed" && row.eventName !== "HandleClaimed") continue;
      const drop = byAddress.get(row.address.toLowerCase());
      if (drop === undefined) continue;
      const indexes = drop.claimedIndexes ?? [];
      const index = Number(row.args["index"]);
      if (indexes.includes(index)) continue;
      drop.claimedIndexes = [...indexes, index].sort((x, y) => x - y);
      drop.claimedFinalWei = (big(drop.claimedFinalWei) + big(row.args["amount"])).toString();
      drop.claimedCountFinal += 1;
      const recipient = String(lower(row.args["recipient"]));
      if (!drop.recipients.some((r) => r.toLowerCase() === recipient)) {
        drop.recipients = [...drop.recipients, recipient];
      }
    }

    out.sort((x, y) => Number(y.createdAt) - Number(x.createdAt));
    return { drops: out, finality: "final" };
  }

  return {
    ...inner,
    listBoardDrops,
    async getDrop(address) {
      const rows = await rowsOf(address);
      if (rows.length === 0) return inner.getDrop(address);
      // The /status block first: the indexer's answer read after it covers at least that block.
      const { block } = await inner.getStatus();
      const answer = await inner.getDrop(address);
      const above = rows.filter((row) => row.blockNumber > block);
      if (above.length === 0) return answer;

      let base = asAnswer(answer);
      if (base === null) {
        const made = above.find((row) => row.eventName === "DropCreated");
        if (made === undefined) return answer;
        base = { drop: dropFromCreated(made, deps.chainId), claims: [], events: [] };
      }
      return apply(
        base,
        above.filter((row) => row.eventName !== "DropCreated"),
      );
    },
  };
}

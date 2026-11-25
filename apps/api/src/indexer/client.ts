/**
 * The client `apps/api` uses to reach the indexer.
 *
 * **Why this forwarder exists.** Local dev runs PGlite, and PGlite is single process: the indexer
 * owns its database directory and a second process cannot open it. So the queries live where the
 * data is, and `apps/api` serves the public routes by asking the indexer.
 *
 * **When it goes away.** On the server both processes talk to one Postgres, and `apps/api` queries
 * it directly. The route shapes are already the public shapes, so that swap does not change any
 * response.
 *
 * The indexer is trusted infrastructure on a private address, not a user. Its replies are still
 * passed through unchanged rather than re-parsed field by field: this is a forwarder, and adding a
 * second schema here would be a second place to update every time a column is added.
 */
export interface IndexerClient {
  listDrops(limit: number): Promise<unknown>;
  /** `null` means the indexer knows of no such drop. That is an answer, not a failure. */
  getDrop(address: string): Promise<unknown>;
  getStats(): Promise<unknown>;
  /**
   * Final, verified drops with their final claim totals and distinct recipients. The raw
   * material for `GET /api/boards`, grouped in the api because only the api knows which X id is
   * behind a commitment. `since` is unix seconds, `null` for all time.
   */
  listBoardDrops(since: number | null): Promise<BoardDropsResponse>;
  /** Every `native_waiting` row not swept, for owner alert 6. */
  listNativeWaiting(): Promise<NativeWaitingResponse>;
  isHealthy(): Promise<boolean>;
  /**
   * The newest block the indexer has and its time, unix seconds: Ponder's `GET /status`. For
   * owner alert 7. Anything but one chain with two whole numbers throws.
   */
  getStatus(): Promise<IndexerStatus>;
}

export interface IndexerStatus {
  readonly block: number;
  /** Unix seconds. */
  readonly time: number;
}

/** One row of `GET /board-drops` on the indexer. Amounts are wei as decimal strings. */
export interface BoardDrop {
  readonly address: string;
  /** Absent on an indexer row, which is always the EVM chain the indexer follows. */
  readonly chainKey?: string;
  readonly creatorCommitment: string;
  /** Unix seconds, as a string like every other chain number. */
  readonly createdAt: string;
  readonly claimedFinalWei: string;
  readonly claimedCountFinal: number;
  readonly recipients: readonly string[];
  /**
   * The merkle indexes of the final claims. A handle drop counts only through these, read
   * through `drop_handle_leaves` to the X ids behind them. The EVM indexer
   * sends them; until then an EVM handle drop counts zero. The Solana reader fills
   * them from the bitmap.
   */
  readonly claimedIndexes?: readonly number[];
}

/** One row of `GET /native-waiting`: ETH a refund address did not take, still in the drop. */
export interface NativeWaitingRow {
  readonly drop: string;
  readonly to: string;
  /** Wei, a decimal string. */
  readonly amount: string;
  readonly transactionHash: string;
}

export interface NativeWaitingResponse {
  readonly rows: readonly NativeWaitingRow[];
}

export interface BoardDropsResponse {
  readonly drops: readonly BoardDrop[];
  readonly finality: "final";
}

export class IndexerUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("indexer unavailable", cause === undefined ? undefined : { cause });
    this.name = "IndexerUnavailableError";
  }
}

export interface IndexerClientOptions {
  /** The indexer's origin, for example `http://localhost:42069`. */
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  /** A slow indexer must not hold an api request open forever. */
  readonly timeoutMs?: number;
}

export function createIndexerClient(options: IndexerClientOptions): IndexerClient {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const base = options.baseUrl.replace(/\/$/, "");

  async function get(path: string): Promise<Response> {
    try {
      return await doFetch(`${base}${path}`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: "application/json" },
      });
    } catch (error) {
      throw new IndexerUnavailableError(error);
    }
  }

  return {
    async listDrops(limit) {
      const response = await get(`/drops?limit=${String(limit)}`);
      if (!response.ok) throw new IndexerUnavailableError();
      return response.json();
    },

    async getDrop(address) {
      const response = await get(`/drops/${address}`);
      // A drop that does not exist is a normal answer, not an outage.
      if (response.status === 404) return null;
      if (!response.ok) throw new IndexerUnavailableError();
      return response.json();
    },

    async getStats() {
      const response = await get(`/stats`);
      if (!response.ok) throw new IndexerUnavailableError();
      return response.json();
    },

    async listBoardDrops(since) {
      const query = since === null ? "" : `?since=${String(since)}`;
      const response = await get(`/board-drops${query}`);
      if (!response.ok) throw new IndexerUnavailableError();
      // The indexer is ours and on a private address. Its shape is trusted like the others.
      return response.json() as Promise<BoardDropsResponse>;
    },

    async listNativeWaiting() {
      const response = await get("/native-waiting");
      if (!response.ok) throw new IndexerUnavailableError();
      return response.json() as Promise<NativeWaitingResponse>;
    },

    async isHealthy() {
      try {
        return (await get("/health")).ok;
      } catch {
        return false;
      }
    },

    async getStatus() {
      const response = await get("/status");
      if (!response.ok) throw new IndexerUnavailableError();
      // Ponder 0.17: `{ <chain name>: { id, block: { number, timestamp } } }`, one chain here.
      const chains = Object.values((await response.json()) as Record<string, unknown>);
      const block = (chains[0] as { block?: { number?: unknown; timestamp?: unknown } } | undefined)
        ?.block;
      const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
      if (chains.length !== 1 || !whole(block?.number) || !whole(block?.timestamp)) {
        throw new IndexerUnavailableError();
      }
      return { block: block.number, time: block.timestamp };
    },
  };
}

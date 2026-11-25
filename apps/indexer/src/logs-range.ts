/**
 * The eth_getLogs block range per registry chain, Ponder's `ethGetLogsBlockRange`. In Ponder
 * 0.17.10 each request covers at most this many blocks, and a refused range is not retried
 * smaller.
 *
 * The rule: a fixed range is at most half of the smallest block limit its
 * chain can apply.
 *
 * - `robinhood-testnet`: the public testnet RPC refuses more than 100,000 blocks per request.
 *   Ponder's own guess sent 100,001, the RPC refused it, and the indexer crashed about every 20
 *   minutes on the server. 50,000 is half the limit.
 * - `robinhood`: the public mainnet RPC allows 10,000,000 blocks with an address filter, but only
 *   30,000 without one, and at most 10,000 logs per answer. Ponder 0.17.10 asks the child drops of
 *   a factory by the event topics alone, with no address, once the factory has 1,000 children,
 *   so the 30,000 limit rules. 15,000 is half of it.
 *
 * With a fixed range Ponder does not retry a refused call and the indexer stops. The log then
 * shows the RPC's own text; the fix is a smaller value here, its own change, or a lower
 * `LOGS_BLOCK_RANGE`, `logsBlockRangeFor` below. A chain not listed
 * here gets `undefined`, and Ponder finds the range from the RPC's errors, as before.
 */
const RANGES: Readonly<Record<string, number>> = {
  "robinhood-testnet": 50_000,
  robinhood: 15_000,
};

export function ethGetLogsBlockRangeFor(chainKey: string): number | undefined {
  return RANGES[chainKey];
}

/** The lowest range the setting may ask for. */
export const MIN_LOGS_BLOCK_RANGE = 100;

/**
 * The range for the indexed chain: the fixed value above, or a lower one from
 * `LOGS_BLOCK_RANGE` for a provider that allows fewer blocks per call. A value
 * under 100, over the chain's fixed value, or for a chain without one stops the start.
 */
export function logsBlockRangeFor(
  chainKey: string,
  setting: number | undefined,
): number | undefined {
  const fixed = RANGES[chainKey];
  if (setting === undefined) return fixed;
  if (fixed === undefined) {
    throw new Error(
      `LOGS_BLOCK_RANGE is set, but chain "${chainKey}" has no fixed eth_getLogs range. ` +
        `Delete the line in apps/indexer/.env.local.`,
    );
  }
  if (setting < MIN_LOGS_BLOCK_RANGE || setting > fixed) {
    throw new Error(
      `LOGS_BLOCK_RANGE must be from ${String(MIN_LOGS_BLOCK_RANGE)} to ${String(fixed)} on ` +
        `"${chainKey}", got ${String(setting)}. Delete the line to use ${String(fixed)}.`,
    );
  }
  return setting;
}

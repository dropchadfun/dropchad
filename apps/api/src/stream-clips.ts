/**
 * Which voice clips go to a streamer's overlay.
 *
 * A clip goes to a streamer when all hold, checked here and never in the browser:
 * - it is `made`, made in the last 10 minutes, and not past its `delete_at`;
 * - the drop has a handle leaf for the streamer's X id; with several receivers, the streamer's
 *   part is the amount;
 * - that part, at the usd price frozen on the drop at activation, is at or above `minUsd`. No
 *   frozen price counts only when `minUsd` is 0. The usd number never leaves the api;
 * - the sender's handle is not on `blocked`, compared without case;
 * - the streamer has not marked it played.
 *
 * Nothing here logs: the text belongs to the sender.
 */
import { findChain } from "@dropchad/chains";
import { and, asc, eq, gt, isNull, notExists, or } from "drizzle-orm";

import { formatUnits } from "./chain/svm/adapter.js";
import type { Database } from "./db/client.js";
import {
  dropHandleLeaves,
  drops,
  profiles,
  streamOverlays,
  streamPlayed,
  voiceClips,
  xUsers,
  type VoiceWord,
} from "./db/schema.js";
import { tokenInfoOf, unitOfDrop } from "./drops/token-info.js";

/** The snapshot holds the clips made in this window. */
export const CLIP_WINDOW_MS = 10 * 60 * 1000;

/** One clip of the `voice` event and of the snapshot. */
export interface OverlayClip {
  readonly drop: string;
  readonly sender: string;
  readonly senderImageUrl: string | null;
  /** The streamer's leaf, in coins. */
  readonly amount: string;
  readonly coin: string;
  /** The token's logo link; `null` on a SOL or ETH drop, where the web shows the chain's coin. */
  readonly coinLogoUrl: string | null;
  readonly text: string;
  readonly words: readonly VoiceWord[];
}

/** A plain decimal, `12` or `12.5`, as an integer and its scale. `null` for anything else. */
function decimal(text: string): { readonly int: bigint; readonly scale: number } | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (match === null) return null;
  const whole = match[1] ?? "0";
  const frac = match[2] ?? "";
  return { int: BigInt(whole + frac), scale: frac.length };
}

/**
 * True when `leaf` base units at `priceUsd` per whole coin are worth at least `minUsd`. Exact, in
 * integers. `minUsd` 0 is always true; no price, or one that does not read, counts only then.
 */
export function atLeastUsd(
  leaf: bigint,
  decimals: number,
  priceUsd: string | null,
  minUsd: string,
): boolean {
  const min = decimal(minUsd);
  if (min === null) return false;
  if (min.int === 0n) return true;
  const price = priceUsd === null ? null : decimal(priceUsd);
  if (price === null) return false;
  // leaf * price / 10^(decimals + price.scale) >= min / 10^min.scale
  return (
    leaf * price.int * 10n ** BigInt(min.scale) >= min.int * 10n ** BigInt(decimals + price.scale)
  );
}

/** The chain's own coin; `ETH` and 18 when the key is unknown, as the drop routes. */
function coinOf(chainKey: string): { symbol: string; decimals: number } {
  const chain = findChain(chainKey);
  if (chain === undefined) return { symbol: "ETH", decimals: 18 };
  return { symbol: chain.nativeSymbol, decimals: chain.family === "svm" ? 9 : 18 };
}

/**
 * The clips for one streamer at `now`, oldest first: every one in the window, or only `drop`'s
 * when given, the live `voice` event.
 */
export async function clipsFor(
  db: Database,
  options: { readonly xUserId: string; readonly now: Date; readonly drop?: string },
): Promise<OverlayClip[]> {
  const { xUserId, now } = options;
  const [settings] = await db
    .select({ minUsd: streamOverlays.minUsd, blocked: streamOverlays.blocked })
    .from(streamOverlays)
    .where(eq(streamOverlays.xUserId, xUserId))
    .limit(1);
  const minUsd = settings?.minUsd ?? "0";
  const blocked = new Set((settings?.blocked ?? []).map((handle) => handle.toLowerCase()));

  const since = new Date(now.getTime() - CLIP_WINDOW_MS);
  const rows = await db
    .select({
      drop: voiceClips.dropAddress,
      text: voiceClips.text,
      words: voiceClips.words,
      leaf: dropHandleLeaves.amount,
      chainKey: drops.chainKey,
      asset: drops.asset,
      priceUsd: drops.priceUsd,
      tokenProgram: drops.tokenProgram,
      tokenDecimals: drops.tokenDecimals,
      tokenName: drops.tokenName,
      tokenSymbol: drops.tokenSymbol,
      tokenLaunchpad: drops.tokenLaunchpad,
      xHandle: xUsers.handle,
      xImage: xUsers.profileImageUrl,
      profileHandle: profiles.handle,
      profileImage: profiles.profileImageUrl,
    })
    .from(voiceClips)
    .innerJoin(drops, eq(drops.address, voiceClips.dropAddress))
    .innerJoin(
      dropHandleLeaves,
      and(
        eq(dropHandleLeaves.dropAddress, voiceClips.dropAddress),
        eq(dropHandleLeaves.xUserId, xUserId),
      ),
    )
    .innerJoin(profiles, eq(profiles.xUserId, drops.xUserId))
    .leftJoin(xUsers, eq(xUsers.xUserId, drops.xUserId))
    .where(
      and(
        eq(voiceClips.state, "made"),
        gt(voiceClips.madeAt, since),
        or(isNull(voiceClips.deleteAt), gt(voiceClips.deleteAt, now)),
        notExists(
          db
            .select({ drop: streamPlayed.dropAddress })
            .from(streamPlayed)
            .where(
              and(
                eq(streamPlayed.xUserId, xUserId),
                eq(streamPlayed.dropAddress, voiceClips.dropAddress),
              ),
            ),
        ),
        options.drop === undefined ? undefined : eq(voiceClips.dropAddress, options.drop),
      ),
    )
    .orderBy(asc(voiceClips.madeAt), asc(voiceClips.dropAddress), asc(dropHandleLeaves.leafIndex));

  // One row per leaf: a streamer on two leaves of one drop gets the sum.
  const byDrop = new Map<string, { row: (typeof rows)[number]; leaf: bigint }>();
  for (const row of rows) {
    const seen = byDrop.get(row.drop);
    if (seen === undefined) byDrop.set(row.drop, { row, leaf: BigInt(row.leaf) });
    else seen.leaf += BigInt(row.leaf);
  }

  const clips: OverlayClip[] = [];
  for (const { row, leaf } of byDrop.values()) {
    if (row.text === null || row.words === null) continue;
    const sender = row.xHandle ?? row.profileHandle;
    if (blocked.has(sender.toLowerCase())) continue;
    const unit = unitOfDrop(row, coinOf(row.chainKey));
    if (!atLeastUsd(leaf, unit.decimals, row.priceUsd, minUsd)) continue;
    clips.push({
      drop: row.drop,
      sender,
      senderImageUrl: row.xHandle === null ? row.profileImage : row.xImage,
      amount: formatUnits(leaf, unit.decimals),
      coin: unit.symbol,
      coinLogoUrl: tokenInfoOf(row)?.logoUrl ?? null,
      text: row.text,
      words: row.words,
    });
  }
  return clips;
}

/** Marks a clip played for this streamer. An unknown drop stores nothing. */
export async function markPlayed(
  db: Database,
  xUserId: string,
  drop: string,
  now: Date,
): Promise<void> {
  const [known] = await db
    .select({ address: drops.address })
    .from(drops)
    .where(eq(drops.address, drop))
    .limit(1);
  if (known === undefined) return;
  await db
    .insert(streamPlayed)
    .values({ xUserId, dropAddress: known.address, playedAt: now })
    .onConflictDoNothing();
}

/**
 * Build piece: migration `0032`, the tables `stream_overlays`
 * and `stream_played`. Every column is written and read back through drizzle, so the SQL and
 * `src/db/schema.ts` cannot drift apart. Fake hashes only.
 */
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { drops, profiles, streamOverlays, streamPlayed } from "../src/db/schema.js";

const DROP_ADDRESS = "0x00000000000000000000000000000000000d0000";
const HASH = (byte: string) => `0x${byte.repeat(32)}` as const;
const LINK_HASH = "a".repeat(64);

let handle: DatabaseHandle | undefined;

afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

/** Profile 1 sent a drop; profile 2 is the streamer, with no drop of its own. */
async function withDrop(): Promise<DatabaseHandle> {
  const opened = await openAndMigrate("memory://");
  await opened.db.insert(profiles).values([
    { xUserId: "1", handle: "a", displayName: "A", profileImageUrl: null },
    { xUserId: "2", handle: "streamer", displayName: "S", profileImageUrl: null },
  ]);
  await opened.db.insert(drops).values({
    address: DROP_ADDRESS,
    chainId: 46630,
    chainKey: "robinhood-testnet",
    xUserId: "1",
    nonce: 0n,
    creatorCommitment: HASH("11"),
    salt: HASH("22"),
    asset: "0x0000000000000000000000000000000000000000",
    merkleRoot: HASH("33"),
    manifestHash: HASH("44"),
    manifestJson: "{}",
    totalEntitlements: "1",
    feeAmount: "0",
    grossRequired: "1",
    leafCount: 1,
    refundRecipient: "0x000000000000000000000000000000000000dEaD",
    fundingDeadline: 1n,
    claimPeriod: 1,
    createTxHash: HASH("55"),
  });
  return opened;
}

/** Runs raw SQL and gives back the database error, or `undefined` when none. */
async function refusal(db: DatabaseHandle, sql: string): Promise<string | undefined> {
  try {
    await db.client.query(sql);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("migration 0032", () => {
  it("is applied and recorded", async () => {
    handle = await openAndMigrate("memory://");
    const ran = await handle.client.query<{ name: string }>(
      "SELECT name FROM _migrations WHERE name = '0032_stream_overlay.sql'",
    );
    expect(ran.rows).toHaveLength(1);
  });
});

describe("stream_overlays", () => {
  it("a new row has the defaults: no link, minUsd 0, no block list, qr off, not paused", async () => {
    handle = await withDrop();
    await handle.db.insert(streamOverlays).values({ xUserId: "2" });
    const [row] = await handle.db.select().from(streamOverlays);
    expect(row).toMatchObject({
      xUserId: "2",
      linkHash: null,
      minUsd: "0",
      blocked: [],
      qr: "off",
      paused: false,
    });
    expect(row?.createdAt).toBeInstanceOf(Date);
    expect(row?.updatedAt).toBeInstanceOf(Date);
  });

  it("round trips every column through drizzle", async () => {
    handle = await withDrop();
    const created = new Date("2026-11-21T10:00:00.000Z");
    const updated = new Date("2026-11-21T11:00:00.000Z");
    await handle.db.insert(streamOverlays).values({
      xUserId: "2",
      linkHash: LINK_HASH,
      minUsd: "12.5",
      blocked: ["spammer", "bad_guy"],
      qr: "bottom-right",
      paused: true,
      createdAt: created,
      updatedAt: updated,
    });
    const [row] = await handle.db.select().from(streamOverlays);
    expect(row).toEqual({
      xUserId: "2",
      linkHash: LINK_HASH,
      minUsd: "12.5",
      blocked: ["spammer", "bad_guy"],
      qr: "bottom-right",
      paused: true,
      createdAt: created,
      updatedAt: updated,
    });
  });

  it("qr is off or one of the four corners", async () => {
    handle = await withDrop();
    for (const qr of ["off", "top-left", "top-right", "bottom-left", "bottom-right"]) {
      await handle.db.delete(streamOverlays);
      expect(
        await refusal(handle, `INSERT INTO stream_overlays (x_user_id, qr) VALUES ('2', '${qr}')`),
        qr,
      ).toBeUndefined();
    }
    for (const qr of ["middle", "", "TOP-LEFT"]) {
      await handle.db.delete(streamOverlays);
      expect(
        await refusal(handle, `INSERT INTO stream_overlays (x_user_id, qr) VALUES ('2', '${qr}')`),
        qr,
      ).toMatch(/stream_overlays_qr_check/);
    }
  });

  it("min_usd is 0 to 10000", async () => {
    handle = await withDrop();
    for (const min of ["0", "10000", "0.01"]) {
      await handle.db.delete(streamOverlays);
      expect(
        await refusal(
          handle,
          `INSERT INTO stream_overlays (x_user_id, min_usd) VALUES ('2', ${min})`,
        ),
        min,
      ).toBeUndefined();
    }
    for (const min of ["-1", "-0.01", "10000.01", "NULL"]) {
      await handle.db.delete(streamOverlays);
      expect(
        await refusal(
          handle,
          `INSERT INTO stream_overlays (x_user_id, min_usd) VALUES ('2', ${min})`,
        ),
        min,
      ).toMatch(/stream_overlays_min_usd_check|null value/);
    }
  });

  it("a link hash belongs to one streamer only; many rows may have none", async () => {
    handle = await withDrop();
    await handle.db.insert(streamOverlays).values([{ xUserId: "1" }, { xUserId: "2" }]);
    await handle.db
      .update(streamOverlays)
      .set({ linkHash: LINK_HASH })
      .where(eq(streamOverlays.xUserId, "1"));
    expect(
      await refusal(
        handle,
        `UPDATE stream_overlays SET link_hash = '${LINK_HASH}' WHERE x_user_id = '2'`,
      ),
    ).toMatch(/unique|duplicate/i);
  });

  it("one row per X id, only for a profile we have, gone with the profile", async () => {
    handle = await withDrop();
    await handle.db.insert(streamOverlays).values({ xUserId: "2" });
    expect(await refusal(handle, "INSERT INTO stream_overlays (x_user_id) VALUES ('2')")).toMatch(
      /unique|duplicate/i,
    );
    expect(await refusal(handle, "INSERT INTO stream_overlays (x_user_id) VALUES ('999')")).toMatch(
      /foreign key/i,
    );
    await handle.db.delete(profiles).where(eq(profiles.xUserId, "2"));
    expect(await handle.db.select().from(streamOverlays)).toHaveLength(0);
  });
});

describe("stream_played", () => {
  it("round trips every column through drizzle", async () => {
    handle = await withDrop();
    const at = new Date("2026-11-21T10:05:00.000Z");
    await handle.db
      .insert(streamPlayed)
      .values({ xUserId: "2", dropAddress: DROP_ADDRESS, playedAt: at });
    expect(await handle.db.select().from(streamPlayed)).toEqual([
      { xUserId: "2", dropAddress: DROP_ADDRESS, playedAt: at },
    ]);
  });

  it("played_at defaults to now", async () => {
    handle = await withDrop();
    await handle.db.insert(streamPlayed).values({ xUserId: "2", dropAddress: DROP_ADDRESS });
    const [row] = await handle.db.select().from(streamPlayed);
    expect(row?.playedAt).toBeInstanceOf(Date);
  });

  it("one row per streamer and drop", async () => {
    handle = await withDrop();
    await handle.db.insert(streamPlayed).values({ xUserId: "2", dropAddress: DROP_ADDRESS });
    await handle.db.insert(streamPlayed).values({ xUserId: "1", dropAddress: DROP_ADDRESS });
    expect(
      await refusal(
        handle,
        `INSERT INTO stream_played (x_user_id, drop_address) VALUES ('2', '${DROP_ADDRESS}')`,
      ),
    ).toMatch(/unique|duplicate/i);
  });

  it("only for a drop we have, and gone with the drop", async () => {
    handle = await withDrop();
    expect(
      await refusal(
        handle,
        "INSERT INTO stream_played (x_user_id, drop_address) VALUES ('2', '0xnot-a-drop')",
      ),
    ).toMatch(/foreign key/i);
    await handle.db.insert(streamPlayed).values({ xUserId: "2", dropAddress: DROP_ADDRESS });
    await handle.db.delete(drops).where(eq(drops.address, DROP_ADDRESS));
    expect(await handle.db.select().from(streamPlayed)).toHaveLength(0);
  });

  it("gone with the streamer's profile", async () => {
    handle = await withDrop();
    await handle.db.insert(streamPlayed).values({ xUserId: "2", dropAddress: DROP_ADDRESS });
    await handle.db.delete(profiles).where(eq(profiles.xUserId, "2"));
    expect(await handle.db.select().from(streamPlayed)).toHaveLength(0);
  });
});

describe("no column name holds secret", () => {
  it("the overlay tables keep the hash as link_hash", async () => {
    handle = await openAndMigrate("memory://");
    const columns = await handle.client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name IN ('stream_overlays', 'stream_played')",
    );
    const names = columns.rows.map((r) => r.column_name);
    expect(names).toContain("link_hash");
    expect(names.filter((name) => name.includes("secret"))).toEqual([]);
  });
});

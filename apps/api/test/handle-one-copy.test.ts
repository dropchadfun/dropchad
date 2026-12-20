/**
 * One handle everywhere. A handle is stored twice:
 * `profiles.handle`, written at every sign in, and `x_users.handle`, written at every resolve
 * Each write also sets the other copy for the same X id, when that row exists. Neither
 * write creates the other row.
 */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSession } from "../src/auth/session.js";
import { openAndMigrate, type DatabaseHandle } from "../src/db/client.js";
import { profiles, xUsers } from "../src/db/schema.js";
import { resolveHandles } from "../src/x/resolver.js";

const T0 = new Date("2026-12-08T12:00:00.000Z");
const SECRET = "test-session-secret-0123456789abcdef";
const ID = "1500000000000000001";

/** A fake `GET /2/users/by` that knows one account. */
function fakeX(username: string): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify({ data: [{ id: ID, username, name: "sample" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
}

let db: DatabaseHandle;

beforeEach(async () => {
  db = await openAndMigrate("memory://");
});

afterEach(async () => {
  await db.close();
});

async function resolve(username: string, now = T0): Promise<void> {
  await resolveHandles({
    db: db.db,
    now,
    fetchImpl: fakeX(username),
    bearerToken: "test-bearer",
    maxHandles: 500,
    dailyMax: 1000,
    handles: [username],
  });
}

async function signIn(username: string, now = T0): Promise<void> {
  await createSession(db.db, {
    secret: SECRET,
    user: { id: ID, username, name: "sample", profileImageUrl: null },
    ttlSeconds: 3600,
    now,
  });
}

async function profileHandle(): Promise<string | undefined> {
  const rows = await db.db.select().from(profiles).where(eq(profiles.xUserId, ID));
  return rows[0]?.handle;
}

async function xUserHandle(): Promise<string | undefined> {
  const rows = await db.db.select().from(xUsers).where(eq(xUsers.xUserId, ID));
  return rows[0]?.handle;
}

describe("one handle copy", () => {
  it("a sign in sets the x_users copy too", async () => {
    await resolve("moon_fren");
    expect(await xUserHandle()).toBe("moon_fren");
    await signIn("Moon_Fren");
    expect(await profileHandle()).toBe("Moon_Fren");
    expect(await xUserHandle()).toBe("Moon_Fren");
  });

  it("a resolve sets the profile copy too", async () => {
    await signIn("moon_fren");
    await resolve("Moon_Fren");
    expect(await xUserHandle()).toBe("Moon_Fren");
    expect(await profileHandle()).toBe("Moon_Fren");
  });

  it("a sign in creates no x_users row", async () => {
    await signIn("Moon_Fren");
    expect(await xUserHandle()).toBeUndefined();
  });

  it("a resolve creates no profile", async () => {
    await resolve("Moon_Fren");
    expect(await profileHandle()).toBeUndefined();
  });
});

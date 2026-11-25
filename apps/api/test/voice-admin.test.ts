/**
 * Build piece V10: `DELETE /api/admin/voice/:address`, the fast
 * delete for one X id, `VOICE_ADMIN_X_ID`, with an X login in the last 10 minutes. Fake X ids.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { getAddress } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CSRF_HEADER } from "../src/auth/session.js";
import { loadConfig, redactedConfig } from "../src/config.js";
import { drops, profiles, voiceClips, type VoiceClipRow } from "../src/db/schema.js";
import { VOICE_ADMIN_FRESH_LOGIN_MS } from "../src/routes/voice-admin.js";
import { FAKE_AUDIO } from "./fake-voice-speaker.js";
import { cookieHeader, createHarness, login, TEST_ENV, type Harness } from "./harness.js";

const ADMIN = { id: "9000000001", username: "fakeadmin", name: "fake admin" };
const OTHER = { id: "9000000002", username: "fakeother", name: "fake other" };
const DROP = getAddress("0x00000000000000000000000000000000000d0000");
const TEXT = "gm chad fakeadminline";
const T0 = new Date("2026-11-19T10:00:00.000Z");
const MINUTE = 60_000;

let harness: Harness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

describe("VOICE_ADMIN_X_ID in config", () => {
  it("unset or empty means nobody, printed only as set or unset", () => {
    expect(loadConfig(TEST_ENV).VOICE_ADMIN_X_ID).toBeUndefined();
    expect(redactedConfig(loadConfig(TEST_ENV)).VOICE_ADMIN_X_ID).toBe("<unset>");
    const set = redactedConfig(loadConfig({ ...TEST_ENV, VOICE_ADMIN_X_ID: ADMIN.id }));
    expect(set.VOICE_ADMIN_X_ID).toBe("<set>");
    expect(JSON.stringify(set)).not.toContain(ADMIN.id);
  });

  it("takes 1 to 20 digits and stops the api at start for anything else", () => {
    expect(loadConfig({ ...TEST_ENV, VOICE_ADMIN_X_ID: "1" }).VOICE_ADMIN_X_ID).toBe("1");
    expect(loadConfig({ ...TEST_ENV, VOICE_ADMIN_X_ID: "9".repeat(20) }).VOICE_ADMIN_X_ID).toBe(
      "9".repeat(20),
    );
    for (const bad of ["abc", "12a", "9".repeat(21), " 123", "-1", "1.5"]) {
      expect(() => loadConfig({ ...TEST_ENV, VOICE_ADMIN_X_ID: bad })).toThrow(/VOICE_ADMIN_X_ID/);
    }
  });

  for (const path of [
    join(__dirname, "..", ".env.example"),
    join(__dirname, "..", "..", "..", ".env.example"),
  ]) {
    it(`${path.includes(join("apps", "api")) ? "apps/api/" : ""}.env.example names it, empty`, () => {
      expect(readFileSync(path, "utf8")).toMatch(/^VOICE_ADMIN_X_ID=$/m);
    });
  }
});

describe("DELETE /api/admin/voice/:address", () => {
  it("allows a login of at most 10 minutes", () => {
    expect(VOICE_ADMIN_FRESH_LOGIN_MS).toBe(10 * MINUTE);
  });

  async function setup(
    options: { as?: typeof ADMIN; adminId?: string | null; env?: Record<string, string> } = {},
  ) {
    const adminId = options.adminId === undefined ? ADMIN.id : options.adminId;
    harness = await createHarness({
      user: options.as ?? ADMIN,
      env: { ...(adminId === null ? {} : { VOICE_ADMIN_X_ID: adminId }), ...options.env },
    });
    harness.setNow(T0);
    const { jar } = await login(harness);
    const headers = { cookie: cookieHeader(jar), [CSRF_HEADER]: jar["dc_csrf"] ?? "" };
    const db = harness.handle.db;
    await db
      .insert(profiles)
      .values({ xUserId: "1", handle: "chad", displayName: "C", profileImageUrl: null })
      .onConflictDoNothing();
    await db.insert(drops).values({
      address: DROP.toLowerCase(),
      chainId: 46630,
      chainKey: "robinhood-testnet",
      xUserId: "1",
      nonce: 1n,
      creatorCommitment: `0x${"01".repeat(32)}`,
      salt: null,
      asset: "0x0000000000000000000000000000000000000000",
      merkleRoot: `0x${"11".repeat(32)}`,
      manifestHash: `0x${"22".repeat(32)}`,
      manifestJson: "{}",
      totalEntitlements: "1",
      feeAmount: "0",
      grossRequired: "1",
      leafCount: 1,
      refundRecipient: "0x000000000000000000000000000000000000dEaD",
      fundingDeadline: 1_900_000_000n,
      claimPeriod: 259_200,
      mode: "handle",
      state: "active",
      createTxHash: "0x01",
    });
    return { h: harness, headers };
  }

  async function addClip(h: Harness, extra: Partial<VoiceClipRow> = {}) {
    await h.handle.db.insert(voiceClips).values({
      dropAddress: DROP.toLowerCase(),
      chainKey: "robinhood-testnet",
      xId: "1",
      voiceKey: "robot",
      text: TEXT,
      state: "made",
      audio: FAKE_AUDIO,
      words: [{ w: "gm", s: 0, e: 100 }],
      tries: 1,
      madeAt: T0,
      deleteAt: new Date(T0.getTime() + 3 * 24 * 60 * MINUTE),
      ...extra,
    });
  }

  async function clip(h: Harness) {
    const [row] = await h.handle.db
      .select()
      .from(voiceClips)
      .where(eq(voiceClips.dropAddress, DROP.toLowerCase()));
    return row;
  }

  const remove = (h: Harness, headers: Record<string, string>, address: string = DROP) =>
    h.app.request(`/api/admin/voice/${address}`, { method: "DELETE", headers });

  it("the admin, fresh, removes a made clip at once: no text, audio or words", async () => {
    const { h, headers } = await setup();
    await addClip(h);
    const logs = vi.spyOn(console, "log").mockImplementation(() => undefined);
    h.setNow(new Date(T0.getTime() + 5 * MINUTE));
    const res = await remove(h, headers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: true });
    expect(await clip(h)).toMatchObject({ state: "removed", text: null, audio: null, words: null });
    const detail = (await (await h.app.request(`/api/drops/${DROP}`)).json()) as {
      ours: { data: { voice: unknown } };
    };
    expect(detail.ours.data.voice).toBeNull();
    expect((await h.app.request(`/api/drops/${DROP}/voice`)).status).toBe(404);

    const printed = logs.mock.calls.flat().map(String).join("\n");
    expect(printed).toContain(DROP.toLowerCase());
    expect(printed).not.toContain("fakeadminline");
    expect(printed).not.toContain(ADMIN.id);
  });

  it("removes a waiting, a failed and a deleted row too", async () => {
    for (const state of ["waiting", "failed", "deleted"] as const) {
      const { h, headers } = await setup();
      const gone = state === "deleted" ? { text: null } : {};
      await addClip(h, { state, audio: null, words: null, madeAt: null, ...gone });
      expect((await remove(h, headers)).status).toBe(200);
      expect(await clip(h)).toMatchObject({ state: "removed", text: null });
      await h.close();
      harness = undefined;
    }
  });

  it("no row, or a row already removed: nothing changes, still 200 { removed: true }", async () => {
    const { h, headers } = await setup();
    const none = await remove(h, headers);
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ removed: true });
    expect(await clip(h)).toBeUndefined();

    await addClip(h, { state: "removed", text: null, audio: null, words: null });
    const again = await remove(h, headers);
    expect(await again.json()).toEqual({ removed: true });
    expect((await clip(h))?.state).toBe("removed");
  });

  it("works while the switch is off", async () => {
    const { h, headers } = await setup({ env: { VOICE_DROPS: "off" } });
    await addClip(h);
    expect((await remove(h, headers)).status).toBe(200);
    expect((await clip(h))?.state).toBe("removed");
  });

  describe("404 not_found for anyone else, and the row stays", () => {
    async function expect404(h: Harness, headers: Record<string, string>) {
      const res = await remove(h, headers);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
      expect((await clip(h))?.state).toBe("made");
    }

    it("no session", async () => {
      const { h } = await setup();
      await addClip(h);
      await expect404(h, {});
    });

    it("another X id", async () => {
      const { h, headers } = await setup({ as: OTHER });
      await addClip(h);
      await expect404(h, headers);
    });

    it("another X id with a wrong CSRF pair is 404, not 403", async () => {
      const { h, headers } = await setup({ as: OTHER });
      await addClip(h);
      await expect404(h, { cookie: headers.cookie ?? "", [CSRF_HEADER]: "wrong" });
    });

    it("VOICE_ADMIN_X_ID unset: nobody, the would be admin too", async () => {
      const { h, headers } = await setup({ adminId: null });
      await addClip(h);
      await expect404(h, headers);
    });

    it("a login older than 10 minutes, and exactly 10 minutes still passes", async () => {
      const { h, headers } = await setup();
      await addClip(h);
      h.setNow(new Date(T0.getTime() + 10 * MINUTE + 1));
      await expect404(h, headers);
      h.setNow(new Date(T0.getTime() + 10 * MINUTE));
      expect((await remove(h, headers)).status).toBe(200);
    });
  });

  it("the admin with a missing or wrong CSRF pair: 403 csrf_failed, the row stays", async () => {
    const { h, headers } = await setup();
    await addClip(h);
    for (const bad of [{ cookie: headers.cookie ?? "" }, { ...headers, [CSRF_HEADER]: "wrong" }]) {
      const res = await remove(h, bad);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "csrf_failed" });
      expect((await clip(h))?.state).toBe("made");
    }
  });

  it("the admin with an address that is not a drop address: 400 invalid_address", async () => {
    const { h, headers } = await setup();
    const res = await remove(h, headers, "abc");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_address" });
  });
});

/**
 * The login return path is an allowlist. A receiver who
 * signs in from `/claim` lands back on `/claim`, and a stale login refreshed from one drop lands
 * back on that drop. A sender who signs in from `/create` lands back on `/create`, in multisend
 * mode when they came from it. Nothing else is kept: no open redirect.
 *
 * `next` is stored in the OAuth state row at start, so it cannot be swapped between start and
 * callback; the callback reads it only from that row.
 */
import { afterEach, describe, expect, it } from "vitest";

import { oauthStates } from "../src/db/schema.js";
import { addNextPathRule } from "../src/routes/auth.js";
import { cookieHeader, cookiesFrom, createHarness, type Harness } from "./harness.js";

const EVM_DROP = "0x00000000000000000000000000000000000d0b01";
const SOL_DROP = "9ArT5gUTfmD81oKeNL66RhcWrK9nuaoxuJV2wH7QT9Ra";

let harness: Harness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/** Start with `next`, then the callback; the `location` the browser is sent to at the end. */
async function loginWith(next: string | null, callbackExtra = ""): Promise<string> {
  const h = await createHarness();
  harness = h;
  const start = await h.app.request(
    next === null ? "/api/auth/x/start" : `/api/auth/x/start?next=${encodeURIComponent(next)}`,
  );
  expect(start.status).toBe(302);
  const jar = cookiesFrom(start);
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const callback = await h.app.request(
    `/api/auth/x/callback?code=auth-code-1&state=${encodeURIComponent(state)}${callbackExtra}`,
    { headers: { cookie: cookieHeader(jar) } },
  );
  expect(callback.status).toBe(302);
  return callback.headers.get("location") ?? "";
}

describe("the login comes back to /claim", () => {
  it("next=/claim lands on /claim", async () => {
    expect(await loginWith("/claim")).toBe("http://localhost:3000/claim?login=ok&x=revoked");
  });

  it("next=/claim?drop=<evm address> lands on that drop", async () => {
    expect(await loginWith(`/claim?drop=${EVM_DROP}`)).toBe(
      `http://localhost:3000/claim?drop=${EVM_DROP}&login=ok&x=revoked`,
    );
  });

  it("next=/claim?drop=<solana address> lands on that drop, case kept", async () => {
    expect(await loginWith(`/claim?drop=${SOL_DROP}`)).toBe(
      `http://localhost:3000/claim?drop=${SOL_DROP}&login=ok&x=revoked`,
    );
  });

  it("no next is the front page, as before", async () => {
    expect(await loginWith(null)).toBe("http://localhost:3000/?login=ok&x=revoked");
  });
});

describe("the login comes back to /create", () => {
  it("next=/create lands on /create", async () => {
    expect(await loginWith("/create")).toBe("http://localhost:3000/create?login=ok&x=revoked");
  });

  it("next=/create?mode=multisend lands on /create in multisend mode", async () => {
    expect(await loginWith("/create?mode=multisend")).toBe(
      "http://localhost:3000/create?mode=multisend&login=ok&x=revoked",
    );
  });
});

describe("the chat link prefill comes back", () => {
  it("next=/create?to=<handle>&voice=1 lands on /create with the prefill", async () => {
    expect(await loginWith("/create?to=alice&voice=1")).toBe(
      "http://localhost:3000/create?to=alice&voice=1&login=ok&x=revoked",
    );
    expect(await loginWith("/create?to=Al_ce99&voice=1")).toBe(
      "http://localhost:3000/create?to=Al_ce99&voice=1&login=ok&x=revoked",
    );
    expect(await loginWith("/create?to=abcdefghijklmno&voice=1")).toBe(
      "http://localhost:3000/create?to=abcdefghijklmno&voice=1&login=ok&x=revoked",
    );
  });

  const PLAIN = [
    "/create?to=",
    "/create?to=&voice=1",
    "/create?to=a-b&voice=1",
    "/create?to=al.ce&voice=1",
    "/create?to=@alice&voice=1",
    "/create?to=abcdefghijklmnop&voice=1",
    "/create?to=<b>&voice=1",
    "/create?to=//evil.example&voice=1",
    "/create?to=alice",
    "/create?to=alice&voice=0",
    "/create?to=alice&voice=1&x=1",
    "/create?to=alice&voice=1&next=//evil.example",
    "/create?to=alice&voice=1#x",
    "/create?to=alice&mode=multisend",
  ];
  for (const next of PLAIN) {
    it(`next=${JSON.stringify(next)} lands on plain /create`, async () => {
      expect(await loginWith(next)).toBe("http://localhost:3000/create?login=ok&x=revoked");
    });
  }

  const OUTSIDE = [
    "https://evil.example/create?to=alice&voice=1",
    "//evil.example/create?to=alice&voice=1",
    "/\\evil.example/create?to=alice&voice=1",
    "/created?to=alice&voice=1",
    "/create/?to=alice&voice=1",
  ];
  for (const next of OUTSIDE) {
    it(`next=${JSON.stringify(next)} is still refused, to /`, async () => {
      expect(await loginWith(next)).toBe("http://localhost:3000/?login=ok&x=revoked");
    });
  }
});

describe("the stream page and the report page come back", () => {
  it("next=/stream lands on /stream", async () => {
    expect(await loginWith("/stream")).toBe("http://localhost:3000/stream?login=ok&x=revoked");
  });

  it("next=/report lands on /report, with from when it is a site path written the page's way", async () => {
    expect(await loginWith("/report")).toBe("http://localhost:3000/report?login=ok&x=revoked");
    expect(await loginWith("/report?from=%2Fstream")).toBe(
      "http://localhost:3000/report?from=%2Fstream&login=ok&x=revoked",
    );
    expect(await loginWith("/report?from=%2Fd%2F0xabc")).toBe(
      "http://localhost:3000/report?from=%2Fd%2F0xabc&login=ok&x=revoked",
    );
  });

  const REPORT_ONLY = [
    "/report?",
    "/report?from=",
    "/report?from=stream",
    "/report?from=/stream",
    "/report?from=%2Fa%20b",
    "/report?from=%2Fa%3Fb",
    "/report?from=%2Fa%23b",
    "/report?from=%ZZ",
    `/report?from=%2F${"a".repeat(200)}`,
    "/report?from=%2Fstream&x=1",
    "/report?x=1",
    "/report?from=%2Fstream#x",
  ];
  for (const next of REPORT_ONLY) {
    it(`next=${JSON.stringify(next)} lands on plain /report`, async () => {
      expect(await loginWith(next)).toBe("http://localhost:3000/report?login=ok&x=revoked");
    });
  }

  const OUTSIDE = [
    "/stream?x=1",
    "/stream/",
    "/streams",
    "/reports",
    "/report/x",
    "//evil.example/report",
    "https://evil.example/stream",
  ];
  for (const next of OUTSIDE) {
    it(`next=${JSON.stringify(next)} is refused: the front page`, async () => {
      expect(await loginWith(next)).toBe("http://localhost:3000/?login=ok&x=revoked");
    });
  }
});

describe("anything else falls back to the front page", () => {
  const BAD = [
    "//evil.example/claim",
    "https://evil.example/claim",
    "/\\evil.example",
    "javascript:alert(1)",
    "/claimx",
    "/claim/",
    "/claim/../u/x",
    "/claim?drop=<script>",
    `/claim?drop=${EVM_DROP}&next=//evil.example`,
    `/claim?drop=${EVM_DROP}#x`,
    "/d/0x00000000000000000000000000000000000d0b01",
    "/created",
    "/create/",
    "/create#x",
    "/create?x=1",
    "/create?mode=drop",
    "/create?mode=MULTISEND",
    "/create?mode=multisend&next=//evil.example",
    "/create?mode=multisend#x",
    "/claim?drop=0x123",
    "",
  ];
  for (const bad of BAD) {
    it(`next=${JSON.stringify(bad)} goes to /`, async () => {
      expect(await loginWith(bad)).toBe("http://localhost:3000/?login=ok&x=revoked");
    });
  }
});

describe("a rule added by code at start", () => {
  it("keeps what the rule allows, and nothing once the rule is taken away", async () => {
    const remove = addNextPathRule((raw) => raw === "/extra/one");
    try {
      expect(await loginWith("/extra/one")).toBe(
        "http://localhost:3000/extra/one?login=ok&x=revoked",
      );
      expect(await loginWith("/extra/two")).toBe("http://localhost:3000/?login=ok&x=revoked");
    } finally {
      remove();
    }
    expect(await loginWith("/extra/one")).toBe("http://localhost:3000/?login=ok&x=revoked");
  });

  it("can never allow more than a plain path, even a rule that allows everything", async () => {
    const remove = addNextPathRule(() => true);
    try {
      for (const bad of [
        "//evil.example/x",
        "https://evil.example/x",
        "/extra/one?x=1",
        "/extra/one#x",
        "/extra/../claim",
        "/extra\\one",
        "extra/one",
        "/extra one",
        "",
      ]) {
        expect(await loginWith(bad)).toBe("http://localhost:3000/?login=ok&x=revoked");
      }
      expect(await loginWith("/extra/one")).toBe(
        "http://localhost:3000/extra/one?login=ok&x=revoked",
      );
    } finally {
      remove();
    }
  });
});

describe("next lives in the state row", () => {
  it("is written at start with the state, and a next on the callback is ignored", async () => {
    const h = await createHarness();
    harness = h;
    const start = await h.app.request("/api/auth/x/start?next=%2Fclaim");
    const rows = await h.deps.db.select().from(oauthStates);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.nextPath).toBe("/claim");

    const jar = cookiesFrom(start);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const callback = await h.app.request(
      `/api/auth/x/callback?code=auth-code-1&state=${encodeURIComponent(state)}&next=${encodeURIComponent("//evil.example")}`,
      { headers: { cookie: cookieHeader(jar) } },
    );
    expect(callback.headers.get("location")).toBe("http://localhost:3000/claim?login=ok&x=revoked");
  });

  it("a bad next is never written", async () => {
    const h = await createHarness();
    harness = h;
    await h.app.request(`/api/auth/x/start?next=${encodeURIComponent("//evil.example")}`);
    const rows = await h.deps.db.select().from(oauthStates);
    expect(rows[0]?.nextPath).toBeNull();
  });
});

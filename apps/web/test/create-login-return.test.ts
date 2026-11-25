/**
 * The X login from `/create` comes back to `/create`, in multisend mode when the
 * page was in it, and with the chat link prefill when the page has it item
 * 3. The api keeps exactly these three forms.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createLoginHref } from "@/components/create/form";

const SRC = join(import.meta.dirname, "..", "src");

describe("the sign in link on /create", () => {
  it("drop mode comes back to /create", () => {
    expect(createLoginHref("drop")).toBe("/api/auth/x/start?next=%2Fcreate");
  });

  it("multisend mode comes back to /create?mode=multisend", () => {
    expect(createLoginHref("multisend")).toBe(
      "/api/auth/x/start?next=%2Fcreate%3Fmode%3Dmultisend",
    );
  });

  it("the signed out screen uses it with the page mode and the prefill", () => {
    const page = readFileSync(join(SRC, "components", "create", "CreateDrop.tsx"), "utf8");
    expect(page).toContain("href={createLoginHref(mode, prefill)}");
    expect(page).not.toContain('href="/api/auth/x/start"');
  });
});

describe("the chat link prefill", () => {
  it("a handle and voice comes back to /create?to=<handle>&voice=1", () => {
    expect(createLoginHref("drop", { handle: "alice", openVoice: true })).toBe(
      "/api/auth/x/start?next=%2Fcreate%3Fto%3Dalice%26voice%3D1",
    );
    expect(createLoginHref("drop", { handle: "Al_ce99", openVoice: true })).toBe(
      "/api/auth/x/start?next=%2Fcreate%3Fto%3DAl_ce99%26voice%3D1",
    );
  });

  it("not both: /create as before", () => {
    const plain = "/api/auth/x/start?next=%2Fcreate";
    expect(createLoginHref("drop", { handle: "alice", openVoice: false })).toBe(plain);
    expect(createLoginHref("drop", { handle: null, openVoice: true })).toBe(plain);
    expect(createLoginHref("drop", { handle: null, openVoice: false })).toBe(plain);
    expect(createLoginHref("drop", undefined)).toBe(plain);
  });

  it("a handle outside the X shape is never sent", () => {
    const plain = "/api/auth/x/start?next=%2Fcreate";
    for (const handle of ["a-b", "abcdefghijklmnop", "", "x&next=//evil.example"]) {
      expect(createLoginHref("drop", { handle, openVoice: true }), handle).toBe(plain);
    }
  });

  it("multisend mode keeps its own return, never the prefill", () => {
    expect(createLoginHref("multisend", { handle: "alice", openVoice: true })).toBe(
      "/api/auth/x/start?next=%2Fcreate%3Fmode%3Dmultisend",
    );
  });
});

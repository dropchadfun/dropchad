/**
 * The chat link `/@<handle>` and the create page prefill, build
 * piece. The redirects are read from `next.config.ts` and matched with Next's own matcher;
 * the prefill is pure functions in `form.ts`. Fake voices only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination";
import { describe, expect, it } from "vitest";

import {
  initialForm,
  prefillFromSearch,
  reduceForm,
  type CreatePrefill,
} from "@/components/create/form";
import { chainPills } from "@/lib/chains";

import nextConfig from "../next.config";

const SRC = join(__dirname, "..", "src");
const pills = chainPills({ testnetSite: true });
const VOICES = [
  { key: "robot", name: "the robot" },
  { key: "baby", name: "baby" },
];

interface Redirect {
  source: string;
  destination: string;
  permanent: boolean;
}

async function redirects(): Promise<Redirect[]> {
  const list = await nextConfig.redirects?.();
  return (list ?? []) as Redirect[];
}

/** Where Next sends a path: the first redirect whose source matches, as Next tries them. */
async function follow(path: string, query: Record<string, string> = {}) {
  for (const rule of await redirects()) {
    const params = getPathMatch(rule.source, { removeUnnamedParams: true, strict: true })(path);
    if (params === false) continue;
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: false,
      destination: rule.destination,
      params,
      query,
    });
    return { pathname: parsedDestination.pathname, query: parsedDestination.query, rule };
  }
  return null;
}

describe("the chat link redirect", () => {
  it("two redirects in next.config.ts, both 307, the handle one first", async () => {
    const list = await redirects();
    expect(list.map((rule) => rule.source)).toEqual([
      "/@:handle([A-Za-z0-9_]{1,15})",
      "/@:rest(.*)",
    ]);
    expect(list.map((rule) => rule.destination)).toEqual(["/create?to=:handle&voice=1", "/create"]);
    expect(list.every((rule) => !rule.permanent)).toBe(true);
  });

  it("a handle goes to /create with to and voice=1", async () => {
    expect(await follow("/@alice")).toMatchObject({
      pathname: "/create",
      query: { to: "alice", voice: "1" },
    });
    expect(await follow("/@Al_ce99")).toMatchObject({ query: { to: "Al_ce99", voice: "1" } });
    expect(await follow("/@abcdefghijklmno")).toMatchObject({ query: { to: "abcdefghijklmno" } });
  });

  it("the handle in the path wins over a to in the query", async () => {
    expect(await follow("/@alice", { to: "bob" })).toMatchObject({ query: { to: "alice" } });
  });

  it("any other /@ path goes to /create with no to", async () => {
    for (const path of ["/@", "/@a-b", "/@abcdefghijklmnop", "/@alice/x", "/@al.ce"]) {
      const out = await follow(path);
      expect(out?.pathname, path).toBe("/create");
      expect(out?.query.to, path).toBeUndefined();
      expect(out?.query.voice, path).toBeUndefined();
    }
  });

  it("no other path is redirected", async () => {
    for (const path of ["/", "/create", "/u/alice", "/alice", "/api/@x"]) {
      expect(await follow(path), path).toBeNull();
    }
  });

  it("no page folder starts with @, it would be a parallel route slot", () => {
    const folders = readdirSync(join(SRC, "app"), { recursive: true, encoding: "utf8" });
    expect(
      folders.filter((name) => name.split(/[\\/]/).some((part) => part.startsWith("@"))),
    ).toEqual([]);
  });
});

describe("the prefill from the search", () => {
  it("a handle and voice=1", () => {
    expect(prefillFromSearch("alice", "1")).toEqual({ handle: "alice", openVoice: true });
  });

  it("a handle only", () => {
    expect(prefillFromSearch("alice", undefined)).toEqual({ handle: "alice", openVoice: false });
  });

  it("a to outside the handle shape is left out", () => {
    for (const to of ["", "@alice", "a-b", "abcdefghijklmnop", "al ce", "<b>", "x.com/alice"]) {
      expect(prefillFromSearch(to, "1").handle, to).toBeNull();
    }
    expect(prefillFromSearch(undefined, undefined)).toEqual({ handle: null, openVoice: false });
  });

  it("only voice=1 opens the voice", () => {
    for (const voice of ["0", "true", "", "yes"]) {
      expect(prefillFromSearch("alice", voice).openVoice, voice).toBe(false);
    }
  });

  it("a repeated value: the first one", () => {
    expect(prefillFromSearch(["alice", "bob"], ["1", "0"])).toEqual({
      handle: "alice",
      openVoice: true,
    });
  });
});

describe("the create form with the prefill", () => {
  const prefill: CreatePrefill = { handle: "alice", openVoice: true };

  it("drop mode with the handle as the one receiver, no amount", () => {
    const form = initialForm(pills, "drop", false, prefill);
    expect(form.mode).toBe("drop");
    expect(form.handleText).toBe("@alice ");
    expect(form.text).toBe("");
  });

  it("a handle opens drop mode, also from a multisend search", () => {
    expect(initialForm(pills, "multisend", false, prefill).mode).toBe("drop");
  });

  it("no handle: the page as before", () => {
    const before = initialForm(pills, "drop", false);
    expect(initialForm(pills, "drop", false, { handle: null, openVoice: true })).toEqual(before);
    expect(initialForm(pills, "multisend", false, { handle: null, openVoice: false }).mode).toBe(
      "multisend",
    );
  });

  it("the voice list arrives: the field opens with the first voice picked", () => {
    const form = reduceForm(initialForm(pills, "drop", false, prefill), {
      type: "openFirstVoice",
      voices: VOICES,
    });
    expect(form.voice).toEqual({ key: "robot", text: "" });
  });

  it("no voices: the receiver only, the field stays closed", () => {
    const form = reduceForm(initialForm(pills, "drop", false, prefill), {
      type: "openFirstVoice",
      voices: [],
    });
    expect(form.voice).toBeNull();
    expect(form.handleText).toBe("@alice ");
  });

  it("never over a voice already open, never on a multisend", () => {
    const open = reduceForm(initialForm(pills, "drop", false, prefill), {
      type: "voice",
      value: { key: "baby", text: "gm" },
    });
    expect(reduceForm(open, { type: "openFirstVoice", voices: VOICES }).voice).toEqual({
      key: "baby",
      text: "gm",
    });
    const multisend = initialForm(pills, "multisend", false);
    expect(reduceForm(multisend, { type: "openFirstVoice", voices: VOICES }).voice).toBeNull();
  });
});

describe("the wiring", () => {
  it("the page reads to and voice and passes the prefill", () => {
    const page = readFileSync(join(SRC, "app", "create", "page.tsx"), "utf8");
    expect(page).toMatch(/prefillFromSearch\(to, voice\)/);
    expect(page).toMatch(/prefill=\{prefill\}/);
  });

  it("the create page opens the first voice only when the prefill asks", () => {
    const create = readFileSync(join(SRC, "components", "create", "CreateDrop.tsx"), "utf8");
    expect(create).toMatch(/initialForm\(start, initialMode, !TESTNET_ONLY, prefill\)/);
    expect(create).toMatch(/const openVoice = prefill\?\.openVoice === true;/);
    expect(create).toMatch(
      /if \(openVoice\) dispatch\(\{ type: "openFirstVoice", voices: list \}\)/,
    );
  });
});

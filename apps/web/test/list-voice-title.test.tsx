/**
 * A voice icon and short titles in the drop rows. The drop rows (the
 * front page lists and the profile drops list) and the profile received rows show the lucide
 * `Volume2` icon after the title when the api says `hasVoice`; only an icon, no button, no
 * audio. A title over 30 characters shows its first 30 characters and `…`, the full title in
 * the row's `title` attribute. The drop page keeps the full title.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DropRows } from "@/components/drops/DropRows";
import { fromListEntry, fromOwnCard, type DropCardData } from "@/components/drops/drop-card-data";
import { LIST_TITLE_MAX, listTitle } from "@/components/drops/drop-lines";
import { ReceivedRows } from "@/components/profile/ReceivedRows";
import type { DropListEntry, OwnDropCard, Profile, ReceivedItem } from "@/lib/api";

const SRC = join(__dirname, "..", "src");
const read = (path: string): string => readFileSync(join(SRC, path), "utf8");

const person: Profile = {
  xUserId: "1",
  handle: "samplechad",
  displayName: "Sample",
  profileImageUrl: null,
  kind: "chad",
  tags: ["dev"],
  tagLockedUntil: null,
  badges: [],
};

const LONG = "gm chads this is a very long drop title for everyone";

const card = (extra: Partial<DropCardData> = {}): DropCardData => ({
  address: "0x1111111111111111111111111111111111110001",
  chainId: 46630,
  title: "gm",
  creator: person,
  chip: "LIVE",
  amountWei: "300000000000000",
  receivers: 3,
  claimed: 1,
  createdAt: 1_700_000_000,
  ...extra,
});

const item = (extra: Partial<ReceivedItem> = {}): ReceivedItem => ({
  address: "So1anaDrop1111111111111111111111111111111111",
  chainKey: "solana-devnet",
  title: "gm drop",
  createdAt: "2026-10-12T10:00:00.000Z",
  amount: "100000000",
  token: null,
  sender: person,
  ...extra,
});

const dropRows = (rows: DropCardData[]) => renderToStaticMarkup(<DropRows rows={rows} />);
const receivedRows = (items: ReceivedItem[]) =>
  renderToStaticMarkup(<ReceivedRows received={{ available: true, items }} />);

/** The voice icon's own mark; lucide adds no class of its own. */
const ICON = "data-voice-mark";

describe("listTitle", () => {
  it("30 characters or fewer stay as they are", () => {
    expect(LIST_TITLE_MAX).toBe(30);
    expect(listTitle("gm")).toBe("gm");
    const thirty = "a".repeat(30);
    expect(listTitle(thirty)).toBe(thirty);
  });

  it("over 30: the first 30 characters, then …", () => {
    expect(listTitle("a".repeat(31))).toBe(`${"a".repeat(30)}…`);
    expect(listTitle(LONG)).toBe("gm chads this is a very long d…");
  });

  it("white space at the cut end is trimmed before …", () => {
    expect(listTitle(`${"a".repeat(29)}  bcd`)).toBe(`${"a".repeat(29)}…`);
  });

  it("an emoji is one character and never cut in half", () => {
    const family = "👨‍👩‍👧";
    expect(listTitle(family.repeat(30))).toBe(family.repeat(30));
    expect(listTitle(family.repeat(31))).toBe(`${family.repeat(30)}…`);
    expect(listTitle(`${"a".repeat(29)}${family}b`)).toBe(`${"a".repeat(29)}${family}…`);
  });
});

describe("the short title in the rows", () => {
  it("a drop row shows the short title, the full one in title", () => {
    const html = dropRows([card({ title: LONG })]);
    expect(html).toContain("gm chads this is a very long d…");
    expect(html).toContain(`title="${LONG}"`);
  });

  it("a received row shows the short title, the full one in title", () => {
    const html = receivedRows([item({ title: LONG })]);
    expect(html).toContain("gm chads this is a very long d…");
    expect(html).toContain(`title="${LONG}"`);
  });

  it("the drop page headline keeps the full title", () => {
    expect(read("components/drops/AfterView.tsx")).not.toContain("listTitle");
  });
});

describe("the voice icon", () => {
  it("a drop row with hasVoice shows the icon after the title, with the hidden text", () => {
    const html = dropRows([card({ hasVoice: true })]);
    expect(html).toContain(ICON);
    expect(html).toContain("voice message");
    expect(html.indexOf(">gm<")).toBeLessThan(html.indexOf(ICON));
  });

  it("a received row with hasVoice shows the icon", () => {
    const html = receivedRows([item({ hasVoice: true })]);
    expect(html).toContain(ICON);
    expect(html).toContain("voice message");
  });

  it("no icon without hasVoice, or with it false", () => {
    for (const html of [
      dropRows([card()]),
      dropRows([card({ hasVoice: false })]),
      receivedRows([item()]),
      receivedRows([item({ hasVoice: false })]),
    ]) {
      expect(html).not.toContain(ICON);
      expect(html).not.toContain("voice message");
    }
  });

  it("only an icon: no button, no audio, no focus stop, the row still one link", () => {
    for (const html of [
      dropRows([card({ hasVoice: true })]),
      receivedRows([item({ hasVoice: true })]),
    ]) {
      expect(html).not.toContain("<button");
      expect(html).not.toContain("<audio");
      expect(html).not.toContain("tabindex");
      expect(html.match(/<a /g)).toHaveLength(1);
    }
  });

  it("the lucide Volume2 icon, 16px, stroke 2, dim; it never shrinks, the title cuts first", () => {
    const src = read("components/drops/VoiceMark.tsx");
    expect(src).toContain('import { Volume2 } from "lucide-react"');
    expect(src).toContain("size={16}");
    expect(src).toContain("strokeWidth={2}");
    expect(src).toContain("text-chad-text-dim");
    expect(src).toContain("shrink-0");
  });

  it("no list reads the voice route", () => {
    for (const path of [
      "components/drops/DropRows.tsx",
      "components/profile/ReceivedRows.tsx",
      "components/drops/VoiceMark.tsx",
    ]) {
      const src = read(path);
      expect(src).not.toContain("/voice");
      expect(src).not.toContain("Audio(");
    }
  });
});

describe("hasVoice from the api", () => {
  const own = (hasVoice?: boolean): OwnDropCard => ({
    address: "0x1111111111111111111111111111111111110001",
    chainId: 46630,
    asset: "0x0000000000000000000000000000000000000000",
    token: null,
    title: "gm",
    state: "active",
    mode: "handle",
    totalEntitlementsWei: "1",
    leafCount: 1,
    paidCount: 0,
    failedIndexes: [],
    createTxHash: "0x01",
    activateTxHash: null,
    lastTxHash: null,
    fundingDeadline: "1900000000",
    createdAt: "2026-11-20T10:00:00.000Z",
    creator: person,
    ...(hasVoice === undefined ? {} : { hasVoice }),
  });

  it("the profile wall card carries it, an older api without it is false", () => {
    expect(fromOwnCard(own(true)).hasVoice).toBe(true);
    expect(fromOwnCard(own(false)).hasVoice).toBe(false);
    expect(fromOwnCard(own()).hasVoice).toBe(false);
  });

  it("the front page list entry carries it from our side", () => {
    const entry = (dropchad: OwnDropCard | null) =>
      ({
        address: "0x1111111111111111111111111111111111110001",
        chainId: 46630,
        status: "Active",
        totalEntitlements: "1",
        leafCount: 1,
        claimedCount: 0,
        createdAt: "1700000000",
        dropchad,
      }) as unknown as DropListEntry;
    expect(fromListEntry(entry(own(true))).hasVoice).toBe(true);
    expect(fromListEntry(entry(own())).hasVoice).toBe(false);
    expect(fromListEntry(entry(null)).hasVoice).toBe(false);
  });
});

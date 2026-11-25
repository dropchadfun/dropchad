/**
 * Build piece V3: the text rules, the word list match, links
 * and wallet addresses. Pure functions. Fake words only: no real word of any list is in the repo.
 */
import { describe, expect, it } from "vitest";

import {
  VOICE_TEXT_MAX,
  hasLinkOrAddress,
  normalizeVoiceText,
  parseWordList,
  voiceTextRefused,
  wordListHit,
} from "../src/voice-text.js";

const LIST = parseWordList("fakebadword\nfakeslime\nfake bad phrase\n");

describe("the text rules", () => {
  it("trims and keeps the text", () => {
    expect(normalizeVoiceText("  gm chad  ")).toBe("gm chad");
  });

  it("normalizes to NFC", () => {
    expect(normalizeVoiceText("cafe\u0301")).toBe("caf\u00e9");
  });

  it("takes 1 to 150 characters, counted as code points", () => {
    expect(VOICE_TEXT_MAX).toBe(150);
    expect(normalizeVoiceText("a")).toBe("a");
    expect(normalizeVoiceText("a".repeat(150))).toBe("a".repeat(150));
    expect(normalizeVoiceText("a".repeat(151))).toBeNull();
    expect(normalizeVoiceText("🤌".repeat(150))).toBe("🤌".repeat(150));
    expect(normalizeVoiceText("🤌".repeat(151))).toBeNull();
  });

  it("counts after the trim", () => {
    expect(normalizeVoiceText(`  ${"a".repeat(150)}  `)).toBe("a".repeat(150));
  });

  it("refuses an empty text or only spaces", () => {
    expect(normalizeVoiceText("")).toBeNull();
    expect(normalizeVoiceText("    ")).toBeNull();
  });

  it("refuses line breaks and control characters", () => {
    for (const bad of [
      "gm\nchad",
      "gm\rchad",
      "gm\tchad",
      "gm\u2028chad",
      "gm\u2029chad",
      "gm\u0007",
    ]) {
      expect(normalizeVoiceText(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("refuses anything that is not a string", () => {
    for (const bad of [undefined, null, 5, ["gm"], { text: "gm" }]) {
      expect(normalizeVoiceText(bad)).toBeNull();
    }
  });
});

describe("small letters", () => {
  it("every letter becomes its small letter, so SOL is read as a word", () => {
    expect(normalizeVoiceText("Send SOL Now")).toBe("send sol now");
    expect(normalizeVoiceText("GM CHAD 🤌 100%")).toBe("gm chad 🤌 100%");
  });

  it("not tied to a language, then NFC", () => {
    expect(normalizeVoiceText("ÉCOLE")).toBe("école");
    expect(normalizeVoiceText("ÉCOLE")).toBe("école");
    expect(normalizeVoiceText("ISTANBUL")).toBe("istanbul");
  });

  it("the 150 rule counts the small text", () => {
    // `İ` becomes `i` and a combining dot: two code points.
    expect(normalizeVoiceText("İ".repeat(75))).toBe("i̇".repeat(75));
    expect(normalizeVoiceText("İ".repeat(76))).toBeNull();
  });

  it("a base58 address with L in it is still refused after the small letters", () => {
    const address = "9ZzFrU2vi9rThzBAF1CbL3Ra768f7mMYbSZJcJuSpE6i";
    const small = normalizeVoiceText(`send to ${address}`);
    expect(small).toBe(`send to ${address.toLowerCase()}`);
    expect(hasLinkOrAddress(small ?? "")).toBe(true);
    expect(voiceTextRefused(small ?? "", LIST)).toBe(true);
  });

  it("the address rule is a run of 32 to 44 of 1 to 9 and a to z on the small text", () => {
    expect(hasLinkOrAddress("a".repeat(32))).toBe(true);
    expect(hasLinkOrAddress("l".repeat(32))).toBe(true);
    expect(hasLinkOrAddress("a".repeat(31))).toBe(false);
    expect(hasLinkOrAddress("gm chad this is a long but normal line of words")).toBe(false);
  });
});

describe("the word list file", () => {
  it("is one word or phrase a line; blank lines and CRLF line ends are fine", () => {
    const list = parseWordList("fakebadword\r\n\r\n  fake bad phrase  \n\n");
    expect(list.size).toBe(2);
    expect(wordListHit("fakebadword", list)).toBe(true);
    expect(wordListHit("fake bad phrase", list)).toBe(true);
  });

  it("an empty file is an empty list that never hits", () => {
    const list = parseWordList("");
    expect(list.size).toBe(0);
    expect(wordListHit("anything at all", list)).toBe(false);
  });

  it("puts each entry through the same steps", () => {
    const list = parseWordList("F4KE-BAAD-W0RD\n");
    expect(wordListHit("fakebadword", list)).toBe(true);
  });

  it("skips an entry that is only signs", () => {
    expect(parseWordList("...\n---\n").size).toBe(0);
  });
});

describe("the word list match", () => {
  const hits: Record<string, string> = {
    "the word itself": "you fakebadword",
    "capital letters": "you FakeBadWord",
    "full width letters": "you ｆａｋｅｂａｄｗｏｒｄ",
    accents: "you fäkébädwörd",
    "repeated letters": "you faaakebaaadwoooord",
    "0, 3 and 4 as letters": "you f4k3b4dw0rd",
    "1 and 5 as letters": "you f4ke5l1me",
    "@ and $ as letters": "you f@ke$lime",
    "extra spaces and signs around it": "you   ...fakebadword!!!   ok",
    "2 words written apart": "you fake badword",
    "3 words written apart": "you fake   bad word",
    "3 words with signs between": "you fake.bad-word",
    "single letters with spaces": "you f a k e b a d w o r d",
    "single letters with dots": "you f.a.k.e.b.a.d.w.o.r.d",
    "single letters with dashes": "you f-a-k-e-b-a-d-w-o-r-d",
    "a zero width space inside": "you fake\u200bbadword",
    "a plural s": "you fakebadwords",
    "a plural es": "you fakebadwordes",
    "a phrase": "this is a fake bad phrase",
    "a phrase in capitals with extra spaces": "this is a FAKE   BAD  PHRASE",
  };
  for (const [trick, text] of Object.entries(hits)) {
    it(`catches ${trick}`, () => {
      expect(wordListHit(text, LIST)).toBe(true);
    });
  }

  const misses: Record<string, string> = {
    "a clean text": "gm chad, this drop is for you",
    "a phrase in another order": "fake phrase bad",
    "part of a phrase": "a fake bad day",
    "the entry hidden inside a longer word, not caught on purpose": "xfakebadwordx",
    "4 parts written apart, not caught": "fa ke bad word",
    "look alike letters from another alphabet, not caught": "f\u0430kebadword",
    "7 as a letter, not caught": "fakesl7me",
  };
  for (const [what, text] of Object.entries(misses)) {
    it(`does not hit ${what}`, () => {
      expect(wordListHit(text, LIST)).toBe(false);
    });
  }
});

describe("no links and no wallet addresses", () => {
  const refused: Record<string, string> = {
    "://": "see https://fake.invalid",
    "://, in capitals": "see HTTP://FAKE",
    "www.": "see www.fake",
    "www., in capitals": "see WWW.Fake",
    "www., full width": "see ｗｗｗ．fake",
    "a word with a dot and 2 letters": "go to fakesite.io",
    "a word with a dot and more letters": "go to fakesite.com now",
    "0x and 40 hex digits": `send to 0x${"aB".repeat(20)}`,
    "a run of 32 base58 characters": `send to ${"A1b2C3d4".repeat(4)}`,
    "a run of 44 base58 characters": "send to CVDFLCAjXhVWiPXH9nTCTpCgVzmDVoiPzNJYuccr1dqB",
  };
  for (const [what, text] of Object.entries(refused)) {
    it(`refuses ${what}`, () => {
      expect(hasLinkOrAddress(text)).toBe(true);
    });
  }

  const allowed: Record<string, string> = {
    "a dot at the end of a sentence": "gm chad. this drop is for you.",
    "e.g.": "e.g. a drop",
    "a number with a dot": "pi is 3.14",
    "single letters with dots": "f.a.k.e",
    "0x and 39 hex digits": `0x${"0".repeat(39)}`,
    "a run of 31 base58 characters": "A1b2C3d4".repeat(4).slice(0, 31),
  };
  for (const [what, text] of Object.entries(allowed)) {
    it(`allows ${what}`, () => {
      expect(hasLinkOrAddress(text)).toBe(false);
    });
  }
});

describe("voiceTextRefused", () => {
  it("refuses a word list hit, a link or an address, and nothing else", () => {
    expect(voiceTextRefused("you fakebadword", LIST)).toBe(true);
    expect(voiceTextRefused("see www.fake", LIST)).toBe(true);
    expect(voiceTextRefused(`0x${"1".repeat(40)}`, LIST)).toBe(true);
    expect(voiceTextRefused("gm chad, this drop is for you", LIST)).toBe(false);
  });
});

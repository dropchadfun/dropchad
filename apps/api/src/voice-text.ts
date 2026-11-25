/**
 * The voice text rules. Pure functions, no I/O.
 *
 * - `normalizeVoiceText`: the shape of the text. `null` means `400 invalid_body`.
 * - `wordListHit` and `hasLinkOrAddress`: the word and link check, before any ElevenLabs call. A hit means
 *   `400 voice_text_refused`.
 */

export const VOICE_TEXT_MAX = 150;

/** Line breaks and control characters, refused in a voice text. */
const BREAK_OR_CONTROL = /[\p{Cc}\u2028\u2029]/u;

/**
 * Item 3: every letter its small letter, Unicode lower case not tied to any language, so
 * `SOL` is read as a word. The web does the same as you type.
 */
export function smallLetters(text: string): string {
  return text.toLowerCase();
}

/**
 * Item 3: trimmed, small letters, NFC, 1 to 150 code points counted on that text, no
 * line breaks and no control characters. Anything else, a value that is not a string included,
 * is `null`.
 */
export function normalizeVoiceText(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const text = smallLetters(raw.trim()).normalize("NFC");
  const length = [...text].length;
  if (length < 1 || length > VOICE_TEXT_MAX || BREAK_OR_CONTROL.test(text)) {
    return null;
  }
  return text;
}

/** The look alike signs of the word check. */
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "@": "a",
  $: "s",
};

/** Invisible format characters, such as zero width spaces. */
const FORMAT = /\p{Cf}/gu;
const MARKS = /\p{M}/gu;
const NOT_WORD = /[^\p{L}\p{N}]+/u;
const REPEATS = /(.)\1+/gu;

/**
 * The steps of the word check, in order: format characters out, lower case, NFKC, accents out, look
 * alikes mapped, split into words on spaces and signs, single letters written apart joined.
 */
function words(value: string): string[] {
  const plain = value
    .replace(FORMAT, "")
    .toLowerCase()
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(MARKS, "")
    .normalize("NFC");
  const mapped = [...plain].map((char) => LOOK_ALIKES[char] ?? char).join("");
  const split = mapped.split(NOT_WORD).filter((word) => word.length > 0);

  const joined: string[] = [];
  let letters = "";
  for (const word of split) {
    if ([...word].length === 1) {
      letters += word;
      continue;
    }
    if (letters.length > 0) {
      joined.push(letters);
      letters = "";
    }
    joined.push(word);
  }
  if (letters.length > 0) {
    joined.push(letters);
  }
  return joined;
}

/** Repeated letters collapsed: `faaake` is `fake`. */
function collapse(value: string): string {
  return value.replace(REPEATS, "$1");
}

export interface WordList {
  /** Each entry after the steps, its words written together. */
  readonly entries: ReadonlySet<string>;
  /** How many words the longest entry has, at least 3: the widest window to look at. */
  readonly window: number;
  readonly size: number;
}

/** The file of `VOICE_WORDS_FILE`: one word or phrase a line. Blank lines are skipped. */
export function parseWordList(content: string): WordList {
  const entries = new Set<string>();
  let window = 3;
  for (const line of content.split(/\r?\n/)) {
    const entryWords = words(line);
    if (entryWords.length === 0) {
      continue;
    }
    entries.add(collapse(entryWords.join("")));
    window = Math.max(window, entryWords.length);
  }
  return { entries, window, size: entries.size };
}

/**
 * Item 4: an entry hits when it equals one word, or 2 or 3 words next to each other written
 * together (more for a longer phrase entry), with or without an `s` or `es` at the end. Never
 * inside a longer word.
 */
export function wordListHit(text: string, list: WordList): boolean {
  if (list.size === 0) {
    return false;
  }
  const textWords = words(text);
  for (let start = 0; start < textWords.length; start += 1) {
    let together = "";
    for (let end = start; end < textWords.length && end - start < list.window; end += 1) {
      together += textWords[end] ?? "";
      const candidate = collapse(together);
      if (
        list.entries.has(candidate) ||
        (candidate.endsWith("es") && list.entries.has(candidate.slice(0, -2))) ||
        (candidate.endsWith("s") && list.entries.has(candidate.slice(0, -1)))
      ) {
        return true;
      }
    }
  }
  return false;
}

const HEX_ADDRESS = /0x[0-9a-f]{40}/;
/** on the small text, so a base58 `L`, now `l`, does not break the run. */
const ADDRESS_RUN = /[1-9a-z]{32,}/;
const DOT_WORD = /[^\s.]\.\p{L}{2,}/u;

/**
 * Item 4: `://`, `www.`, a word with a dot followed by 2 or more letters, `0x` with 40 hex
 * digits, a run of 32 or more of `1` to `9` and `a` to `z` on the small text (a run of 32 to 44
 * is inside it).
 */
export function hasLinkOrAddress(text: string): boolean {
  const lower = smallLetters(text.replace(FORMAT, "").normalize("NFKC"));
  return (
    lower.includes("://") ||
    lower.includes("www.") ||
    DOT_WORD.test(lower) ||
    HEX_ADDRESS.test(lower) ||
    ADDRESS_RUN.test(lower)
  );
}

/** Item 4 without the ai check: a word list hit, a link or a wallet address. */
export function voiceTextRefused(text: string, list: WordList): boolean {
  return hasLinkOrAddress(text) || wordListHit(text, list);
}

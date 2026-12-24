/** Small text helpers. No language model is involved in anything in this file. */

/** Lowercase, strip accents and punctuation, so "Krwawię!" and "krwawie" compare equal. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’`´]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim();
}

interface Part {
  options: { word: string; prefix: boolean }[];
  /** Up to this many other words may stand before it. */
  between: number;
}

const MAX_BETWEEN = 3;
const parsed = new Map<string, Part[]>();

function partsOf(phrase: string): Part[] {
  const known = parsed.get(phrase);
  if (known) return known;
  const parts: Part[] = [];
  let between = 0;
  for (const token of phrase.split(/\s+/)) {
    if (token === "~") {
      between = MAX_BETWEEN;
      continue;
    }
    const options = token
      .split("|")
      .map((w) => ({ word: normalise(w.replace(/\*$/, "")), prefix: w.endsWith("*") }))
      .filter(({ word }) => word !== "");
    if (options.length === 0) continue;
    parts.push({ options, between: parts.length > 0 ? between : 0 });
    between = 0;
  }
  parsed.set(phrase, parts);
  return parts;
}

/** Where the rest of the phrase ends if it goes on at `from`, or -1. */
function endOf(words: readonly string[], parts: readonly Part[], from: number, index = 0): number {
  const part = parts[index];
  if (!part) return from;
  for (let i = from; i <= from + part.between && i < words.length; i++) {
    const fits = part.options.some(({ word, prefix }) =>
      prefix ? words[i]!.startsWith(word) : words[i] === word,
    );
    const end = fits ? endOf(words, parts, i + 1, index + 1) : -1;
    if (end >= 0) return end;
  }
  return -1;
}

/** "No, fire!" is not "no fire", so phrases that make a sentence harmless stay inside a clause. */
export function clausesOf(text: string): string[] {
  return text.split(/[.,;:!?]+/).filter((clause) => clause.trim() !== "");
}

/** Takes every occurrence of these phrases out of a clause. */
export function without(clause: string, phrases: readonly string[]): string {
  const words = normalise(clause).split(" ");
  for (const phrase of phrases) {
    const parts = partsOf(phrase);
    for (let i = 0; parts.length > 0 && i < words.length; i++) {
      const end = endOf(words, parts, i);
      if (end > i) words.splice(i, end - i);
    }
  }
  return words.join(" ");
}

/**
 * True when `phrase` occurs in `text` on word boundaries.
 * `*` at the end of a word matches any ending: "krwaw*" matches "krwawi".
 * `|` stands between words of which one is enough: "me|us".
 * `~` allows up to three other words in between: "locked ~ us" matches "locked all of us".
 */
export function containsPhrase(text: string, phrase: string): boolean {
  const words = normalise(text).split(" ");
  const parts = partsOf(phrase);
  return parts.length > 0 && words.some((_, i) => endOf(words, parts, i) >= 0);
}

export function containsAny(text: string, phrases: readonly string[]): boolean {
  return phrases.some((p) => containsPhrase(text, p));
}

export type Answer = "yes" | "no" | "unclear";

/**
 * Reads a yes/no answer. Consent must be plain: a long answer, a condition
 * ("yes, but...") or a mix of both counts as unclear, and unclear never sends anything.
 */
export function readAnswer(
  text: string,
  words: { yes: readonly string[]; no: readonly string[]; hedge: readonly string[] },
): Answer {
  if (containsAny(text, words.hedge)) return "unclear";
  const yes = containsAny(text, words.yes);
  const no = containsAny(text, words.no);
  if (yes === no) return "unclear";
  if (no) return "no";
  return normalise(text).split(" ").length <= 8 ? "yes" : "unclear";
}

/** "+447700900123" -> "+44•••123". The full number never reaches the console or the log. */
export function maskPhone(phone: string): string {
  if (phone.length < 7) return "•••";
  return `${phone.slice(0, 3)}•••${phone.slice(-3)}`;
}

/**
 * Takes a person's name out of an English text, whatever the model wrote there.
 * Only capitalised words are touched, so that "Will" does not cost us every "will".
 */
export function withoutName(text: string, name: string): string {
  const parts = normalise(name).split(" ").filter((part) => part.length > 1);
  const hidden = text.replace(/\p{Lu}[\p{L}\p{M}]*/gu, (word) =>
    parts.includes(normalise(word)) ? NAME_REMOVED : word,
  );
  return hidden.replaceAll(/\[name removed\](?:[\s-]+\[name removed\])+/g, NAME_REMOVED);
}

const NAME_REMOVED = "[name removed]";

/** Language models sometimes write formatting that a voice would read out loud. */
export function forSpeech(token: string): string {
  return token.replace(/[*_#`]/g, "").replace(/\s*\n+\s*/g, " ");
}

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

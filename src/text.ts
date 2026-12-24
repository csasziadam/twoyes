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

/**
 * True when `phrase` occurs in `text` on word boundaries.
 * A word in the phrase may end in `*` to match any ending: "krwaw*" matches "krwawi".
 */
export function containsPhrase(text: string, phrase: string): boolean {
  const words = normalise(text).split(" ");
  const wanted = phrase
    .split(/\s+/)
    .map((w) => ({ word: normalise(w.replace(/\*$/, "")), prefix: w.endsWith("*") }))
    .filter((w) => w.word !== "");
  if (wanted.length === 0) return false;
  for (let i = 0; i + wanted.length <= words.length; i++) {
    const hit = wanted.every(({ word, prefix }, j) => {
      const actual = words[i + j]!;
      return prefix ? actual.startsWith(word) : actual === word;
    });
    if (hit) return true;
  }
  return false;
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

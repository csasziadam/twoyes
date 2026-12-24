/**
 * Danger is recognised with word lists, before any language model sees the sentence.
 * The lists live in the locale files. The model has a tool for the cases they miss.
 */
import type { EmergencyNumber, Locale } from "./locales.ts";
import type { Parties } from "./relay.ts";
import { clausesOf, containsAny, normalise, without } from "./text.ts";

/** Speech often comes without commas, and a longer clause may hold more than the old story. */
const OLD_STORY_WORDS = 14;

export function soundsLikeDanger(text: string, spoken: Locale, english: Locale): boolean {
  return [spoken, english].some(({ emergency, cries = [], notDanger = [], longAgo = [], rightNow = [] }) => {
    const present = clausesOf(text).filter(
      (clause) =>
        clause.trim().split(/\s+/).length > OLD_STORY_WORDS ||
        !containsAny(clause, longAgo) ||
        containsAny(clause, rightNow),
    );
    const clauses = present.map((clause) => without(clause, notDanger));
    return clauses.some((clause) => isCry(clause, cries)) || containsAny(clauses.join(" "), emergency);
  });
}

/** "Fire!" is danger, "they want to fire me" is not. So these words count only on their own. */
function isCry(clause: string, cries: readonly string[]): boolean {
  const known = cries.map(normalise);
  const words = normalise(clause).split(" ");
  return words[0] !== "" && words.every((word) => known.includes(word));
}

/**
 * 999 for calls to or from a UK number, 112 for everyone else.
 * What the caller says about where they are does not change this: 112 also works in the UK,
 * but 999 does not work in most other countries.
 * If the line itself dialled, its own number says nothing about where the other person is.
 */
export function emergencyNumberFor({ from, to, outbound }: Parties): EmergencyNumber {
  const numbers = outbound ? [to] : [from, to];
  return numbers.some((number) => number.startsWith("+44")) ? "999" : "112";
}

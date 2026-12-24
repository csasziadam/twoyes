/**
 * Danger is recognised with word lists, before any language model sees the sentence.
 * The lists live in the locale files. The model has a tool for the cases they miss.
 */
import type { EmergencyNumber, Locale } from "./locales.ts";
import type { Parties } from "./relay.ts";
import { containsAny } from "./text.ts";

export function soundsLikeDanger(text: string, spoken: Locale, english: Locale): boolean {
  return containsAny(text, spoken.emergency) || containsAny(text, english.emergency);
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

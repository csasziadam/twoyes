/**
 * Danger is recognised with word lists, before any language model sees the sentence.
 * The lists live in the locale files. The model has a tool for the cases they miss.
 */
import type { EmergencyNumber, Locale } from "./locales.ts";
import { containsAny } from "./text.ts";

export function soundsLikeDanger(text: string, spoken: Locale, english: Locale): boolean {
  return containsAny(text, spoken.emergency) || containsAny(text, english.emergency);
}

/**
 * 999 for calls to or from a UK number, 112 for everyone else.
 * What the caller says about where they are does not change this: 112 also works in the UK,
 * but 999 does not work in most other countries.
 */
export function emergencyNumberFor(from: string, to: string): EmergencyNumber {
  return from.startsWith("+44") || to.startsWith("+44") ? "999" : "112";
}

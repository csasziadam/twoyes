import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pairProblem, type Provider } from "./recognition.ts";
import { fill } from "./text.ts";

/** Every sentence the line says without a language model. All languages need all of them. */
export const PHRASE_KEYS = [
  "greeting",
  "menuDefault",
  "menuOther",
  "ready",
  "whatHappened",
  "goOn",
  "emergency",
  "consequenceAuthority",
  "consequenceEmployer",
  "consequenceSms",
  "withName",
  "withoutName",
  "askConsent",
  "yesOrNo",
  "waitingForPerson",
  "stillWaiting",
  "sentAuthority",
  "sentEmployer",
  "sentSms",
  "rejected",
  "expired",
  "cancelled",
  "failed",
  "connecting",
  "callback",
  "nobodyAnswered",
  "silence",
  "silenceEnd",
  "stopped",
  "lineFull",
  "timeUp",
  "technical",
  "sayAgain",
  "oneMoment",
  "testCall",
  "wrongCode",
  "anythingElse",
  "goodbye",
] as const;

export type PhraseKey = (typeof PHRASE_KEYS)[number];

export const EMERGENCY_NUMBERS = ["112", "999"] as const;
export type EmergencyNumber = (typeof EMERGENCY_NUMBERS)[number];

export const VOICES = ["female", "male"] as const;
export type Voice = (typeof VOICES)[number];

export function parseVoice(value: unknown): Voice | undefined {
  return VOICES.find((voice) => voice === value);
}

export interface Locale {
  /** Short id used in ENABLED_LANGUAGES, for example "pl". */
  id: string;
  /** BCP 47 tag sent to Twilio, for example "pl-PL". */
  code: string;
  /** English name, used in the prompt and on the duty console. */
  name: string;
  /** Key the caller presses for this language. */
  digit: string;
  /** What a caller may say to ask for this language. */
  spokenNames: string[];
  /** The voice a call starts with, until the person on duty picks another one. */
  voice: Voice;
  /** ElevenLabs voice IDs of native speakers, from the voice list in Twilio's documentation. */
  voices: Record<Voice, string>;
  /**
   * Twilio's own voices, for a sentence before or after the relay session, for example after a
   * STOP. Twilio lists no male one for Hungarian and Romanian.
   */
  sayVoices: { female: string; male?: string };
  /** Who listens when the language is chosen, not detected, and with which of their models. */
  transcriptionProvider: Provider;
  speechModel: string;
  /** What callers talk about. The recognition gets these words, so that it expects them. */
  terms: string[];
  /** How to write each emergency number so that the voice reads it naturally. */
  spokenNumbers: Record<EmergencyNumber, string>;
  /** How to write "AI" so that the voice says it the English way. */
  spokenAI: string;
  /** How the language model should address the caller in this language. */
  style: string;
  /** Words that go against the style. If the model says one, it is reminded before its next answer. */
  neverSay?: string[];
  /** Has a native speaker checked the fixed sentences? */
  nativeReviewed: boolean;
  phrases: Record<PhraseKey, string>;
  yes: string[];
  no: string[];
  hedge: string[];
  emergency: string[];
  /** Sayings and other harmless phrases that have the same words in them. */
  notDanger?: string[];
  /** Danger if the caller says nothing else: "Fire!" */
  cries?: string[];
  /** "Last year I fell off a ladder" is no danger, unless one of the `rightNow` words is there too. */
  longAgo?: string[];
  rightNow?: string[];
  human: string[];
}

export class Locales {
  readonly #byId = new Map<string, Locale>();
  readonly default: Locale;

  constructor(all: Locale[], enabled: string[]) {
    for (const id of enabled) {
      const locale = all.find((l) => l.id === id);
      if (!locale) throw new Error(`No locale file for language "${id}"`);
      this.#byId.set(id, locale);
    }
    const first = this.#byId.get(enabled[0] ?? "");
    if (!first) throw new Error("ENABLED_LANGUAGES is empty");
    this.default = first;
  }

  get list(): Locale[] {
    return [...this.#byId.values()];
  }

  byId(id: string): Locale | undefined {
    return this.#byId.get(id);
  }

  byDigit(digit: string): Locale | undefined {
    return this.list.find((l) => l.digit === digit);
  }

  /** Accepts "pl" and "pl-PL": in `multi` mode Twilio sends only the primary tag. */
  byTag(tag: string): Locale | undefined {
    return this.byId(tag.split("-")[0]!.toLowerCase());
  }
}

/** A fixed sentence, ready to be spoken. */
export function phrase(locale: Locale, key: PhraseKey, number: EmergencyNumber): string {
  return fill(locale.phrases[key], { number: locale.spokenNumbers[number], digit: locale.digit });
}

const TEXT_FIELDS = [
  "id",
  "code",
  "name",
  "digit",
  "transcriptionProvider",
  "speechModel",
  "spokenAI",
  "style",
] as const;

export function validateLocale(raw: unknown, source: string): Locale {
  const locale = raw as Locale;
  const problems: string[] = [];
  for (const key of TEXT_FIELDS) {
    if (typeof locale[key] !== "string" || locale[key] === "") problems.push(key);
  }
  for (const key of ["spokenNames", "terms", "yes", "no", "hedge", "emergency", "human"] as const) {
    if (!Array.isArray(locale[key]) || locale[key].length === 0) problems.push(key);
  }
  if (!VOICES.includes(locale.voice)) problems.push("voice");
  for (const voice of VOICES) {
    if (!locale.voices?.[voice]) problems.push(`voices.${voice}`);
  }
  if (!locale.sayVoices?.female) problems.push("sayVoices.female");
  for (const number of EMERGENCY_NUMBERS) {
    if (!locale.spokenNumbers?.[number]) problems.push(`spokenNumbers.${number}`);
  }
  for (const key of PHRASE_KEYS) {
    if (typeof locale.phrases?.[key] !== "string" || locale.phrases[key] === "") {
      problems.push(`phrases.${key}`);
    }
  }
  if (problems.length > 0) throw new Error(`${source}: missing or empty ${problems.join(", ")}`);
  const problem = pairProblem(locale.transcriptionProvider, locale.speechModel, [locale.id]);
  if (problem) throw new Error(`${source}: ${problem}`);
  return locale;
}

export function readLocaleFiles(dir: string): Locale[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => validateLocale(JSON.parse(readFileSync(join(dir, f), "utf8")), f));
}

export function loadLocales(dir: string, enabled: string[]): Locales {
  return new Locales(readLocaleFiles(dir), enabled);
}

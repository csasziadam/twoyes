import { readdirSync, readFileSync } from "./server-only.js";
import { join } from "./server-only.js";
import { pairProblem,               } from "./recognition.js";
import { fill } from "./text.js";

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
]         ;

export const EMERGENCY_NUMBERS = ["112", "999"]         ;

export const VOICES = ["female", "male"]         ;

export function parseVoice(value         )                    {
  return VOICES.find((voice) => voice === value);
}

export class Locales {
           #byId = new Map                ();
           default        ;

  constructor(all          , enabled          ) {
    for (const id of enabled) {
      const locale = all.find((l) => l.id === id);
      if (!locale) throw new Error(`No locale file for language "${id}"`);
      this.#byId.set(id, locale);
    }
    const first = this.#byId.get(enabled[0] ?? "");
    if (!first) throw new Error("ENABLED_LANGUAGES is empty");
    this.default = first;
  }

  get list()           {
    return [...this.#byId.values()];
  }

  byId(id        )                     {
    return this.#byId.get(id);
  }

  byDigit(digit        )                     {
    return this.list.find((l) => l.digit === digit);
  }

  /** Accepts "pl" and "pl-PL": in `multi` mode Twilio sends only the primary tag. */
  byTag(tag        )                     {
    return this.byId(tag.split("-")[0] .toLowerCase());
  }
}

/** A fixed sentence, ready to be spoken. */
export function phrase(locale        , key           , number                 )         {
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
]         ;

export function validateLocale(raw         , source        )         {
  const locale = raw          ;
  const problems           = [];
  for (const key of TEXT_FIELDS) {
    if (typeof locale[key] !== "string" || locale[key] === "") problems.push(key);
  }
  for (const key of ["spokenNames", "terms", "yes", "no", "hedge", "emergency", "human"]         ) {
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

export function readLocaleFiles(dir        )           {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => validateLocale(JSON.parse(readFileSync(join(dir, f), "utf8")), f));
}

export function loadLocales(dir        , enabled          )          {
  return new Locales(readLocaleFiles(dir), enabled);
}

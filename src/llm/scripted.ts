/**
 * A stand-in for the language model, for tests and for the local demo.
 *
 * It follows a fixed path (listen, ask where, read back, save, offer to send) and picks the
 * next step from keywords. It costs nothing, needs no network, and always answers the same.
 * It speaks English, Polish, Hungarian and Dutch. It is not used on real calls: MODE=live refuses it.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { containsAny } from "../text.ts";
import type { LlmClient, LlmEvent, LlmRequest, Message, ToolCall } from "./types.ts";

const ENGLISH = {
  askWhere: "Okay. Where is this, and who do you work for?",
  askCountry: "And which country is that in?",
  readBack: (facts: string) => `Let me read that back. You said: ${facts} Is that right?`,
  correct: "Sorry. What should I change?",
  saved:
    "Good, that's saved. I can send it to the labour inspectorate, send it to your employer, or text you a summary. Or we just keep it here. What would you like?",
  sms: (facts: string) => `TwoYes: we saved your report. You said: ${facts}`,
  urgent: "Okay, I've passed that on to the person on duty. I'm staying on the line with you.",
  legal: "I can't give legal advice, but I can connect you to a person. Would you like that?",
  privacy: "Only the person on duty and whoever receives it.",
  more: "Okay. What else happened?",
};

const POLISH: typeof ENGLISH = {
  askWhere: "Rozumiem. Gdzie to jest i jaka firma tam zatrudnia?",
  askCountry: "A w jakim to jest kraju?",
  readBack: (facts) => `Powtórzę, co mam zapisane: ${facts} Czy to się zgadza?`,
  correct: "Przepraszam. Co mam zmienić?",
  saved:
    "Dobrze, zapisane. Zgłoszenie może trafić do inspekcji pracy, do pracodawcy, albo mogę wysłać SMS z podsumowaniem. Może też zostać tylko u nas. Co wybieramy?",
  sms: (facts) => `TwoYes: zgłoszenie jest zapisane. Treść: ${facts}`,
  urgent: "Dobrze, osoba na dyżurze już to widzi. Zostaję na linii.",
  legal: "Nie udzielam porad prawnych, ale mogę połączyć z człowiekiem. Czy tak zrobić?",
  privacy: "Tylko osoba na dyżurze i odbiorca zgłoszenia.",
  more: "Dobrze. Co jeszcze się stało?",
};

const HUNGARIAN: typeof ENGLISH = {
  askWhere: "Értem. Hol történt ez, és melyik cégnél dolgozik?",
  askCountry: "És ez melyik országban van?",
  readBack: (facts) => `Visszaolvasom, amit felírtam: ${facts} Jól értettem?`,
  correct: "Elnézést. Mit javítsak ki?",
  saved:
    "Rendben, elmentettem. Elküldhetem a munkaügyi felügyeletnek, a munkáltatónak, vagy SMS-ben önnek egy összefoglalót. Az is lehet, hogy csak nálunk marad. Mi legyen?",
  sms: (facts) => `TwoYes: a bejelentést elmentettük. Tartalma: ${facts}`,
  urgent: "Rendben, az ügyeletes már látja. Vonalban maradok.",
  legal: "Jogi tanácsot nem adhatok, de kapcsolhatok egy embert. Szeretné?",
  privacy: "Csak az ügyeletes, és az, aki megkapja.",
  more: "Rendben. Mi történt még?",
};

const DUTCH: typeof ENGLISH = {
  askWhere: "Goed. Waar is dat, en voor welk bedrijf werkt u?",
  askCountry: "En in welk land is dat?",
  readBack: (facts) => `Ik herhaal wat ik heb opgeschreven: ${facts} Klopt dat?`,
  correct: "Sorry. Wat moet ik veranderen?",
  saved:
    "Goed, dat is opgeslagen. Ik kan het naar de arbeidsinspectie sturen, naar uw werkgever, of u een samenvatting per sms sturen. Het kan ook alleen hier blijven. Wat wilt u?",
  sms: (facts) => `TwoYes: uw melding is opgeslagen. Inhoud: ${facts}`,
  urgent: "Goed, de medewerker ziet het al. Ik blijf aan de lijn.",
  legal: "Ik mag geen juridisch advies geven, maar ik kan u doorverbinden. Wilt u dat?",
  privacy: "Alleen de medewerker en degene die het ontvangt.",
  more: "Goed. Wat is er nog meer gebeurd?",
};

const SENTENCES: Record<string, typeof ENGLISH> = { pl: POLISH, hu: HUNGARIAN, nl: DUTCH };

/** How callers name a country. If one is missing here, the line asks once more than it has to. */
const COUNTRIES: Record<string, string[]> = {
  en: [
    "netherlands", "holland", "germany", "belgium", "luxembourg", "france", "austria", "switzerland",
    "poland", "hungary", "romania", "bulgaria", "ukraine", "czech republic", "czechia", "slovakia",
    "slovenia", "croatia", "united kingdom", "uk", "britain", "england", "scotland", "wales", "ireland",
    "denmark", "sweden", "norway", "finland", "iceland", "spain", "portugal", "italy", "greece", "malta",
    "cyprus", "lithuania", "latvia", "estonia",
  ],
  pl: [
    "holandi*", "niderland*", "niemczech", "niemcy", "niemiec", "belgi*", "luksemburg*", "francj*",
    "austri*", "szwajcari*", "polsce", "węgrzech", "węgry", "rumuni*", "bułgari*", "ukrainie", "ukraina",
    "czechach", "czechy", "słowacj*", "słoweni*", "chorwacj*", "wielkiej brytanii", "wielka brytania",
    "anglii", "anglia", "szkocj*", "walii", "irlandi*", "danii", "szwecj*", "norwegi*", "finlandi*",
    "islandi*", "hiszpani*", "portugali*", "włoszech", "włochy", "grecj*", "malcie", "cyprze", "litwie",
    "łotwie", "estonii",
  ],
  hu: [
    "hollandi*", "németország*", "belgium*", "luxemburg*", "franciaország*", "ausztri*", "svájcban",
    "svájc", "lengyelország*", "magyarország*", "romániá*", "románia", "bulgári*", "ukrajn*",
    "csehország*", "szlováki*", "szlovéni*", "horvátország*", "nagy britanni*", "angliá*", "anglia",
    "egyesült királyság*", "skóci*", "walesben", "írország*", "dániá*", "dánia", "svédország*",
    "norvégi*", "finnország*", "izland*", "spanyolország*", "portugáli*", "olaszország*", "görögország*",
    "máltá*", "ciprus*", "litvániá*", "lettország*", "észtország*",
  ],
  nl: [
    "nederland", "holland", "duitsland", "belgië", "luxemburg", "frankrijk", "oostenrijk", "zwitserland",
    "polen", "hongarije", "roemenië", "bulgarije", "oekraïne", "tsjechië", "slowakije", "slovenië",
    "kroatië", "groot brittannië", "verenigd koninkrijk", "engeland", "schotland", "wales", "ierland",
    "denemarken", "zweden", "noorwegen", "finland", "ijsland", "spanje", "portugal", "italië",
    "griekenland", "malta", "cyprus", "litouwen", "letland", "estland",
  ],
};

/** The website's made-up caller answers this question only if it was asked. */
export function asksForCountry(text: string): boolean {
  return [ENGLISH, ...Object.values(SENTENCES)].some(({ askCountry }) => text.includes(askCountry));
}

const WORDS = {
  unknown: ["don't know", "no idea", "not sure", "nie wiem", "nem tudom", "weet ik niet", "weet het niet", "geen idee"],
  yes: ["yes", "yeah", "correct", "that's right", "right", "tak", "zgadza się", "dokładnie", "igen", "ja", "klopt"],
  no: ["no", "nope", "nothing", "that's all", "nie", "to wszystko", "dziękuję", "nem", "nee"],
  authority: ["inspectorate", "inspector", "authority", "inspekcj*", "felügyelet*", "arbeidsinspectie"],
  employer: ["my employer", "the employer", "my boss", "the agency", "pracodawc*", "do firmy", "munkáltató*", "werkgever"],
  sms: ["text", "text me", "sms", "message", "sms-em", "sms-ben", "sms-t", "sms'je"],
  legal: ["legal", "is it legal", "law", "sue", "legaln*", "prawo", "sąd*", "törvényes*", "wettelijk"],
  female: ["female", "woman's", "kobiec*", "damski*", "női", "vrouwelijke"],
  male: ["male", "man's", "męsk*", "férfi", "mannelijke"],
  privacy: ["who will see", "who sees", "who reads", "kto to zobaczy", "kto zobaczy", "ki látja", "wie ziet"],
};

const CATEGORY_WORDS = {
  pay: ["paid", "pay", "wages", "salary", "money", "wypłat*", "pensj*", "płac*", "pieniądz*", "fizet*", "bérem*", "betaald", "loon"],
  accommodation: ["room", "house", "heating", "mould", "bed", "pokój", "pokoju", "mieszkani*", "szoba", "szobában", "kamer"],
  transport: ["bus", "van", "driver", "lift", "transport", "busa", "kierowc*", "dojazd*"],
  shift: ["shift", "shifts", "hours", "rota", "zmian*", "godzin*", "grafik*"],
};

interface Step {
  text?: string;
  tool?: { name: string; input: Record<string, unknown> };
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** What the caller said since the last saved report, apart from plain yes and no. */
function factsOf(messages: readonly Message[]): string[] {
  const facts: string[] = [];
  for (const message of messages) {
    if (message.role !== "caller") continue;
    if (message.text.split(" ").length > 3) facts.push(sentence(message.text));
  }
  return facts;
}

/**
 * The same for strangers, who do not know which sentences the script waits for. Any answer to
 * "where" counts, however short, and so does a correction.
 */
function factsInAnyWording(messages: readonly Message[], say: typeof ENGLISH): string[] {
  const facts: string[] = [];
  let asked = "";
  let isSaved = false;
  for (const message of messages) {
    if (message.role === "agent") {
      asked = message.text;
      isSaved ||= asked.includes(say.saved);
    }
    if (message.role !== "caller") continue;
    const { text } = message;
    // Not knowing the country is an answer, but nothing to write down.
    if (asked.includes(say.askCountry) && containsAny(text, WORDS.unknown)) continue;
    const wasAsked = [say.askWhere, say.askCountry, say.correct].some((question) => asked.includes(question));
    const isTopic = Object.values(CATEGORY_WORDS).some((words) => containsAny(text, words));
    const isQuestion = containsAny(text, WORDS.legal) || containsAny(text, WORDS.privacy);
    // After that, "text me a summary" says what to do with the report. It is not a part of it.
    if (isQuestion || (isSaved && !isTopic && !wasAsked)) continue;
    if (wasAsked || isTopic || text.split(" ").length > 3) facts.push(sentence(text));
  }
  return facts;
}

/** The country in the caller's own words, for example "Hollandiában". */
function countryIn(text: string, language: string): string | undefined {
  const names = [...COUNTRIES.en!, ...(COUNTRIES[language] ?? [])];
  const words = text.split(/[\s,.;:!?]+/).filter(Boolean);
  for (const length of [1, 2]) {
    for (let i = 0; i + length <= words.length; i++) {
      const part = words.slice(i, i + length).join(" ");
      if (containsAny(part, names)) return part;
    }
  }
  return undefined;
}

function answerAfter(messages: readonly Message[], question: string): string | undefined {
  const asked = messages.findIndex((m) => m.role === "agent" && m.text.includes(question));
  const answer = asked < 0 ? undefined : messages.slice(asked).find((m) => m.role === "caller");
  if (answer?.role !== "caller" || containsAny(answer.text, WORDS.unknown)) return undefined;
  return answer.text.replace(/[.!?]+$/, "");
}

function nextStep({ system, messages, language }: LlmRequest, anyWording: boolean): Step {
  const say = SENTENCES[language] ?? ENGLISH;
  const last = messages.at(-1);
  const heard = messages.findLast((m) => m.role === "caller")?.text ?? "";
  const agentSaid = messages.findLast((m) => m.role === "agent")?.text ?? "";
  const facts = anyWording ? factsInAnyWording(messages, say) : factsOf(messages);
  const summary = (anyWording ? facts : facts.slice(0, 2)).join(" ");
  const saved = !system.includes("No report is saved yet");

  if (system.includes("This is an emergency")) {
    // Short answers such as "okay, I am waiting" add nothing to the report.
    const isNews = facts.at(-1)?.startsWith(heard);
    if (last?.role === "tools" || !isNews) return { text: say.urgent };
    const input = { category: "urgent", summary: facts.join(" "), location: heard };
    return { tool: { name: "save_report", input: { ...input, caller_confirmed: false } } };
  }
  if (last?.role === "tools") return { text: say.saved };
  if (containsAny(heard, WORDS.legal)) return { text: say.legal };
  if (containsAny(heard, WORDS.privacy)) return { text: say.privacy };

  if (saved) {
    for (const to of ["authority", "employer", "sms"] as const) {
      if (!containsAny(heard, WORDS[to])) continue;
      const input = to === "sms" ? { to, sms_text: say.sms(summary) } : { to };
      return { tool: { name: "request_send", input } };
    }
    // A long sentence with a "not" in it is news, not a no.
    const isShort = heard.split(" ").length <= 5;
    if (isShort && containsAny(heard, WORDS.no)) return { tool: { name: "end_call", input: {} } };
    return { text: say.more };
  }

  if (agentSaid.includes(say.readBack("").slice(0, 15))) {
    if (!containsAny(heard, WORDS.yes)) return { text: say.correct };
    const category =
      Object.entries(CATEGORY_WORDS).find(([, words]) => containsAny(summary, words))?.[0] ??
      "other";
    const [what = summary, where = ""] = facts;
    // It asks for both in one question and cannot tell the employer from the place.
    const input = {
      category,
      summary: what,
      location: where || "unknown",
      country: countryIn(summary, language) ?? answerAfter(messages, say.askCountry) ?? "unknown",
      employer: "unknown",
      caller_confirmed: true,
    };
    return { tool: { name: "save_report", input } };
  }
  if (anyWording && facts.length === 0) return { text: say.more };
  if (facts.length < 2) return { text: say.askWhere };
  if (anyWording && !countryIn(summary, language)) {
    const wasAsked = messages.some((m) => m.role === "agent" && m.text.includes(say.askCountry));
    if (!wasAsked) return { text: say.askCountry };
  }
  return { text: say.readBack(summary) };
}

export class ScriptedClient implements LlmClient {
  readonly name = "scripted model";
  readonly #wordDelayMs: number;
  readonly #anyWording: boolean;
  #calls = 0;

  constructor(wordDelayMs = 15, { anyWording = false } = {}) {
    this.#wordDelayMs = wordDelayMs;
    this.#anyWording = anyWording;
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent> {
    const { text, tool } = nextStep(request, this.#anyWording);
    for (const word of text?.split(/(?<= )/) ?? []) {
      await sleep(this.#wordDelayMs, undefined, { signal });
      yield { type: "text", text: word };
    }
    if (tool) {
      const call: ToolCall = { id: `call-${++this.#calls}`, ...tool };
      yield { type: "tool", call };
    }
  }
}

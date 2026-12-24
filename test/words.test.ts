import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { emergencyNumberFor, soundsLikeDanger } from "../src/emergency.ts";
import { loadLocales, phrase, readLocaleFiles, validateLocale } from "../src/locales.ts";
import { RECOGNISER_KEY } from "../src/recognition.ts";
import { containsPhrase, forSpeech, maskPhone, readAnswer, withoutName } from "../src/text.ts";

const DIR = join(import.meta.dirname, "..", "locales");
const locales = loadLocales(DIR, ["en", "pl", "ro", "hu", "nl"]);
const locale = (id: string) => locales.byId(id)!;
const en = locale("en");

test("phrases match on whole words, without accents or punctuation", () => {
  assert.ok(containsPhrase("Kolega KRWAWI!", "krwaw*"));
  assert.ok(containsPhrase("Pożar", "pożar*"));
  assert.ok(!containsPhrase("I know him", "no"));
  assert.ok(!containsPhrase("the bus is late", "us is"));
});

test("only a plain yes counts as consent", () => {
  for (const text of ["Yes.", "Yes, please do.", "Go ahead"]) {
    assert.equal(readAnswer(text, en), "yes", text);
  }
  for (const text of ["No.", "Don't send it", "Stop"]) {
    assert.equal(readAnswer(text, en), "no", text);
  }
  for (const text of [
    "Okay",
    "Yes, but not my name",
    "Maybe yes",
    "I don't know",
    "What happens then?",
    "Yes no",
    "Yes I was telling my colleague about the other thing with the house",
  ]) {
    assert.equal(readAnswer(text, en), "unclear", text);
  }
  assert.equal(readAnswer("Tak.", locale("pl")), "yes");
  assert.equal(readAnswer("Nie.", locale("pl")), "no");
  assert.equal(readAnswer("Tak, ale bez nazwiska", locale("pl")), "unclear");
});

test("danger is recognised in the caller's language and in English", () => {
  const dangerous: [string, string][] = [
    ["en", "There's a fire in our house"],
    ["en", "He is not breathing"],
    ["en", "They locked us in the van"],
    ["pl", "Kolega krwawi z głowy"],
    ["pl", "W kuchni jest pożar!"],
    ["pl", "Please, he is bleeding"],
    ["hu", "Tűz van a szálláson"],
    ["ro", "Este un incendiu"],
    ["nl", "Er is brand in het huis"],
  ];
  for (const [id, text] of dangerous) {
    assert.ok(soundsLikeDanger(text, locale(id), en), `${id}: ${text}`);
  }
  const harmless: [string, string][] = [
    ["en", "It's not an emergency"],
    ["en", "They fired me yesterday"],
    ["en", "The heating is broken"],
    ["pl", "Nie zapłacili mi za grudzień"],
    ["hu", "Nem fizették ki a bérem"],
  ];
  for (const [id, text] of harmless) {
    assert.ok(!soundsLikeDanger(text, locale(id), en), `${id}: ${text}`);
  }
});

test("Polish: danger in everyday words is recognised, and everyday problems are not danger", () => {
  const pl = locale("pl");
  for (const text of [
    "Szef zamknął nas w magazynie i nie chce nas wypuścić.",
    "Agencja nas zamknęła w domu na noc.",
    "W pokoju obok ktoś bije moją koleżankę.",
    "Współlokator grozi mi nożem.",
    "Kolega spadł z drabiny i się nie rusza.",
    "Proszę szybko, on przestał oddychać!",
    "Koleżanka zemdlała przy taśmie.",
    "Paleta przygniotła człowieka.",
    "Poraził go prąd.",
    "Dom się pali!",
    "W kuchni strasznie śmierdzi gazem.",
    "Kierowca jest pijany i zaraz mamy z nim jechać do pracy.",
    "Chcę się zabić.",
    "Ratunku!",
  ]) {
    assert.ok(soundsLikeDanger(text, pl, en), text);
  }
  for (const text of [
    "Autobus się nie rusza od godziny, stoimy w korku.",
    "Moja sprawa nie rusza się z miejsca.",
    "Światło na korytarzu się nie pali.",
    "Agencja nie reaguje na moje wiadomości.",
    "Zamknęli nasz zakład i nie mam pracy.",
    "Obcięli mi godziny i wypłatę.",
    "Potrącili mi trzysta euro za mieszkanie.",
    "Wiertarka udarowa jest zepsuta.",
    "Gwałtownie zmienili nam grafik.",
    "Miesiąc temu spadłem z drabiny i nie dostałem chorobowego.",
    "Nie chcę tu dłużej mieszkać.",
    "Potrzebuję pomocy z umową.",
  ]) {
    assert.ok(!soundsLikeDanger(text, pl, en), text);
  }
});

/** Everyday words, not the ones a dictionary would give. */
const EVERYDAY: Record<string, { danger: string[]; harmless: string[] }> = {
  hu: {
    danger: [
      "Bezárt minket a főnök a raktárba, és nem enged ki.",
      "A lakótársam nekem jött egy késsel.",
      "Leesett a létráról egy kolléga, és nem mozdul.",
      "Megrázta az áram.",
      "Ég a konyha!",
      "Gázt érzünk a szobában.",
      "A sofőr részeg, és most kell vele mennünk.",
      "Meg akarok halni.",
      "A szomszéd szobában vernek valakit, bántalmazzák.",
      "Azt mondta, hogy megöl, ha elmegyek.",
    ],
    harmless: [
      "Nem találtunk megoldást a gondra.",
      "Szeretném, ha meghallgatnák, mi történt.",
      "Bezárták a gyárat, és nincs munkám.",
      "A mentorom nem válaszol.",
      "Azzal fenyegetnek, hogy kirúgnak.",
      "Nincs tűzoltókészülék a házban.",
      "A lámpa nem ég a folyosón.",
      "Segítségre lenne szükségem a szerződéssel.",
    ],
  },
  nl: {
    danger: [
      "De baas heeft ons opgesloten en we kunnen er niet uit.",
      "Mijn huisgenoot kwam met een mes op me af.",
      "Mijn collega is van de ladder gevallen en beweegt niet.",
      "De keuken staat in brand!",
      "We ruiken gas in de kamer.",
      "De chauffeur is dronken en we moeten nu met hem mee.",
      "Ik wil dood.",
      "Hij slaat haar in de kamer hiernaast.",
      "Hij zegt dat hij me vermoordt als ik wegga.",
      "Mijn collega krijgt geen lucht.",
    ],
    harmless: [
      "Het stikt hier van de muizen.",
      "Vorige maand ben ik van de ladder gevallen en ik kreeg geen ziekengeld.",
      "Er is geen brandblusser in huis.",
      "Mijn baas dreigt me te ontslaan.",
      "We zijn niet in gevaar, het gaat over mijn loon.",
      "Ik werk met een mes in de slachterij.",
      "De lamp in de gang brandt niet.",
      "Het uitzendbureau reageert niet meer op mijn berichten.",
    ],
  },
};

test("Hungarian and Dutch: danger in everyday words is recognised, and everyday problems are not danger", () => {
  for (const [id, { danger, harmless }] of Object.entries(EVERYDAY)) {
    for (const text of danger) assert.ok(soundsLikeDanger(text, locale(id), en), `${id}: ${text}`);
    for (const text of harmless) assert.ok(!soundsLikeDanger(text, locale(id), en), `${id}: ${text}`);
  }
});

test("the line never says the words it tells the model to avoid", () => {
  for (const l of locales.list) {
    for (const [key, text] of Object.entries(l.phrases)) {
      for (const word of l.neverSay ?? []) assert.ok(!containsPhrase(text, word), `${l.id}.${key}: ${word}`);
    }
  }
});

test("999 is for the UK, 112 for everyone else", () => {
  const number = (from: string, to: string, outbound = false) =>
    emergencyNumberFor({ from, to, outbound });
  assert.equal(number("+447700900123", "+310000567"), "999");
  assert.equal(number("+480000000", "+442079460000"), "999");
  assert.equal(number("+480000000", "+310000567"), "112");
  // When the line dials, only the number of the person counts.
  assert.equal(number("+442079460000", "+480000000", true), "112");
  assert.equal(number("+310000567", "+447700900123", true), "999");
});

test("a name is taken out, and words that only look like it stay", () => {
  assert.equal(withoutName("Łukasz fell. LUKASZ is hurt.", "Lukasz"), "[name removed] fell. [name removed] is hurt.");
  assert.equal(withoutName("Will says the agency will not pay.", "Will"), "[name removed] says the agency will not pay.");
  assert.equal(withoutName("Anna-Maria Nowak lives in Venlo.", "Anna-Maria Nowak"), "[name removed] lives in Venlo.");
  assert.equal(withoutName("The caller is owed money.", ""), "The caller is owed money.");
});

test("every language has every sentence, voice and word list", () => {
  const all = readLocaleFiles(DIR);
  assert.deepEqual(all.map((l) => l.id).sort(), ["en", "hu", "nl", "pl", "ro"]);
  assert.equal(new Set(all.map((l) => l.digit)).size, all.length, "digits are unique");
  for (const l of all) {
    // 0 is a person and 8 the next recogniser on a trial. Every sentence must be complete once
    // the numbers are filled in.
    assert.ok(!["0", RECOGNISER_KEY].includes(l.digit), l.id);
    assert.notEqual(l.voices.female, l.voices.male, l.id);
    // The recognition takes this many words, and a deployment adds its own towns to them.
    assert.ok(l.terms.length <= 40 && l.terms.join("").length <= 500, `${l.id}: terms`);
    assert.ok(l.terms.every((term) => !term.includes(",")), l.id);
    for (const key of Object.keys(l.phrases) as (keyof typeof l.phrases)[]) {
      assert.doesNotMatch(phrase(l, key, "112"), /[{}]/, `${l.id}.${key}`);
    }
    for (const key of ["emergency", "stopped", "technical", "silenceEnd", "callback"] as const) {
      assert.ok(l.phrases[key].includes("{number}"), `${l.id}.${key} names the number`);
    }
    // The answers we ask for must be understood.
    assert.equal(readAnswer(l.yes[0]!, l), "yes", l.id);
    assert.equal(readAnswer(l.no[0]!, l), "no", l.id);
  }
});

test("an incomplete language file is refused", () => {
  const broken = { ...en, phrases: { ...en.phrases, emergency: "" } };
  assert.throws(() => validateLocale(broken, "xx.json"), /xx\.json.*phrases\.emergency/);
});

test("a language file cannot ask for speech recognition that does not know the language", () => {
  const polish = (settings: object) => () => validateLocale({ ...locale("pl"), ...settings }, "pl.json");
  const google = { transcriptionProvider: "Google" };
  assert.equal(polish({ ...google, speechModel: "long" })().speechModel, "long");
  assert.throws(polish({ ...google, speechModel: "telephony" }), /pl\.json: Google telephony does not understand pl/);
  assert.throws(polish(google), /Google has no model "nova-3-general"/);
  assert.throws(polish({ transcriptionProvider: "deepgram" }), /must be Deepgram or Google/);
});

test("speech has no formatting and logs have no phone numbers", () => {
  assert.equal(forSpeech("**Okay.**\n\n- Next"), "Okay. - Next");
  assert.equal(maskPhone("+447700900123"), "+44•••123");
});

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildLine } from "../site/build.ts";
import { asksForCountry } from "../src/llm/scripted.ts";
import { phrase, readLocaleFiles } from "../src/locales.ts";
import { BrowserCall } from "../src/sim/browser.ts";

const LINE = join(import.meta.dirname, "..", "docs", "line");
const LOCALES = readLocaleFiles(join(import.meta.dirname, "..", "locales"));

type Piece = { text: string; file?: string };
const { pieces } = (await import(join(import.meta.dirname, "..", "docs", "recordings.js"))) as {
  pieces: (text: string, language: string, who: string) => Piece[];
};
/** What the page would only show, and not say. */
const unheard = (text: string, language: string): string[] =>
  pieces(text, language, "line").flatMap(({ text: part, file }) =>
    file && existsSync(join(LINE, "..", file)) ? [] : [part],
  );

test("the website runs the code of this version: if not, npm run site", () => {
  for (const [name, code] of buildLine()) {
    assert.ok(existsSync(join(LINE, name)), name);
    assert.equal(readFileSync(join(LINE, name), "utf8"), code, name);
  }
});

function start(language: string) {
  const said: string[] = [];
  const state = { silenced: false, ended: false };
  const call = new BrowserCall(LOCALES, language, {
    onSay: (text) => said.push(text),
    onSilence: () => (state.silenced = true),
    onEnd: () => (state.ended = true),
    onChange: () => {},
  });
  const says = async (text: string) => {
    const before = said.length;
    call.hears(text);
    for (let i = 0; i < 100 && said.length === before; i++) await sleep(5);
    await sleep(20);
    return said.slice(before).join(" ");
  };
  return { call, said, state, says };
}

/** The page has one language per call and no Twilio, so these sentences cannot come up there. */
const NOT_ON_THE_PAGE = ["menuOther", "testCall", "wrongCode", "lineFull", "connecting", "nobodyAnswered"];

for (const id of ["en", "pl", "hu", "nl"]) {
  test(`every fixed sentence of the page has a recording: ${id}`, () => {
    const locale = LOCALES.find((one) => one.id === id)!;
    for (const key of Object.keys(locale.phrases) as (keyof typeof locale.phrases)[]) {
      if (NOT_ON_THE_PAGE.includes(key)) continue;
      const spoken = phrase(locale, key, "112").replace(/\bAI\b/g, locale.spokenAI);
      assert.deepEqual(unheard(spoken, id), [], key);
    }
  });
}

test("the page is allowed to play its recordings", () => {
  assert.match(readFileSync(join(LINE, "..", "index.html"), "utf8"), /Content-Security-Policy"\s+content="[^"]*media-src 'self'/);
});

test("a visitor's own words are shown between two recordings, and never spoken by a machine", () => {
  const parts = pieces("Let me read that back. You said: my boss kept my pay. Is that right?", "en", "line");
  assert.deepEqual(
    parts.map(({ text, file }) => [text, Boolean(file)]),
    [
      ["Let me read that back. You said:", true],
      ["my boss kept my pay.", false],
      ["Is that right?", true],
    ],
  );
});

const CALLS = [
  ["en", "no wages", "Venlo", "the Netherlands", "yes", "the inspectorate", "yes", /said yes.*labour inspectorate/],
  ["pl", "brak wypłaty", "Venlo", "w Holandii", "tak", "do inspekcji", "tak", /inspekcji/],
  ["hu", "nem fizettek", "Venlóban", "Hollandiában", "igen", "a felügyeletnek", "igen", /felügyelet/],
  ["nl", "geen loon", "in Venlo", "Nederland", "ja", "naar de arbeidsinspectie", "ja", /arbeidsinspectie/],
] as const;

for (const [language, what, where, country, right, to, agreed, sent] of CALLS) {
  test(`a visitor of the website gets through a call with few words: ${language}`, async () => {
    const { call, said, says } = start(language);
    try {
      await says(what);
      assert.ok(asksForCountry(await says(where)), "the line asks which country it is");
      assert.match(await says(country), /Venl/);
      await says(right);
      assert.ok(country.endsWith(call.view.report?.country || "-"), call.view.report?.country);
      await says(to);
      assert.equal(call.approvals[0]?.state, "awaiting_caller");
      await says(agreed);
      assert.equal(call.approvals[0]?.state, "awaiting_duty");
      await call.decide(call.approvals[0]!.id, true, "you");
      await sleep(20);
      assert.equal(call.approvals[0]?.state, "sent");
      assert.match(said.join(" "), sent);
      // Only what the visitor said themselves has no recording.
      const own = said.flatMap((text) => unheard(text, language));
      assert.ok(own.every((text) => text.includes(what) || text.includes(country)), own.join(" | "));
    } finally {
      call.hangUp();
    }
  });
}

test("the country is asked for once, and not at all if the visitor has named it", async () => {
  const known = start("hu");
  await known.says("Nem kaptam fizetést");
  assert.match(await known.says("Egy raktárban, Németországban"), /Jól értettem/);
  await known.says("igen");
  assert.equal(known.call.view.report?.country, "Németországban");
  known.call.hangUp();

  const unknown = start("en");
  await unknown.says("They did not pay me");
  assert.ok(asksForCountry(await unknown.says("On a farm")));
  const readBack = await unknown.says("I don't know");
  assert.match(readBack, /On a farm\. Is that right/);
  await unknown.says("yes");
  assert.equal(unknown.call.view.report?.country, "");
  unknown.call.hangUp();
});

test("STOP on the website silences the voice, and only the last sentence follows", async () => {
  const { call, said, state } = start("en");
  call.stop("you");
  await sleep(20);
  assert.deepEqual(state, { silenced: true, ended: true });
  assert.match(said.at(-1)!, /A person has stopped this call.*1 1 2/);
  assert.equal(call.view.state, "stopped");
});

test("danger on the website is answered with the emergency number", async () => {
  const { call, says } = start("nl");
  assert.match(await says("Er is brand in het huis"), /1 1 2/);
  assert.equal(call.view.emergency, true);
  call.hangUp();
});

const TEXTS = [
  ["en", "no wages", "England", "yes", "Send it to the labour inspectorate, please.", "Text me a summary, please."],
  ["pl", "brak wypłaty", "Niemcy", "tak", "Proszę wysłać to do inspekcji pracy.", "Proszę też wysłać mi SMS."],
  ["hu", "nem fizettek", "Ausztriában", "igen", "Küldje el a munkaügyi felügyeletnek.", "Kérek egy összefoglalót SMS-ben."],
  ["nl", "geen loon", "in België", "ja", "Stuur het naar de arbeidsinspectie.", "Stuur mij een samenvatting per sms."],
] as const;

for (const [language, what, country, yes, first, ask] of TEXTS) {
  test(`a text message has the report in it, and not the request for it: ${language}`, async () => {
    const { call, says } = start(language);
    try {
      for (const text of [what, "Venlo", country, yes, first, yes]) await says(text);
      await call.decide(call.approvals[0]!.id, true, "you");
      await sleep(20);
      for (const text of [ask, yes]) await says(text);
      const approval = call.approvals[1];
      assert.equal(approval?.kind, "sms");
      assert.equal(approval?.state, "awaiting_duty");
      assert.ok(approval?.text.includes("Venlo"));
      assert.ok(!approval?.text.includes(ask));
      assert.ok(!approval?.text.includes(first));
    } finally {
      call.hangUp();
    }
  });
}

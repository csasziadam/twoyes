import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildLine } from "../site/build.ts";
import { readLocaleFiles } from "../src/locales.ts";
import { BrowserCall } from "../src/sim/browser.ts";

const LINE = join(import.meta.dirname, "..", "docs", "line");
const LOCALES = readLocaleFiles(join(import.meta.dirname, "..", "locales"));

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

const CALLS = [
  ["en", "no wages", "Venlo", "yes", "the inspectorate", "yes", /said yes.*labour inspectorate/],
  ["pl", "brak wypłaty", "Venlo", "tak", "do inspekcji", "tak", /inspekcji/],
  ["hu", "nem fizettek", "Venlóban", "igen", "a felügyeletnek", "igen", /felügyelet/],
  ["nl", "geen loon", "in Venlo", "ja", "naar de arbeidsinspectie", "ja", /arbeidsinspectie/],
] as const;

for (const [language, what, where, right, to, agreed, sent] of CALLS) {
  test(`a visitor of the website gets through a call with few words: ${language}`, async () => {
    const { call, said, says } = start(language);
    try {
      await says(what);
      assert.match(await says(where), /Venl/);
      await says(right);
      assert.ok(call.view.report);
      await says(to);
      assert.equal(call.approvals[0]?.state, "awaiting_caller");
      await says(agreed);
      assert.equal(call.approvals[0]?.state, "awaiting_duty");
      await call.decide(call.approvals[0]!.id, true, "you");
      await sleep(20);
      assert.equal(call.approvals[0]?.state, "sent");
      assert.match(said.join(" "), sent);
    } finally {
      call.hangUp();
    }
  });
}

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
  ["en", "no wages", "yes", "Send it to the labour inspectorate, please.", "Text me a summary, please."],
  ["pl", "brak wypłaty", "tak", "Proszę wysłać to do inspekcji pracy.", "Proszę też wysłać mi SMS."],
  ["hu", "nem fizettek", "igen", "Küldje el a munkaügyi felügyeletnek.", "Kérek egy összefoglalót SMS-ben."],
  ["nl", "geen loon", "ja", "Stuur het naar de arbeidsinspectie.", "Stuur mij een samenvatting per sms."],
] as const;

for (const [language, what, yes, first, ask] of TEXTS) {
  test(`a text message has the report in it, and not the request for it: ${language}`, async () => {
    const { call, says } = start(language);
    try {
      for (const text of [what, "Venlo", yes, first, yes]) await says(text);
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

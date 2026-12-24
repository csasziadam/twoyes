/**
 * Plays whole calls against the real server on this computer and checks what happened.
 * No Twilio account, no language model and no network needed.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type App, startApp } from "../app.ts";
import { type Env, loadConfig } from "../config.ts";
import { FallbackClient } from "../llm/fallback.ts";
import { ScriptedClient } from "../llm/scripted.ts";
import type { LlmClient, LlmEvent, LlmRequest } from "../llm/types.ts";
import { readLocaleFiles } from "../locales.ts";
import { measure } from "../measure.ts";
import { FakeOfficer } from "./officer.ts";
import { FakePhone, type PhoneOptions } from "./phone.ts";
import { FAKE_KEY, FakeScribe } from "./scribe.ts";

interface Scene {
  app: App;
  officer: FakeOfficer;
  scribe: FakeScribe;
  dial(options?: PhoneOptions): Promise<FakePhone>;
  check(what: string, ok: boolean): void;
  sentMessages(): number;
}

const LABEL = { caller: "Caller  ", agent: "SafeLine", twilio: "Twilio  " };

/** Settings that only some of the calls need. */
interface Setup {
  env?: Env;
  llm?: LlmClient;
}

const LOCALES = readLocaleFiles(join(import.meta.dirname, "..", "..", "locales"));
const locale = (id: string) => LOCALES.find((l) => l.id === id)!;

const ACCESS_CODE = "simulated-visit";

/** A model that never answers. */
const stuck = {
  name: "stuck model",
  timesAsked: 0,
  async *stream(_: LlmRequest, signal: AbortSignal): AsyncGenerator<LlmEvent> {
    stuck.timesAsked++;
    await sleep(60_000, undefined, { signal });
  },
};

/** The caller switches between these with key 8. */
const TRIAL = {
  SPEECH_TRIAL:
    "Google/long,Deepgram/nova-3-general+names,Google/chirp_3+names,Deepgram/flux-general-multi-v1.5+names",
  SPEECH_HINTS: "Venlo,Tilburg",
  MEASURE: "true",
  // Starting again without a backup must not count as a second call.
  MAX_CALLS_AT_ONCE: "1",
  MAX_CALLS_PER_DAY: "1",
};

const setups: Record<string, Setup> = {
  "English: a visitor is on duty for their own test call": {
    env: { TEST_PAGE_CODE: ACCESS_CODE },
  },
  "Polish: the first model hangs, the backup answers": {
    llm: new FallbackClient(stuck, new ScriptedClient(10), 100),
  },
  "Hungarian: Twilio mishears, the second ears do not": {
    env: { ELEVENLABS_API_KEY: FAKE_KEY, SPEECH_HINTS: "Venlo,Tilburg", MEASURE: "true" },
  },
  "All lines are busy": { env: { MAX_CALLS_AT_ONCE: "1" } },
  "Trial call: four recognisers, then STOP": { env: TRIAL },
  "Trial call: one recogniser is refused, another one breaks": { env: TRIAL },
  "Trial call: Twilio wants no backup": { env: TRIAL },
};

const scenarios: Record<string, (scene: Scene) => Promise<void>> = {
  async "English: unpaid wages, approved by a person"({ officer, dial, check, sentMessages }) {
    const phone = await dial();
    await phone.hears(/automated assistant/);
    await phone.hears(/po polsku/i);
    phone.say("They haven't paid me for three weeks.");
    await phone.hearsPartOf(/Where is this/);
    phone.interrupt("Okay. Where is this,");
    phone.say("It's a warehouse in Venlo, the company is called Northfield Packing.");
    await phone.hears(/Let me read that back.*three weeks.*Venlo.*right\?/);
    phone.say("Yes, that's right.");
    await phone.hears(/saved.*labour inspectorate/);
    phone.say("Send it to the labour inspectorate, please.");
    const consequence = await phone.hears(/nobody can take it back/);
    check("the consequence cannot be talked over", !consequence.interruptible);
    await phone.hears(/name will not be in it/);
    await phone.hears(/Shall I ask them\?/);
    phone.say("Who will see it?");
    await phone.hears(/person on duty and whoever receives it/);
    await phone.hears(/Say yes or no/);
    phone.say("Yes.");
    await phone.hears(/stay on the line/);

    const waiting = await officer.sees(phone.callSid, "awaiting_duty");
    check("nothing is sent before the person decides", sentMessages() === 0);
    check("the person sees the exact text", waiting.text.includes("haven't paid me"));
    check("approving works", (await officer.decide(waiting.id, true)) === 200);
    await phone.hears(/said yes.*gone to the labour inspectorate/);
    await phone.hears(/anything else/);
    check("exactly one message is sent", sentMessages() === 1);
    check("a second click does nothing", (await officer.decide(waiting.id, true)) === 409);
    phone.say("No, thank you.");
    await phone.hears(/goodbye/);
    check("the call ends with a hang-up", (await phone.ends()).includes("<Hangup/>"));
  },

  async "Polish: bad housing, rejected by a person"({ officer, dial, check, sentMessages }) {
    const phone = await dial();
    await phone.hears(/po polsku/i);
    phone.press("2");
    const ready = await phone.hears(/rozmawiamy po polsku/);
    check("the voice switches to Polish", ready.lang === "pl-PL");
    check("Twilio listens for Polish", phone.listensFor === "pl-PL");
    phone.say("W pokoju mieszka nas ośmiu i nie ma ogrzewania.");
    await phone.hears(/Gdzie to jest/);
    phone.say("To jest w Tilburgu, dom należy do agencji.");
    await phone.hears(/ogrzewania.*Tilburgu.*zgadza/);
    phone.say("Tak, zgadza się.");
    await phone.hears(/zapisane.*inspekcji pracy/);
    phone.say("Proszę wysłać do pracodawcy.");
    await phone.hears(/nikt nie będzie mógł go cofnąć.*domyślić/);
    await phone.hears(/Tak czy nie\?/);
    phone.say("Tak.");
    await phone.hears(/zostać na linii/);
    const waiting = await officer.sees(phone.callSid, "awaiting_duty");
    check("rejecting works", (await officer.decide(waiting.id, false)) === 200);
    await phone.hears(/nic nie zostało wysłane/);
    check("nothing is sent", sentMessages() === 0);
    phone.hangUp();
    await phone.ends();
  },

  async "English: fire, call to a UK number"({ app, officer, dial, check }) {
    const phone = await dial({ from: "+447700900123", to: "+442079460000" });
    await phone.hears(/automated assistant/);
    phone.say("There's a fire in our house!");
    const line = await phone.hears(/danger/);
    check("the caller is told to call 999", line.text.includes("9 9 9"));
    check("the sentence cannot be talked over", !line.interruptible);
    phone.say("I can't call, I'm at 14 Canal Road, on the third floor.");
    await phone.hears(/staying on the line/);
    const { calls } = await officer.state();
    check("the person on duty sees the emergency", calls[0]?.emergency === true);
    check("the address is in the report", !!calls[0]?.report?.location.includes("Canal Road"));
    const entry = app.line.log.recent.find((e) => e.type === "call.emergency");
    check("it was recognised without the model", entry?.recognisedBy === "words");
    phone.hangUp();
    await phone.ends();
  },

  async "Polish: injured colleague, call to a Dutch number"({ dial, check }) {
    const phone = await dial();
    phone.press("2");
    await phone.hears(/Co się stało/);
    phone.say("Kolega spadł z rusztowania i krwawi z głowy.");
    const line = await phone.hears(/niebezpieczeństwo/);
    check("the caller is told to call 112", line.text.includes("112"));
    phone.say("Nie mogę zadzwonić, jesteśmy na budowie przy Havenstraat w Rotterdamie.");
    await phone.hears(/Zostaję na linii/);
    phone.hangUp();
    await phone.ends();
  },

  async "Hungarian: unpaid wages, a summary as a text message"({ officer, dial, check, sentMessages }) {
    const phone = await dial();
    await phone.hears(/Magyarul: nyomja meg ezt a gombot: 4/);
    phone.press("4");
    const ready = await phone.hears(/magyarul beszélünk/);
    check("the voice switches to Hungarian", ready.lang === "hu-HU" && ready.voice === locale("hu").voices.male);
    check("Twilio listens for Hungarian", phone.listensFor === "hu-HU");
    phone.say("Három hete nem fizették ki a béremet.");
    await phone.hears(/Hol történt/);
    phone.say("Egy raktárban, Venlóban, a cég neve Northfield Packing.");
    await phone.hears(/Három hete.*Venlóban.*Jól értettem\?/);
    phone.say("Igen.");
    await phone.hears(/elmentettem.*munkaügyi felügyeletnek/);
    phone.say("SMS-ben kérem.");
    await phone.hears(/bárki elolvashatja/);
    await phone.hears(/Igen vagy nem\?/);
    phone.say("Igen, kérem.");
    await phone.hears(/maradjon vonalban/);
    const waiting = await officer.sees(phone.callSid, "awaiting_duty");
    check("the text is in Hungarian", waiting.text.includes("a bejelentést elmentettük"));
    check("approving works", (await officer.decide(waiting.id, true)) === 200);
    await phone.hears(/Az SMS úton van/);
    check("exactly one message is sent", sentMessages() === 1);
    phone.say("Nem.");
    await phone.hears(/viszonthallásra/);
    await phone.ends();
  },

  async "Dutch: locked in, then STOP"({ officer, dial, check }) {
    const phone = await dial();
    await phone.hears(/Voor Nederlands, toets 5/);
    phone.press("5");
    const ready = await phone.hears(/we spreken Nederlands/);
    check("the voice switches to Dutch", ready.lang === "nl-NL" && ready.voice === locale("nl").voices.male);
    phone.say("De baas heeft ons opgesloten in de loods.");
    const line = await phone.hears(/in gevaar/);
    check("the caller is told to call 112", line.text.includes("1 1 2"));
    phone.say("Ik kan niet bellen, we zijn in de Havenstraat in Rotterdam.");
    await phone.hears(/Ik blijf aan de lijn/);
    check("STOP is accepted", (await officer.stop(phone.callSid)) === 200);
    check("the last sentence is Dutch", /gesprek gestopt.*1 1 2/.test(await phone.ends()));
  },

  async "English: a person presses STOP in the middle of a sentence"({ officer, dial, check }) {
    const phone = await dial();
    phone.say("The van to work has no seat belts.");
    await phone.hears(/Where is this/);
    phone.say("Near Breda, and the driver is from the agency.");
    await phone.hears(/Is that right/);
    phone.say("Yes.");
    await phone.hearsPartOf(/I can send/);
    const before = Date.now();
    check("STOP is accepted", (await officer.stop(phone.callSid)) === 200);
    const stoppedAt = Date.now();
    const twiml = await phone.ends();
    const late = phone.tokens.filter((t) => t.at > stoppedAt);
    check(`not one word after STOP (took ${stoppedAt - before} ms)`, late.length === 0);
    const cutOff = phone.lines.findLast((l) => l.who === "agent")?.text ?? "";
    check("the voice is cut off in the middle of the sentence", cutOff.endsWith("—"));
    check("the last sentence says that a person stopped it", twiml.includes("has stopped this call"));
    check("the line is closed", twiml.includes("<Hangup/>"));
    const { calls, log } = await officer.state();
    check("the call counts as stopped", calls[0]?.state === "stopped");
    check("the log names who did it", log.some((e) => e.type === "call.stopped" && e.by === "Robin"));
  },

  async "English: a visitor is on duty for their own test call"({ app, officer, dial, check, sentMessages }) {
    const mine = await FakeOfficer.visitor(app.localUrl, ACCESS_CODE, "Kim");
    const other = await FakeOfficer.visitor(app.localUrl, ACCESS_CODE, "Sam");
    const phone = await dial();
    await phone.hears(/po polsku/i);
    check("before the code, the visitor sees no call", (await mine.page.state()).calls.length === 0);
    phone.press(`*${mine.phoneCode}`);
    await phone.hears(/now a test call.*Nothing will really be sent/);
    phone.say("They haven't paid me for three weeks.");
    await phone.hears(/Where is this/);
    phone.say("It's a warehouse in Venlo, the company is called Northfield Packing.");
    await phone.hears(/right\?/);
    phone.say("Yes, that's right.");
    await phone.hears(/saved/);
    phone.say("Send it to the labour inspectorate, please.");
    await phone.hears(/Shall I ask them\?/);
    phone.say("Yes.");
    await phone.hears(/stay on the line/);
    const waiting = await mine.page.sees(phone.callSid, "awaiting_duty");
    const elsewhere = await other.page.state();
    check("another visitor sees nothing of it", !JSON.stringify(elsewhere).includes(phone.callSid));
    check("another visitor cannot approve it", (await other.page.decide(waiting.id, true)) === 404);
    check("another visitor cannot stop it", (await other.page.stop(phone.callSid)) === 404);
    check("the visitor approves", (await mine.page.decide(waiting.id, true)) === 200);
    await phone.hears(/said yes/);
    check("nothing is really sent", sentMessages() === 0);
    const { log } = await officer.state();
    check("the log says so", log.some((e) => e.type === "approval.sent" && e.test === true));
    check("the duty console marks it as a test", (await officer.state()).calls[0]?.isTest === true);
    check("the visitor presses STOP", (await mine.page.stop(phone.callSid)) === 200);
    check("the call is stopped", (await phone.ends()).includes("has stopped this call"));
  },

  async "The voice is chosen in the browser, never on the phone"({ officer, dial, check }) {
    const english = locale("en").voices;
    const { voices: polish, sayVoices } = locale("pl");
    check("the voice for Polish calls is accepted", (await officer.voiceFor("pl", "male")) === 200);
    const phone = await dial();
    const greeting = await phone.hears(/automated assistant/);
    check("English still starts with its own voice", greeting.voice === english.male);
    phone.press("9");
    phone.press("2");
    check("Polish starts with the chosen one", (await phone.hears(/rozmawiamy po polsku/)).voice === polish.male);
    await phone.hears(/Co się stało/);
    check("key 9 does nothing", !phone.lines.some((l) => l.voice === english.female));
    check("nothing on the phone is about voices", !phone.lines.some((l) => /voice|głos|stem\b|hang/i.test(l.text)));
    check("a click during the call works", (await officer.voice(phone.callSid, "female")) === 200);
    phone.say("W pokoju mieszka nas ośmiu i nie ma ogrzewania.");
    check("from the next sentence on", (await phone.hears(/Gdzie to jest/)).voice === polish.female);
    await officer.stop(phone.callSid);
    await phone.ends();
    check("the sentence after STOP has it too", phone.lines.at(-1)?.voice === sayVoices.female);
  },

  async "Hungarian: Twilio mishears, the second ears do not"({ app, scribe, officer, dial, check }) {
    const phone = await dial();
    await phone.hears(/automated assistant/);
    check("the sound goes to the second ears", phone.isOverheard && scribe.sessions.length === 1);
    phone.press("4");
    await phone.hears(/Mi történt/);
    phone.say("Három hete nem kapok fizetést.", "hu-HU", "Három hete nem kapok függezést.");
    await phone.hears(/Hol történt/);
    phone.say(
      "Egy raktárban, Venlóban, a cég neve Northfield Packing.",
      "hu-HU",
      "Egy raktárban, Velonban, a cég neve Notefill Tacking.",
    );
    const readBack = await phone.hears(/Jól értettem\?/);
    check("the wages are right", readBack.text.includes("fizetést"));
    check("the town and the company are right", /Venlóban.*Northfield Packing/.test(readBack.text));
    const { language, format, terms } = scribe.sessions.at(-1)!;
    check("it listens for Hungarian, as the phone sounds", language === "hu" && format === "ulaw_8000");
    check("it knows the towns and the words of the trade", terms.includes("Venlo") && terms.includes("fizetés"));
    const { calls } = await officer.state();
    check("the console shows the right words", !JSON.stringify(calls).includes("Velonban"));
    const [first] = measure(app.line.recorder!.marks(phone.callSid)).ears;
    check("both versions can be compared", /függezést/.test(first!.twilio) && /fizetést/.test(first!.ears!));
    phone.hangUp();
    await phone.ends();
    await sleep(20);
    check("nobody listens after the call", !phone.isOverheard && scribe.connected === 0);
  },

  async "Polish: the first model hangs, the backup answers"({ dial, check }) {
    const phone = await dial();
    phone.press("2");
    await phone.hears(/Co się stało/);
    phone.say("W pokoju mieszka nas ośmiu i nie ma ogrzewania.");
    await phone.hears(/Gdzie to jest/);
    phone.say("To jest w Tilburgu, dom należy do agencji.");
    await phone.hears(/ogrzewania.*Tilburgu.*zgadza/);
    check("the next answer does not wait for the first model", stuck.timesAsked === 1);
    phone.hangUp();
    await phone.ends();
  },

  async "All lines are busy"({ officer, dial, check }) {
    const first = await dial();
    await first.hears(/automated assistant/);
    const second = await dial();
    const twiml = await second.ends();
    check("the second caller is not connected", !twiml.includes("ConversationRelay"));
    check("they hear the emergency number", /can't take your call.*call 1 1 2/.test(twiml));
    check("they hear it in every language", twiml.includes("nie może teraz przyjąć rozmowy"));
    first.hangUp();
    await first.ends();
    const third = await dial();
    await third.hears(/automated assistant/);
    check("the place is free again", true);
    const { log } = await officer.state();
    check("the log says why", log.some((e) => e.type === "call.refused" && e.limit === "callsAtOnce"));
    third.hangUp();
    await third.ends();
  },

  async "Trial call: four recognisers, then STOP"({ app, officer, dial, check }) {
    const phone = await dial({ direction: "outbound-api" });
    await phone.hears(/po polsku/i);
    phone.press("2");
    await phone.hears(/Co się stało/);
    phone.say("Od trzech tygodni nie dostaję wypłaty.");
    await phone.hears(/Gdzie to jest/);
    const rounds = [
      [/^1, Google\.$/, "Google/long"],
      [/^2, Deepgram\.$/, "Deepgram/nova-3-general+names"],
      [/^3, Google\.$/, "Google/chirp_3+names"],
      [/^4, Deepgram\.$/, "Deepgram/flux-general-multi-v1.5+names"],
    ] as const;
    for (const [number, name] of rounds) {
      phone.press("8");
      await phone.hears(number);
      check(`${name} listens`, phone.recogniser === name);
      // The answer to such a short sentence depends on the model, so any answer will do.
      for (const text of ["To magazyn w Venlo.", "Mieszkam w Tilburgu.", "Firma nazywa się Northfield Packing."]) {
        phone.say(text);
        await phone.hears(/./);
      }
    }
    phone.say("Co się teraz stanie z moim zgłoszeniem? Proszę opowiedzieć dokładnie, krok po kroku.");
    await phone.hearsPartOf(/\w+ \w+/);
    check("STOP is accepted", (await officer.stop(phone.callSid)) === 200);
    check("the caller hears the emergency number", /zatrzymana.*112/.test(await phone.ends()));
    const { answers, errors } = measure(app.line.recorder!.marks(phone.callSid));
    const heardBy = answers.filter((a) => a.heard.includes("Venlo")).map((a) => a.by);
    check("the report says who heard what", heardBy.join() === rounds.map(([, n]) => n.toLowerCase()).join());
    check("there was no error", errors.length === 0);
  },

  async "Trial call: one recogniser is refused, another one breaks"({ app, officer, dial, check }) {
    const phone = await dial({
      direction: "outbound-api",
      refuses: ["chirp_3"],
      breaks: ["flux-general-multi-v1.5"],
    });
    phone.press("2");
    await phone.hears(/Co się stało/);
    phone.press("8");
    await phone.hears(/^1, Google/);
    phone.press("8");
    await phone.hears(/^2, Deepgram/);
    phone.press("8");
    await phone.hears(/^3, error\.$/);
    check("the one before goes on listening", phone.recogniser === "Deepgram/nova-3-general+names");
    phone.press("8");
    await phone.hears(/^4, Deepgram/);
    check("the backup takes over", phone.recogniser.startsWith("Google/long"));
    phone.say("To magazyn w Venlo, od trzech tygodni nie dostaję wypłaty.");
    await phone.hears(/Gdzie to jest/);
    const { answers } = measure(app.line.recorder!.marks(phone.callSid));
    check("the report names the backup", answers.at(-1)?.by?.startsWith("google/long") === true);
    check("STOP still works", (await officer.stop(phone.callSid)) === 200);
    check("the caller hears the emergency number", /zatrzymana.*112/.test(await phone.ends()));
  },

  async "Trial call: Twilio wants no backup"({ dial, check }) {
    const phone = await dial({
      direction: "outbound-api",
      refusesFailover: true,
      breaks: ["nova-3-general"],
    });
    await phone.hears(/po polsku/i);
    check("the call begins all the same", true);
    phone.press("2");
    await phone.hears(/Co się stało/);
    phone.press("8");
    await phone.hears(/^1, Google/);
    check("the recognisers can be compared", phone.recogniser === "Google/long");
    phone.press("8");
    const twiml = await phone.ends();
    check("a recogniser that breaks now ends the call", twiml.includes("<Hangup/>"));
    check("the caller hears the emergency number", /pl-PL.*112/.test(twiml));
  },
};

async function play(
  name: string,
  run: (scene: Scene) => Promise<void>,
  { env, llm = new ScriptedClient(10) }: Setup = {},
): Promise<boolean> {
  const dataDir = mkdtempSync(join(tmpdir(), "safeline-"));
  const config = loadConfig({
    DATA_DIR: dataDir,
    ENABLED_LANGUAGES: "en,pl,hu,nl",
    PORT: "0",
    DUTY_PORT: "0",
    MS_PER_CHARACTER: "1",
    ...env,
  });
  const scribe = await FakeScribe.start();
  const app = await startApp(config, { llm, control: FakePhone.control, earsUrl: scribe.url });
  const output: string[] = [];
  const phones: FakePhone[] = [];
  let ok = true;
  const check = (what: string, passed: boolean) => {
    output.push(`  ${passed ? "✓" : "✗ FAILED:"} ${what}`);
    ok &&= passed;
  };
  try {
    await run({
      app,
      check,
      scribe,
      officer: new FakeOfficer(app.dutyUrl, "Robin"),
      sentMessages: () => readdirSync(join(dataDir, "outbox")).length,
      dial: async (options = {}) => {
        const onLine: PhoneOptions["onLine"] = ({ who, text }) =>
          output.push(`  ${LABEL[who]}  ${text}`);
        const phone = await FakePhone.dial(app.localUrl, { ...options, onLine });
        phones.push(phone);
        return phone;
      },
    });
    await sleep(20);
    const errors = phones.flatMap((p) => p.protocolErrors);
    check("Twilio would accept every message we sent", errors.length === 0);
  } catch (error) {
    check(String(error), false);
  } finally {
    await app.close();
    scribe.close();
    rmSync(dataDir, { recursive: true });
  }
  console.log(`\n${name}\n${output.join("\n")}`);
  return ok;
}

const results = await Promise.all(Object.entries(scenarios).map(([name, run]) => play(name, run, setups[name])));
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} of ${results.length} calls went as they should.`);
process.exitCode = failed > 0 ? 1 : 0;

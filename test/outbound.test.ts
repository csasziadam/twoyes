/** The line calls a person. Twilio's account and phone are both simulated. Needs local ports. */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import twilio from "twilio";
import { type App, startApp } from "../src/app.ts";
import { type Env, loadConfig } from "../src/config.ts";
import { ScriptedClient } from "../src/llm/scripted.ts";
import { type Mark, measure } from "../src/measure.ts";
import { callOnce, checkBeforeCall, type Numbers, type TwilioAccount } from "../src/outbound.ts";
import { FakeOfficer } from "../src/sim/officer.ts";
import { FakePhone } from "../src/sim/phone.ts";

const PUBLIC_URL = "https://line.example.com";
const TOKEN = "test-token";
/** The line has a UK number here, the person has not. */
const NUMBERS = { from: "+442079460000", to: "+310000678" };

const sign = (url: string, params: Record<string, string>) => ({
  "x-twilio-signature": twilio.getExpectedTwilioSignature(TOKEN, url, params),
});

async function start(env: Env = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "safeline-test-"));
  const config = loadConfig({
    MODE: "live",
    PUBLIC_URL,
    TWILIO_ACCOUNT_SID: "AC_test",
    TWILIO_AUTH_TOKEN: TOKEN,
    LLM: "bedrock",
    BEDROCK_MODEL_ID: "test-model",
    MEASURE: "true",
    DATA_DIR: dataDir,
    PORT: "0",
    DUTY_PORT: "0",
    MS_PER_CHARACTER: "0",
    ...env,
  });
  const app = await startApp(config, { llm: new ScriptedClient(1), control: FakePhone.control });
  const toLocal = (url: string) =>
    url.replace(PUBLIC_URL, app.localUrl).replace(/^wss:\/\/[^/]+/, app.localUrl.replace("http", "ws"));
  return { app, dataDir, toLocal };
}

/** Rings a simulated phone. It answers at once. */
class FakeAccount implements TwilioAccount {
  readonly dialled: (Numbers & { url: string; timeLimit: number })[] = [];
  phone: FakePhone | undefined;
  readonly #app: App;

  constructor(app: App) {
    this.#app = app;
  }

  async accountStatus() {
    return "active";
  }
  async canCallFrom(number: string) {
    return number === NUMBERS.from;
  }
  async mayCall(number: string) {
    return number.startsWith("+31");
  }
  async dial(call: Numbers & { url: string; timeLimit: number }) {
    this.dialled.push(call);
    const { from, to } = call;
    const localUrl = this.#app.localUrl;
    this.phone = await FakePhone.dial(PUBLIC_URL, { from, to, localUrl, sign, direction: "outbound-api" });
    return this.phone.callSid;
  }
  async callStatus() {
    return this.phone?.finalTwiml === undefined ? "in-progress" : "completed";
  }
}

test("when the line dials, the person is the one who was called", async () => {
  const { app, dataDir } = await start({ MAX_CALLS_PER_NUMBER: "1", SMS_FROM: NUMBERS.from });
  try {
    const account = new FakeAccount(app);
    const over = callOnce(app.line, account, NUMBERS);
    while (!account.phone) await new Promise((resolve) => setTimeout(resolve, 5));
    const { phone } = account;
    await phone.hears(/automated assistant/);
    const view = app.line.call(phone.callSid)?.view;
    assert.match(view?.from ?? "", /678$/, "the duty console shows the person's number, masked");

    phone.say("My shifts change every day.");
    await phone.hears(/Where is this/);
    phone.say("In a warehouse, for Northfield Packing.");
    await phone.hears(/right\?/);
    phone.say("Yes, that's right.");
    await phone.hears(/saved/);
    phone.say("Text it to me, please.");
    await phone.hears(/Shall I ask them\?/);
    assert.equal(app.line.brake.open(phone.callSid)?.recipient, NUMBERS.to, "not to ourselves");

    phone.say("Help, there is a fire!");
    await phone.hears(/call 1 1 2 now/);
    assert.equal(app.line.limits.reached(NUMBERS.to), "callsPerNumber");
    assert.equal(app.line.limits.reached(NUMBERS.from), undefined);

    await new FakeOfficer(app.dutyUrl, "Robin").stop(phone.callSid);
    assert.match(await phone.ends(), /has stopped this call.*1 1 2/);
    assert.deepEqual(await over, { callSid: phone.callSid, status: "completed" });
    assert.equal(account.dialled.length, 1);
    assert.equal(account.dialled[0]?.url, `${PUBLIC_URL}/voice`);
    assert.equal(account.dialled[0]?.timeLimit, 660);
    assert.deepEqual(phone.protocolErrors, []);

    const { answers, stop, errors } = measure(app.line.recorder?.marks(phone.callSid) ?? []);
    assert.equal(answers[0]?.heard, "My shifts change every day.");
    assert.ok(answers.every(({ wordMs }) => wordMs !== undefined));
    assert.ok(stop?.sessionMs !== undefined && stop.sessionMs < 1_000);
    assert.deepEqual(errors, []);
    const log = readFileSync(join(dataDir, "decisions.jsonl"), "utf8");
    assert.doesNotMatch(log, /shifts change/, "the decision log still holds no words");
  } finally {
    await app.close();
  }
});

test("a call that Twilio refuses is not tried again", async () => {
  const { app } = await start();
  try {
    const account = new FakeAccount(app);
    let tries = 0;
    account.dial = async () => {
      tries++;
      throw new Error("not allowed");
    };
    await assert.rejects(callOnce(app.line, account, NUMBERS), /not allowed/);
    assert.equal(tries, 1);
  } finally {
    await app.close();
  }
});

test("everything that can go wrong is checked before anyone is called", async () => {
  const { app, toLocal } = await start();
  const other = await start({ TWILIO_AUTH_TOKEN: "another-token" });
  try {
    // The scripted model needs no AWS credentials, but live mode insists on a real one.
    app.line.config.llm = "scripted";
    const account = new FakeAccount(app);
    const problems = async (numbers: Numbers) =>
      (await checkBeforeCall(app.line, account, numbers, toLocal)).filter((c) => c.problem);
    assert.deepEqual(await problems(NUMBERS), []);
    assert.equal((await problems({ from: "+310000567", to: "+480000000" })).length, 2);
    assert.match((await problems({ ...NUMBERS, to: "0612345678" }))[0]?.problem ?? "", /like \+31/);

    account.accountStatus = async () => "suspended";
    assert.match((await problems(NUMBERS))[0]?.problem ?? "", /it is suspended/);
    const elsewhere = await checkBeforeCall(app.line, account, NUMBERS, other.toLocal);
    assert.match(elsewhere.at(-1)?.problem ?? "", /leads to another server/);
    assert.equal(account.dialled.length, 0);
  } finally {
    await app.close();
    await other.app.close();
  }
});

test("a page that visitors can open is reported", async () => {
  const { app, toLocal } = await start({ TEST_PAGE_CODE: "a-long-access-code" });
  try {
    const checks = await checkBeforeCall(app.line, new FakeAccount(app), NUMBERS, toLocal);
    assert.match(checks.at(-1)?.problem ?? "", /\/try can be seen from outside/);
  } finally {
    await app.close();
  }
});

test("without the setting nothing about a call is written down", async () => {
  const { app, dataDir } = await start({ MEASURE: "false" });
  try {
    assert.equal(app.line.recorder, undefined);
    assert.ok(!readdirSync(dataDir).includes("measured"));
  } finally {
    await app.close();
  }
});

const twilioSays = (ms: number, message: Record<string, unknown>): Mark => ({ ms, by: "twilio", message });
const lineSays = (ms: number, message: Record<string, unknown>): Mark => ({ ms, by: "line", message });

test("the times of a call are read from the messages", () => {
  const voice = (ms: number, name: string, value: string) => twilioSays(ms, { type: "info", name, value });
  const stopped = JSON.stringify({ reason: "stopped" });
  const result = measure([
    twilioSays(0, { type: "setup" }),
    voice(1_000, "clientSpeaking", "on"),
    voice(2_000, "clientSpeaking", "off"),
    twilioSays(2_300, { type: "prompt", voicePrompt: "Dzień dobry", lang: "pl-PL", last: true }),
    lineSays(3_100, { type: "text", token: "Dobrze", last: false }),
    voice(3_500, "agentSpeaking", "on"),
    voice(5_000, "clientSpeaking", "on"),
    voice(5_250, "agentSpeaking", "off"),
    twilioSays(5_300, { type: "interrupt", utteranceUntilInterrupt: "Dobrze" }),
    voice(5_600, "agentSpeaking", "on"),
    twilioSays(6_000, { type: "dtmf", digit: "9" }),
    twilioSays(6_002, { type: "interrupt", utteranceUntilInterrupt: "Gdzie" }),
    lineSays(6_004, { type: "config" }),
    twilioSays(6_100, { type: "error", description: "Invalid voice" }),
    lineSays(7_000, { type: "end", handoffData: stopped }),
    voice(7_120, "agentSpeaking", "off"),
    { ms: 7_400, by: "webhook", message: { path: "/voice/after" } },
  ]);
  assert.deepEqual(result, {
    answers: [{ heard: "Dzień dobry", lang: "pl-PL", by: undefined, wordMs: 800, silenceMs: 1_500 }],
    interruptions: [
      { heardUntil: "Dobrze", voiceMs: 250 },
      { heardUntil: "Gdzie", voiceMs: undefined },
    ],
    keys: [{ digit: "9", reactionMs: 4 }],
    stop: { voiceMs: 120, sessionMs: 400 },
    ears: [],
    errors: ["Invalid voice"],
  });
});

test("every answer of a trial call says who understood it so", () => {
  const code = "pl-PL";
  const google = { code, transcriptionProvider: "Google", speechModel: "long" };
  const deepgram = { code, transcriptionProvider: "Deepgram", speechModel: "nova-3-general", hints: "Venlo" };
  const change = (language: unknown) => lineSays(0, { type: "config", language });
  const updated = (language: unknown) =>
    twilioSays(0, { type: "info", name: "configUpdated", value: { language } });
  const refused = twilioSays(0, { type: "error", description: "Invalid combination" });
  const prompt = twilioSays(0, { type: "prompt", voicePrompt: "Venlo", lang: code, last: true });
  const by = (...marks: Mark[]) => measure(marks).answers.map((a) => a.by);

  assert.deepEqual(by(prompt, change(google), prompt, change(deepgram), prompt), [
    undefined,
    "google/long",
    "deepgram/nova-3-general+names",
  ]);
  assert.deepEqual(by(change(google), refused, prompt), [undefined], "the first one is refused");
  assert.deepEqual(by(change(google), change(deepgram), refused, prompt), ["google/long"]);
  assert.deepEqual(by(change(google), prompt, refused, prompt), ["google/long", "google/long"]);
  // Twilio reports only what is different, also when a backup takes over.
  const [english, polish] = [{ ...deepgram, code: "en-GB" }, { ...deepgram, hints: "" }];
  const start = updated([english, polish]);
  const backup = updated([{ code, transcriptionProvider: "google", speechModel: "long" }]);
  assert.deepEqual(by(start, prompt, backup, prompt), ["deepgram/nova-3-general", "google/long"]);
  assert.deepEqual(by(change([{ code, voice: "x" }]), prompt), [undefined], "only the voice changed");
});

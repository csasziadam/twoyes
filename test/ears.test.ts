/** The second ears, against a stand-in for ElevenLabs on this computer. Needs local ports. */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Ears, fittingTerms, parseStream } from "../src/ears.ts";
import { ScriptedClient } from "../src/llm/scripted.ts";
import { FakePhone } from "../src/sim/phone.ts";
import { FAKE_KEY, FakeScribe } from "../src/sim/scribe.ts";

const sound = (words: string) => Buffer.from(words, "utf8").toString("base64");

async function listen(t: TestContext, { apiKey = FAKE_KEY, waitMs = 300 } = {}) {
  const scribe = await FakeScribe.start();
  const ears = new Ears({ apiKey, model: "scribe_v2_realtime", waitMs }, ["Venlo"], scribe.url);
  t.after(() => {
    ears.close();
    scribe.close();
  });
  return { scribe, ears };
}

test("the words between two questions belong together, also from before the connection", async (t) => {
  const { scribe, ears } = await listen(t);
  ears.hear(sound("Három hete "));
  ears.hear(sound("nem kapok fizetést."));
  assert.equal(await ears.words(), "Három hete nem kapok fizetést.");
  assert.equal(await ears.words(), undefined, "nothing was said since");
  ears.hear(sound("Venlóban."));
  assert.equal(await ears.words(), "Venlóban.");
  assert.deepEqual(scribe.sessions, [{ language: null, format: "ulaw_8000", terms: ["Venlo"] }]);
});

test("a part that Scribe closes by itself is not lost", async (t) => {
  const { scribe, ears } = await listen(t);
  await ears.words();
  ears.hear(sound("a".repeat(800)));
  await sleep(20);
  scribe.closePart();
  await sleep(20);
  ears.hear(sound("the end"));
  assert.equal(await ears.words(), `${"a".repeat(800)} the end`);
});

test("an answer that comes too late does not become the next one", async (t) => {
  const { scribe, ears } = await listen(t, { waitMs: 50 });
  await ears.words();
  scribe.isSilent = true;
  ears.hear(sound("one"));
  assert.equal(await ears.words(), undefined, "nobody waits longer than allowed");
  scribe.isSilent = false;
  scribe.closePart(); // the late answer to "one"
  await sleep(20);
  ears.hear(sound("two"));
  assert.equal(await ears.words(), "two");
});

test("a new language gets a new connection with its own words", async (t) => {
  const { scribe, ears } = await listen(t);
  await ears.words();
  ears.listenFor("hu", ["Venlo", "fizetés"]);
  ears.hear(sound("igen"));
  assert.equal(await ears.words(), "igen");
  assert.deepEqual(scribe.sessions[1], { language: "hu", format: "ulaw_8000", terms: ["Venlo", "fizetés"] });
  assert.equal(scribe.connected, 1, "the old connection is closed");
});

test("without Scribe there are no words, and no endless attempts", async (t) => {
  const refused = await listen(t, { apiKey: "wrong" });
  let closed = 0;
  refused.ears.onClose = () => closed++;
  refused.ears.hear(sound("hello"));
  assert.equal(await refused.ears.words(), undefined);
  await sleep(100);
  assert.equal(closed, 1, "it gives up after a few attempts");

  const { scribe, ears } = await listen(t);
  scribe.refusal = "quota_exceeded";
  assert.equal(await ears.words(), undefined);
  assert.equal(await ears.words(), undefined, "it does not ask again during this call");
});

test("the list of terms stays within the limits", () => {
  assert.deepEqual(fittingTerms(["a", "b", "a"]), ["a", "b"]);
  assert.equal(fittingTerms(Array.from({ length: 300 }, (_, i) => `t${i}`)).length, 100);
  assert.ok(fittingTerms(Array.from({ length: 90 }, (_, i) => `${i}`.padEnd(20, "x"))).join("").length <= 1_000);
});

test("only Twilio's messages about sound are read", () => {
  assert.deepEqual(parseStream('{"event":"start","start":{"callSid":"CA1"}}'), { event: "start", callSid: "CA1" });
  assert.deepEqual(parseStream('{"event":"media","media":{"payload":"AA=="}}'), { event: "media", sound: "AA==" });
  for (const raw of ["no json", "null", '{"event":"start"}', '{"event":"mark"}']) {
    assert.equal(parseStream(raw), undefined, raw);
  }
});

async function callWithEars(t: TestContext, env = {}) {
  const scribe = await FakeScribe.start();
  const DATA_DIR = mkdtempSync(join(tmpdir(), "safeline-test-"));
  const config = loadConfig({
    DATA_DIR,
    PORT: "0",
    DUTY_PORT: "0",
    MS_PER_CHARACTER: "0",
    ELEVENLABS_API_KEY: FAKE_KEY,
    EARS_WAIT_MS: "150",
    ...env,
  });
  const app = await startApp(config, {
    llm: new ScriptedClient(1),
    control: FakePhone.control,
    earsUrl: scribe.url,
  });
  t.after(async () => {
    await app.close();
    scribe.close();
  });
  const phone = await FakePhone.dial(app.localUrl);
  const heard = () =>
    app.line.call(phone.callSid)!.view.transcript.flatMap((l) => (l.who === "caller" ? [l.text] : []));
  return { scribe, app, phone, heard };
}

test("if the second ears are silent, Twilio's words count and the call goes on", async (t) => {
  const { scribe, phone, heard } = await callWithEars(t);
  await phone.hears(/automated assistant/);
  scribe.isSilent = true;
  phone.say("They haven't paid me for three weeks.", "en-GB", "They haven't played me for three weeks.");
  await phone.hears(/Where is this/);
  assert.deepEqual(heard(), ["They haven't played me for three weeks."]);
});

test("danger does not wait for the second ears", async (t) => {
  const { scribe, phone } = await callWithEars(t, { EARS_WAIT_MS: "60000" });
  await phone.hears(/automated assistant/);
  scribe.isSilent = true;
  phone.say("There is a fire in our house.");
  await phone.hears(/call 1 1 2 now/);
});

test("danger that only the second ears understood counts too", async (t) => {
  const { phone } = await callWithEars(t);
  await phone.hears(/automated assistant/);
  phone.say("There is a fire in our house.", "en-GB", "There is a tyre in our house.");
  await phone.hears(/call 1 1 2 now/);
});

test("a key pressed right after a sentence waits its turn, and STOP does not", async (t) => {
  const { scribe, app, phone, heard } = await callWithEars(t);
  await phone.hears(/automated assistant/);
  phone.say("My room is cold.");
  phone.press("2");
  await phone.hears(/Co się stało/);
  assert.deepEqual(heard(), ["My room is cold.", "[key 2]"]);

  scribe.isSilent = true;
  phone.say("W pokoju jest zimno.");
  await sleep(30);
  const session = app.line.call(phone.callSid)!;
  session.stop("Robin");
  await phone.ends();
  await sleep(200);
  assert.equal(heard().includes("W pokoju jest zimno."), false, "what came too late changes nothing");
  assert.equal(phone.isOverheard, false, "after STOP nobody listens");
});

test("nobody listens in without a key, in detect mode or on a retry", async (t) => {
  const { app } = await callWithEars(t, { ELEVENLABS_API_KEY: "" });
  assert.equal(app.line.hasEars(false), false);
  const detect = await callWithEars(t, {
    LANGUAGE_MODE: "detect",
    DETECT_SPEECH_MODEL: "flux-general-multi-v1.5",
  });
  assert.equal(detect.app.line.hasEars(false), false);
  assert.equal(detect.phone.isOverheard, false);
});

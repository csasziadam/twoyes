import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { type Env, loadConfig } from "../src/config.ts";
import { Locales, loadLocales, readLocaleFiles } from "../src/locales.ts";
import { parseFromTwilio, parseHandoff } from "../src/relay.ts";
import { afterTwiml, dialledTwiml, startTwiml } from "../src/twiml.ts";

const PUBLIC_URL = "https://line.example.com";
const config = (env: Env = {}) => loadConfig({ PUBLIC_URL, ...env });
const DIR = join(import.meta.dirname, "..", "locales");
const locales = loadLocales(DIR, ["en", "pl"]);
const DETECT = { LANGUAGE_MODE: "detect", DETECT_SPEECH_MODEL: "flux-general-multi-v1.5" };

test("an incoming call is connected to our WebSocket", () => {
  const twiml = startTwiml(config(), locales);
  assert.match(twiml, /<Connect action="https:\/\/line\.example\.com\/voice\/after" method="POST">/);
  assert.match(twiml, /<ConversationRelay [^>]*url="wss:\/\/line\.example\.com\/relay"/);
  assert.match(twiml, /dtmfDetection="true"/);
  assert.match(twiml, /events="speaker-events"/);
  assert.match(twiml, /transcriptionLanguage="en-GB"/);
  assert.match(twiml, /<Language code="pl-PL"[^>]*voice="T0oFKhodSNDM2GD8c8iA-v4_turbo"/);
});

test("names to expect reach the speech recognition", () => {
  const twiml = startTwiml(config({ SPEECH_HINTS: "Venlo, Den Bosch" }), locales);
  assert.match(twiml, /<ConversationRelay [^>]*hints="Venlo,Den Bosch,wages,/);
  assert.match(startTwiml(config(), locales), /hints="wages,/, "the words of the trade are always there");
});

const TRIAL = {
  SPEECH_TRIAL: "Google/long, Deepgram/nova-3-general+names",
  SPEECH_HINTS: "Venlo,Tilburg",
};
const INVALID = {
  handoff: undefined,
  emergencyNumber: "112",
  sessionStatus: "failed",
  errorCode: "64101",
} as const;

test("every language brings its own speech recognition", () => {
  const files = readLocaleFiles(DIR);
  const google = { transcriptionProvider: "Google", speechModel: "long" } as const;
  const all = files.map((l) => (l.id === "pl" ? { ...l, ...google } : l));
  const twiml = startTwiml(config(), new Locales(all, ["en", "pl"]));
  assert.match(twiml, /<ConversationRelay [^>]*transcriptionProvider="Deepgram"/);
  const polish = twiml.match(/<Language code="pl-PL"[^>]*>/)?.[0] ?? "";
  assert.match(polish, /transcriptionProvider="Google" speechModel="long"/);
});

test("only a call that the line places itself can compare recognisers", () => {
  const trial = startTwiml(config(TRIAL), locales, { outbound: true });
  assert.match(trial, /<ConversationRelay [^>]*events="speaker-events config-updated"/);
  const backup = trial.match(/<Failover>.*<\/Failover>/)?.[0] ?? "";
  for (const code of ["en-GB", "pl-PL"]) {
    assert.match(backup, new RegExp(`<Language code="${code}" transcriptionProvider="Google" speechModel="long"`));
  }
  assert.doesNotMatch(trial, /hints=/, "the first recogniser must not get the names by accident");

  const incoming = startTwiml(config(TRIAL), locales);
  assert.equal(incoming, startTwiml(config({ SPEECH_HINTS: TRIAL.SPEECH_HINTS }), locales));
  assert.doesNotMatch(incoming, /Failover|config-updated/);
});

test("if Twilio refuses the settings of a trial, the call starts without them", () => {
  const retry = afterTwiml(config(TRIAL), locales, { ...INVALID, outbound: true });
  assert.match(retry, /<ConversationRelay [^>]*speechModel="nova-3-general"/);
  assert.match(retry, /<Parameter name="outbound" value="true"/, "it is still a trial call");
  assert.doesNotMatch(retry, /Failover|config-updated/);
  const second = afterTwiml(config(TRIAL), locales, { ...INVALID, outbound: true, isRetry: true });
  assert.doesNotMatch(second, /ConversationRelay/);
  assert.doesNotMatch(afterTwiml(config(TRIAL), locales, INVALID), /ConversationRelay/);
});

test("detection asks for Flux and listens for all languages", () => {
  const twiml = startTwiml(config(DETECT), locales);
  assert.match(twiml, /transcriptionLanguage="multi"/);
  assert.match(twiml, /speechModel="flux-general-multi-v1\.5"/);
  assert.doesNotMatch(twiml, /turnDetection/);
});

test("if Twilio refuses the Flux model, the caller gets the menu, but only once", () => {
  const retry = afterTwiml(config(DETECT), locales, INVALID);
  assert.match(retry, /<ConversationRelay [^>]*speechModel="nova-3-general"/);
  assert.match(retry, /voice\/after\?retry=1/);
  const second = afterTwiml(config(DETECT), locales, { ...INVALID, isRetry: true });
  assert.doesNotMatch(second, /ConversationRelay/);
  assert.match(second, /technical problem.*1 1 2.*<Hangup\/>/);
});

test("after STOP the caller hears one sentence in their language, then the line closes", () => {
  const handoff = { reason: "stopped", language: "pl", voice: "female" } as const;
  const twiml = afterTwiml(config(), locales, { handoff, emergencyNumber: "112" });
  assert.match(twiml, /<Say language="pl-PL" voice="Polly\.Ola-Neural">Rozmowa została zatrzymana/);
  assert.match(twiml, /<Hangup\/>/);
  assert.doesNotMatch(twiml, /<Dial|<Connect/);
});

test("Twilio's own sentences keep the language and the voice of the call", () => {
  const all = loadLocales(DIR, ["en", "pl", "ro", "hu", "nl"]);
  const spoken = (language: string, voice: "female" | "male") => {
    // The session broke off, so there is no handoff.
    const call = { handoff: undefined, emergencyNumber: "112", language, voice } as const;
    return afterTwiml(config(), all, { ...call, sessionStatus: "failed" }).match(/<Say [^>]*>/)?.[0];
  };
  assert.equal(spoken("pl", "male"), '<Say language="pl-PL" voice="Google.pl-PL-Wavenet-G">');
  assert.equal(spoken("nl", "female"), '<Say language="nl-NL" voice="Polly.Laura-Neural">');
  // Twilio has no male Hungarian voice of its own.
  assert.equal(spoken("hu", "male"), '<Say language="hu-HU" voice="Google.hu-HU-Wavenet-B">');
  assert.match(dialledTwiml(all, "en", "busy", "112", "male"), /voice="Polly\.Brian-Neural"/);
  assert.equal(parseHandoff('{"reason":"done","voice":"loud"}')?.voice, undefined);
});

test("a caller who wants a person is connected, and told if nobody answers", () => {
  const handoff = { reason: "human", language: "en", voice: "female" } as const;
  const live = config({ DUTY_PHONE: "+310000000" });
  const twiml = afterTwiml(live, locales, { handoff, emergencyNumber: "112" });
  assert.match(twiml, /<Dial [^>]*timeout="25"[^>]*>\+310000000<\/Dial>/);
  assert.match(twiml, /<Dial [^>]*timeLimit="600"/);
  assert.match(twiml, /dialled\?language=en&amp;voice=female"/);
  assert.match(dialledTwiml(locales, "en", "no-answer", "112"), /Nobody could pick up.*1 1 2/);
  assert.doesNotMatch(dialledTwiml(locales, "en", "completed", "112"), /<Say/);
});

test("messages from Twilio are read, anything else is ignored", () => {
  const setup = { type: "setup", sessionId: "VX1", callSid: "CA1", from: "+1", to: "+2" };
  const parsed = (more: object) => parseFromTwilio(JSON.stringify({ ...setup, ...more }));
  assert.deepEqual(parsed({ direction: "inbound" }), { ...setup, outbound: false });
  assert.deepEqual(parsed({ direction: "outbound-api" }), { ...setup, outbound: true });
  // Twilio documents the direction for the webhook only, so the webhook passes it on.
  const customParameters = { outbound: "true" };
  assert.deepEqual(parsed({ direction: "inbound", customParameters }), { ...setup, outbound: true });
  assert.deepEqual(
    parseFromTwilio('{"type":"prompt","voicePrompt":"Hi","lang":"en-GB","last":true}'),
    { type: "prompt", voicePrompt: "Hi", lang: "en-GB", last: true },
  );
  const talking = '{"type":"info","name":"clientSpeaking","value":"on"}';
  assert.deepEqual(parseFromTwilio(talking), { type: "caller-talking", on: true });
  assert.equal(parseFromTwilio(talking.replace("client", "agent")), undefined);
  for (const bad of ["", "null", "[]", '{"type":"setup"}', '{"type":"new"}', "{"]) {
    assert.equal(parseFromTwilio(bad), undefined, bad);
  }
  assert.equal(parseHandoff('{"reason":"other"}'), undefined);
  assert.equal(parseHandoff("not json"), undefined);
});

test("unsafe or incomplete settings are refused at the start", () => {
  const live = {
    MODE: "live",
    TWILIO_ACCOUNT_SID: "AC_test",
    TWILIO_AUTH_TOKEN: "test",
    LLM: "bedrock",
    BEDROCK_MODEL_ID: "test-model",
  };
  assert.equal(config(live).mode, "live");
  assert.throws(() => config({ ...live, TWILIO_AUTH_TOKEN: "" }), /TWILIO_AUTH_TOKEN/);
  assert.throws(() => config({ ...live, PUBLIC_URL: "http://line.example.com" }), /https/);
  assert.throws(() => config({ ...live, LLM: "scripted" }), /real language model/);
  assert.throws(() => config({ LLM: "bedrock" }), /BEDROCK_MODEL_ID/);
  assert.throws(() => config({ ...DETECT, DETECT_SPEECH_MODEL: "flux" }), /understand pl/);
  assert.throws(() => config({ LANGUAGE_MODE: "guess" }), /LANGUAGE_MODE/);
  const trial = (list: string, env: Env = {}) => () => config({ SPEECH_TRIAL: list, ...env });
  assert.throws(trial("Google/telephony"), /Google telephony does not understand pl/);
  assert.throws(trial("Deepgram/flux-general-multi"), /does not understand pl/);
  assert.throws(trial("Google/nova-3-general"), /Google has no model "nova-3-general"/);
  assert.throws(trial("Whisper/large"), /not a recogniser/);
  assert.throws(trial("Deepgram/nova-3-general+names"), /needs SPEECH_HINTS/);
  assert.throws(trial("Google/long", DETECT), /needs LANGUAGE_MODE=menu/);
  assert.equal(trial("Google/long,Deepgram/flux-general-multi-v1.5")().speechTrial.length, 2);
  assert.throws(() => config({ BEDROCK_MODEL_FIELDS: "[1]" }), /JSON object/);
  assert.throws(() => config({ ...live, MAX_CALLS_PER_DAY: "0" }), /above zero/);
  assert.throws(() => config({ ...live, MAX_CALL_MS: "0" }), /above zero/);
  assert.throws(() => config({ TEST_PAGE_CODE: "short" }), /at least 12/);
  assert.equal(config({ HOST: "0.0.0.0" }).host, "127.0.0.1", "local mode stays local");
});

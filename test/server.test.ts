/** The real servers on this computer, with signed requests like Twilio's. Needs local ports. */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import twilio from "twilio";
import { WebSocket } from "ws";
import { startApp } from "../src/app.ts";
import { type Env, loadConfig } from "../src/config.ts";
import { ScriptedClient } from "../src/llm/scripted.ts";
import { FakeOfficer } from "../src/sim/officer.ts";
import { FakePhone } from "../src/sim/phone.ts";

const PUBLIC_URL = "https://line.example.com";
const TOKEN = "test-token";
const LIVE: Env = {
  MODE: "live",
  PUBLIC_URL,
  TWILIO_ACCOUNT_SID: "AC_test",
  TWILIO_AUTH_TOKEN: TOKEN,
  LLM: "bedrock",
  BEDROCK_MODEL_ID: "test-model",
};

function start(env: Env = {}) {
  const DATA_DIR = mkdtempSync(join(tmpdir(), "safeline-test-"));
  const config = loadConfig({ DATA_DIR, PORT: "0", DUTY_PORT: "0", MS_PER_CHARACTER: "0", ...env });
  // Nothing in the tests may reach AWS or Twilio, not even in live mode.
  return startApp(config, { llm: new ScriptedClient(1), control: { hangUp: async () => {} } });
}

const sign = (url: string, params: Record<string, string>) => ({
  "x-twilio-signature": twilio.getExpectedTwilioSignature(TOKEN, url, params),
});

function openRelay(url: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { headers });
    socket.once("open", () => {
      socket.close();
      resolve("open");
    });
    socket.once("error", (error) => resolve(error.message));
  });
}

/** fetch does not let us choose the Host header. */
function get(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    httpRequest(url, { headers }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    })
      .on("error", reject)
      .end();
  });
}

test("live mode only accepts requests signed by Twilio", async () => {
  const app = await start(LIVE);
  try {
    const body = new URLSearchParams({ CallSid: "CA1" });
    const post = (headers: Record<string, string>) =>
      fetch(`${app.localUrl}/voice`, { method: "POST", body, headers }).then((r) => r.status);
    assert.equal(await post({}), 403);
    assert.equal(await post({ "x-twilio-signature": "wrong" }), 403);
    assert.equal(await post(sign(`${PUBLIC_URL}/voice`, { CallSid: "CA1" })), 200);
    assert.equal(await post(sign(`${PUBLIC_URL}/voice`, { CallSid: "CA2" })), 403);

    const relay = `${app.localUrl.replace("http", "ws")}/relay`;
    assert.match(await openRelay(relay, {}), /403/);
    assert.match(await openRelay(relay, sign("wss://other.example.com/relay", {})), /403/);
    assert.equal(await openRelay(relay, sign("wss://line.example.com/relay", {})), "open");
  } finally {
    await app.close();
  }
});

test("a signed call runs from the first webhook to the last", async () => {
  const app = await start(LIVE);
  try {
    const phone = await FakePhone.dial(PUBLIC_URL, { sign, localUrl: app.localUrl });
    await phone.hears(/automated assistant/);
    phone.say("My shifts change every day.");
    await phone.hears(/Where is this/);
    const officer = new FakeOfficer(app.dutyUrl, "Robin");
    assert.equal(await officer.stop(phone.callSid), 200);
    assert.match(await phone.ends(), /has stopped this call.*<Hangup\/>/);
    assert.deepEqual(phone.protocolErrors, []);
  } finally {
    await app.close();
  }
});

test("local mode does not talk to web pages", async () => {
  const app = await start();
  try {
    const relay = `${app.localUrl.replace("http", "ws")}/relay`;
    assert.match(await openRelay(relay, { origin: "https://evil.example.com" }), /403/);
    assert.equal(await openRelay(relay, {}), "open");
  } finally {
    await app.close();
  }
});

test("the duty console cannot be used from another web page", async () => {
  const app = await start();
  try {
    const stop = `${app.dutyUrl}/api/calls/CA1/stop`;
    const post = (headers: Record<string, string>) =>
      fetch(stop, { method: "POST", body: "{}", headers }).then((r) => r.status);
    assert.equal(await post({}), 403, "needs our own header");
    const header = { "x-safeline-duty": "1" };
    assert.equal(await post({ ...header, origin: "https://evil.example.com" }), 403);
    assert.equal(await post(header), 404, "there is no such call");
    assert.equal(await get(`${app.dutyUrl}/api/state`, { host: "evil.example.com" }), 403);
    assert.equal(await get(`${app.dutyUrl}/`, {}), 200);
    assert.equal(await get(`${app.dutyUrl}/../package.json`, {}), 404);
    assert.equal(await get(`${app.localUrl}/api/state`, {}), 404, "the public side has no console");
  } finally {
    await app.close();
  }
});

test("a call that was stopped cannot come back", async () => {
  const app = await start();
  try {
    const phone = await FakePhone.dial(app.localUrl);
    await phone.hears(/automated assistant/);
    await new FakeOfficer(app.dutyUrl, "Robin").stop(phone.callSid);
    await phone.ends();
    const response = await fetch(`${app.localUrl}/voice/after`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: phone.callSid, SessionStatus: "failed" }),
    });
    assert.match(await response.text(), /has stopped this call/);
    const setup = { type: "setup", sessionId: "VX2", callSid: phone.callSid, from: "", to: "" } as const;
    assert.throws(() => app.line.startCall(setup, () => {}), /already has a session/);
  } finally {
    await app.close();
  }
});

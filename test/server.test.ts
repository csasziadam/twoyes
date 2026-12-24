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
    const setup = { type: "setup", sessionId: "VX2", callSid: phone.callSid, from: "", to: "", outbound: false } as const;
    assert.throws(() => app.line.startCall(setup, () => {}), /already has a session/);
  } finally {
    await app.close();
  }
});

const CODE = "a-long-access-code";

test("the test page does not exist unless it has a code", async () => {
  const app = await start();
  try {
    assert.equal(await get(`${app.localUrl}/try`, {}), 404);
    assert.equal(await get(`${app.localUrl}/try/api/state`, {}), 404);
  } finally {
    await app.close();
  }
});

test("the test page needs the code, and only its own page may use it", async () => {
  const app = await start({ ...LIVE, TEST_PAGE_CODE: CODE });
  try {
    const signIn = (code: string, headers: Record<string, string>) =>
      fetch(`${app.localUrl}/try/api/sign-in`, {
        method: "POST",
        body: JSON.stringify({ code }),
        headers,
      });
    const ours = { origin: PUBLIC_URL, "x-safeline-duty": "1" };
    assert.equal(await get(`${app.localUrl}/try`, {}), 200);
    assert.equal(await get(`${app.localUrl}/trying`, {}), 404);
    assert.equal(await get(`${app.localUrl}/try/duty.js`, {}), 401);
    assert.equal(await get(`${app.localUrl}/try/api/state`, {}), 401);
    assert.equal(await get(`${app.localUrl}/try/api/events`, { cookie: "safeline_visitor=x" }), 401);
    assert.equal((await signIn("not-the-right-code", ours)).status, 403);
    assert.equal((await signIn(CODE, { ...ours, origin: "https://evil.example.com" })).status, 403);
    assert.equal((await signIn(CODE, { "x-safeline-duty": "1" })).status, 403);

    const response = await signIn(CODE, ours);
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie") ?? "";
    for (const part of [/HttpOnly/, /Secure/, /SameSite=Strict/, /Path=\/try/]) assert.match(cookie, part);
    const stop = (path: string, headers: Record<string, string>) =>
      fetch(app.localUrl + path, { method: "POST", body: "{}", headers }).then((r) => r.status);
    assert.equal(await stop("/try/api/calls/CA1/stop", ours), 401, "a stranger");
    const signedIn = { ...ours, cookie: cookie.split(";")[0]! };
    assert.equal(await stop("/try/api/calls/CA1/stop", signedIn), 404, "no such call");
    assert.equal(await stop("/api/calls/CA1/stop", signedIn), 404, "the duty console stays private");
  } finally {
    await app.close();
  }
});

test("a visitor sees and stops only their own call", async () => {
  const app = await start({ TEST_PAGE_CODE: CODE });
  try {
    const kim = await FakeOfficer.visitor(app.localUrl, CODE, "Kim");
    const theirs = await FakePhone.dial(app.localUrl);
    const mine = await FakePhone.dial(app.localUrl);
    mine.press(`*${kim.phoneCode}`);
    await mine.hears(/now a test call/);
    theirs.say("My shifts change every day.");
    await theirs.hears(/Where is this/);

    const state = await kim.page.state();
    assert.deepEqual(state.calls.map((c) => c.callSid), [mine.callSid]);
    assert.ok(state.log.length > 0 && state.log.every((e) => e.call === mine.callSid));
    assert.doesNotMatch(JSON.stringify(state), /shifts change/);
    assert.equal(await kim.page.stop(theirs.callSid), 404);
    assert.equal(await kim.page.stop(mine.callSid), 200);
    assert.match(await mine.ends(), /has stopped this call/);
    const stopped = app.line.log.recent.find((e) => e.type === "call.stopped");
    assert.equal(stopped?.by, "Kim (test page)");
    assert.equal(app.line.call(theirs.callSid)?.view.state, "live");
  } finally {
    await app.close();
  }
});

test("a caller over the limit hears the emergency number instead of a dead line", async () => {
  const app = await start({ ...LIVE, MAX_CALLS_PER_NUMBER: "1" });
  try {
    const dial = (from: string, to?: string) =>
      FakePhone.dial(PUBLIC_URL, { sign, localUrl: app.localUrl, from, ...(to ? { to } : {}) });
    const first = await dial("+310000678");
    first.hangUp();
    await first.ends();
    const again = await dial("+310000678", "+442079460000");
    assert.match(again.finalTwiml ?? "", /call 9 9 9\..*dzwonić pod 9 9 9\..*<Hangup\/>/);
    assert.doesNotMatch(again.finalTwiml ?? "", /<Connect|<Reject/);
    const other = await dial("+310000567");
    await other.hears(/automated assistant/);
  } finally {
    await app.close();
  }
});

test("if usage cannot be saved, no call is taken", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = await start();
  try {
    t.mock.method(app.line.limits, "admit", () => {
      throw new Error("disk full");
    });
    const phone = await FakePhone.dial(app.localUrl);
    assert.match(phone.finalTwiml ?? "", /can't take your call.*<Hangup\/>/);
  } finally {
    await app.close();
  }
});

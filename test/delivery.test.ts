/** Real delivery, with a stand-in for Twilio. Nothing here leaves this computer. */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type Env, loadConfig } from "../src/config.ts";
import { createCourier, type Post, twilioPost } from "../src/delivery.ts";
import { Line } from "../src/line.ts";
import type { LlmEvent, LlmRequest } from "../src/llm/types.ts";
import type { ToTwilio } from "../src/relay.ts";

const LIVE: Env = {
  MODE: "live",
  PUBLIC_URL: "https://line.example.com",
  TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000",
  TWILIO_AUTH_TOKEN: "test",
  LLM: "bedrock",
  BEDROCK_MODEL_ID: "test",
  MS_PER_CHARACTER: "0",
};
const SMS: Env = { ...LIVE, SMS_FROM: "+310000567" };
const EMAIL: Env = { ...LIVE, EMAIL_FROM: "line@example.com", AUTHORITY_EMAIL: "inspector@example.org" };
const CODE = "a-long-access-code";

const tool = (name: string, input: Record<string, unknown>): LlmEvent => ({
  type: "tool",
  call: { id: name, name, input },
});
const SAVE = tool("save_report", {
  category: "pay",
  summary: "Not paid for three weeks.",
  location: "Venlo",
  country: "Netherlands",
  employer: "Northfield Packing",
  caller_confirmed: true,
});

/** A call in which the caller confirms a report and asks to have it sent. */
async function callThatSends(env: Env, input: Record<string, unknown>, { down = false, visitor = false } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "twoyes-test-"));
  const config = loadConfig({ ...env, DATA_DIR: dataDir, ...(visitor ? { TEST_PAGE_CODE: CODE } : {}) });
  const out: Record<string, unknown>[] = [];
  const accept = async (message: Record<string, unknown>) => {
    if (down) throw new Error("Twilio Messaging answered 500 (no code)");
    out.push(message);
    return "SM1";
  };
  const post: Post = { text: accept, email: accept };
  const requests: LlmRequest[] = [];
  const answers = [[SAVE, tool("request_send", input)]];
  const line = new Line(config, {
    courier: createCourier(config, post),
    control: { hangUp: async () => {}, redirect: async () => {} },
    llm: {
      name: "puppet",
      async *stream(request) {
        requests.push({ ...request, messages: structuredClone([...request.messages]) });
        yield* answers.shift() ?? [{ type: "text", text: "Okay." } as const];
      },
    },
  });
  const sent: ToTwilio[] = [];
  const numbers = { from: "+310000678", to: "+310000567", outbound: false };
  const session = line.startCall({ type: "setup", sessionId: "VX1", callSid: "CA1", ...numbers }, (m) => sent.push(m));
  if (visitor) {
    const { phoneCode } = line.visitors!.signIn(CODE)!;
    for (const digit of `*${phoneCode}`) session.handle({ type: "dtmf", digit });
  }
  const says = async (voicePrompt: string) => {
    session.handle({ type: "prompt", voicePrompt, lang: "en-GB", last: true });
    await sleep(10);
  };
  await says("Yes, that is right, please send it.");
  return {
    line,
    out,
    says,
    requests,
    approval: () => line.brake.list.at(-1),
    speech: () => sent.map((m) => (m.type === "text" ? m.token : "")).join(""),
    kept: (folder: string) => readdirSync(join(dataDir, folder)).length,
  };
}

test("a text message leaves only after the caller and the person on duty said yes", async () => {
  const c = await callThatSends(SMS, { to: "sms", sms_text: "We saved your report." });
  assert.equal(c.approval()?.state, "awaiting_caller");
  await c.says("Yes.");
  assert.equal(c.approval()?.state, "awaiting_duty");
  assert.deepEqual(c.out, []);
  await c.line.brake.decide(c.approval()!.id, true, "Robin");
  assert.deepEqual(c.out, [{ from: "+310000567", to: "+310000678", body: "We saved your report." }]);
  assert.equal(c.line.log.read().at(-1)?.message, "SM1");
  assert.equal(c.kept("outbox"), 1);
  c.line.close();
});

test("a report goes to the configured address, and the person on duty sees that address", async () => {
  const c = await callThatSends(EMAIL, { to: "authority" });
  await c.says("Yes.");
  assert.equal(c.approval()?.address, "inspector@example.org");
  await c.line.brake.decide(c.approval()!.id, true, "Robin");
  assert.equal(c.out.length, 1);
  assert.equal(c.out[0]?.to, "inspector@example.org");
  assert.match(String(c.out[0]?.text), /Not paid for three weeks/);
  c.line.close();
});

test("a no from the person on duty sends nothing", async () => {
  const c = await callThatSends(SMS, { to: "sms", sms_text: "We saved your report." });
  await c.says("Yes.");
  await c.line.brake.decide(c.approval()!.id, false, "Robin");
  assert.deepEqual(c.out, []);
  c.line.close();
});

test("a live line does not offer what it cannot send", async () => {
  const c = await callThatSends(SMS, { to: "employer" });
  assert.equal(c.approval(), undefined);
  assert.match(c.requests[0]!.system, /cannot send: report to the labour inspectorate, report to the employer\./);
  assert.doesNotMatch(c.speech(), /nobody can take it back/);
  c.line.close();
});

test("if Twilio refuses the message, the caller hears that nothing was sent", async () => {
  const c = await callThatSends(SMS, { to: "sms", sms_text: "We saved your report." }, { down: true });
  await c.says("Yes.");
  await c.line.brake.decide(c.approval()!.id, true, "Robin");
  assert.equal(c.approval()?.state, "failed");
  assert.match(c.speech(), /went wrong/);
  c.line.close();
});

test("nothing from a visitor's test call is ever delivered", async () => {
  const c = await callThatSends({ ...SMS, ...EMAIL }, { to: "authority" }, { visitor: true });
  await c.says("Yes.");
  assert.equal(c.approval()?.address, undefined);
  await c.line.brake.decide(c.approval()!.id, true, "Kim");
  assert.equal(c.approval()?.state, "sent");
  assert.deepEqual(c.out, []);
  assert.deepEqual([c.kept("outbox"), c.kept("test-outbox")], [0, 1]);
  c.line.close();
});

test("on your own computer nothing leaves it, whatever is set", async () => {
  const courier = createCourier(loadConfig({ SMS_FROM: "+310000567" }), {
    text: () => assert.fail("sent"),
    email: () => assert.fail("sent"),
  });
  assert.equal(courier.canSend("employer"), true);
  assert.equal(await courier.send({ kind: "sms" } as never), undefined);
});

test("an e-mail carries the words of a caller as plain text, never as a template", async () => {
  let body: { content: { text: string }; to: { variables: { text: string } }[] } | undefined;
  const answer = (status: number) =>
    (async (_: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response('{"operationId":"op1"}', { status });
    }) as typeof fetch;
  const message = { from: "a@example.com", to: "b@example.com", subject: "S", text: "{{ secret }}" };
  assert.equal(await twilioPost("AC0", "token", answer(202)).email(message), "op1");
  assert.equal(body?.content.text, "{{ text }}");
  assert.equal(body?.to[0]?.variables.text, "{{ secret }}");
  await assert.rejects(twilioPost("AC0", "token", answer(403)).email(message), /answered 403$/);
});

test("settings for delivery that cannot work are refused at the start", () => {
  assert.throws(() => loadConfig({ SMS_FROM: "TwoYes" }), /SMS_FROM/);
  assert.throws(() => loadConfig({ AUTHORITY_EMAIL: "a@example.org" }), /need EMAIL_FROM/);
  assert.throws(() => loadConfig({ EMAIL_FROM: "nobody" }), /must be e-mail addresses/);
});

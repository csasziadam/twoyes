import assert from "node:assert/strict";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type Approval, Brake, type Proposal } from "../src/brake.ts";
import { DecisionLog } from "../src/log.ts";

const PROPOSAL: Proposal = {
  kind: "authority",
  recipient: "Labour inspectorate",
  text: "Report text",
  reportId: "SL-TEST2",
  includeName: false,
};

function setUp({ timeoutMs = 60_000, deliver = async (_: Approval) => {} } = {}) {
  const log = new DecisionLog(mkdtempSync(join(tmpdir(), "safeline-test-")));
  const delivered: Approval[] = [];
  const brake = new Brake({
    log,
    timeoutMs,
    onChange: () => {},
    deliver: async (approval) => {
      await deliver(approval);
      delivered.push(approval);
    },
  });
  return { log, brake, delivered, types: () => log.read().map((e) => e.type) };
}

test("sending needs the caller first and then a named person", async () => {
  const { brake, delivered, types } = setUp();
  const { id } = brake.propose("CA1", PROPOSAL);
  await assert.rejects(brake.decide(id, true, "Robin"), /already awaiting_caller/);
  brake.callerAgreed(id);
  await assert.rejects(brake.decide(id, true, "  "), /needs the name/);
  assert.equal(delivered.length, 0);
  const approval = await brake.decide(id, true, "Robin");
  assert.equal(approval.state, "sent");
  assert.equal(approval.decidedBy, "Robin");
  assert.deepEqual(types(), [
    "approval.proposed",
    "approval.caller_agreed",
    "approval.approved",
    "approval.sent",
  ]);
  brake.close();
});

test("two clicks at the same moment send once", async () => {
  const { brake, delivered } = setUp({ deliver: async () => void (await sleep(10)) });
  const { id } = brake.propose("CA1", PROPOSAL);
  brake.callerAgreed(id);
  const results = await Promise.allSettled([
    brake.decide(id, true, "Robin"),
    brake.decide(id, true, "Robin"),
  ]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected"]);
  assert.equal(delivered.length, 1);
});

test("a no from anyone, or no answer at all, sends nothing", async () => {
  const { brake, delivered, types } = setUp({ timeoutMs: 20 });
  const declined = brake.propose("CA1", PROPOSAL);
  brake.callerDeclined(declined.id);
  const rejected = brake.propose("CA1", PROPOSAL);
  brake.callerAgreed(rejected.id);
  await brake.decide(rejected.id, false, "Robin");
  const expired = brake.propose("CA1", PROPOSAL);
  brake.callerAgreed(expired.id);
  await sleep(40);
  assert.deepEqual([declined.state, rejected.state, expired.state], ["declined", "rejected", "expired"]);
  await assert.rejects(brake.decide(expired.id, true, "Robin"), /already expired/);
  assert.equal(delivered.length, 0);
  assert.ok(types().includes("approval.expired"));
});

test("a cancelled request can never be approved", async () => {
  const { brake, delivered } = setUp();
  const { id } = brake.propose("CA1", PROPOSAL);
  brake.callerAgreed(id);
  brake.cancel("CA1", "stopped");
  await assert.rejects(brake.decide(id, true, "Robin"), /already cancelled/);
  assert.equal(delivered.length, 0);
});

test("one open request per call", () => {
  const { brake } = setUp();
  brake.propose("CA1", PROPOSAL);
  assert.throws(() => brake.propose("CA1", PROPOSAL), /still waiting/);
  assert.ok(brake.propose("CA2", PROPOSAL));
});

test("if the decision cannot be logged, nothing is sent", async () => {
  const { brake, delivered, log } = setUp();
  const { id } = brake.propose("CA1", PROPOSAL);
  brake.callerAgreed(id);
  const append = log.append.bind(log);
  log.append = (type, ...rest) => {
    if (type === "approval.approved") throw new Error("disk full");
    return append(type, ...rest);
  };
  const approval = await brake.decide(id, true, "Robin");
  assert.equal(approval.state, "failed");
  assert.equal(delivered.length, 0);
});

test("the log goes on where it stopped and is private to this user", () => {
  const { log } = setUp();
  log.append("call.started", "CA1");
  const again = new DecisionLog(join(log.file, ".."));
  assert.equal(again.append("call.ended", "CA1").seq, 2);
  assert.equal(statSync(log.file).mode & 0o777, 0o600);
});

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type LimitSettings, Limits } from "../src/limits.ts";

const ANNA = "+447700900123";
const BEN = "+447700900456";
const NOON = Date.parse("2027-01-10T12:00:00Z");

function limits(settings: Partial<LimitSettings>, dir = mkdtempSync(join(tmpdir(), "safeline-test-"))) {
  const none = { callsAtOnce: 0, callsPerNumber: 0, callsPerDay: 0, minutesPerDay: 0, modelRequestsPerDay: 0 };
  return { dir, limits: new Limits({ ...none, ...settings }, dir) };
}

test("without limits every call is taken", () => {
  const { limits: l } = limits({});
  for (let i = 0; i < 500; i++) assert.equal(l.admit(`CA${i}`, ANNA), undefined);
});

test("only so many calls at once, and a place that is given back can be used again", () => {
  const { limits: l } = limits({ callsAtOnce: 2 });
  assert.equal(l.admit("CA1", ANNA), undefined);
  assert.equal(l.admit("CA1", ANNA), undefined, "Twilio may ask twice about the same call");
  assert.equal(l.admit("CA2", BEN), undefined);
  assert.equal(l.admit("CA3", BEN), "callsAtOnce");
  l.connected("CA1", ANNA);
  l.ended("CA1");
  assert.equal(l.admit("CA3", BEN), undefined);
});

test("a caller who hangs up before being connected does not hold a place", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOON });
  const { limits: l } = limits({ callsAtOnce: 1 });
  l.admit("CA1", ANNA);
  assert.equal(l.admit("CA2", BEN), "callsAtOnce");
  t.mock.timers.setTime(NOON + 31_000);
  assert.equal(l.admit("CA2", BEN), undefined);
  l.connected("CA2", BEN);
  t.mock.timers.setTime(NOON + 600_000);
  assert.equal(l.admit("CA3", ANNA), "callsAtOnce", "a connected call keeps its place");
});

test("one number cannot use up the day, and a restart does not help", () => {
  const settings = { callsPerNumber: 2, callsPerDay: 4 };
  const { limits: l, dir } = limits(settings);
  l.admit("CA1", ANNA);
  l.admit("CA2", ANNA);
  assert.equal(l.admit("CA3", ANNA), "callsPerNumber");
  const { limits: restarted } = limits(settings, dir);
  assert.equal(restarted.admit("CA4", ANNA), "callsPerNumber");
  assert.equal(restarted.admit("CA5", BEN), undefined);
  assert.equal(restarted.admit("CA6", BEN), undefined);
  assert.equal(restarted.admit("CA7", "+447700900789"), "callsPerDay");
  assert.equal(restarted.reached(), "callsPerDay");
  const file = readFileSync(join(dir, "usage.json"), "utf8");
  assert.doesNotMatch(file, /7700900/, "no phone number is stored");
});

test("callers who hide their number share half of the day", () => {
  const { limits: l } = limits({ callsPerNumber: 1, callsPerDay: 4 });
  assert.equal(l.admit("CA1", "anonymous"), undefined);
  assert.equal(l.admit("CA2", ""), undefined);
  assert.equal(l.admit("CA3", "anonymous"), "callsPerNumber");
  assert.equal(l.admit("CA4", ANNA), undefined);
});

test("minutes count while a call is running, and midnight starts a new day", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOON });
  const { limits: l } = limits({ minutesPerDay: 10 });
  l.admit("CA1", ANNA);
  l.connected("CA1", ANNA);
  t.mock.timers.setTime(NOON + 9 * 60_000);
  assert.equal(l.reached(), undefined);
  t.mock.timers.setTime(NOON + 10 * 60_000);
  assert.equal(l.reached(), "minutesPerDay");
  l.ended("CA1");
  assert.equal(l.reached(), "minutesPerDay");
  t.mock.timers.setTime(NOON + 12 * 3_600_000);
  assert.equal(l.reached(), undefined);
});

test("model requests and forwarded minutes count too, nonsense does not", () => {
  const { limits: l } = limits({ modelRequestsPerDay: 2, minutesPerDay: 2 });
  l.countModelRequest();
  l.addSeconds(Number(undefined));
  l.addSeconds(-500);
  l.addSeconds(119);
  assert.equal(l.reached(), undefined);
  l.countModelRequest();
  assert.equal(l.reached(), "modelRequestsPerDay");
  l.addSeconds(1);
  assert.equal(l.reached(), "minutesPerDay");
});

test("a visitor's test calls do not count against their number", () => {
  const { limits: l } = limits({ callsPerNumber: 1 });
  l.admit("CA1", ANNA);
  l.forgive("CA1");
  assert.equal(l.admit("CA2", ANNA), undefined);
  assert.equal(l.admit("CA3", ANNA), "callsPerNumber");
  l.forgive("no such call");
});

test("a damaged file does not close the line", (t) => {
  t.mock.method(console, "error", () => {});
  const { dir } = limits({});
  writeFileSync(join(dir, "usage.json"), "{");
  assert.equal(limits({ callsPerDay: 1 }, dir).limits.admit("CA1", ANNA), undefined);
});

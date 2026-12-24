import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { FallbackClient } from "../src/llm/fallback.ts";
import type { LlmClient, LlmRequest } from "../src/llm/types.ts";

type Step = string | number | Error;

/** Plays one list of steps per request: a word, a pause in milliseconds, or an error. */
class Model implements LlmClient {
  readonly name: string;
  asked = 0;
  readonly #answers: Step[][];

  constructor(name: string, ...answers: Step[][]) {
    this.name = name;
    this.#answers = answers;
  }

  async *stream(_: LlmRequest, signal: AbortSignal) {
    this.asked++;
    for (const step of this.#answers.shift() ?? [this.name]) {
      if (step instanceof Error) throw step;
      if (typeof step === "number") await sleep(step, undefined, { signal });
      else yield { type: "text" as const, text: step };
    }
  }
}

const REQUEST: LlmRequest = { system: "", messages: [], tools: [], language: "en" };

async function ask(client: LlmClient, signal = new AbortController().signal): Promise<string> {
  const words: string[] = [];
  for await (const event of client.stream(REQUEST, signal)) {
    if (event.type === "text") words.push(event.text);
  }
  return words.join(" ");
}

const quiet = (t: { mock: typeof test.mock }) => t.mock.method(console, "error", () => {});

test("a good first model is the only one that is asked", async () => {
  const first = new Model("first", ["one", 30, "two"]);
  const backup = new Model("backup");
  assert.equal(await ask(new FallbackClient(first, backup, 20)), "one two");
  assert.equal(backup.asked, 0, "only the first word has a deadline");
});

for (const [what, steps] of [
  ["is slow", [500, "late"]],
  ["fails", [new Error("throttled")]],
  ["says nothing", []],
] as [string, Step[]][]) {
  test(`if the first model ${what}, the backup answers, and the next answer comes at once`, async (t) => {
    quiet(t);
    const first = new Model("first", steps);
    const backup = new Model("backup");
    const client = new FallbackClient(first, backup, 20, 60);
    assert.equal(await ask(client), "backup");
    assert.equal(await ask(client), "backup");
    assert.equal(first.asked, 1, "the first model gets a rest");
    await sleep(70);
    assert.equal(await ask(client), "first", "and then another chance");
  });
}

test("an answer that breaks off is not started again by the backup", async (t) => {
  quiet(t);
  const backup = new Model("backup");
  const client = new FallbackClient(new Model("first", ["I will", new Error("cut")]), backup, 20);
  await assert.rejects(ask(client), /cut/);
  assert.equal(backup.asked, 0);
  assert.equal(await ask(client), "backup", "but the next answer comes from the backup");
});

test("a caller who interrupts does not count as a failure", async () => {
  const first = new Model("first", [500, "late"]);
  const backup = new Model("backup");
  const client = new FallbackClient(first, backup, 200);
  const caller = new AbortController();
  setTimeout(() => caller.abort(), 10);
  await assert.rejects(ask(client, caller.signal));
  assert.equal(backup.asked, 0);
  assert.equal(await ask(client), "first");
});

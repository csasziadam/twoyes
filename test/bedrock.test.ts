/** Checks what we would send to Bedrock. Nothing here calls it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readEvents, toBedrockInput, toBedrockMessages } from "../src/llm/bedrock.ts";
import type { LlmEvent } from "../src/llm/types.ts";
import { TOOLS } from "../src/prompt.ts";

test("messages take turns and start with the user", () => {
  const messages = toBedrockMessages([
    { role: "agent", text: "Okay, English. Now, tell me what happened." },
    { role: "caller", text: "They did not pay me." },
    { role: "agent", text: "", calls: [{ id: "t1", name: "save_report", input: { a: 1 } }] },
    { role: "tools", results: [{ id: "t1", text: "Saved.", isError: false }] },
    { role: "caller", text: "Hello?" },
    { role: "agent", text: "Good." },
    { role: "agent", text: "Is there anything else?" },
  ]);
  assert.deepEqual(
    messages.map((m) => m.role),
    ["user", "assistant", "user", "assistant", "user", "assistant"],
  );
  assert.deepEqual(messages[3]?.content, [
    { toolUse: { toolUseId: "t1", name: "save_report", input: { a: 1 } } },
  ]);
  assert.deepEqual(messages[4]?.content, [
    { toolResult: { toolUseId: "t1", content: [{ text: "Saved." }], status: "success" } },
    { text: "Hello?" },
  ]);
  assert.equal(messages[5]?.content?.length, 2);
});

test("the request carries the model, the tools and the extra model fields", () => {
  const request = { system: "Rules", messages: [], tools: TOOLS, language: "en" };
  const fields = { thinking: { type: "disabled" } };
  const input = toBedrockInput(request, "some-model", fields);
  assert.equal(input.modelId, "some-model");
  assert.equal(input.toolConfig?.tools?.length, TOOLS.length);
  assert.deepEqual(input.additionalModelRequestFields, fields);
  assert.ok(!("additionalModelRequestFields" in toBedrockInput(request, "some-model", {})));
});

type StreamEvent = Parameters<typeof readEvents>[0] extends AsyncIterable<infer E> ? E : never;

async function read(events: unknown[]) {
  async function* stream() {
    yield* events as StreamEvent[];
  }
  const result: LlmEvent[] = [];
  for await (const event of readEvents(stream())) result.push(event);
  return result;
}

const toolStart = (name: string) => ({
  contentBlockStart: { contentBlockIndex: 1, start: { toolUse: { toolUseId: "t1", name } } },
});
const toolInput = (input: string) => ({
  contentBlockDelta: { contentBlockIndex: 1, delta: { toolUse: { input } } },
});
const blockStop = { contentBlockStop: { contentBlockIndex: 1 } };

test("a streamed answer becomes speech, then a tool call that is announced early", async () => {
  const events = await read([
    { messageStart: { role: "assistant" } },
    { contentBlockDelta: { contentBlockIndex: 0, delta: { text: "Okay." } } },
    { contentBlockStop: { contentBlockIndex: 0 } },
    toolStart("save_report"),
    toolInput('{"category":'),
    toolInput('"pay"}'),
    blockStop,
    { messageStop: { stopReason: "tool_use" } },
  ]);
  assert.deepEqual(events, [
    { type: "text", text: "Okay." },
    { type: "tool-start", name: "save_report" },
    { type: "tool", call: { id: "t1", name: "save_report", input: { category: "pay" } } },
  ]);
});

test("a tool call that was cut off, or an error in the stream, is not swallowed", async () => {
  await assert.rejects(read([toolStart("save_report"), toolInput('{"category":'), blockStop]));
  const throttlingException = new Error("slow down");
  await assert.rejects(read([{ throttlingException }]), /slow down/);
});

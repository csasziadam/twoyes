/** Checks what we would send to Bedrock. Nothing here calls it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { toBedrockInput, toBedrockMessages } from "../src/llm/bedrock.ts";
import { TOOLS } from "../src/prompt.ts";

test("messages take turns and start with the user", () => {
  const messages = toBedrockMessages([
    { role: "agent", text: "Okay, English. Tell me what happened." },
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

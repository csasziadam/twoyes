/** Claude on Amazon Bedrock, through the streaming Converse API. */
import {
  BedrockRuntimeClient,
  type ContentBlock,
  ConverseStreamCommand,
  type ConverseStreamCommandInput,
  type ConverseStreamOutput,
  type Message as BedrockMessage,
} from "@aws-sdk/client-bedrock-runtime";
import type { Config } from "../config.ts";
import type { LlmClient, LlmEvent, LlmRequest, Message } from "./types.ts";

/** Spoken answers are short. A long one is a mistake, and the caller would have to sit through it. */
const MAX_TOKENS = 500;

function contentOf(message: Message): ContentBlock[] {
  switch (message.role) {
    case "caller":
      return [{ text: message.text }];
    case "agent":
      return [
        ...(message.text ? [{ text: message.text }] : []),
        ...(message.calls ?? []).map(({ id, name, input }) => ({
          toolUse: { toolUseId: id, name, input: input as never },
        })),
      ];
    case "tools":
      return message.results.map(({ id, text, isError }) => ({
        toolResult: {
          toolUseId: id,
          content: [{ text }],
          status: isError ? ("error" as const) : ("success" as const),
        },
      }));
  }
}

/** Bedrock wants the first message from the user, and roles that take turns. A call has neither. */
export function toBedrockMessages(messages: readonly Message[]): BedrockMessage[] {
  const result: { role: "user" | "assistant"; content: ContentBlock[] }[] = [];
  for (const message of messages) {
    const content = contentOf(message);
    if (content.length === 0) continue;
    const role = message.role === "agent" ? "assistant" : "user";
    if (result.length === 0 && role === "assistant") {
      result.push({ role: "user", content: [{ text: "(The call has started.)" }] });
    }
    const last = result.at(-1);
    if (last?.role === role) last.content.push(...content);
    else result.push({ role, content });
  }
  return result;
}

export function toBedrockInput(
  request: LlmRequest,
  modelId: string,
  modelFields: Record<string, unknown>,
): ConverseStreamCommandInput {
  return {
    modelId,
    system: [{ text: request.system }],
    messages: toBedrockMessages(request.messages),
    inferenceConfig: { maxTokens: MAX_TOKENS },
    toolConfig: {
      tools: request.tools.map(({ name, description, input }) => ({
        toolSpec: { name, description, inputSchema: { json: input as never } },
      })),
    },
    ...(Object.keys(modelFields).length > 0
      ? { additionalModelRequestFields: modelFields as never }
      : {}),
  };
}

export async function* readEvents(
  stream: AsyncIterable<ConverseStreamOutput>,
): AsyncIterable<LlmEvent> {
  let tool: { id: string; name: string; json: string } | undefined;
  for await (const event of stream) {
    const start = event.contentBlockStart?.start?.toolUse;
    const delta = event.contentBlockDelta?.delta;
    if (start) {
      tool = { id: start.toolUseId ?? "", name: start.name ?? "", json: "" };
      yield { type: "tool-start", name: tool.name };
    } else if (delta?.text) {
      yield { type: "text", text: delta.text };
    } else if (delta?.toolUse && tool) {
      tool.json += delta.toolUse.input ?? "";
    } else if (event.contentBlockStop && tool) {
      // Broken JSON throws here, and the caller is asked to repeat. A half-read tool call
      // must never run.
      const { id, name, json } = tool;
      tool = undefined;
      yield { type: "tool", call: { id, name, input: JSON.parse(json || "{}") } };
    } else {
      const problem =
        event.internalServerException ??
        event.modelStreamErrorException ??
        event.serviceUnavailableException ??
        event.throttlingException ??
        event.validationException;
      if (problem) throw problem;
    }
  }
}

export class BedrockClient implements LlmClient {
  readonly name: string;
  readonly #client: BedrockRuntimeClient;
  readonly #modelId: string;
  readonly #modelFields: Record<string, unknown>;

  constructor(config: Config["bedrock"]) {
    if (!config.modelId) throw new Error("BEDROCK_MODEL_ID is not set");
    this.name = `Bedrock ${config.modelId}`;
    this.#modelId = config.modelId;
    this.#modelFields = config.modelFields;
    // Credentials come from the standard AWS chain: environment, profile, or role.
    this.#client = new BedrockRuntimeClient({ region: config.region });
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent> {
    const input = toBedrockInput(request, this.#modelId, this.#modelFields);
    const { stream } = await this.#client.send(new ConverseStreamCommand(input), {
      abortSignal: signal,
    });
    if (!stream) throw new Error("Bedrock returned no stream");

    yield* readEvents(stream);
  }
}

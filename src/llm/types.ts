/** What the call needs from a language model. Anything that can stream text can sit behind it. */

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the input. */
  input: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  id: string;
  text: string;
  isError?: boolean;
}

export type Message =
  | { role: "caller"; text: string }
  | { role: "agent"; text: string; calls?: ToolCall[] }
  | { role: "tools"; results: ToolResult[] };

export interface LlmRequest {
  system: string;
  messages: readonly Message[];
  tools: readonly ToolSpec[];
  /** Id of the language the agent must speak, for example "pl". */
  language: string;
}

export type LlmEvent = { type: "text"; text: string } | { type: "tool"; call: ToolCall };

export interface LlmClient {
  readonly name: string;
  stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
}

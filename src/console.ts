/** What the duty console and the visitors' test page have in common. */
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { type Approval, BrakeError } from "./brake.ts";
import { HttpError, reply } from "./http.ts";
import type { Line } from "./line.ts";
import { parseVoice, type Voice } from "./locales.ts";
import { maskPhone } from "./text.ts";

const PUBLIC = join(import.meta.dirname, "..", "public");
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
};
const PUSH_DELAY_MS = 40;
const KEEP_ALIVE_MS = 15_000;
const MAX_WATCHERS = 300;
const MAX_NAME = 60;

/** Everything the page shows. With `only`, nothing about any other call is in it. */
export function consoleState(line: Line, only?: ReadonlySet<string>) {
  const visible = (callSid: string) => !only || only.has(callSid);
  const forConsole = (approval: Approval) => ({
    ...approval,
    recipient: approval.kind === "sms" ? maskPhone(approval.recipient) : approval.recipient,
  });
  return {
    mode: line.config.mode,
    model: line.llm.name,
    voices: line.locales.list.map(({ id, name, voice }) => ({ id, name, voice })),
    calls: line.calls.filter((c) => visible(c.callSid)).map((c) => c.view).reverse(),
    approvals: line.brake.list.filter((a) => visible(a.callSid)).map(forConsole).reverse(),
    log: line.log.recent.filter((entry) => visible(entry.call)).reverse(),
  };
}

export type ConsoleState = ReturnType<typeof consoleState>;

/** Carries out a click on STOP, "approve" or "do not send". Returns the new state. */
export async function act(
  line: Line,
  path: string,
  input: Record<string, unknown>,
  by: { fallback: string; suffix?: string },
  only?: ReadonlySet<string>,
): Promise<string> {
  const typed = typeof input.by === "string" ? input.by.trim().slice(0, MAX_NAME) : "";
  const name = typed && `${typed}${by.suffix ?? ""}`;

  const stop = path.match(/^\/calls\/([\w-]+)\/stop$/);
  if (stop) {
    const call = line.call(stop[1]!);
    if (!call || (only && !only.has(call.callSid))) throw new HttpError(404, "There is no such call");
    // STOP works without a name. Asking for one first would cost time.
    call.stop(name || by.fallback);
    return call.view.state;
  }

  const change = path.match(/^\/calls\/([\w-]+)\/voice$/);
  if (change) {
    const call = line.call(change[1]!);
    if (!call || (only && !only.has(call.callSid))) throw new HttpError(404, "There is no such call");
    call.useVoice(voiceFrom(input));
    return call.voice;
  }

  const decision = path.match(/^\/approvals\/([\w-]+)$/);
  if (!decision) throw new HttpError(404, "Not found");
  if (typeof input.approve !== "boolean") throw new HttpError(400, "approve is required");
  const approval = line.brake.list.find((a) => a.id === decision[1]);
  if (!approval || (only && !only.has(approval.callSid))) {
    throw new HttpError(404, "There is no such request");
  }
  try {
    return (await line.brake.decide(approval.id, input.approve, name)).state;
  } catch (error) {
    if (error instanceof BrakeError) throw new HttpError(409, error.message);
    throw error;
  }
}

export function voiceFrom(input: Record<string, unknown>): Voice {
  const voice = parseVoice(input.voice);
  if (!voice) throw new HttpError(400, "voice must be female or male");
  return voice;
}

/** Keeps open pages up to date. Every watcher has its own view of the line. */
export class Feed {
  readonly #watchers = new Map<ServerResponse, () => unknown>();
  readonly #keepAlive: NodeJS.Timeout;
  #pending: NodeJS.Timeout | undefined;

  constructor(line: Line) {
    line.on("change", () => {
      this.#pending ??= setTimeout(() => this.#push(), PUSH_DELAY_MS);
    });
    this.#keepAlive = setInterval(() => {
      for (const watcher of this.#watchers.keys()) watcher.write(": still here\n\n");
    }, KEEP_ALIVE_MS);
  }

  watch(response: ServerResponse, state: () => unknown): void {
    if (this.#watchers.size >= MAX_WATCHERS) throw new HttpError(503, "Too many open pages");
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.write(`data: ${JSON.stringify(state())}\n\n`);
    this.#watchers.set(response, state);
    response.on("close", () => this.#watchers.delete(response));
  }

  close(): void {
    clearInterval(this.#keepAlive);
    clearTimeout(this.#pending);
  }

  #push(): void {
    this.#pending = undefined;
    for (const [watcher, state] of this.#watchers) {
      watcher.write(`data: ${JSON.stringify(state())}\n\n`);
    }
  }
}

export function sendFile(response: ServerResponse, file: string): void {
  let body = readFileSync(join(PUBLIC, file), "utf8");
  if (file.endsWith(".html")) {
    body = body.replace("<!-- cards -->", () => readFileSync(join(PUBLIC, "cards.html"), "utf8"));
    response.setHeader(
      "content-security-policy",
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    response.setHeader("referrer-policy", "no-referrer");
  }
  reply(response, 200, TYPES[file.split(".").at(-1)!]!, body);
}

export function parseJson(body: string): Record<string, unknown> {
  try {
    const value = JSON.parse(body);
    if (typeof value === "object" && value !== null) return value;
  } catch {
    // Falls through to the same answer.
  }
  throw new HttpError(400, "Expected JSON");
}

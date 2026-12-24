/**
 * A public page on which an invited visitor is the person on duty for their own test calls.
 * It never shows or touches any other call, and nothing approved here is really delivered.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { act, consoleState, Feed, parseJson, sendFile, voiceFrom } from "./console.ts";
import { HttpError, readBody, reply } from "./http.ts";
import type { Line } from "./line.ts";
import { type Visitor, VISIT_SECONDS, type Visitors } from "./visitors.ts";

const FILES: Record<string, string> = {
  "": "try.html",
  "/duty.css": "duty.css",
  "/try.js": "try.js",
  "/cards.js": "cards.js",
};
const COOKIE = "safeline_visitor";
const WRONG_CODE_DELAY_MS = 1_000;

export class TestPage {
  readonly #line: Line;
  readonly #visitors: Visitors;
  readonly #feed: Feed;

  constructor(line: Line, visitors: Visitors) {
    this.#line = line;
    this.#visitors = visitors;
    this.#feed = new Feed(line);
  }

  close(): void {
    this.#feed.close();
  }

  /** `path` is the part after /try. */
  async handle(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (request.method === "GET") {
      const file = FILES[path.replace(/\/$/, "")];
      if (file) {
        sendFile(response, file);
        return;
      }
      const visitor = this.#visitorOf(request);
      const state = () => this.#stateFor(visitor);
      if (path === "/api/state") reply(response, 200, "application/json", JSON.stringify(state()));
      else if (path === "/api/events") this.#feed.watch(response, state);
      else throw new HttpError(404, "Not found");
      return;
    }

    if (request.method !== "POST") throw new HttpError(405, "Not allowed");
    // Browsers always send Origin with a POST. Only our own page may send one here.
    const { origin } = new URL(this.#line.config.publicUrl);
    if (request.headers.origin !== origin || request.headers["x-safeline-duty"] !== "1") {
      throw new HttpError(403, "Wrong origin");
    }
    const input = parseJson(await readBody(request));
    if (path === "/api/sign-in") {
      await this.#signIn(response, input.code, origin.startsWith("https:"));
      return;
    }
    const visitor = this.#visitorOf(request);
    if (path === "/api/voice") {
      visitor.voice = voiceFrom(input);
      this.#line.emit("change");
      reply(response, 200, "application/json", "{}");
      return;
    }
    const by = { fallback: "visitor (test page)", suffix: " (test page)" };
    const result = await act(this.#line, path.replace(/^\/api/, ""), input, by, visitor.calls);
    reply(response, 200, "application/json", JSON.stringify({ state: result }));
  }

  async #signIn(response: ServerResponse, code: unknown, secure: boolean): Promise<void> {
    const visitor = typeof code === "string" ? this.#visitors.signIn(code.trim()) : undefined;
    if (!visitor) {
      await sleep(WRONG_CODE_DELAY_MS);
      throw new HttpError(403, "That code is not right.");
    }
    const attributes = `Path=/try; Max-Age=${VISIT_SECONDS}; HttpOnly; SameSite=Strict`;
    response.setHeader(
      "set-cookie",
      `${COOKIE}=${visitor.token}; ${attributes}${secure ? "; Secure" : ""}`,
    );
    reply(response, 200, "application/json", "{}");
  }

  #visitorOf(request: IncomingMessage): Visitor {
    const token = request.headers.cookie?.match(new RegExp(`(?:^|; ?)${COOKIE}=([\\w-]+)`))?.[1];
    const visitor = token ? this.#visitors.find(token) : undefined;
    if (!visitor) throw new HttpError(401, "Enter the access code first.");
    return visitor;
  }

  #stateFor(visitor: Visitor) {
    const { model: _, ...state } = consoleState(this.#line, visitor.calls);
    return {
      ...state,
      phoneCode: visitor.phoneCode,
      voice: visitor.voice ?? this.#line.locales.default.voice,
      phoneNumber: this.#line.config.testPage.phoneNumber,
      closed: this.#line.limits.reached(),
    };
  }
}

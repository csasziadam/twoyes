/**
 * The side the person on duty uses. It listens on 127.0.0.1 only and has no login:
 * whoever sits at this computer is on duty.
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { type Approval, BrakeError } from "./brake.ts";
import { HttpError, handleWith, readBody, reply } from "./http.ts";
import type { Line } from "./line.ts";
import { maskPhone } from "./text.ts";

const PUBLIC = join(import.meta.dirname, "..", "public");
const FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "duty.html", type: "text/html; charset=utf-8" },
  "/duty.css": { file: "duty.css", type: "text/css; charset=utf-8" },
  "/duty.js": { file: "duty.js", type: "text/javascript; charset=utf-8" },
};
const PUSH_DELAY_MS = 40;
const KEEP_ALIVE_MS = 15_000;

function dutyState(line: Line) {
  const forConsole = (approval: Approval) => ({
    ...approval,
    recipient: approval.kind === "sms" ? maskPhone(approval.recipient) : approval.recipient,
  });
  return {
    mode: line.config.mode,
    model: line.llm.name,
    calls: line.calls.map((call) => call.view).reverse(),
    approvals: line.brake.list.map(forConsole).reverse(),
    log: [...line.log.recent].reverse(),
  };
}

export type DutyState = ReturnType<typeof dutyState>;

export function createDutyServer(line: Line): Server {
  const watchers = new Set<ServerResponse>();
  let pending: NodeJS.Timeout | undefined;

  const push = () => {
    pending = undefined;
    const data = `data: ${JSON.stringify(dutyState(line))}\n\n`;
    for (const watcher of watchers) watcher.write(data);
  };
  line.on("change", () => {
    pending ??= setTimeout(push, PUSH_DELAY_MS);
  });
  const keepAlive = setInterval(() => {
    for (const watcher of watchers) watcher.write(": still here\n\n");
  }, KEEP_ALIVE_MS);

  const server = createServer(
    handleWith(async (request, response) => {
      checkOrigin(request, server);
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;

      if (request.method === "GET") {
        const page = FILES[path];
        if (page) {
          response.setHeader(
            "content-security-policy",
            "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          );
          reply(response, 200, page.type, readFileSync(join(PUBLIC, page.file)));
        } else if (path === "/api/state") {
          reply(response, 200, "application/json", JSON.stringify(dutyState(line)));
        } else if (path === "/api/events") {
          response.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-store",
          });
          response.write(`data: ${JSON.stringify(dutyState(line))}\n\n`);
          watchers.add(response);
          response.on("close", () => watchers.delete(response));
        } else {
          throw new HttpError(404, "Not found");
        }
        return;
      }

      if (request.method !== "POST") throw new HttpError(405, "Not allowed");
      // A web page elsewhere cannot set this header without asking this server first.
      if (request.headers["x-safeline-duty"] !== "1") throw new HttpError(403, "Missing header");
      const input = parseJson(await readBody(request));
      const by = typeof input.by === "string" ? input.by.trim() : "";

      const stop = path.match(/^\/api\/calls\/([\w-]+)\/stop$/);
      if (stop) {
        const call = line.call(stop[1]!);
        if (!call) throw new HttpError(404, "There is no such call");
        // STOP works without a name. Asking for one first would cost time.
        call.stop(by || "person on duty");
        reply(response, 200, "application/json", JSON.stringify({ state: call.view.state }));
        return;
      }

      const decision = path.match(/^\/api\/approvals\/([\w-]+)$/);
      if (decision) {
        if (typeof input.approve !== "boolean") throw new HttpError(400, "approve is required");
        try {
          const { state } = await line.brake.decide(decision[1]!, input.approve, by);
          reply(response, 200, "application/json", JSON.stringify({ state }));
        } catch (error) {
          if (error instanceof BrakeError) throw new HttpError(409, error.message);
          throw error;
        }
        return;
      }
      throw new HttpError(404, "Not found");
    }),
  );
  server.on("close", () => {
    clearInterval(keepAlive);
    clearTimeout(pending);
  });
  return server;
}

/** Keeps other web pages out, including ones that point their own domain at 127.0.0.1. */
function checkOrigin(request: IncomingMessage, server: Server): void {
  const address = server.address();
  const port = typeof address === "object" ? address?.port : undefined;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const { host, origin } = request.headers;
  if (!host || !hosts.includes(host)) throw new HttpError(403, "Wrong host");
  if (origin && !hosts.some((h) => origin === `http://${h}`)) {
    throw new HttpError(403, "Wrong origin");
  }
}

function parseJson(body: string): Record<string, unknown> {
  try {
    const value = JSON.parse(body);
    if (typeof value === "object" && value !== null) return value;
  } catch {
    // Falls through to the same answer.
  }
  throw new HttpError(400, "Expected JSON");
}

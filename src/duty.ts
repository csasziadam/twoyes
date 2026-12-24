/**
 * The side the person on duty uses. It listens on 127.0.0.1 only and has no login:
 * whoever sits at this computer is on duty.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { act, consoleState, Feed, parseJson, sendFile, voiceFrom } from "./console.ts";
import { HttpError, handleWith, readBody, reply } from "./http.ts";
import type { Line } from "./line.ts";

const FILES: Record<string, string> = {
  "/": "duty.html",
  "/duty.css": "duty.css",
  "/duty.js": "duty.js",
  "/cards.js": "cards.js",
};

export function createDutyServer(line: Line): Server {
  const feed = new Feed(line);
  const state = () => consoleState(line);

  const server = createServer(
    handleWith(async (request, response) => {
      checkOrigin(request, server);
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;

      if (request.method === "GET") {
        const file = FILES[path];
        if (file) sendFile(response, file);
        else if (path === "/api/state") reply(response, 200, "application/json", JSON.stringify(state()));
        else if (path === "/api/events") feed.watch(response, state);
        else throw new HttpError(404, "Not found");
        return;
      }

      if (request.method !== "POST") throw new HttpError(405, "Not allowed");
      // A web page elsewhere cannot set this header without asking this server first.
      if (request.headers["x-safeline-duty"] !== "1") throw new HttpError(403, "Missing header");
      if (!path.startsWith("/api/")) throw new HttpError(404, "Not found");
      const input = parseJson(await readBody(request));
      const language = path.match(/^\/api\/voices\/(\w+)$/)?.[1];
      if (language) {
        if (!line.setVoice(language, voiceFrom(input))) throw new HttpError(404, "No such language");
        reply(response, 200, "application/json", "{}");
        return;
      }
      const result = await act(line, path.slice("/api".length), input, {
        fallback: "person on duty",
      });
      reply(response, 200, "application/json", JSON.stringify({ state: result }));
    }),
  );
  line.once("close", () => feed.close());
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

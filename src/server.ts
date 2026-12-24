/** The public side: three webhooks and one WebSocket for Twilio, and the visitors' test page. */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import twilio from "twilio";
import { type WebSocket, WebSocketServer } from "ws";
import { type Ears, parseStream } from "./ears.ts";
import { emergencyNumberFor } from "./emergency.ts";
import { HttpError, handleWith, readBody, reply } from "./http.ts";
import type { Line } from "./line.ts";
import { parseVoice } from "./locales.ts";
import { callerOf, isOutbound, parseFromTwilio, parseHandoff } from "./relay.ts";
import type { CallSession } from "./session.ts";
import { TestPage } from "./testpage.ts";
import { afterTwiml, dialledTwiml, earsUrl, refusedTwiml, relayUrl, startTwiml } from "./twiml.ts";

const MAX_MESSAGE = 64 * 1024;

export function createPublicServer(line: Line): Server {
  const { config, locales } = line;
  const testPage = line.visitors && new TestPage(line, line.visitors);

  /** Only Twilio knows our auth token, so only Twilio can sign a request with it. */
  function isFromTwilio(request: IncomingMessage, urls: string[], params = {}): boolean {
    // Local mode listens on this computer only. Browsers send an Origin header, Twilio does
    // not, so this also keeps web pages opened on the same computer out.
    if (config.mode === "local") return request.headers.origin === undefined;
    const signature = request.headers["x-twilio-signature"];
    if (typeof signature !== "string") return false;
    const token = config.twilio.authToken ?? "";
    return urls.some((url) => twilio.validateRequest(token, signature, url, params));
  }

  const server = createServer(
    handleWith(async (request, response) => {
      const url = new URL(request.url ?? "/", config.publicUrl);
      if (testPage && /^\/try(\/|$)/.test(url.pathname)) {
        await testPage.handle(request, response, url.pathname.slice("/try".length));
        return;
      }
      if (request.method !== "POST" || !url.pathname.startsWith("/voice")) {
        throw new HttpError(404, "Not found");
      }

      const params = Object.fromEntries(new URLSearchParams(await readBody(request)));
      if (!isFromTwilio(request, [`${config.publicUrl}${request.url}`], params)) {
        throw new HttpError(403, "Not signed by Twilio");
      }
      const call = line.call(params.CallSid ?? "");
      const outbound = isOutbound(params.Direction);
      const parties = { from: params.From ?? "", to: params.To ?? "", outbound };
      const emergencyNumber = call?.emergencyNumber ?? emergencyNumberFor(parties);
      line.recorder?.add(params.CallSid ?? "", "webhook", {
        path: url.pathname,
        status: params.CallStatus,
        session: params.SessionStatus,
        error: params.ErrorCode,
        message: params.ErrorMessage,
      });

      let twiml: string;
      switch (url.pathname) {
        case "/voice":
          twiml = line.admit(params.CallSid ?? "", callerOf(parties))
            ? startTwiml(config, locales, { outbound, ears: line.hasEars(outbound) })
            : refusedTwiml(locales, emergencyNumber);
          break;
        case "/voice/after":
          twiml = afterTwiml(config, locales, {
            // A stopped call stays stopped, even if Twilio's message about it got lost.
            handoff:
              call?.view.state === "stopped"
                ? { reason: "stopped", language: call.language, voice: call.voice }
                : parseHandoff(params.HandoffData),
            emergencyNumber,
            language: call?.language,
            voice: call?.voice,
            sessionStatus: params.SessionStatus,
            errorCode: params.ErrorCode,
            isRetry: url.searchParams.has("retry"),
            outbound,
          });
          break;
        case "/voice/dialled": {
          line.limits.addSeconds(Number(params.DialCallDuration));
          const language = url.searchParams.get("language") ?? "";
          const voice = parseVoice(url.searchParams.get("voice"));
          const status = params.DialCallStatus ?? "";
          twiml = dialledTwiml(locales, language, status, emergencyNumber, voice);
          break;
        }
        default:
          throw new HttpError(404, "Not found");
      }
      reply(response, 200, "text/xml", twiml);
    }),
  );

  const relay = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  relay.on("connection", (socket) => serveCall(line, socket));
  const ears = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  ears.on("connection", (socket) => serveSound(line, socket));

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const { pathname } = new URL(request.url ?? "/", config.publicUrl);
    const [side, secure] =
      pathname === "/ears" ? [ears, earsUrl(config.publicUrl)] : [relay, relayUrl(config.publicUrl)];
    const allowed =
      ["/relay", "/ears"].includes(pathname) &&
      isFromTwilio(request, [secure, secure.replace(/^ws/, "http")]);
    if (!allowed) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    side.handleUpgrade(request, socket, head, (ws) => side.emit("connection", ws, request));
  });
  line.once("close", () => {
    // A server does not finish closing while a call is still connected.
    for (const side of [relay, ears]) {
      for (const socket of side.clients) socket.terminate();
      side.close();
    }
    testPage?.close();
  });
  return server;
}

/** Passes the sound of one call on to the second ears. */
function serveSound(line: Line, socket: WebSocket): void {
  let callSid = "";
  let ears: Ears | undefined;
  socket.on("message", (data) => {
    const message = parseStream(data.toString());
    if (message?.event === "media") ears?.hear(message.sound);
    if (message?.event !== "start" || callSid) return;
    callSid = message.callSid;
    ears = line.startHearing(callSid);
    // Once nobody listens any more, Twilio must not go on sending. This also keeps what a caller
    // then says to a person between the two of them.
    if (ears) ears.onClose = () => socket.close();
    else socket.close();
  });
  socket.on("close", () => {
    if (ears) line.stopHearing(callSid);
  });
  socket.on("error", (error) => console.error(`WebSocket: ${error.message}`));
}

/** Connects one WebSocket to one call. */
function serveCall(line: Line, socket: WebSocket): void {
  let session: CallSession | undefined;

  socket.on("message", (data) => {
    const raw = data.toString();
    const message = parseFromTwilio(raw);
    if (session) {
      line.recorder?.add(session.callSid, "twilio", raw);
      if (message) session.handle(message);
      return;
    }
    if (message?.type !== "setup") return;
    line.recorder?.add(message.callSid, "twilio", raw);
    try {
      session = line.startCall(message, (out) => {
        const text = JSON.stringify(out);
        line.recorder?.add(message.callSid, "line", text);
        if (socket.readyState === socket.OPEN) socket.send(text);
      });
    } catch (error) {
      // Without a decision log there is no service. Twilio then plays the "technical" sentence.
      console.error(`[${message.callSid}] could not start: ${error}`);
      socket.close(1011);
    }
  });
  socket.on("close", () => {
    try {
      session?.close();
    } catch (error) {
      console.error(error);
    }
  });
  socket.on("error", (error) => console.error(`WebSocket: ${error.message}`));
}

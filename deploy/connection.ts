/**
 * Does a host keep a WebSocket open for as long as a phone call lasts? Some cut every connection
 * after a few minutes, and a caller would be cut off in the middle of a sentence. This finds out
 * without a call, a key or a model:
 *
 *   on the host:        node deploy/connection.ts serve
 *   on your computer:   node deploy/connection.ts wss://your-host.example.com 11
 *
 * It holds two connections for that many minutes. One has a message every ten seconds, like a call
 * in which people talk. The other one is silent, like a caller who is waiting.
 */
import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

const TALK_MS = 10_000;

export function serve(port: number, host = "0.0.0.0") {
  const server = createServer((_request, response) => {
    response.end("SafeLine connection test\n");
  });
  const sockets = new WebSocketServer({ server, maxPayload: 1024 });
  sockets.on("connection", (socket) => {
    socket.on("message", (data) => socket.send(data.toString()));
    socket.on("error", () => {});
  });
  return server.listen(port, host);
}

export interface Held {
  /** How long the connection lasted. */
  seconds: number;
  /** It was still open at the end, and a message still came back. */
  survived: boolean;
  reason: string;
}

/** Holds one connection and says how long it lasted. */
export function hold(url: string, ms: number, talkMs?: number): Promise<Held> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { handshakeTimeout: 30_000 });
    let since = Date.now();
    let talk: NodeJS.Timeout | undefined;
    let end: NodeJS.Timeout | undefined;
    let answer: NodeJS.Timeout | undefined;
    const finish = (survived: boolean, reason: string) => {
      clearInterval(talk);
      clearTimeout(end);
      clearTimeout(answer);
      socket.terminate();
      resolve({ seconds: Math.round((Date.now() - since) / 1000), survived, reason });
    };
    socket.on("open", () => {
      since = Date.now();
      if (talkMs) talk = setInterval(() => socket.send("talk"), talkMs);
      end = setTimeout(() => {
        socket.send("end");
        answer = setTimeout(() => finish(false, "open, but no answer any more"), 10_000);
      }, ms);
    });
    socket.on("message", (data) => {
      if (data.toString() === "end") finish(true, "still open");
    });
    socket.on("close", (code) => finish(false, `closed with code ${code}`));
    socket.on("error", (error) => finish(false, error.message));
  });
}

if (import.meta.main) {
  const [target = "", minutes = "11"] = process.argv.slice(2);
  if (target === "serve") {
    serve(Number(process.env.PORT || 8080));
    console.log("The connection test is running.");
  } else if (/^wss?:\/\//.test(target) && Number(minutes) > 0) {
    const ms = Number(minutes) * 60_000;
    console.log(`Holding two connections for ${minutes} minutes.`);
    const [talking, silent] = await Promise.all([hold(target, ms, TALK_MS), hold(target, ms)]);
    console.log(`talking: ${talking.seconds} s, ${talking.reason}`);
    console.log(`silent:  ${silent.seconds} s, ${silent.reason}`);
    process.exitCode = talking.survived && silent.survived ? 0 : 1;
  } else {
    console.error("Usage: node deploy/connection.ts serve | wss://host [minutes]");
    process.exitCode = 2;
  }
}

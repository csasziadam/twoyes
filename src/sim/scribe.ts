/**
 * ElevenLabs Scribe for local tests. The simulated phone sends letters instead of sound, so this
 * "hears" every word right. That is what the tests need, and says nothing about the real one.
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";

export const FAKE_KEY = "fake-key-for-tests";

export class FakeScribe {
  /** One entry for each connection: what it was asked to do. */
  readonly sessions: { language: string | null; format: string | null; terms: string[] }[] = [];
  /** It listens, but does not answer. */
  isSilent = false;
  /** It refuses to work, for example with "quota_exceeded". */
  refusal: string | undefined;
  readonly #server: WebSocketServer;

  private constructor(server: WebSocketServer) {
    this.#server = server;
    server.on("connection", (socket, request) => {
      const { searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.headers["xi-api-key"] !== FAKE_KEY) {
        socket.close();
        return;
      }
      this.#serve(socket, searchParams.get("language_code"), searchParams.get("audio_format"));
    });
  }

  static async start(): Promise<FakeScribe> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    return new FakeScribe(server);
  }

  get url(): string {
    return `ws://127.0.0.1:${(this.#server.address() as AddressInfo).port}/realtime`;
  }

  get connected(): number {
    return this.#server.clients.size;
  }

  /** Closes a part without being asked, as Scribe does after about 36 seconds of sound. */
  closePart = (): void => {};

  close(): void {
    for (const socket of this.#server.clients) socket.terminate();
    this.#server.close();
  }

  #serve(socket: WebSocket, language: string | null, format: string | null): void {
    const session = { language, format, terms: [] as string[] };
    this.sessions.push(session);
    const send = (message: object) => socket.send(JSON.stringify(message));
    let heard: Buffer[] = [];
    const commit = () => {
      const text = Buffer.concat(heard).toString("utf8");
      heard = [];
      if (!this.isSilent) send({ message_type: "committed_transcript", text });
    };
    this.closePart = commit;
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      if (message.message_type === "update_keyterms") session.terms = message.keyterms;
      if (message.message_type !== "input_audio_chunk") return;
      if (this.refusal) {
        send({ message_type: this.refusal, error: "not today" });
        return;
      }
      heard.push(Buffer.from(message.audio_base_64, "base64"));
      if (message.commit) commit();
    });
    send({ message_type: "session_started", session_id: "fake", config: {} });
  }
}

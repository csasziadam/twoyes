/**
 * A second pair of ears. Twilio's own recognition decides when the caller has finished, and its
 * words are the backup. The same sound also goes to ElevenLabs Scribe, and if its words are there in
 * time, they count.
 *
 * Sources, read in December 2026:
 * https://www.twilio.com/docs/voice/media-streams/websocket-messages
 * https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
 */
import { WebSocket } from "ws";

export interface EarsSettings {
  apiKey: string;
  model: string;
  /** How long an answer may wait for the better words. After that Twilio's have to do. */
  waitMs: number;
}

/** The limits of ElevenLabs for one connection. */
export const MAX_TERMS = 100;
export const MAX_TERM_CHARACTERS = 1_000;

const URL_BASE = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
/** Twilio sends 20 ms at a time, ElevenLabs wants at least 100. One byte is one sample. */
const PIECE = 800;
const SAMPLE_RATE = 8_000;
/** Sound that waits for a connection. More than this would only make the answer late. */
const MAX_WAITING_PIECES = 100;
const MAX_CONNECTIONS_LOST = 3;
/** With these it makes no sense to try again during the same call. */
const HOPELESS = ["auth_error", "quota_exceeded", "unaccepted_terms", "invalid_request"];

/** The first terms that fit the limits. */
export function fittingTerms(terms: readonly string[]): string[] {
  const fitting: string[] = [];
  let characters = 0;
  for (const term of new Set(terms)) {
    characters += term.length;
    if (fitting.length >= MAX_TERMS || characters > MAX_TERM_CHARACTERS) break;
    fitting.push(term);
  }
  return fitting;
}

export class Ears {
  onClose: (() => void) | undefined;
  readonly #settings: EarsSettings;
  readonly #base: string;
  #socket: WebSocket | undefined;
  #isReady = false;
  #isClosed = false;
  #lost = 0;
  /** Unknown until the caller has chosen one. Scribe then finds out by itself. */
  #language: string | undefined;
  #terms: string[];
  /** Less than one piece. */
  #sound: Buffer[] = [];
  #soundBytes = 0;
  /** Messages for a connection that is not open yet. */
  #waiting: string[] = [];
  /** Everybody who asked for words, in the order of their questions. */
  #askers: ((words: string | undefined) => void)[] = [];
  /** After about 36 seconds of sound Scribe closes a part without being asked. */
  #early = "";

  constructor(settings: EarsSettings, terms: readonly string[], base = URL_BASE) {
    this.#settings = settings;
    this.#terms = fittingTerms(terms);
    this.#base = base;
    this.#connect();
  }

  /** `sound` is what Twilio sends: base64, mu-law, 8 kHz. */
  hear(sound: string): void {
    if (this.#isClosed) return;
    const bytes = Buffer.from(sound, "base64");
    this.#sound.push(bytes);
    this.#soundBytes += bytes.length;
    if (this.#soundBytes >= PIECE) this.#pass(false);
  }

  /** A connection has one language, so a new language needs a new one. */
  listenFor(language: string, terms: readonly string[]): void {
    if (this.#isClosed || language === this.#language) return;
    this.#language = language;
    this.#terms = fittingTerms(terms);
    this.#connect();
  }

  /** What the caller has said since the last question. Undefined if that is not known in time. */
  async words(): Promise<string | undefined> {
    if (this.#isClosed) return undefined;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), this.#settings.waitMs);
      this.#askers.push((words) => {
        clearTimeout(timer);
        resolve(words);
      });
      this.#pass(true);
    });
  }

  close(): void {
    if (this.#isClosed) return;
    this.#isClosed = true;
    this.#socket?.close();
    this.#nobodyKnows();
    this.#waiting = [];
    this.#sound = [];
    this.onClose?.();
  }

  #connect(): void {
    this.#socket?.removeAllListeners();
    // Closing a socket that is still connecting reports an error, which is of no interest.
    this.#socket?.on("error", () => {});
    this.#socket?.close();
    this.#isReady = false;
    this.#early = "";
    this.#nobodyKnows();

    const query = new URLSearchParams({
      model_id: this.#settings.model,
      audio_format: "ulaw_8000",
      commit_strategy: "manual",
    });
    if (this.#language) query.set("language_code", this.#language);
    const headers = { "xi-api-key": this.#settings.apiKey };
    const socket = new WebSocket(`${this.#base}?${query}`, { headers });
    this.#socket = socket;
    socket.on("message", (data) => this.#receive(data.toString()));
    socket.on("error", (error) => console.error(`Second ears: ${error.message}`));
    socket.on("close", () => this.#onLost());
  }

  #onLost(): void {
    if (this.#isClosed) return;
    if (++this.#lost < MAX_CONNECTIONS_LOST) this.#connect();
    else this.close();
  }

  #receive(raw: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    const type = String(message.message_type);
    if (type === "session_started") {
      this.#isReady = true;
      if (this.#terms.length > 0) {
        this.#socket?.send(JSON.stringify({ message_type: "update_keyterms", keyterms: this.#terms }));
      }
      for (const piece of this.#waiting.splice(0)) this.#socket?.send(piece);
    } else if (type === "committed_transcript") {
      const words = typeof message.text === "string" ? message.text.trim() : "";
      const asker = this.#askers.shift();
      if (!asker) {
        this.#early = `${this.#early} ${words}`.trim();
        return;
      }
      const all = `${this.#early} ${words}`.trim();
      this.#early = "";
      asker(all || undefined);
    } else if (typeof message.error === "string") {
      console.error(`Second ears: ${type}`);
      if (HOPELESS.includes(type)) this.close();
      else this.#askers.shift()?.(undefined);
    }
  }

  #pass(commit: boolean): void {
    const piece = JSON.stringify({
      message_type: "input_audio_chunk",
      audio_base_64: Buffer.concat(this.#sound).toString("base64"),
      commit,
      sample_rate: SAMPLE_RATE,
    });
    this.#sound = [];
    this.#soundBytes = 0;
    if (this.#isReady && this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(piece);
      return;
    }
    this.#waiting.push(piece);
    if (this.#waiting.length > MAX_WAITING_PIECES) this.#waiting.shift();
  }

  #nobodyKnows(): void {
    for (const asker of this.#askers.splice(0)) asker(undefined);
  }
}

/** One of Twilio's messages about the sound of a call, as far as it matters here. */
export type StreamMessage =
  | { event: "start"; callSid: string }
  | { event: "media"; sound: string }
  | { event: "stop" };

export function parseStream(raw: string): StreamMessage | undefined {
  try {
    const { event, start, media } = JSON.parse(raw);
    if (event === "start" && typeof start?.callSid === "string") {
      return { event, callSid: start.callSid };
    }
    if (event === "media" && typeof media?.payload === "string") {
      return { event, sound: media.payload };
    }
    if (event === "stop") return { event };
  } catch {
    // Not one of Twilio's messages.
  }
  return undefined;
}

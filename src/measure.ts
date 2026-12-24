/**
 * Writes down when every message of a call came and went, to measure a test call.
 * Unlike the decision log this holds what was said, so it is off unless you switch it on.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { LanguageSettings } from "./relay.ts";

export interface Mark {
  /** Milliseconds since the first mark of this call. */
  ms: number;
  by: "twilio" | "line" | "webhook" | "ears";
  message: Record<string, unknown>;
}

export class Recorder {
  readonly #dir: string;
  readonly #calls = new Map<string, { startedAt: number; marks: Mark[] }>();

  constructor(dataDir: string) {
    this.#dir = join(dataDir, "measured");
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
  }

  /** Never throws. A call must not break because it is being measured. */
  add(callSid: string, by: Mark["by"], message: string | Record<string, unknown>): void {
    try {
      if (!/^\w+$/.test(callSid)) return;
      const now = performance.now();
      const call = this.#calls.get(callSid) ?? { startedAt: now, marks: [] };
      this.#calls.set(callSid, call);
      const data = typeof message === "string" ? JSON.parse(message) : message;
      const mark = { ms: Math.round(now - call.startedAt), by, message: data };
      call.marks.push(mark);
      appendFileSync(this.file(callSid), `${JSON.stringify(mark)}\n`, { mode: 0o600 });
    } catch (error) {
      console.error(`Not measured: ${error}`);
    }
  }

  file(callSid: string): string {
    return join(this.#dir, `${callSid}.jsonl`);
  }

  marks(callSid: string): Mark[] {
    return this.#calls.get(callSid)?.marks ?? [];
  }
}

export interface Measurements {
  /** What Twilio understood, and how long the caller waited for our answer. */
  answers: {
    heard: string;
    lang: string;
    /**
     * On a trial call, who understood it so: "google/long" or "deepgram/nova-3-general+names".
     * Twilio's own word if it reports changes, or else what we asked for.
     */
    by: string | undefined;
    /** From Twilio's transcript to our first word. This is the model and our own code. */
    wordMs: number | undefined;
    /**
     * From the moment Twilio decided that the caller had finished to the start of our voice.
     * A caller feels a little more, because that decision takes a moment too.
     */
    silenceMs: number | undefined;
  }[];
  /** How long our voice went on after the caller began to talk over it. Empty if a key cut it off. */
  interruptions: { heardUntil: string; voiceMs: number | undefined }[];
  /** Keys, and how long our first message after each of them took. */
  keys: { digit: string; reactionMs: number | undefined }[];
  stop:
    | {
        /** Until Twilio reported that our voice is quiet. */
        voiceMs: number | undefined;
        /** Until Twilio had left the session. By then our voice is off for certain. */
        sessionMs: number | undefined;
      }
    | undefined;
  /** What Twilio heard and what the second ears heard, and how long that took. */
  ears: { twilio: string; ears: string | undefined; ms: number }[];
  errors: string[];
}

export function measure(marks: readonly Mark[]): Measurements {
  const result: Measurements = {
    answers: [],
    interruptions: [],
    keys: [],
    stop: undefined,
    ears: [],
    errors: [],
  };
  /** Milliseconds from mark `start` to the first later mark that fits. */
  const until = (start: number, fits: (mark: Mark) => boolean, end = marks.length) => {
    const next = marks.slice(start + 1, end).find(fits);
    return next && next.ms - marks[start]!.ms;
  };
  const lastBefore = (index: number, fits: (mark: Mark) => boolean) =>
    marks.findLastIndex((mark, i) => i < index && fits(mark));
  const isPrompt = ({ by, message }: Mark) =>
    by === "twilio" && message.type === "prompt" && message.last !== false;
  const isWord = ({ by, message }: Mark) =>
    by === "line" && message.type === "text" && message.token !== "";

  /** The recogniser of each language, by its code. */
  let recognisers: Record<string, LanguageSettings> = {};
  /** What to go back to if Twilio refuses the change that we have just asked for. */
  let before: Record<string, LanguageSettings> | undefined;

  marks.forEach((mark, i) => {
    const { by, message } = mark;
    const changes = recognisersIn(mark);
    if (changes.length > 0) before = by === "line" ? recognisers : undefined;
    for (const change of changes) {
      const { code } = change;
      recognisers = { ...recognisers, [code]: { ...recognisers[code], ...change } };
    }
    if (by === "ears") result.ears.push(message as Measurements["ears"][number]);
    if (isPrompt(mark)) {
      before = undefined;
      const recogniser = recognisers[String(message.lang)];
      const next = marks.findIndex((m, n) => n > i && isPrompt(m));
      const end = next < 0 ? marks.length : next;
      const quiet = lastBefore(i, speaking("client", false));
      const voice = until(i, speaking("agent", true), end);
      result.answers.push({
        heard: String(message.voicePrompt),
        lang: String(message.lang),
        by: recogniser && nameOf(recogniser),
        wordMs: until(i, isWord, end),
        silenceMs:
          voice === undefined || quiet < 0 ? undefined : voice + mark.ms - marks[quiet]!.ms,
      });
    } else if (by === "twilio" && message.type === "interrupt") {
      const ourVoice = lastBefore(i, speaking("agent", true));
      const began = marks.findIndex((m, n) => n > ourVoice && n < i && speaking("client", true)(m));
      result.interruptions.push({
        heardUntil: String(message.utteranceUntilInterrupt),
        voiceMs: began < 0 ? undefined : until(began, speaking("agent", false)),
      });
    } else if (by === "twilio" && message.type === "dtmf") {
      const reactionMs = until(i, (m) => m.by === "line");
      result.keys.push({ digit: String(message.digit), reactionMs });
    } else if (by === "line" && message.type === "end") {
      if (!String(message.handoffData).includes('"stopped"')) return;
      result.stop = {
        voiceMs: until(i, speaking("agent", false)),
        sessionMs: until(i, (m) => m.by === "webhook"),
      };
    } else if (by === "twilio" && message.type === "error") {
      recognisers = before ?? recognisers;
      before = undefined;
      result.errors.push(String(message.description));
    } else if (by === "webhook" && message.error) {
      result.errors.push(`${message.error} ${message.message ?? ""}`.trim());
    }
  });
  return result;
}

/** The languages whose recogniser this message changes, with their new settings. */
function recognisersIn({ by, message }: Mark): LanguageSettings[] {
  let settings: unknown;
  if (by === "line" && message.type === "config") settings = message.language;
  if (by === "twilio" && message.type === "info" && message.name === "configUpdated") {
    settings = (message.value as { language?: unknown } | undefined)?.language;
  }
  const isRecogniser = (s: LanguageSettings) =>
    s.transcriptionProvider !== undefined || s.speechModel !== undefined || s.hints !== undefined;
  return ([settings ?? []].flat() as LanguageSettings[]).filter(isRecogniser);
}

function nameOf({ transcriptionProvider, speechModel, hints }: LanguageSettings): string {
  return `${transcriptionProvider}/${speechModel}${hints ? "+names" : ""}`.toLowerCase();
}

/**
 * Twilio's speaker events. Its documentation names them but does not show them. This is how they
 * looked on a real call. If that changes, these times stay empty, and the raw messages are in the file.
 */
function speaking(who: "agent" | "client", on: boolean): (mark: Mark) => boolean {
  const values: unknown[] = on ? ["on", "true", true] : ["off", "false", false];
  return ({ by, message }) =>
    by === "twilio" &&
    message.type === "info" &&
    message.name === `${who}Speaking` &&
    values.includes(message.value);
}

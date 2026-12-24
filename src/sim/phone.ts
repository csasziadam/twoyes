/**
 * A caller and Twilio in one, for local tests. It speaks the same HTTP and WebSocket protocol
 * as Twilio, with text instead of sound, so the server cannot tell the difference.
 */
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import type { CallControl } from "../control.ts";
import type { LanguageSettings } from "../relay.ts";

export interface PhoneLine {
  who: "caller" | "agent" | "twilio";
  text: string;
  lang: string;
  interruptible: boolean;
  /** The voice ID Twilio would speak with. */
  voice?: string;
}

export interface PhoneOptions {
  from?: string;
  to?: string;
  /** What Twilio's webhooks say about the call. */
  direction?: "inbound" | "outbound-api";
  /** Extra HTTP headers, for example a signature. */
  sign?: (url: string, params: Record<string, string>) => Record<string, string>;
  /** Where the server really is, if its public address is not this computer. */
  localUrl?: string;
  /** Speech models that Twilio does not accept during a call. */
  refuses?: string[];
  /** Speech models that Twilio accepts, and that then fail. */
  breaks?: string[];
  /** Twilio does not accept <Failover>, so the call has to do without. */
  refusesFailover?: boolean;
  onLine?: (line: PhoneLine) => void;
}

/** Every field Twilio accepts from us. Anything else would be error 64107 on a real call. */
const ALLOWED: Record<string, string[]> = {
  text: ["type", "token", "last", "lang", "interruptible", "preemptible"],
  language: ["type", "ttsLanguage", "transcriptionLanguage", "hints"],
  config: ["type", "language", "session"],
  end: ["type", "handoffData"],
};

/** The same for one language in a `config` message. */
const LANGUAGE_FIELDS = [
  "code",
  "ttsProvider",
  "voice",
  "transcriptionProvider",
  "speechModel",
  "hints",
];

const WAIT_MS = 5_000;

/** The attributes of the first tag that matches. */
function attributesOf(twiml: string, tag: string): Record<string, string> {
  const found = twiml.match(new RegExp(`<${tag} ([^>]*)>`))?.[1] ?? "";
  return Object.fromEntries(
    [...found.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value = ""]) => [
      name,
      value.replaceAll("&amp;", "&"),
    ]),
  );
}

export class CallOver extends Error {}

async function opened(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
}

export class FakePhone {
  static readonly #inCall = new Map<string, FakePhone>();
  /** What Twilio's REST API does to a running call. */
  static readonly control: CallControl = {
    redirect: async (callSid, twiml) => FakePhone.#find(callSid).#redirect(twiml),
    hangUp: async (callSid) => FakePhone.#find(callSid).hangUp(),
  };

  readonly callSid = `CA${randomBytes(16).toString("hex")}`;
  readonly lines: PhoneLine[] = [];
  /** Every piece of speech as it arrived, with the time it arrived. */
  readonly tokens: { token: string; at: number }[] = [];
  readonly protocolErrors: string[] = [];
  /** The language Twilio would be listening for. */
  listensFor = "";
  /** The TwiML Twilio got after the session. Undefined while the call is running. */
  finalTwiml: string | undefined;

  readonly #publicUrl: string;
  readonly #options: PhoneOptions;
  /** Missing if the line did not take the call. */
  #socket: WebSocket | undefined;
  /** Missing if the line does not want the sound of the call. */
  #sound: WebSocket | undefined;
  #held: Record<string, unknown>[] | undefined;
  #actionUrl = "";
  /** The settings of each language, as Twilio would have them at this moment. */
  readonly #languages = new Map<string, LanguageSettings>();
  /** What takes over if a recogniser fails. That happens once in a call. */
  readonly #backups = new Map<string, LanguageSettings>();
  #reportsChanges = false;
  #reportsSpeakers = false;
  #errorCode: string | undefined;
  #sentence = "";
  #read = 0;
  #handoffData: string | undefined;
  /** New instructions from the REST API. They replace what the `action` URL would answer. */
  #newTwiml: string | undefined;

  private constructor(publicUrl: string, options: PhoneOptions) {
    this.#publicUrl = publicUrl;
    this.#options = options;
  }

  static #find(callSid: string): FakePhone {
    const phone = FakePhone.#inCall.get(callSid);
    if (!phone) throw new Error("There is no such call in progress");
    return phone;
  }

  static async dial(publicUrl: string, options: PhoneOptions = {}): Promise<FakePhone> {
    const phone = new FakePhone(publicUrl, options);
    await phone.#connect(await phone.#post(`${publicUrl}/voice`, {}));
    return phone;
  }

  /** With `misheard`, Twilio's recognition gets it wrong. The sound still has the real words. */
  say(text: string, lang = this.listensFor, misheard = text): void {
    this.#add({ who: "caller", text, lang, interruptible: true });
    this.beginsToTalk();
    this.#sendSound(text);
    // The words come after the sound: a recognition always needs a moment.
    if (this.isOverheard) this.#hold(10);
    this.stopsTalking();
    this.#send({ type: "prompt", voicePrompt: misheard, lang, last: true });
  }

  /** Is the line still listening to the sound itself? */
  get isOverheard(): boolean {
    return this.#sound?.readyState === WebSocket.OPEN;
  }

  beginsToTalk(): void {
    this.#reportSpeaker("on");
  }

  stopsTalking(): void {
    this.#reportSpeaker("off");
  }

  /** One key, or several one after another. */
  press(keys: string): void {
    this.#add({ who: "caller", text: `[key ${keys}]`, lang: "", interruptible: true });
    for (const digit of keys) this.#send({ type: "dtmf", digit });
  }

  /** The caller talks over the agent. Twilio stops the voice and tells us what was heard. */
  interrupt(heard: string): void {
    this.#cutOff(heard);
    this.#send({
      type: "interrupt",
      utteranceUntilInterrupt: heard,
      durationUntilInterruptMs: heard.length * 65,
    });
  }

  /** Who would listen to the caller at this moment. */
  get recogniser(): string {
    const { transcriptionProvider, speechModel, hints } = this.#settings(this.listensFor);
    return `${transcriptionProvider}/${speechModel}${hints ? "+names" : ""}`;
  }

  hangUp(): void {
    this.#socket?.close(1000);
  }

  /** Waits for a sentence that matches. Sentences before the last match are not looked at again. */
  async hears(pattern: RegExp, waitMs = WAIT_MS): Promise<PhoneLine> {
    return this.#until(`the agent said ${pattern}`, waitMs, () => {
      for (let i = this.#read; i < this.lines.length; i++) {
        const line = this.lines[i]!;
        if (line.who !== "agent" || !pattern.test(line.text)) continue;
        this.#read = i + 1;
        return line;
      }
      return undefined;
    });
  }

  /** Waits until this much of a sentence that is still being spoken has arrived. */
  async hearsPartOf(pattern: RegExp): Promise<string> {
    return this.#until(`the agent began ${pattern}`, WAIT_MS, () =>
      pattern.test(this.#sentence) ? this.#sentence : undefined,
    );
  }

  async ends(): Promise<string> {
    return this.#until("the end of the call", WAIT_MS, () => this.finalTwiml);
  }

  async #until<T>(what: string, waitMs: number, check: () => T | undefined): Promise<T> {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const found = check();
      if (found !== undefined) return found;
      if (this.finalTwiml !== undefined) throw new CallOver(`The call ended before ${what}`);
      await sleep(5);
    }
    const said = this.lines.map((l) => `${l.who}: ${l.text}`).join("\n  ");
    throw new Error(`Waited ${waitMs} ms: ${what} did not happen. So far:\n  ${said}`);
  }

  async #post(url: string, extra: Record<string, string>): Promise<string> {
    const params = {
      CallSid: this.callSid,
      From: this.#options.from ?? "+310000678",
      To: this.#options.to ?? "+310000567",
      Direction: this.#options.direction ?? "inbound",
      ...extra,
    };
    const response = await fetch(this.#toLocal(url), {
      method: "POST",
      headers: this.#options.sign?.(url, params) ?? {},
      body: new URLSearchParams(params),
    });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.text();
  }

  #toLocal(url: string): string {
    const { localUrl } = this.#options;
    return localUrl ? url.replace(this.#publicUrl, localUrl) : url;
  }

  async #connect(twiml: string): Promise<void> {
    if (!twiml.includes("<ConversationRelay")) {
      this.#afterCall(twiml);
      return;
    }
    this.#actionUrl = attributesOf(twiml, "Connect").action ?? "";
    await this.#startSound(attributesOf(twiml, "Stream").url);
    if (this.#options.refusesFailover && twiml.includes("<Failover>")) {
      const failed = { SessionStatus: "failed", ErrorCode: "64101" };
      return this.#connect(await this.#post(this.#actionUrl, failed));
    }
    const { url = "", events = "", ...relay } = attributesOf(twiml, "ConversationRelay");
    this.listensFor = relay.transcriptionLanguage ?? "";
    this.#reportsChanges = events.split(" ").includes("config-updated");
    this.#reportsSpeakers = events.split(" ").includes("speaker-events");
    const [languages = "", backups = ""] = twiml.split("<Failover>");
    for (const [settings, part] of [
      [this.#languages, languages],
      [this.#backups, backups],
    ] as const) {
      for (const [tag] of part.matchAll(/<Language [^>]*>/g)) {
        const { code = "", ...rest } = attributesOf(tag, "Language");
        settings.set(code, { code, ...rest });
      }
    }
    if (relay.hints) this.#settings(this.listensFor).hints = relay.hints;
    const parameters = twiml.matchAll(/<Parameter name="([^"]*)" value="([^"]*)"/g);
    const customParameters = Object.fromEntries([...parameters].map(([, name, value]) => [name, value]));
    const socket = this.#open(url);
    this.#socket = socket;
    FakePhone.#inCall.set(this.callSid, this);
    socket.on("message", (data) => this.#receive(data.toString()));
    socket.on("close", () => void this.#afterSession());
    await opened(socket);
    this.#send({
      type: "setup",
      sessionId: `VX${randomBytes(16).toString("hex")}`,
      callSid: this.callSid,
      from: this.#options.from ?? "+310000678",
      to: this.#options.to ?? "+310000567",
      // Twilio does not document what this is for a call we placed. So it must not matter.
      direction: "inbound",
      callStatus: "RINGING",
      customParameters,
    });
  }

  /** Everything from now on arrives a little later, still in the same order. */
  #hold(ms: number): void {
    if (this.#held) return;
    this.#held = [];
    setTimeout(() => {
      const messages = this.#held ?? [];
      this.#held = undefined;
      for (const message of messages) this.#send(message);
    }, ms);
  }

  #open(url: string): WebSocket {
    const { localUrl, sign } = this.#options;
    const local = localUrl ? url.replace(/^wss?:\/\/[^/]+/, localUrl.replace(/^http/, "ws")) : url;
    return new WebSocket(local, { headers: sign?.(url, {}) ?? {} });
  }

  async #startSound(url: string | undefined): Promise<void> {
    if (!url) return;
    this.#sound = this.#open(url);
    await opened(this.#sound);
    const { callSid } = this;
    this.#sound.send(JSON.stringify({ event: "connected", protocol: "Call", version: "1.0.0" }));
    this.#sound.send(JSON.stringify({ event: "start", start: { callSid, tracks: ["inbound"] } }));
  }

  /** Letters instead of sound. See scribe.ts for the other end. */
  #sendSound(text: string): void {
    if (!this.isOverheard) return;
    const bytes = Buffer.from(text, "utf8");
    for (let i = 0; i < bytes.length; i += 160) {
      const payload = bytes.subarray(i, i + 160).toString("base64");
      this.#sound?.send(JSON.stringify({ event: "media", media: { track: "inbound", payload } }));
    }
  }

  #receive(raw: string): void {
    const message = JSON.parse(raw);
    const allowed = ALLOWED[message.type];
    const unknown = Object.keys(message).filter((key) => !allowed?.includes(key));
    if (!allowed || unknown.length > 0) this.protocolErrors.push(raw);

    if (message.type === "text") {
      if (message.token) this.tokens.push({ token: message.token, at: Date.now() });
      this.#sentence += message.token;
      if (!message.last) return;
      const text = this.#sentence.trim();
      this.#sentence = "";
      const { lang = "", interruptible = true } = message;
      if (text) {
        const { voice = "" } = this.#settings(lang);
        this.#add({ who: "agent", text, lang, interruptible, voice });
      }
    } else if (message.type === "config") {
      this.#configure(raw, [message.language ?? []].flat());
    } else if (message.type === "language") {
      this.listensFor = message.transcriptionLanguage;
      if (message.hints) this.#settings(this.listensFor).hints = message.hints;
    } else if (message.type === "end") {
      this.#handoffData = message.handoffData;
      // As on real calls: `end` does not cut the voice off. What has arrived is still spoken.
      const text = this.#sentence.trim();
      this.#sentence = "";
      if (text) this.#add({ who: "agent", text, lang: "", interruptible: true });
      this.#socket?.close(1000);
    }
  }

  #settings(code: string): LanguageSettings {
    const settings = this.#languages.get(code) ?? { code };
    this.#languages.set(code, settings);
    return settings;
  }

  /** As Twilio describes it: all of the message applies or nothing, and a refusal ends no call. */
  #configure(raw: string, changes: LanguageSettings[]): void {
    const { refuses = [], breaks = [] } = this.#options;
    for (const change of changes) {
      const unknown = Object.keys(change).some((field) => !LANGUAGE_FIELDS.includes(field));
      if (unknown || Object.keys(change).length < 2) this.protocolErrors.push(raw);
      if (refuses.includes(change.speechModel ?? "")) {
        const description = "Invalid provider, voice, or model combination";
        this.#send({ type: "error", description });
        return;
      }
    }
    for (const change of changes) this.#apply(change);
    if (!breaks.includes(this.#settings(this.listensFor).speechModel ?? "")) return;
    const backup = this.#backups.get(this.listensFor);
    if (backup) {
      this.#backups.clear();
      this.#apply(backup);
      return;
    }
    this.#send({ type: "error", description: "ASR Provider Connection Error, code: 64114" });
    this.#errorCode = "64114";
    this.#socket?.close(1000);
  }

  #apply(change: LanguageSettings): void {
    Object.assign(this.#settings(change.code), change);
    if (!this.#reportsChanges || change.code !== this.listensFor) return;
    this.#send({ type: "info", name: "configUpdated", value: { language: [change] } });
  }

  #reportSpeaker(value: "on" | "off"): void {
    if (this.#reportsSpeakers) this.#send({ type: "info", name: "clientSpeaking", value });
  }

  #redirect(twiml: string): void {
    this.#newTwiml = twiml;
    this.#cutOff(this.#sentence);
    this.#socket?.close(1000);
  }

  async #afterSession(): Promise<void> {
    FakePhone.#inCall.delete(this.callSid);
    try {
      const twiml = await this.#post(this.#actionUrl, {
        SessionStatus: this.#handoffData === undefined ? "completed" : "ended",
        ...(this.#errorCode ? { SessionStatus: "failed", ErrorCode: this.#errorCode } : {}),
        ...(this.#handoffData === undefined ? {} : { HandoffData: this.#handoffData }),
      });
      this.#afterCall(this.#newTwiml ?? twiml);
    } catch (error) {
      this.finalTwiml = String(error);
    }
  }

  /** Twilio itself speaks the last sentences. */
  #afterCall(twiml: string): void {
    const sentences = /<Say language="([^"]*)" voice="([^"]*)"[^>]*>([^<]*)</g;
    for (const [, lang = "", voice, text = ""] of twiml.matchAll(sentences)) {
      this.#add({ who: "twilio", text, lang, interruptible: false, voice });
    }
    this.finalTwiml = twiml;
  }

  #cutOff(heard: string): void {
    this.#sentence = "";
    if (!heard) return;
    this.#add({ who: "agent", text: `${heard.trim()} —`, lang: "", interruptible: true });
  }

  #add(line: PhoneLine): void {
    this.lines.push(line);
    this.#options.onLine?.(line);
  }

  #send(message: Record<string, unknown>): void {
    if (this.#held) this.#held.push(message);
    else if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }
}

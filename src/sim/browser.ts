/**
 * The line without a server, for the page in docs/. A visitor's own browser is the phone, the
 * ears and the voice, so a call costs nothing and nothing leaves the page.
 *
 * Session, brake, word lists and sentences are the ones of a real call. Three things are not:
 * no Twilio, no language model (ScriptedClient answers), and an approved message goes nowhere.
 * `npm run site` turns this file and what it needs into docs/line.
 */
import { type Approval, Brake } from "../brake.ts";
import { ScriptedClient } from "../llm/scripted.ts";
import { type Locale, Locales, phrase } from "../locales.ts";
import type { DecisionLog, LogEntry } from "../log.ts";
import type { ToTwilio } from "../relay.ts";
import { CallSession } from "../session.ts";
import type { Store } from "../store.ts";

/** Not a number that exists. Its country decides about 112 or 999. */
const VISITOR = "+310000567";
const LINE = "+310000678";

export interface BrowserCallEvents {
  /** One finished sentence or answer, in the order in which it has to be spoken. */
  onSay: (text: string, lang: string, interruptible: boolean) => void;
  /** Be silent now, in the middle of a word. */
  onSilence: () => void;
  /** No more sentences will come. Speak what is left, then hang up. */
  onEnd: () => void;
  onChange: () => void;
}

export class BrowserCall {
  readonly log: LogEntry[] = [];
  readonly #session: CallSession;
  readonly #brake: Brake;
  readonly #locale: Locale;
  readonly #events: BrowserCallEvents;
  #answer = "";

  constructor(all: Locale[], language: string, events: BrowserCallEvents) {
    this.#events = events;
    const locales = new Locales(all, [language]);
    this.#locale = locales.default;
    const log = {
      append: (type: string, call: string, details: Record<string, unknown> = {}) => {
        const at = new Date().toISOString();
        const entry = { seq: this.log.length + 1, at, type, call, ...details };
        this.log.push(entry);
        return entry;
      },
    } as unknown as DecisionLog;
    this.#brake = new Brake({
      log,
      deliver: async () => ({ test: true }),
      timeoutMs: 120_000,
      onChange: (approval) => {
        this.#session.onApproval(approval);
        events.onChange();
      },
    });
    const setup = { type: "setup", callSid: "browser", from: VISITOR, to: LINE, outbound: false };
    this.#session = new CallSession(setup as never, (message) => this.#fromLine(message), {
      locales,
      log,
      brake: this.#brake,
      llm: new ScriptedClient(0, { anyWording: true }),
      store: { saveReport: () => {} } as unknown as Store,
      control: {
        redirect: async () => {
          events.onSilence();
          // First the log has to say who stopped the call.
          await Promise.resolve();
          events.onSay(phrase(this.#locale, "stopped", this.#session.emergencyNumber), this.#locale.code, false);
          this.#finish();
        },
        hangUp: async () => this.#finish(),
      },
      courier: { canSend: () => true, addressOf: () => undefined },
      timings: {
        // Somebody who types needs longer than somebody who talks.
        silenceMs: 90_000,
        approvalMs: 120_000,
        holdReminderMs: 30_000,
        hardStopMs: 4_000,
        maxCallMs: 900_000,
        maxEmergencyCallMs: 900_000,
        msPerCharacter: 65,
      },
      detectLanguage: false,
      speechHints: [],
      secondEars: { words: () => undefined, listenFor: () => {} },
      speechTrial: [],
      canTransfer: false,
      claimTestCall: undefined,
      onModelRequest: () => {},
      onEnded: () => {},
      onChange: () => events.onChange(),
    });
  }

  get view() {
    return this.#session.view;
  }

  /** What the person on duty has to decide, or has decided. */
  get approvals(): Approval[] {
    return this.#brake.list;
  }

  hears(text: string): void {
    this.#session.handle({ type: "prompt", voicePrompt: text, lang: this.#locale.code, last: true });
  }

  key(digit: string): void {
    this.#session.handle({ type: "dtmf", digit });
  }

  interrupted(heard: string): void {
    this.#session.handle({ type: "interrupt", utteranceUntilInterrupt: heard } as never);
  }

  async decide(id: string, approve: boolean, by: string): Promise<void> {
    await this.#brake.decide(id, approve, by);
  }

  stop(by: string): void {
    this.#session.stop(by);
  }

  hangUp(): void {
    this.#session.close();
    this.#brake.close();
  }

  #fromLine(message: ToTwilio): void {
    if (message.type === "end") {
      if (this.#session.view.state !== "stopped") this.#finish();
    } else if (message.type === "text") {
      this.#answer += message.token;
      if (!message.last) return;
      const text = this.#answer.trim();
      this.#answer = "";
      if (text) this.#events.onSay(text, message.lang, message.interruptible !== false);
    }
  }

  #finish(): void {
    this.hangUp();
    this.#events.onEnd();
  }
}

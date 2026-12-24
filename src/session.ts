/**
 * One phone call. Takes Twilio's messages in, sends sentences out.
 *
 * The language model only ever talks and asks for tools. Danger, consent, approval and STOP
 * are decided by the code in this file, never by the model.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { type ActionKind, ACTION_KINDS, type Approval, type Brake } from "./brake.ts";
import type { Timings } from "./config.ts";
import type { CallControl } from "./control.ts";
import type { Courier } from "./delivery.ts";
import { emergencyNumberFor, soundsLikeDanger } from "./emergency.ts";
import type { LlmClient, Message, ToolCall, ToolResult } from "./llm/types.ts";
import {
  type EmergencyNumber,
  type Locale,
  type Locales,
  type PhraseKey,
  phrase,
  type Voice,
} from "./locales.ts";
import type { DecisionLog } from "./log.ts";
import { systemPrompt, TOOLS } from "./prompt.ts";
import { type Recogniser, RECOGNISER_KEY } from "./recognition.ts";
import {
  callerOf,
  type FromTwilio,
  type Handoff,
  type LanguageSettings,
  type SetupMessage,
  type ToTwilio,
} from "./relay.ts";
import { CATEGORIES, newId, type Report, reportText, type Store } from "./store.ts";
import { isPhoneNumber } from "./limits.ts";
import { containsAny, forSpeech, maskPhone, normalise, readAnswer } from "./text.ts";
import { stoppedTwiml } from "./twiml.ts";
import { PHONE_CODE_LENGTH } from "./visitors.ts";

export interface SessionDeps {
  locales: Locales;
  llm: LlmClient;
  log: DecisionLog;
  brake: Brake;
  store: Store;
  control: CallControl;
  courier: Pick<Courier, "canSend" | "addressOf">;
  timings: Timings;
  /** The menu needs a key press or a word. Detection reads the language from each prompt. */
  detectLanguage: boolean;
  /** Names the speech recognition should expect, see `Config`. */
  speechHints: readonly string[];
  /** Better words than Twilio's, see ears.ts. Undefined if nobody else is listening. */
  secondEars: {
    words: (twilio: string) => Promise<string | undefined> | undefined;
    listenFor: (locale: Locale) => void;
  };
  /** Recognisers the caller can switch between. Empty except on a trial call. */
  speechTrial: readonly Recogniser[];
  canTransfer: boolean;
  /** Gives the call to the visitor with this phone code. Missing if there is no test page. */
  claimTestCall: ((phoneCode: string) => boolean) | undefined;
  onModelRequest: () => void;
  onEnded: () => void;
  onChange: () => void;
}

export interface TranscriptLine {
  who: "caller" | "agent" | "note";
  text: string;
  at: string;
}

/** What the person on duty sees. */
export interface CallView {
  callSid: string;
  from: string;
  language: string;
  voice: Voice;
  startedAt: string;
  state: "live" | "stopped" | "with_person" | "ended";
  emergency: boolean;
  wantsPerson: boolean;
  /** An invited visitor decides on this call. Nothing from it is ever delivered. */
  isTest: boolean;
  report: Report | undefined;
  transcript: TranscriptLine[];
  /** Milliseconds from the caller's last word to our first, one per answer. */
  latencies: number[];
}

/** A running answer. Abandoning it makes everything it still tries to say disappear. */
interface Turn {
  controller: AbortController;
  /** Everything said in this answer. */
  spoken: string;
  /** The part of it that the conversation history does not hold yet. */
  unsaved: string;
  abandoned: boolean;
  /** The caller has confirmed the report and the model is writing it down. */
  saving: boolean;
}

interface ToolOutcome {
  result: string;
  isError?: boolean;
  /** Set when the line itself speaks next, not the model. */
  then?: () => void;
}

const MAX_STEPS = 4;
const MAX_UNCLEAR_ANSWERS = 3;
const MAX_WORDS_TO_PICK_LANGUAGE = 3;
const MODEL_TIMEOUT_MS = 12_000;
/** Twilio sends the words at once when the caller stops talking. After this long there are none. */
const NO_WORDS_MS = 250;
/** The longest that an answer waits for a caller who goes on talking. */
const MAX_TALKING_MS = 5_000;
/** After we were cut off and the caller is quiet again: how long to wait for their words. */
const GO_ON_MS = 1_200;
const MAX_CODE_TRIES = 3;
/** After a pause this long, a key is no longer part of a phone code. */
const CODE_PAUSE_MS = 5_000;

const CONSEQUENCE = {
  authority: "consequenceAuthority",
  employer: "consequenceEmployer",
  sms: "consequenceSms",
} as const satisfies Record<ActionKind, PhraseKey>;

const SENT = {
  authority: "sentAuthority",
  employer: "sentEmployer",
  sms: "sentSms",
} as const satisfies Record<ActionKind, PhraseKey>;

export class CallSession {
  readonly callSid: string;
  readonly view: CallView;
  readonly emergencyNumber: EmergencyNumber;

  readonly #deps: SessionDeps;
  readonly #send: (message: ToTwilio) => void;
  readonly #callerPhone: string;
  readonly #history: Message[] = [];
  #locale: Locale;
  #languageChosen = false;
  #turn: Turn | undefined;
  /** What the caller said while their report was being saved. */
  #heardWhileSaving: string[] = [];
  /** Until then the caller is probably still talking, and we do not begin an answer. */
  #talkingUntil = 0;
  /** The last answer had a word that this language must not use. */
  #slipped = false;
  /** Fixed sentences that arrived while the model was talking. */
  #queued: PhraseKey[] = [];
  #unclearAnswers = 0;
  #modelFailures = 0;
  #silences = 0;
  /** When the caller will have heard everything we said so far, as far as we can tell. */
  #heardAt = 0;
  /** A key press counts as consent only after the consequence has been heard. */
  #consentFrom = 0;
  #silenceTimer: NodeJS.Timeout | undefined;
  /** We were cut off, and no words have come since. */
  #wasCutOff = false;
  #goOnTimer: NodeJS.Timeout | undefined;
  #holdTimer: NodeJS.Timeout | undefined;
  #finishTimer: NodeJS.Timeout | undefined;
  #hardStopTimer: NodeJS.Timeout | undefined;
  #timeLimit: NodeJS.Timeout | undefined;
  /** What the caller chose. Until then every language has its own default. */
  /** The voice of each language, by its short id. Fixed when the call begins. */
  readonly #voices: Map<string, Voice>;
  /** The second ears are thinking. What comes in meanwhile has to wait its turn. */
  #isListening = false;
  #later: FromTwilio[] = [];
  readonly #startedAt = Date.now();
  /** Trial calls only: which recogniser listens. Before the first change it is the language's own. */
  #recogniser = -1;
  /** Twilio may still say that it refuses the last change of recogniser. */
  #mayBeRefused = false;
  #namesSent = false;
  /** The keys pressed after a star. */
  #code: string | undefined;
  #codeKeyAt = 0;
  #codeTries = 0;
  #finishing = false;
  #closed = false;

  constructor(setup: SetupMessage, send: (message: ToTwilio) => void, deps: SessionDeps) {
    this.callSid = setup.callSid;
    this.#deps = deps;
    this.#send = send;
    this.#callerPhone = callerOf(setup);
    this.#locale = deps.locales.default;
    this.#voices = new Map(deps.locales.list.map(({ id, voice }) => [id, voice]));
    this.emergencyNumber = emergencyNumberFor(setup);
    this.view = {
      callSid: setup.callSid,
      from: maskPhone(this.#callerPhone),
      language: this.#locale.name,
      voice: this.#locale.voice,
      startedAt: new Date().toISOString(),
      state: "live",
      emergency: false,
      wantsPerson: false,
      isTest: false,
      report: undefined,
      transcript: [],
      latencies: [],
    };
    deps.log.append("call.started", this.callSid, { from: this.view.from });
    this.#greet();
    this.#limitTime();
  }

  get language(): string {
    return this.#locale.id;
  }

  get voice(): Voice {
    return this.#voices.get(this.#locale.id) ?? this.#locale.voice;
  }

  handle(message: FromTwilio): void {
    if (this.view.state !== "live" || this.#finishing) return;
    if (this.#isListening) {
      this.#later.push(message);
      return;
    }
    try {
      this.#handle(message);
    } catch (error) {
      // Most likely the decision log cannot be written. The step did not happen.
      console.error(`[${this.callSid}] ${error}`);
      this.#say("technical");
    }
  }

  #handle(message: FromTwilio): void {
    switch (message.type) {
      case "prompt":
        if (message.last && message.voicePrompt.trim()) {
          this.#listenTwice(message.voicePrompt.trim(), message.lang);
        }
        break;
      case "dtmf":
        this.#onKey(message.digit);
        break;
      case "interrupt":
        this.#onInterrupt(message.utteranceUntilInterrupt.trim());
        break;
      case "caller-talking":
        this.#talkingUntil = Date.now() + (message.on ? MAX_TALKING_MS : NO_WORDS_MS);
        clearTimeout(this.#goOnTimer);
        if (this.#wasCutOff && !message.on) {
          this.#goOnTimer = setTimeout(() => this.#goOn(), GO_ON_MS);
        }
        break;
      case "error":
        console.error(`[${this.callSid}] Twilio reported: ${message.description}`);
        if (this.#mayBeRefused) this.#onRecogniserRefused(message.description);
        break;
    }
  }

  /**
   * The red button. From this line on not one more word is sent: `#emit` drops every sentence
   * once the state is no longer "live". `#interrupt` silences what Twilio already has.
   */
  stop(by: string): void {
    if (this.view.state !== "live") return;
    this.view.state = "stopped";
    this.#abandonTurn();
    this.#clearTimers();
    void this.#interrupt();
    this.#end("stopped");
    this.#cutIfStillOpen();
    this.#note(`Stopped by ${by}`);
    try {
      this.#deps.brake.cancel(this.callSid, "stopped");
      this.#deps.log.append("call.stopped", this.callSid, { by });
    } catch (error) {
      // The call is already stopped. A full disk must not undo that.
      console.error(`[${this.callSid}] STOP worked but could not be logged: ${error}`);
    }
  }

  /** Chosen in the browser, never on the phone. From the next sentence on, in every language. */
  useVoice(voice: Voice): void {
    if (this.view.state !== "live" || voice === this.voice) return;
    const { list } = this.#deps.locales;
    for (const { id } of list) this.#voices.set(id, voice);
    this.view.voice = voice;
    const language = list.map(({ code, voices }) => ({ code, voice: voices[voice] }));
    this.#emit({ type: "config", language });
    this.#deps.onChange();
  }

  /** The WebSocket is gone: the caller hung up, or Twilio ended the session as we asked. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#abandonTurn();
    this.#clearTimers();
    clearTimeout(this.#hardStopTimer);
    this.#deps.onEnded();
    if (this.view.state === "live") this.view.state = "ended";
    // Someone who has to hang up quickly still wants their report to go out, so a request the
    // caller already agreed to stays open. One they had not answered yet is dropped.
    if (this.#deps.brake.open(this.callSid)?.state === "awaiting_caller") {
      this.#deps.brake.cancel(this.callSid, "caller hung up");
    }
    this.#deps.onChange();
    this.#deps.log.append("call.ended", this.callSid);
  }

  /** The brake moved: approved, rejected, expired or failed. */
  onApproval(approval: Approval): void {
    const outcomes: Partial<Record<Approval["state"], PhraseKey>> = {
      sent: SENT[approval.kind],
      rejected: "rejected",
      expired: "expired",
      failed: "failed",
    };
    const outcome = outcomes[approval.state];
    if (!outcome) return;
    clearInterval(this.#holdTimer);
    if (this.view.state !== "live" || this.#finishing) return;
    this.#announce(outcome);
    this.#announce("anythingElse");
  }

  // --- What the caller does -------------------------------------------------------------

  /** Twilio says that the caller has finished. Did somebody understand them better? */
  #listenTwice(text: string, lang: string): void {
    const heardAt = performance.now();
    const better = this.#deps.secondEars.words(text);
    if (!better || this.#isClear(text)) {
      this.#onSpeech(text, lang, heardAt);
      return;
    }
    // The caller went on talking, so what we were about to say no longer fits.
    if (!this.#turn?.saving) this.#abandonTurn();
    this.#isListening = true;
    void better.then((words) => {
      this.#isListening = false;
      const later = this.#later.splice(0);
      if (this.view.state !== "live") return;
      try {
        this.#onSpeech(words ?? text, lang, heardAt);
      } catch (error) {
        console.error(`[${this.callSid}] ${error}`);
        this.#say("technical");
      }
      for (const message of later) this.handle(message);
    });
  }

  /** Danger, a wish for a person, and a yes or no that was asked for: no time to lose. */
  #isClear(text: string): boolean {
    if (soundsLikeDanger(text, this.#locale, this.#english)) return true;
    if (containsAny(text, this.#locale.human) || containsAny(text, this.#english.human)) return true;
    const isAsked = this.#deps.brake.open(this.callSid)?.state === "awaiting_caller";
    return isAsked && readAnswer(text, this.#locale) !== "unclear";
  }

  #onSpeech(text: string, lang: string, heardAt: number): void {
    // Speech only reaches us when our own voice is quiet, so our guess can be corrected here.
    this.#heardAt = Date.now();
    this.#talkingUntil = 0;
    this.#wasCutOff = false;
    clearTimeout(this.#goOnTimer);
    this.#mayBeRefused = false;
    this.#callerIsHere();
    if (this.#turn?.saving && this.#canWaitForSaving(text)) {
      this.#addLine("caller", text);
      this.#heardWhileSaving.push(text);
      return;
    }
    this.#abandonTurn();
    this.#addLine("caller", text);
    this.#history.push({ role: "caller", text });
    if (this.#deps.detectLanguage) this.#useLanguage(this.#deps.locales.byTag(lang));

    // Danger comes first, whatever else is going on.
    if (!this.view.emergency && soundsLikeDanger(text, this.#locale, this.#english)) {
      this.#raiseEmergency("words");
      return;
    }
    if (containsAny(text, this.#locale.human) || containsAny(text, this.#english.human)) {
      this.#toPerson();
      return;
    }
    if (!this.#languageChosen && this.#askedForLanguage(text)) return;

    if (this.#deps.brake.open(this.callSid)?.state === "awaiting_caller") {
      const answer = readAnswer(text, this.#locale);
      if (answer !== "unclear") {
        this.#onConsent(answer === "yes");
      } else if (++this.#unclearAnswers >= MAX_UNCLEAR_ANSWERS) {
        this.#onConsent(false);
      } else {
        // Probably a question. Let the model answer it, then ask again.
        void this.#answer(heardAt, "yesOrNo");
      }
      return;
    }
    void this.#answer(heardAt);
  }

  /** Words after the yes must not undo the saving. A correction still counts: it is saved next. */
  #canWaitForSaving(text: string): boolean {
    if (!this.view.emergency && soundsLikeDanger(text, this.#locale, this.#english)) return false;
    if (containsAny(text, this.#locale.human) || containsAny(text, this.#english.human)) return false;
    return this.#deps.brake.open(this.callSid)?.state !== "awaiting_caller";
  }

  #onKey(digit: string): void {
    this.#callerIsHere();
    if (this.#deps.claimTestCall && this.#isCodeKey(digit)) return;
    if (digit === "0") {
      this.#addLine("caller", "[key 0]");
      this.#toPerson();
      return;
    }
    if (digit === RECOGNISER_KEY && this.#deps.speechTrial.length > 0) {
      this.#addLine("caller", `[key ${digit}]`);
      this.#nextRecogniser();
      return;
    }
    const waiting = this.#deps.brake.open(this.callSid);
    if (waiting?.state === "awaiting_caller") {
      if (digit !== "1" && digit !== "2") return;
      this.#addLine("caller", `[key ${digit}]`);
      // Keys also arrive while we are talking. A yes only counts once the caller has heard
      // what cannot be undone.
      if (digit === "1" && Date.now() < this.#consentFrom) this.#say("yesOrNo");
      else this.#onConsent(digit === "1");
      return;
    }
    const locale = this.#deps.locales.byDigit(digit);
    if (!locale) return;
    this.#abandonTurn();
    this.#addLine("caller", `[key ${digit}]`);
    this.#continueIn(locale);
  }

  /** Lets the next recogniser on the list listen, so that one trial call can compare them all. */
  #nextRecogniser(): void {
    const { speechTrial, speechHints } = this.#deps;
    this.#abandonTurn();
    this.#recogniser = (this.#recogniser + 1) % speechTrial.length;
    const { provider, model, names } = speechTrial[this.#recogniser]!;
    const settings: LanguageSettings = {
      code: this.#locale.code,
      transcriptionProvider: provider,
      speechModel: model,
    };
    if (names) settings.hints = speechHints.join(",");
    // Twilio keeps what is left out, so names that an earlier one got have to be taken back.
    else if (this.#namesSent) settings.hints = "";
    this.#namesSent ||= names;
    this.#emit({ type: "config", language: settings });
    this.#mayBeRefused = true;
    this.#note(
      `Recogniser ${this.#recogniser + 1}: ${provider} ${model}${names ? " with names" : ""}`,
    );
    this.#sayRecogniser(provider);
  }

  /** Twilio then keeps the one before. The next key press goes on to the next one all the same. */
  #onRecogniserRefused(why: string): void {
    this.#mayBeRefused = false;
    this.#note(`Recogniser ${this.#recogniser + 1} was refused: ${why}`);
    this.#sayRecogniser("error");
  }

  /** Only a tester hears this, so it is not in the locale files. The model does not learn of it. */
  #sayRecogniser(what: string): void {
    this.#speak(`${this.#recogniser + 1}, ${what}.`, { log: false });
  }

  /** A star and six digits connect the call to a visitor's test page. */
  #isCodeKey(key: string): boolean {
    const now = Date.now();
    if (key === "*") this.#code = "";
    else if (this.#code === undefined || now - this.#codeKeyAt > CODE_PAUSE_MS) {
      this.#code = undefined;
      return false;
    } else this.#code += key;
    this.#codeKeyAt = now;
    if (this.#code.length < PHONE_CODE_LENGTH) return true;

    const code = this.#code;
    this.#code = undefined;
    if (this.view.isTest || ++this.#codeTries > MAX_CODE_TRIES) return true;
    this.#abandonTurn();
    if (this.#deps.claimTestCall?.(code)) {
      this.view.isTest = true;
      this.#deps.log.append("call.test", this.callSid);
      this.#say("testCall");
      if (this.#deps.brake.open(this.callSid)?.state === "awaiting_caller") this.#say("yesOrNo");
    } else {
      this.#say("wrongCode");
    }
    this.#deps.onChange();
    return true;
  }

  /**
   * A cough or a voice nearby cut us off, and no words came. Without this both sides would wait
   * for each other until the silence is long enough to ask.
   */
  #goOn(): void {
    if (this.view.state !== "live" || this.#finishing || !this.#wasCutOff) return;
    this.#wasCutOff = false;
    const open = this.#deps.brake.open(this.callSid)?.state;
    if (this.#turn || open === "awaiting_duty") return;
    this.#say(open === "awaiting_caller" ? "yesOrNo" : "goOn");
  }

  #onInterrupt(heard: string): void {
    this.#callerIsHere();
    this.#heardAt = Date.now();
    this.#wasCutOff = true;
    if (this.#turn?.saving) {
      this.#cutShort(this.#turn, heard);
      return;
    }
    if (this.#turn) {
      this.#abandonTurn(heard);
      return;
    }
    // Everything was sent already, but the caller cut the voice off. Remember only what they heard.
    const last = this.#history.at(-1);
    if (last?.role === "agent" && heard && last.text.startsWith(heard)) last.text = heard;
  }

  #onConsent(agreed: boolean): void {
    const approval = this.#deps.brake.open(this.callSid);
    if (!approval) return;
    this.#unclearAnswers = 0;
    if (!agreed) {
      this.#deps.brake.callerDeclined(approval.id);
      this.#say("cancelled");
      this.#say("anythingElse");
      return;
    }
    this.#deps.brake.callerAgreed(approval.id);
    this.#say("waitingForPerson");
    this.#holdTimer = setInterval(() => {
      if (!this.#turn) this.#say("stillWaiting");
    }, this.#deps.timings.holdReminderMs);
  }

  // --- What the agent does --------------------------------------------------------------

  #greet(): void {
    const { locales, detectLanguage } = this.#deps;
    this.#say("greeting", { log: false });
    this.#say("menuDefault", { log: false });
    if (detectLanguage) return;
    for (const locale of locales.list.slice(1)) {
      this.#say("menuOther", { locale, log: false });
    }
  }

  /** Runs the model until it has nothing more to do, streaming every word straight to Twilio. */
  async #answer(heardAt: number, thenSay?: PhraseKey): Promise<void> {
    const turn: Turn = {
      controller: new AbortController(),
      spoken: "",
      unsaved: "",
      abandoned: false,
      saving: false,
    };
    this.#turn = turn;
    const signal = AbortSignal.any([
      turn.controller.signal,
      AbortSignal.timeout(MODEL_TIMEOUT_MS),
    ]);
    let measured = false;
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const calls: ToolCall[] = [];
        this.#deps.onModelRequest();
        const stream = this.#deps.llm.stream(
          {
            system: this.#systemPrompt(),
            messages: this.#history,
            tools: TOOLS,
            language: this.#locale.id,
          },
          signal,
        );
        for await (const event of stream) {
          if (turn.abandoned) return;
          if (event.type === "tool") {
            calls.push(event.call);
            continue;
          }
          let text: string;
          if (event.type === "text") {
            text = event.text;
          } else if (event.name === "save_report") {
            turn.saving = true;
            if (turn.unsaved || this.#isCallerTalking()) continue;
            // Saving takes the model a few seconds. Do not leave the caller in silence.
            text = phrase(this.#locale, "oneMoment", this.emergencyNumber);
          } else {
            continue;
          }
          let token = forSpeech(text);
          if (!token) continue;
          // After a pause the caller may go on. Then the words that follow need a new answer, and
          // Twilio would still speak the beginning of this one.
          while (!turn.spoken && this.#isCallerTalking()) {
            await sleep(25);
            if (turn.abandoned) return;
          }
          if (turn.spoken && !turn.unsaved) token = ` ${token}`;
          if (!measured) {
            measured = true;
            this.view.latencies.push(Math.round(performance.now() - heardAt));
          }
          turn.spoken += token;
          turn.unsaved += token;
          this.#emit({ type: "text", token, last: false, lang: this.#locale.code });
        }
        if (turn.abandoned) return;

        // From here to the end of the loop nothing is asynchronous, so the history can never
        // hold a tool call without its result.
        const text = turn.unsaved.trim();
        turn.unsaved = "";
        if (calls.length === 0) {
          if (text) this.#history.push({ role: "agent", text });
          break;
        }
        const results: ToolResult[] = [];
        this.#history.push({ role: "agent", text, calls }, { role: "tools", results });
        const followUps: (() => void)[] = [];
        for (const call of calls) {
          const { result, isError = false, then } = this.#tryTool(call);
          results.push({ id: call.id, text: result, isError });
          if (then) followUps.push(then);
        }
        turn.saving = false;
        this.#rememberWhatCameLater();
        if (followUps.length > 0) {
          // The line takes over with its own words.
          this.#finishTurn(turn);
          for (const followUp of followUps) followUp();
          return;
        }
      }
      if (!turn.spoken.trim()) throw new Error("The model said nothing");
      this.#modelFailures = 0;
      this.#finishTurn(turn);
      if (thenSay) this.#say(thenSay);
    } catch (error) {
      if (turn.abandoned) return;
      console.error(`[${this.callSid}] ${this.#deps.llm.name}: ${error}`);
      if (turn.unsaved) this.#history.push({ role: "agent", text: turn.unsaved.trim() });
      this.#rememberWhatCameLater();
      this.#finishTurn(turn);
      this.#onModelFailure();
    }
  }

  #onModelFailure(): void {
    if (++this.#modelFailures < 2) this.#say("sayAgain");
    else if (this.#deps.canTransfer) this.#toPerson();
    else {
      this.#say("technical");
      // In an emergency the line stays open: the person on duty can still read along.
      if (!this.view.emergency) this.#finish("done");
    }
  }

  /** Every tool call gets an answer, even if it fails, so the conversation can go on. */
  #tryTool(call: ToolCall): ToolOutcome {
    try {
      return this.#useTool(call);
    } catch (error) {
      console.error(`[${this.callSid}] ${call.name}: ${error}`);
      return { result: "That failed. Nothing was saved or sent.", isError: true };
    }
  }

  #useTool(call: ToolCall): ToolOutcome {
    const input = call.input;
    const field = (name: string) =>
      typeof input[name] === "string" ? (input[name] as string).trim() : "";
    /** The model has to say so if it does not know. The report then says "not given". */
    const fact = (name: string) => (normalise(field(name)) === "unknown" ? "" : field(name));
    const refuse = (result: string) => ({ result, isError: true });

    switch (call.name) {
      case "save_report": {
        const category = CATEGORIES.find((c) => c === field("category"));
        if (!category || !field("summary")) return refuse("category and summary are required.");
        if (input.caller_confirmed !== true && !this.view.emergency) {
          return refuse("Not saved. Read the report back and ask the caller if it is right.");
        }
        const known = this.view.report;
        // Left out, these ended up in the summary only, and the report said "not given".
        if (!known && !this.view.emergency && !(field("location") && field("employer"))) {
          return refuse('location and employer are required. Write "unknown" if the caller does not know.');
        }
        if (!known && !this.view.emergency && !field("country")) {
          return refuse(
            "Not saved. Ask the caller which country this is in, then save the report. " +
              'Write "unknown" if the caller does not know.',
          );
        }
        const report: Report = {
          id: known?.id ?? newId("TY"),
          callSid: this.callSid,
          language: this.#locale.id,
          savedAt: new Date().toISOString(),
          category,
          summary: field("summary"),
          location: fact("location") || (known?.location ?? ""),
          country: fact("country") || (known?.country ?? ""),
          employer: fact("employer") || (known?.employer ?? ""),
          callerName: field("caller_name") || (known?.callerName ?? ""),
        };
        this.#deps.store.saveReport(report);
        this.#deps.log.append("report.saved", this.callSid, { report: report.id, category });
        this.view.report = report;
        this.#deps.onChange();
        return { result: `Saved as ${report.id}. Saving does not send it to anyone.` };
      }

      case "request_send": {
        const kind = ACTION_KINDS.find((k) => k === field("to"));
        const report = this.view.report;
        if (!kind) return refuse(`"to" must be one of ${ACTION_KINDS.join(", ")}.`);
        if (!report) return refuse("There is no saved report yet. Save it first.");
        if (!this.#canSend(kind)) {
          return refuse("This line cannot send that. The report stays saved. Offer what is left.");
        }
        if (this.#deps.brake.open(this.callSid)) {
          return refuse("Another request is still waiting for a decision.");
        }
        if (kind === "sms" && !field("sms_text")) return refuse("sms_text is required.");
        if (kind === "sms" && !isPhoneNumber(this.#callerPhone)) {
          return refuse("The caller hides their number, so a text message is not possible.");
        }
        const includeName = input.include_name === true && report.callerName !== "";
        const recipients: Record<ActionKind, string> = {
          authority: "Labour inspectorate",
          employer: report.employer || "Employer",
          sms: this.#callerPhone,
        };
        const address = this.view.isTest ? undefined : this.#deps.courier.addressOf(kind);
        this.#deps.brake.propose(this.callSid, {
          kind,
          ...(address ? { address } : {}),
          includeName,
          reportId: report.id,
          recipient: recipients[kind],
          text: kind === "sms" ? field("sms_text").slice(0, 300) : reportText(report, includeName),
        });
        return {
          result: "The line is now asking the caller for a clear yes.",
          then: () => this.#askConsent(kind, includeName),
        };
      }

      case "emergency":
        if (this.view.emergency) {
          return { result: `The caller was told. The number is ${this.emergencyNumber}.` };
        }
        return {
          result: "The line is telling the caller which number to call.",
          then: () => this.#raiseEmergency("model"),
        };

      case "transfer_to_human":
        return { result: "Connecting the caller to a person.", then: () => this.#toPerson() };

      case "switch_language": {
        const locale = this.#deps.locales.byTag(field("language"));
        if (!locale) {
          const offered = this.#deps.locales.list.map((l) => l.name).join(", ");
          return refuse(`This line only offers ${offered}.`);
        }
        const result = `The call is now in ${locale.name}. Continue in ${locale.name}.`;
        if (this.view.emergency) return { result, then: () => this.#continueIn(locale) };
        this.#useLanguage(locale);
        return { result };
      }


      case "end_call":
        if (this.view.emergency) return refuse("Never hang up during an emergency.");
        if (this.#heardWhileSaving.length > 0) return refuse("The caller went on talking. Answer them first.");
        return { result: "Saying goodbye.", then: () => this.#sayGoodbye() };

      default:
        return refuse(`There is no tool called ${call.name}.`);
    }
  }

  #askConsent(kind: ActionKind, includeName: boolean): void {
    // An emergency in the same breath has already cancelled the request.
    if (!this.#deps.brake.open(this.callSid)) return;
    this.#unclearAnswers = 0;
    // The caller has to hear all of this, so talking over it does not cut it off.
    const options = { interruptible: false };
    this.#say(CONSEQUENCE[kind], options);
    if (kind !== "sms") this.#say(includeName ? "withName" : "withoutName", options);
    this.#say("askConsent", options);
    this.#consentFrom = this.#heardAt;
  }

  #raiseEmergency(source: "words" | "model"): void {
    this.view.emergency = true;
    // The model may have asked to hang up in the same answer. Not now.
    clearTimeout(this.#finishTimer);
    this.#finishing = false;
    this.#limitTime();
    if (this.#deps.brake.open(this.callSid)?.state === "awaiting_caller") {
      this.#deps.brake.cancel(this.callSid, "emergency");
    }
    this.#say("emergency", { interruptible: false });
    this.#deps.log.append("call.emergency", this.callSid, {
      number: this.emergencyNumber,
      recognisedBy: source,
    });
    this.#deps.onChange();
  }

  #toPerson(): void {
    this.#abandonTurn();
    this.view.wantsPerson = true;
    if (this.#deps.brake.open(this.callSid)?.state === "awaiting_caller") {
      this.#deps.brake.cancel(this.callSid, "caller asked for a person");
    }
    if (this.#deps.canTransfer) {
      this.#say("connecting", { interruptible: false });
      this.#finish("human");
    } else {
      this.#say("callback");
    }
    this.#deps.onChange();
    this.#deps.log.append("call.person_requested", this.callSid);
  }

  #sayGoodbye(): void {
    if (this.view.emergency) return;
    this.#say("goodbye", { interruptible: false });
    this.#finish("done");
  }

  // --- Speaking ------------------------------------------------------------------------

  #say(
    key: PhraseKey,
    options: { interruptible?: boolean; locale?: Locale; log?: boolean } = {},
  ): void {
    const locale = options.locale ?? this.#locale;
    this.#speak(phrase(locale, key, this.emergencyNumber), { ...options, locale });
  }

  #speak(
    text: string,
    options: { interruptible?: boolean; locale?: Locale; log?: boolean },
  ): void {
    if (this.view.state !== "live") return;
    this.#emit({
      type: "text",
      token: text.replace(/\bAI\b/g, (options.locale ?? this.#locale).spokenAI),
      last: true,
      lang: (options.locale ?? this.#locale).code,
      ...(options.interruptible === false ? { interruptible: false } : {}),
    });
    this.#countSpeakingTime(text);
    this.#addLine("agent", text);
    if (options.log !== false) this.#history.push({ role: "agent", text });
  }

  /** Says a fixed sentence now, or right after the answer that is being spoken. */
  #announce(key: PhraseKey): void {
    if (this.#turn) this.#queued.push(key);
    else this.#say(key);
  }

  /** Closes the current stream of words, so Twilio knows that the sentence is complete. */
  #finishTurn(turn: Turn): void {
    if (this.#turn !== turn) return;
    this.#turn = undefined;
    this.#slipped = this.#hasSlip(turn);
    if (turn.spoken) {
      this.#emit({ type: "text", token: "", last: true, lang: this.#locale.code });
      this.#addLine("agent", turn.spoken.trim());
      this.#countSpeakingTime(turn.spoken);
    }
    for (const key of this.#queued.splice(0)) this.#say(key);
  }

  #isCallerTalking(): boolean {
    return Date.now() < this.#talkingUntil;
  }

  /** The caller spoke while the model was saving. Now that this is done, their words come next. */
  #rememberWhatCameLater(): void {
    for (const text of this.#heardWhileSaving.splice(0)) this.#history.push({ role: "caller", text });
  }

  /** The caller cut off what we said, but the work behind it goes on. */
  #cutShort(turn: Turn, heard: string): void {
    if (!turn.spoken) return;
    this.#emit({ type: "text", token: "", last: true, lang: this.#locale.code });
    this.#addLine("agent", `${heard || turn.spoken.trim()} —`);
    turn.spoken = "";
    turn.unsaved = heard;
  }

  #abandonTurn(heard?: string): void {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = undefined;
    turn.abandoned = true;
    turn.controller.abort();
    this.#slipped ||= this.#hasSlip(turn);
    const wholeAnswer = turn.unsaved === turn.spoken;
    if (turn.spoken) {
      this.#emit({ type: "text", token: "", last: true, lang: this.#locale.code });
      this.#addLine("agent", `${(heard || turn.spoken).trim()} —`);
    }
    const unsaved = (wholeAnswer && heard ? heard : turn.unsaved).trim();
    if (unsaved) this.#history.push({ role: "agent", text: unsaved });
    this.#rememberWhatCameLater();
    for (const key of this.#queued.splice(0)) this.#say(key);
  }

  /** Ends the relay session once the last sentence has been spoken. */
  #finish(reason: Handoff["reason"]): void {
    this.#clearTimers();
    this.#finishing = true;
    const wait = Math.max(0, this.#heardAt - Date.now()) + 500;
    this.#finishTimer = setTimeout(() => {
      this.view.state = reason === "human" ? "with_person" : "ended";
      this.#end(reason);
      // A line that stays open by mistake costs money.
      if (reason === "done") this.#cutIfStillOpen();
      this.#deps.onChange();
    }, wait);
  }

  /** Starts the clock for the longest a call may take. Danger gives the caller more time. */
  #limitTime(): void {
    clearTimeout(this.#timeLimit);
    const { maxCallMs, maxEmergencyCallMs } = this.#deps.timings;
    if (maxCallMs === 0) return;
    const limit = this.view.emergency ? Math.max(maxCallMs, maxEmergencyCallMs) : maxCallMs;
    this.#timeLimit = setTimeout(() => this.#onTimeUp(), this.#startedAt + limit - Date.now());
  }

  #onTimeUp(): void {
    if (this.view.state !== "live" || this.#finishing) return;
    this.#abandonTurn();
    this.#say("timeUp", { interruptible: false });
    this.#finish("done");
    try {
      this.#deps.log.append("call.time_limit", this.callSid);
    } catch (error) {
      console.error(`[${this.callSid}] ${error}`);
    }
  }

  #end(reason: Handoff["reason"]): void {
    const handoff: Handoff = { reason, language: this.language, voice: this.voice };
    this.#send({ type: "end", handoffData: JSON.stringify(handoff) });
  }

  /**
   * On real calls Twilio read out everything it had received before it acted on `end`, and that
   * can be many seconds. New instructions for the call do not wait. `end` is sent as well, in
   * case the API cannot be reached.
   */
  async #interrupt(): Promise<void> {
    try {
      const lastWords = stoppedTwiml(this.#locale, this.emergencyNumber, this.voice);
      await this.#deps.control.redirect(this.callSid, lastWords);
    } catch (error) {
      console.error(`[${this.callSid}] could not interrupt the call: ${error}`);
      await this.#hangUp();
    }
  }

  #cutIfStillOpen(): void {
    this.#hardStopTimer = setTimeout(() => void this.#hangUp(), this.#deps.timings.hardStopMs);
  }

  async #hangUp(): Promise<void> {
    if (this.#closed) return;
    try {
      await this.#deps.control.hangUp(this.callSid);
      this.#deps.log.append("call.cut", this.callSid);
    } catch (error) {
      console.error(`[${this.callSid}] could not cut the call: ${error}`);
    }
  }

  /** The only way for a sentence to reach the caller. */
  #emit(message: ToTwilio): void {
    if (this.#closed || this.view.state !== "live") return;
    this.#send(message);
  }

  // --- Bookkeeping ---------------------------------------------------------------------

  get #english(): Locale {
    return this.#deps.locales.byId("en") ?? this.#locale;
  }

  #askedForLanguage(text: string): boolean {
    if (normalise(text).split(" ").length > MAX_WORDS_TO_PICK_LANGUAGE) return false;
    const locale = this.#deps.locales.list.find((l) => containsAny(text, l.spokenNames));
    if (!locale) return false;
    this.#continueIn(locale);
    return true;
  }

  /** In an emergency the caller hears the number again, now in words they understand. */
  #continueIn(locale: Locale): void {
    this.#useLanguage(locale);
    if (this.view.emergency) this.#say("emergency", { interruptible: false });
    else {
      // Somebody who presses a key while they talk would otherwise cut this off, and hear nothing.
      this.#say("ready", { interruptible: false });
      this.#say("whatHappened");
    }
  }

  #useLanguage(locale: Locale | undefined): void {
    if (!locale) return;
    const isNew = locale !== this.#locale;
    if (isNew || !this.#languageChosen) {
      this.#deps.secondEars.listenFor(locale);
      this.#deps.log.append("call.language", this.callSid, { language: locale.id });
    }
    this.#languageChosen = true;
    this.#locale = locale;
    // Twilio keeps a recogniser for each language, so the new one starts with its own.
    if (isNew) this.#recogniser = -1;
    this.view.language = locale.name;
    this.view.voice = this.voice;
    // With detection, Twilio already listens for all languages at once.
    if (isNew && !this.#deps.detectLanguage) {
      // On a trial call the names go only to the recognisers that are meant to know them.
      const { speechTrial, speechHints } = this.#deps;
      const hints = speechTrial.length > 0 ? "" : [...speechHints, ...locale.terms].join(",");
      this.#emit({
        type: "language",
        ttsLanguage: locale.code,
        transcriptionLanguage: locale.code,
        ...(hints ? { hints } : {}),
      });
    }
    this.#deps.onChange();
  }

  #systemPrompt(): string {
    const requests = this.#deps.brake.list.filter((a) => a.callSid === this.callSid);
    return systemPrompt({
      locale: this.#locale,
      emergencyNumber: this.emergencyNumber,
      emergency: this.view.emergency,
      reportId: this.view.report?.id,
      requests,
      cannotSend: ACTION_KINDS.filter((kind) => !this.#canSend(kind)),
      places: this.#deps.speechHints,
      slipped: this.#slipped,
    });
  }

  /** On a visitor's test call nothing really goes out, so there they can try everything. */
  #canSend(kind: ActionKind): boolean {
    return this.view.isTest || this.#deps.courier.canSend(kind);
  }

  #hasSlip({ spoken }: Turn): boolean {
    return containsAny(spoken, this.#locale.neverSay ?? []);
  }

  #countSpeakingTime(text: string): void {
    const duration = text.length * this.#deps.timings.msPerCharacter;
    this.#wasCutOff = false;
    this.#heardAt = Math.max(this.#heardAt, Date.now()) + duration;
    this.#waitForCaller();
  }

  #callerIsHere(): void {
    this.#silences = 0;
    this.#waitForCaller();
  }

  /** Starts counting silence from the moment our own voice should be done. */
  #waitForCaller(): void {
    clearTimeout(this.#silenceTimer);
    if (this.#finishing || this.view.state !== "live") return;
    const wait = Math.max(0, this.#heardAt - Date.now()) + this.#deps.timings.silenceMs;
    this.#silenceTimer = setTimeout(() => this.#onSilence(), wait);
  }

  #onSilence(): void {
    const waitsForDuty = this.#deps.brake.open(this.callSid)?.state === "awaiting_duty";
    if (this.#turn || waitsForDuty) {
      this.#waitForCaller();
      return;
    }
    // Someone in danger may not be able to speak. That line is never closed by us.
    if (this.#silences++ === 0 || this.view.emergency) {
      this.#say("silence");
      return;
    }
    this.#say("silenceEnd", { interruptible: false });
    this.#finish("done");
  }

  #clearTimers(): void {
    clearTimeout(this.#silenceTimer);
    clearTimeout(this.#goOnTimer);
    clearTimeout(this.#finishTimer);
    clearTimeout(this.#timeLimit);
    clearInterval(this.#holdTimer);
  }

  #addLine(who: TranscriptLine["who"], text: string): void {
    this.view.transcript.push({ who, text, at: new Date().toISOString() });
    this.#deps.onChange();
  }

  #note(text: string): void {
    this.#addLine("note", text);
  }
}

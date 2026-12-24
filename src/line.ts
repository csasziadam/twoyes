/** Everything the phone side and the duty side share: the calls, the brake and the log. */
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { Brake } from "./brake.ts";
import type { Config } from "./config.ts";
import { type CallControl, createControl } from "./control.ts";
import { type Courier, createCourier } from "./delivery.ts";
import { Limits } from "./limits.ts";
import { BedrockClient } from "./llm/bedrock.ts";
import { FallbackClient } from "./llm/fallback.ts";
import { ScriptedClient } from "./llm/scripted.ts";
import type { LlmClient } from "./llm/types.ts";
import { type Locales, loadLocales, type Voice } from "./locales.ts";
import { Ears } from "./ears.ts";
import { DecisionLog } from "./log.ts";
import { Recorder } from "./measure.ts";
import { callerOf, type SetupMessage, type ToTwilio } from "./relay.ts";
import { CallSession } from "./session.ts";
import { Store } from "./store.ts";
import { Visitors } from "./visitors.ts";

/** Finished calls stay visible on the console, up to this many calls in total. */
const KEEP_CALLS = 50;

export interface Replaceable {
  llm?: LlmClient;
  control?: CallControl;
  courier?: Courier;
  /** Where the second ears connect to. In local mode there are none without this. */
  earsUrl?: string;
}

export class Line extends EventEmitter<{ change: []; close: [] }> {
  readonly config: Config;
  readonly locales: Locales;
  readonly log: DecisionLog;
  readonly brake: Brake;
  readonly llm: LlmClient;
  readonly limits: Limits;
  /** Missing if there is no test page. */
  readonly visitors: Visitors | undefined;
  /** Missing unless calls are measured. */
  readonly recorder: Recorder | undefined;
  readonly #store: Store;
  readonly #control: CallControl;
  readonly #courier: Courier;
  readonly #sessions = new Map<string, CallSession>();
  readonly #earsUrl: string | undefined;
  readonly #ears = new Map<string, Ears>();

  constructor(config: Config, replace: Replaceable = {}) {
    super();
    this.config = config;
    this.locales = loadLocales(join(import.meta.dirname, "..", "locales"), config.languages);
    this.log = new DecisionLog(config.dataDir);
    this.limits = new Limits(config.limits, config.dataDir);
    const { accessCode } = config.testPage;
    this.visitors = accessCode ? new Visitors(accessCode) : undefined;
    this.recorder = config.measure ? new Recorder(config.dataDir) : undefined;
    this.#earsUrl = replace.earsUrl;
    this.#store = new Store(config.dataDir);
    for (const locale of this.locales.list) {
      locale.voice = this.#store.voices[locale.id] ?? locale.voice;
    }
    this.#control = replace.control ?? createControl(config);
    this.#courier = replace.courier ?? createCourier(config);
    this.llm = replace.llm ?? createModel(config);
    this.brake = new Brake({
      log: this.log,
      deliver: async (approval) => {
        const isTest = this.#sessions.get(approval.callSid)?.view.isTest === true;
        this.#store.keepMessage(approval, isTest);
        if (isTest) return { test: true };
        const message = await this.#courier.send(approval);
        return message ? { message } : {};
      },
      timeoutMs: config.timings.approvalMs,
      onChange: (approval) => {
        this.#sessions.get(approval.callSid)?.onApproval(approval);
        this.emit("change");
      },
    });
  }

  get calls(): CallSession[] {
    return [...this.#sessions.values()];
  }

  call(callSid: string): CallSession | undefined {
    return this.#sessions.get(callSid);
  }

  /** Before a call is connected. If the answer is false, the caller hears why and we hang up. */
  admit(callSid: string, caller: string): boolean {
    let limit: string | undefined;
    try {
      limit = this.limits.admit(callSid, caller);
    } catch (error) {
      console.error(`[${callSid}] ${error}`);
      limit = "unknown";
    }
    if (!limit) return true;
    try {
      this.log.append("call.refused", callSid, { limit });
    } catch (error) {
      console.error(`[${callSid}] ${error}`);
    }
    this.emit("change");
    return false;
  }

  startCall(setup: SetupMessage, send: (message: ToTwilio) => void): CallSession {
    // One call, one session. A stopped call cannot come back as a new one either.
    if (this.#sessions.has(setup.callSid)) throw new Error("This call already has a session");
    const { config, locales, log, brake, llm, limits, visitors } = this;
    const { callSid } = setup;
    const session: CallSession = new CallSession(setup, send, {
      locales,
      log,
      brake,
      llm,
      store: this.#store,
      control: this.#control,
      courier: this.#courier,
      timings: config.timings,
      detectLanguage: config.languageMode === "detect",
      speechHints: config.speechHints,
      speechTrial: setup.outbound ? config.speechTrial : [],
      secondEars: {
        words: (twilio) => (this.#ears.has(callSid) ? this.#wordsOf(callSid, twilio) : undefined),
        listenFor: ({ id, terms }) =>
          this.#ears.get(callSid)?.listenFor(id, [...config.speechHints, ...terms]),
      },
      canTransfer: config.dutyPhone !== undefined,
      claimTestCall: visitors && ((phoneCode) => {
        const visitor = visitors.claim(phoneCode, callSid);
        if (!visitor) return false;
        limits.forgive(callSid);
        if (visitor.voice) session.useVoice(visitor.voice);
        return true;
      }),
      onModelRequest: () => limits.countModelRequest(),
      onEnded: () => {
        limits.ended(callSid);
        this.stopHearing(callSid);
      },
      onChange: () => this.emit("change"),
    });
    limits.connected(callSid, callerOf(setup));
    this.#sessions.set(callSid, session);
    for (const [oldSid, old] of this.#sessions) {
      if (this.#sessions.size <= KEEP_CALLS) break;
      if (old.view.state !== "live") this.#sessions.delete(oldSid);
    }
    this.emit("change");
    return session;
  }

  /** Does the sound of a call go to the second ears too? */
  hasEars(outbound: boolean): boolean {
    const { ears, mode, languageMode, speechTrial } = this.config;
    if (!ears.apiKey || languageMode === "detect") return false;
    if (outbound && speechTrial.length > 0) return false;
    return mode === "live" || this.#earsUrl !== undefined;
  }

  /** The sound of a call begins, a moment before the call itself. */
  startHearing(callSid: string): Ears | undefined {
    const { apiKey, model, waitMs } = this.config.ears;
    const isOver = this.#sessions.has(callSid) && this.#sessions.get(callSid)?.view.state !== "live";
    if (!apiKey || !this.hasEars(false) || isOver || this.#ears.has(callSid)) return undefined;
    const ears = new Ears({ apiKey, model, waitMs }, this.config.speechHints, this.#earsUrl);
    this.#ears.set(callSid, ears);
    return ears;
  }

  stopHearing(callSid: string): void {
    this.#ears.get(callSid)?.close();
    this.#ears.delete(callSid);
  }

  async #wordsOf(callSid: string, twilio: string): Promise<string | undefined> {
    const askedAt = performance.now();
    const ears = await this.#ears.get(callSid)?.words();
    const ms = Math.round(performance.now() - askedAt);
    this.recorder?.add(callSid, "ears", { twilio, ears, ms });
    return ears;
  }

  /** The voice that calls in this language start with from now on. False: no such language. */
  setVoice(language: string, voice: Voice): boolean {
    const locale = this.locales.byId(language);
    if (!locale) return false;
    this.#store.keepVoice(language, voice);
    locale.voice = voice;
    this.emit("change");
    return true;
  }

  close(): void {
    for (const session of this.#sessions.values()) session.close();
    for (const callSid of this.#ears.keys()) this.stopHearing(callSid);
    this.brake.close();
    this.emit("close");
  }
}

function createModel(config: Config): LlmClient {
  if (config.llm === "scripted") return new ScriptedClient();
  const { region, modelId, modelFields, backupModelId, backupModelFields, firstWordMs } =
    config.bedrock;
  const first = new BedrockClient(region, modelId, modelFields);
  if (!backupModelId) return first;
  const backup = new BedrockClient(region, backupModelId, backupModelFields);
  return new FallbackClient(first, backup, firstWordMs);
}

/** Everything the phone side and the duty side share: the calls, the brake and the log. */
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { Brake } from "./brake.ts";
import type { Config } from "./config.ts";
import { type CallControl, createControl } from "./control.ts";
import { BedrockClient } from "./llm/bedrock.ts";
import { ScriptedClient } from "./llm/scripted.ts";
import type { LlmClient } from "./llm/types.ts";
import { type Locales, loadLocales } from "./locales.ts";
import { DecisionLog } from "./log.ts";
import type { SetupMessage, ToTwilio } from "./relay.ts";
import { CallSession } from "./session.ts";
import { Store } from "./store.ts";

/** Finished calls stay visible on the console, up to this many calls in total. */
const KEEP_CALLS = 50;

export interface Replaceable {
  llm?: LlmClient;
  control?: CallControl;
}

export class Line extends EventEmitter<{ change: [] }> {
  readonly config: Config;
  readonly locales: Locales;
  readonly log: DecisionLog;
  readonly brake: Brake;
  readonly llm: LlmClient;
  readonly #store: Store;
  readonly #control: CallControl;
  readonly #sessions = new Map<string, CallSession>();

  constructor(config: Config, replace: Replaceable = {}) {
    super();
    this.config = config;
    this.locales = loadLocales(join(import.meta.dirname, "..", "locales"), config.languages);
    this.log = new DecisionLog(config.dataDir);
    this.#store = new Store(config.dataDir);
    this.#control = replace.control ?? createControl(config);
    this.llm =
      replace.llm ??
      (config.llm === "bedrock" ? new BedrockClient(config.bedrock) : new ScriptedClient());
    this.brake = new Brake({
      log: this.log,
      deliver: (approval) => this.#store.deliver(approval),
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

  startCall(setup: SetupMessage, send: (message: ToTwilio) => void): CallSession {
    // One call, one session. A stopped call cannot come back as a new one either.
    if (this.#sessions.has(setup.callSid)) throw new Error("This call already has a session");
    const { config, locales, log, brake, llm } = this;
    const session = new CallSession(setup, send, {
      locales,
      log,
      brake,
      llm,
      store: this.#store,
      control: this.#control,
      timings: config.timings,
      detectLanguage: config.languageMode === "detect",
      canTransfer: config.dutyPhone !== undefined,
      onChange: () => this.emit("change"),
    });
    this.#sessions.set(setup.callSid, session);
    for (const [callSid, old] of this.#sessions) {
      if (this.#sessions.size <= KEEP_CALLS) break;
      if (old.view.state !== "live") this.#sessions.delete(callSid);
    }
    this.emit("change");
    return session;
  }

  close(): void {
    for (const session of this.#sessions.values()) session.close();
    this.brake.close();
  }
}

/** All settings come from the environment. See .env.example for what each one does. */

export type Env = Record<string, string | undefined>;

export interface Timings {
  /** How long the caller may stay silent before the line asks "are you still there?". */
  silenceMs: number;
  /** How long the person on duty has to decide. After that nothing is sent. */
  approvalMs: number;
  /** How often the caller hears that we are still waiting. */
  holdReminderMs: number;
  /** After STOP: how long to wait for Twilio to end the session before cutting the call. */
  hardStopMs: number;
  /** Speaking pace of the voice. Used to guess when a sentence has been heard. */
  msPerCharacter: number;
}

export interface Config {
  /** "local" binds to this computer only and accepts unsigned requests. "live" does neither. */
  mode: "local" | "live";
  /** Address the public server listens on. The duty console never leaves 127.0.0.1. */
  host: string;
  port: number;
  dutyPort: number;
  /** Public https:// address Twilio calls. In local mode it is this computer. */
  publicUrl: string;
  languages: string[];
  /** "menu": the caller picks a language. "detect": Deepgram Flux recognises it. */
  languageMode: "menu" | "detect";
  /** Passed to Twilio as speechModel in "detect" mode. */
  detectModel: string;
  turnDetection: boolean;
  dutyPhone: string | undefined;
  twilio: { accountSid: string | undefined; authToken: string | undefined };
  llm: "scripted" | "bedrock";
  bedrock: {
    region: string;
    modelId: string | undefined;
    /** Passed on to the model as they are, for example to turn thinking off. */
    modelFields: Record<string, unknown>;
  };
  dataDir: string;
  timings: Timings;
}

/** Languages Deepgram Flux v1.0 understands. Version 1.5 adds Polish, Romanian and Hungarian. */
const FLUX_V1_LANGUAGES = ["en", "es", "fr", "de", "hi", "ru", "pt", "ja", "it", "nl"];

function oneOf<T extends string>(env: Env, key: string, allowed: readonly T[], fallback: T): T {
  const value = env[key] || fallback;
  if (!allowed.includes(value as T)) {
    throw new Error(`${key} must be one of ${allowed.join(", ")}, not "${value}"`);
  }
  return value as T;
}

function integer(env: Env, key: string, fallback: number): number {
  const value = env[key] ? Number(env[key]) : fallback;
  if (!Number.isInteger(value) || value < 0) throw new Error(`${key} must be a whole number`);
  return value;
}

function jsonObject(env: Env, key: string): Record<string, unknown> {
  if (!env[key]) return {};
  try {
    const value = JSON.parse(env[key]);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  } catch {
    // Falls through to the same message.
  }
  throw new Error(`${key} must be a JSON object`);
}

export function loadConfig(env: Env): Config {
  const mode = oneOf(env, "MODE", ["local", "live"], "local");
  const port = integer(env, "PORT", 8080);
  const config: Config = {
    mode,
    host: mode === "live" ? env.HOST || "127.0.0.1" : "127.0.0.1",
    port,
    dutyPort: integer(env, "DUTY_PORT", 8081),
    publicUrl: (env.PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, ""),
    languages: (env.ENABLED_LANGUAGES || "en,pl")
      .split(",")
      .map((l) => l.trim())
      .filter(Boolean),
    languageMode: oneOf(env, "LANGUAGE_MODE", ["menu", "detect"], "menu"),
    detectModel: env.DETECT_SPEECH_MODEL || "flux",
    turnDetection: oneOf(env, "TURN_DETECTION", ["true", "false"], "true") === "true",
    dutyPhone: env.DUTY_PHONE || undefined,
    twilio: {
      accountSid: env.TWILIO_ACCOUNT_SID || undefined,
      authToken: env.TWILIO_AUTH_TOKEN || undefined,
    },
    llm: oneOf(env, "LLM", ["scripted", "bedrock"], "scripted"),
    bedrock: {
      region: env.AWS_REGION || "eu-central-1",
      modelId: env.BEDROCK_MODEL_ID || undefined,
      modelFields: jsonObject(env, "BEDROCK_MODEL_FIELDS"),
    },
    dataDir: env.DATA_DIR || "data",
    timings: {
      silenceMs: integer(env, "SILENCE_MS", 12_000),
      approvalMs: integer(env, "APPROVAL_MS", 120_000),
      holdReminderMs: integer(env, "HOLD_REMINDER_MS", 20_000),
      hardStopMs: integer(env, "HARD_STOP_MS", 2_500),
      msPerCharacter: integer(env, "MS_PER_CHARACTER", 65),
    },
  };
  checkConfig(config);
  return config;
}

/** Refuses to start in a state that would be unsafe or would fail only during a call. */
export function checkConfig(config: Config): void {
  if (config.mode === "live") {
    if (!config.twilio.authToken || !config.twilio.accountSid) {
      throw new Error("MODE=live needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN");
    }
    if (!config.publicUrl.startsWith("https://")) {
      throw new Error("MODE=live needs PUBLIC_URL to start with https://");
    }
    if (config.llm === "scripted") {
      throw new Error("MODE=live needs a real language model, set LLM=bedrock");
    }
  }
  if (config.llm === "bedrock" && !config.bedrock.modelId) {
    throw new Error("LLM=bedrock needs BEDROCK_MODEL_ID");
  }
  if (config.languageMode === "detect" && !config.detectModel.endsWith("v1.5")) {
    const missing = config.languages.filter((l) => !FLUX_V1_LANGUAGES.includes(l));
    if (missing.length > 0) {
      throw new Error(
        `DETECT_SPEECH_MODEL=${config.detectModel} does not understand ${missing.join(", ")}. ` +
          "Use LANGUAGE_MODE=menu, or a Flux v1.5 model if your Twilio account accepts it.",
      );
    }
  }
}

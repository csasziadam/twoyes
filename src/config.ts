/** All settings come from the environment. See .env.example for what each one does. */
import { isPhoneNumber, type LimitSettings } from "./limits.ts";
import { pairProblem, parseRecogniser, type Recogniser } from "./recognition.ts";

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
  /** After this a call ends with a last sentence. */
  maxCallMs: number;
  /** The same for a call in which somebody is in danger. */
  maxEmergencyCallMs: number;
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
  /** Names that callers are likely to say, for example towns. They help the speech recognition. */
  speechHints: string[];
  /** Recognisers to compare. Only calls that this line places itself can switch between them. */
  speechTrial: Recogniser[];
  /** The second ears, see ears.ts. Off without a key. */
  ears: { apiKey: string | undefined; model: string; waitMs: number };
  dutyPhone: string | undefined;
  twilio: { accountSid: string | undefined; authToken: string | undefined };
  llm: "scripted" | "bedrock";
  bedrock: {
    region: string;
    modelId: string | undefined;
    /** Passed on to the model as they are, for example to turn thinking off. */
    modelFields: Record<string, unknown>;
    /** Answers when the first model is slow or fails. */
    backupModelId: string | undefined;
    backupModelFields: Record<string, unknown>;
    /** How long the first model has to begin its answer before the backup takes over. */
    firstWordMs: number;
  };
  limits: LimitSettings;
  /** Where approved messages go in live mode. What is missing here is not offered to a caller. */
  delivery: {
    smsFrom: string | undefined;
    emailFrom: string | undefined;
    authorityEmail: string | undefined;
    employerEmail: string | undefined;
  };
  /** The page where invited visitors decide on their own test calls. Off without a code. */
  testPage: { accessCode: string | undefined; phoneNumber: string | undefined };
  /** Writes down the times and the words of every call. Only for test calls of your own. */
  measure: boolean;
  dataDir: string;
  timings: Timings;
}

/** The test page is public, so its code has to be too long to guess. */
const MIN_ACCESS_CODE = 12;

function oneOf<T extends string>(env: Env, key: string, allowed: readonly T[], fallback: T): T {
  const value = env[key] || fallback;
  if (!allowed.includes(value as T)) {
    throw new Error(`${key} must be one of ${allowed.join(", ")}, not "${value}"`);
  }
  return value as T;
}

function list(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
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
  // On this computer calls cost nothing, so there the limits are off unless they are set.
  const limit = (key: string, live: number) => integer(env, key, mode === "live" ? live : 0);
  const config: Config = {
    mode,
    host: mode === "live" ? env.HOST || "127.0.0.1" : "127.0.0.1",
    port,
    dutyPort: integer(env, "DUTY_PORT", 8081),
    publicUrl: (env.PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, ""),
    languages: list(env.ENABLED_LANGUAGES || "en,pl,hu,nl"),
    languageMode: oneOf(env, "LANGUAGE_MODE", ["menu", "detect"], "menu"),
    detectModel: env.DETECT_SPEECH_MODEL || "flux",
    turnDetection: oneOf(env, "TURN_DETECTION", ["true", "false"], "true") === "true",
    speechHints: list(env.SPEECH_HINTS || ""),
    speechTrial: list(env.SPEECH_TRIAL || "").map(parseRecogniser),
    ears: {
      apiKey: env.ELEVENLABS_API_KEY || undefined,
      model: env.EARS_MODEL || "scribe_v2_realtime",
      waitMs: integer(env, "EARS_WAIT_MS", 700),
    },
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
      backupModelId: env.BEDROCK_BACKUP_MODEL_ID || undefined,
      backupModelFields: jsonObject(env, "BEDROCK_BACKUP_MODEL_FIELDS"),
      firstWordMs: integer(env, "MODEL_FIRST_WORD_MS", 3_000),
    },
    limits: {
      callsAtOnce: limit("MAX_CALLS_AT_ONCE", 3),
      callsPerNumber: limit("MAX_CALLS_PER_NUMBER", 10),
      callsPerDay: limit("MAX_CALLS_PER_DAY", 100),
      minutesPerDay: limit("MAX_MINUTES_PER_DAY", 180),
      modelRequestsPerDay: limit("MAX_MODEL_REQUESTS_PER_DAY", 1_500),
    },
    delivery: {
      smsFrom: env.SMS_FROM || undefined,
      emailFrom: env.EMAIL_FROM || undefined,
      authorityEmail: env.AUTHORITY_EMAIL || undefined,
      employerEmail: env.EMPLOYER_EMAIL || undefined,
    },
    testPage: {
      accessCode: env.TEST_PAGE_CODE || undefined,
      phoneNumber: env.TEST_PAGE_PHONE || undefined,
    },
    measure: oneOf(env, "MEASURE", ["true", "false"], "false") === "true",
    dataDir: env.DATA_DIR || "data",
    timings: {
      silenceMs: integer(env, "SILENCE_MS", 12_000),
      approvalMs: integer(env, "APPROVAL_MS", 120_000),
      holdReminderMs: integer(env, "HOLD_REMINDER_MS", 20_000),
      hardStopMs: integer(env, "HARD_STOP_MS", 4_000),
      maxCallMs: integer(env, "MAX_CALL_MS", 600_000),
      maxEmergencyCallMs: integer(env, "MAX_EMERGENCY_CALL_MS", 1_800_000),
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
    const { limits, timings } = config;
    if (Object.values(limits).includes(0) || timings.maxCallMs === 0) {
      throw new Error("MODE=live needs every MAX_... limit to be above zero");
    }
  }
  const { smsFrom, emailFrom, authorityEmail, employerEmail } = config.delivery;
  if (smsFrom && !isPhoneNumber(smsFrom)) throw new Error("SMS_FROM must look like +310000567");
  for (const address of [emailFrom, authorityEmail, employerEmail]) {
    if (address && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      throw new Error("EMAIL_FROM, AUTHORITY_EMAIL and EMPLOYER_EMAIL must be e-mail addresses");
    }
  }
  if ((authorityEmail || employerEmail) && !emailFrom) {
    throw new Error("AUTHORITY_EMAIL and EMPLOYER_EMAIL need EMAIL_FROM");
  }
  if ((config.testPage.accessCode?.length ?? MIN_ACCESS_CODE) < MIN_ACCESS_CODE) {
    throw new Error(`TEST_PAGE_CODE needs at least ${MIN_ACCESS_CODE} characters`);
  }
  if (config.llm === "bedrock" && !config.bedrock.modelId) {
    throw new Error("LLM=bedrock needs BEDROCK_MODEL_ID");
  }
  if (config.languageMode === "detect") {
    const problem = pairProblem("Deepgram", config.detectModel, config.languages);
    if (problem) {
      throw new Error(
        `DETECT_SPEECH_MODEL: ${problem}. ` +
          "Use LANGUAGE_MODE=menu, or a Flux v1.5 model if your Twilio account accepts it.",
      );
    }
    if (config.speechTrial.length > 0) throw new Error("SPEECH_TRIAL needs LANGUAGE_MODE=menu");
  }
  for (const { provider, model, names } of config.speechTrial) {
    const problem = pairProblem(provider, model, config.languages);
    if (problem) throw new Error(`SPEECH_TRIAL: ${problem}`);
    if (names && config.speechHints.length === 0) {
      throw new Error("SPEECH_TRIAL: +names needs SPEECH_HINTS");
    }
  }
}

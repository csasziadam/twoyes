/**
 * The Conversation Relay WebSocket protocol.
 * Sources: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
 * and, for `config`, https://www.twilio.com/docs/voice/conversationrelay/dynamic-configuration
 */

import { parseVoice, type Voice } from "./locales.ts";

/** The two numbers of a call. `from` belongs to whoever dialled, and that can be this line. */
export interface Parties {
  from: string;
  to: string;
  /** The line called the person, not the other way round. */
  outbound: boolean;
}

/** The person's number, whoever dialled. */
export function callerOf({ from, to, outbound }: Parties): string {
  return outbound ? to : from;
}

export interface SetupMessage extends Parties {
  type: "setup";
  sessionId: string;
  callSid: string;
}

export interface PromptMessage {
  type: "prompt";
  voicePrompt: string;
  lang: string;
  last: boolean;
}

export interface InterruptMessage {
  type: "interrupt";
  utteranceUntilInterrupt: string;
  durationUntilInterruptMs: number;
}

export interface DtmfMessage {
  type: "dtmf";
  digit: string;
}

/**
 * One of Twilio's speaker events: the caller begins or ends to talk. The documentation names these
 * events but does not show them. This is how they looked on three real calls.
 */
export interface CallerTalkingMessage {
  type: "caller-talking";
  on: boolean;
}

export interface ErrorMessage {
  type: "error";
  description: string;
}

export type FromTwilio =
  | SetupMessage
  | PromptMessage
  | InterruptMessage
  | DtmfMessage
  | CallerTalkingMessage
  | ErrorMessage;

/** Settings of one language. Twilio keeps every setting that is left out. */
export interface LanguageSettings {
  code: string;
  voice?: string;
  transcriptionProvider?: string;
  speechModel?: string;
  hints?: string;
}

export type ToTwilio =
  | { type: "text"; token: string; last: boolean; lang: string; interruptible?: boolean }
  | { type: "language"; ttsLanguage: string; transcriptionLanguage: string; hints?: string }
  | { type: "config"; language: LanguageSettings | LanguageSettings[] }
  | { type: "end"; handoffData: string };

/** Why the session ended. Travels through Twilio and comes back on the <Connect> action URL. */
export interface Handoff {
  reason: "stopped" | "human" | "done";
  language: string;
  voice?: Voice | undefined;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Twilio's `Direction`: "inbound", "outbound-api" or "outbound-dial". */
export function isOutbound(direction: unknown): boolean {
  return text(direction).startsWith("outbound");
}

/**
 * Twilio documents `Direction` for the webhook only. So the webhook passes it on to the session
 * as a parameter of our own, see `startTwiml`.
 */
export const OUTBOUND = "outbound";

/** Returns undefined for anything that is not a message we know and need. */
export function parseFromTwilio(raw: string): FromTwilio | undefined {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof data !== "object" || data === null) return undefined;
  switch (data.type) {
    case "setup":
      if (!text(data.callSid)) return undefined;
      return {
        type: "setup",
        sessionId: text(data.sessionId),
        callSid: text(data.callSid),
        from: text(data.from),
        to: text(data.to),
        outbound:
          isOutbound(data.direction) ||
          (data.customParameters as Record<string, unknown> | undefined)?.[OUTBOUND] === "true",
      };
    case "prompt":
      return {
        type: "prompt",
        voicePrompt: text(data.voicePrompt),
        lang: text(data.lang),
        last: data.last !== false,
      };
    case "interrupt":
      return {
        type: "interrupt",
        utteranceUntilInterrupt: text(data.utteranceUntilInterrupt),
        durationUntilInterruptMs: Number(data.durationUntilInterruptMs) || 0,
      };
    case "dtmf":
      return { type: "dtmf", digit: text(data.digit) };
    case "info":
      if (data.name !== "clientSpeaking") return undefined;
      return { type: "caller-talking", on: data.value === "on" };
    case "error":
      return { type: "error", description: text(data.description) };
    default:
      return undefined;
  }
}

export function parseHandoff(raw: string | undefined): Handoff | undefined {
  if (!raw) return undefined;
  try {
    const data = JSON.parse(raw);
    if (!["stopped", "human", "done"].includes(data?.reason)) return undefined;
    return { reason: data.reason, language: text(data.language), voice: parseVoice(data.voice) };
  } catch {
    return undefined;
  }
}

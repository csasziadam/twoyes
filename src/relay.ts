/**
 * The Conversation Relay WebSocket protocol.
 * Sources: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
 * and, for `config`, https://www.twilio.com/docs/voice/conversationrelay/dynamic-configuration
 */

import { parseVoice, type Voice } from "./locales.ts";

export interface SetupMessage {
  type: "setup";
  sessionId: string;
  callSid: string;
  from: string;
  to: string;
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

export interface ErrorMessage {
  type: "error";
  description: string;
}

export type FromTwilio =
  | SetupMessage
  | PromptMessage
  | InterruptMessage
  | DtmfMessage
  | ErrorMessage;

export type ToTwilio =
  | { type: "text"; token: string; last: boolean; lang: string; interruptible?: boolean }
  | { type: "language"; ttsLanguage: string; transcriptionLanguage: string }
  | { type: "config"; language: { code: string; voice: string }[] }
  | { type: "end"; handoffData: string };

/** Why the session ended. Travels through Twilio and comes back on the <Connect> action URL. */
export interface Handoff {
  reason: "stopped" | "human" | "done";
  language: string;
  voice?: Voice | undefined;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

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

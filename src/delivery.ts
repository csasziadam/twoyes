/**
 * Takes an approved message to the person it is for: a text message through Twilio's Messaging
 * API, a report through Twilio Email. Only the brake calls this, after the caller and the person
 * on duty have both said yes. Sources:
 * https://www.twilio.com/docs/messaging/api/message-resource
 * https://www.twilio.com/docs/email
 */
import twilio from "twilio";
import type { ActionKind, Approval } from "./brake.ts";
import type { Config } from "./config.ts";

export interface Courier {
  /** What the line may offer to a caller. It must not say "sent" about something it cannot send. */
  canSend(kind: ActionKind): boolean;
  /** The e-mail address behind a recipient. The person on duty sees it before they decide. */
  addressOf(kind: ActionKind): string | undefined;
  /** Hands the message over and returns the provider's number for it. Never tries twice. */
  send(approval: Approval): Promise<string | undefined>;
}

/** On your own computer nothing leaves it. An approved message stays in data/outbox. */
const LOCAL: Courier = {
  canSend: () => true,
  addressOf: () => undefined,
  send: async () => undefined,
};

/** The part of Twilio's API this file uses. */
export interface Post {
  text(message: { from: string; to: string; body: string }): Promise<string>;
  email(message: { from: string; to: string; subject: string; text: string }): Promise<string>;
}

const EMAIL_URL = "https://comms.twilio.com/v1/Emails";
const TIMEOUT_MS = 10_000;

export function twilioPost(accountSid: string, authToken: string, fetchIt = fetch): Post {
  const client = twilio(accountSid, authToken, { timeout: TIMEOUT_MS });
  return {
    async text(message) {
      try {
        return (await client.messages.create(message)).sid;
      } catch (error) {
        // Twilio's own text can contain the caller's number, and errors go into the log.
        const { status, code } = error as { status?: number; code?: number | string };
        throw new Error(`Twilio Messaging answered ${status ?? "nothing"} (${code ?? "no code"})`);
      }
    },
    async email({ from, to, subject, text }) {
      const response = await fetchIt(EMAIL_URL, {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
          "content-type": "application/json",
        },
        // Twilio fills in templates. As a variable, whatever a caller said stays plain text.
        body: JSON.stringify({
          from: { address: from, name: "SafeLine" },
          to: [{ address: to, variables: { subject, text } }],
          content: { subject: "{{ subject }}", text: "{{ text }}" },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // The answer may repeat the message, and errors go into the log.
      if (!response.ok) throw new Error(`Twilio Email answered ${response.status}`);
      const { operationId } = (await response.json()) as { operationId?: string };
      return operationId ?? "accepted";
    },
  };
}

export function createCourier(config: Config, post?: Post): Courier {
  if (config.mode !== "live") return LOCAL;
  const { smsFrom, emailFrom, authorityEmail, employerEmail } = config.delivery;
  const { accountSid = "", authToken = "" } = config.twilio;
  const provider = post ?? twilioPost(accountSid, authToken);
  const addressOf = (kind: ActionKind) => {
    if (!emailFrom) return undefined;
    return { authority: authorityEmail, employer: employerEmail, sms: undefined }[kind];
  };
  return {
    addressOf,
    canSend: (kind) => (kind === "sms" ? smsFrom : addressOf(kind)) !== undefined,
    async send({ kind, recipient, text, reportId }) {
      if (kind === "sms") {
        if (!smsFrom) throw new Error("SMS_FROM is not set");
        return provider.text({ from: smsFrom, to: recipient, body: text });
      }
      const to = addressOf(kind);
      if (!emailFrom || !to) throw new Error(`There is no address for "${kind}"`);
      return provider.email({ from: emailFrom, to, subject: `SafeLine report ${reportId}`, text });
    },
  };
}

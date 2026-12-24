/** Reaches into a running call through Twilio's REST API, not through our own WebSocket. */
import twilio from "twilio";
import type { Config } from "./config.ts";

export interface CallControl {
  /** Gives the call new instructions. They take over at once, in the middle of a word. */
  redirect(callSid: string, twiml: string): Promise<void>;
  hangUp(callSid: string): Promise<void>;
}

/** Local mode has no real call to cut. */
class LocalControl implements CallControl {
  async redirect(callSid: string): Promise<void> {
    console.log(`[local] would interrupt ${callSid} through the Twilio API`);
  }

  async hangUp(callSid: string): Promise<void> {
    console.log(`[local] would hang up ${callSid} through the Twilio API`);
  }
}

class TwilioControl implements CallControl {
  readonly #client: ReturnType<typeof twilio>;

  constructor(accountSid: string, authToken: string) {
    this.#client = twilio(accountSid, authToken);
  }

  async redirect(callSid: string, twiml: string): Promise<void> {
    await this.#client.calls(callSid).update({ twiml });
  }

  async hangUp(callSid: string): Promise<void> {
    await this.#client.calls(callSid).update({ status: "completed" });
  }
}

export function createControl(config: Config): CallControl {
  const { accountSid, authToken } = config.twilio;
  if (config.mode !== "live" || !accountSid || !authToken) return new LocalControl();
  return new TwilioControl(accountSid, authToken);
}

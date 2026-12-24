/** The hard way to end a call: through Twilio's REST API, not through our own WebSocket. */
import twilio from "twilio";
import type { Config } from "./config.ts";

export interface CallControl {
  hangUp(callSid: string): Promise<void>;
}

/** Local mode has no real call to cut. */
class LocalControl implements CallControl {
  async hangUp(callSid: string): Promise<void> {
    console.log(`[local] would hang up ${callSid} through the Twilio API`);
  }
}

class TwilioControl implements CallControl {
  readonly #client: ReturnType<typeof twilio>;

  constructor(accountSid: string, authToken: string) {
    this.#client = twilio(accountSid, authToken);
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

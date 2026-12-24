/** The line calls a person. First everything that can be checked for free, then one call. */
import { setTimeout as sleep } from "node:timers/promises";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import twilio from "twilio";
import { WebSocket } from "ws";
import type { Config } from "./config.ts";
import { isPhoneNumber } from "./limits.ts";
import type { Line } from "./line.ts";
import { relayUrl } from "./twiml.ts";

export interface Numbers {
  /** A number of the Twilio account. Its own settings for incoming calls are not touched. */
  from: string;
  to: string;
}

export interface Check {
  what: string;
  /** What is wrong. Missing if all is well. */
  problem?: string;
}

/** The part of Twilio's API this file uses. */
export interface TwilioAccount {
  accountStatus(): Promise<string>;
  canCallFrom(number: string): Promise<boolean>;
  mayCall(number: string): Promise<boolean>;
  dial(call: Numbers & { url: string; timeLimit: number }): Promise<string>;
  callStatus(callSid: string): Promise<string>;
}

/** Short, so that voicemail does not pick up. */
const RING_SECONDS = 20;
const POLL_MS = 2_000;
const REACH_MS = 10_000;
/** Twilio cuts the call itself if our own time limit should ever fail. */
const EXTRA_SECONDS = 60;
const OVER = ["completed", "busy", "failed", "no-answer", "canceled"];

export function twilioAccount(accountSid: string, authToken: string): TwilioAccount {
  const client = twilio(accountSid, authToken);
  return {
    async accountStatus() {
      return (await client.api.v2010.accounts(accountSid).fetch()).status;
    },
    async canCallFrom(number) {
      const found = await client.incomingPhoneNumbers.list({ phoneNumber: number, limit: 5 });
      return found.some((n) => n.phoneNumber === number && n.capabilities.voice);
    },
    async mayCall(number) {
      const countries = await client.voice.v1.dialingPermissions.countries.list();
      return countries.some(
        ({ countryCodes, lowRiskNumbersEnabled }) =>
          lowRiskNumbersEnabled &&
          countryCodes.some((code) => number.startsWith(`+${code.replace(/\D/g, "")}`)),
      );
    },
    async dial({ from, to, url, timeLimit }) {
      const call = { from, to, url, method: "POST", timeout: RING_SECONDS, timeLimit };
      return (await client.calls.create(call)).sid;
    },
    async callStatus(callSid) {
      return (await client.calls(callSid).fetch()).status;
    },
  };
}

/** Calls nobody and costs nothing. */
export async function checkBeforeCall(
  line: Line,
  account: TwilioAccount,
  { from, to }: Numbers,
  toLocal = (url: string) => url,
): Promise<Check[]> {
  const { config } = line;
  const check = async (what: string, find: () => Promise<string | undefined>): Promise<Check> => {
    try {
      const problem = await find();
      return problem ? { what, problem } : { what };
    } catch (error) {
      return { what, problem: String(error) };
    }
  };
  return Promise.all([
    check("both numbers are complete", async () =>
      [from, to].every(isPhoneNumber) ? undefined : "write them like +310000567",
    ),
    check("today's limits leave room for a call", async () => line.limits.reached(to)),
    check("the Twilio account is active", async () => {
      const status = await account.accountStatus();
      return status === "active" ? undefined : `it is ${status}`;
    }),
    check("the calling number belongs to the account and can call", async () =>
      (await account.canCallFrom(from)) ? undefined : "it does not, or it cannot make calls",
    ),
    check("the account may call this country", async () =>
      (await account.mayCall(to)) ? undefined : "voice geographic permissions do not allow it",
    ),
    check("there are AWS credentials for the model", async () => {
      if (config.llm !== "bedrock") return undefined;
      const client = new BedrockRuntimeClient({ region: config.bedrock.region });
      await client.config.credentials();
      return undefined;
    }),
    check("the public address leads here, and only Twilio gets in", () =>
      checkAddress(config, toLocal),
    ),
  ]);
}

async function checkAddress(
  config: Config,
  toLocal: (url: string) => string,
): Promise<string | undefined> {
  const { publicUrl } = config;
  const sign = (url: string) => ({
    "x-twilio-signature": twilio.getExpectedTwilioSignature(config.twilio.authToken ?? "", url, {}),
  });
  const status = async (method: string, path: string, headers = {}) => {
    const signal = AbortSignal.timeout(REACH_MS);
    return (await fetch(toLocal(publicUrl + path), { method, headers, signal })).status;
  };
  if ((await status("POST", "/voice")) !== 403) return "a request without a signature was not refused";
  // Only a server with our auth token accepts our signature. It then says that this page is missing.
  const missing = "/voice/none";
  if ((await status("POST", missing, sign(publicUrl + missing))) !== 404) {
    return "a signed request was refused, so this address leads to another server";
  }
  for (const path of ["/", "/try", "/api/state"]) {
    if ((await status("GET", path)) !== 404) return `${path} can be seen from outside`;
  }
  const relay = relayUrl(publicUrl);
  const opened = await new Promise<boolean>((resolve) => {
    const options = { headers: sign(relay), handshakeTimeout: REACH_MS };
    const socket = new WebSocket(toLocal(relay), options);
    socket.once("open", () => {
      socket.close();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
  return opened ? undefined : "a WebSocket cannot get through";
}

/** Places exactly one call and waits until it is over. If it fails, it is not tried again. */
export async function callOnce(
  line: Line,
  account: TwilioAccount,
  numbers: Numbers,
  onDialled: (callSid: string) => void = () => {},
): Promise<{ callSid: string; status: string }> {
  const { publicUrl, timings } = line.config;
  const timeLimit = Math.ceil(timings.maxCallMs / 1000) + EXTRA_SECONDS;
  const callSid = await account.dial({ ...numbers, url: `${publicUrl}/voice`, timeLimit });
  onDialled(callSid);
  const deadline = Date.now() + (RING_SECONDS + timeLimit + EXTRA_SECONDS) * 1000;
  let status = "unknown";
  while (Date.now() < deadline) {
    // A question that fails says nothing about the call.
    status = await account.callStatus(callSid).catch(() => status);
    if (OVER.includes(status)) break;
    await sleep(POLL_MS);
  }
  return { callSid, status };
}

/**
 * How much of this line one day may use up. A public phone number gets found, and every call
 * costs money. Checked before a call is connected. A running call is never cut by a daily
 * limit, only by its own time limit.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** 0 means no limit. Live mode does not start without limits. */
export interface LimitSettings {
  callsAtOnce: number;
  callsPerNumber: number;
  callsPerDay: number;
  minutesPerDay: number;
  modelRequestsPerDay: number;
}

export type Refusal = keyof LimitSettings;

interface Usage {
  /** In UTC. Everything below starts again at zero on the next day. */
  day: string;
  calls: number;
  seconds: number;
  modelRequests: number;
  /** Calls per phone number. The numbers are hashed with a salt that changes every day. */
  salt: string;
  numbers: Record<string, number>;
}

interface RunningCall {
  number: string;
  since: number;
  connected: boolean;
}

/** A caller who hangs up before the call is connected must not hold a place for ever. */
const CONNECT_MS = 30_000;

export class Limits {
  readonly #settings: LimitSettings;
  readonly #file: string;
  readonly #running = new Map<string, RunningCall>();
  #usage: Usage;

  constructor(settings: LimitSettings, dataDir: string) {
    this.#settings = settings;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.#file = join(dataDir, "usage.json");
    this.#usage = this.#read() ?? newDay();
  }

  /** Takes a place for this call, or says which limit is in the way. */
  admit(callSid: string, from: string): Refusal | undefined {
    if (this.#running.has(callSid)) return undefined;
    const refusal = this.reached(from);
    if (refusal) return refusal;
    const usage = this.#today();
    const number = this.#hash(from);
    usage.calls++;
    usage.numbers[number] = (usage.numbers[number] ?? 0) + 1;
    // If this cannot be written, the limits would be worth nothing. The call is not taken.
    this.#write();
    this.#running.set(callSid, { number, since: Date.now(), connected: false });
    return undefined;
  }

  /** Without a number: is the line open at all? */
  reached(from?: string): Refusal | undefined {
    const usage = this.#today();
    const { callsAtOnce, callsPerNumber, callsPerDay, minutesPerDay, modelRequestsPerDay } =
      this.#settings;
    const full = (used: number, limit: number) => limit > 0 && used >= limit;

    let seconds = usage.seconds;
    for (const [callSid, call] of this.#running) {
      const elapsed = Date.now() - call.since;
      if (!call.connected && elapsed > CONNECT_MS) this.#running.delete(callSid);
      else seconds += elapsed / 1000;
    }
    if (full(usage.calls, callsPerDay)) return "callsPerDay";
    if (full(seconds, minutesPerDay * 60)) return "minutesPerDay";
    if (full(usage.modelRequests, modelRequestsPerDay)) return "modelRequestsPerDay";
    if (from !== undefined) {
      // Everyone who hides their number looks the same. Together they may use half of the day.
      const limit = isPhoneNumber(from) ? callsPerNumber : Math.ceil(callsPerDay / 2);
      if (full(usage.numbers[this.#hash(from)] ?? 0, limit)) return "callsPerNumber";
    }
    if (full(this.#running.size, callsAtOnce)) return "callsAtOnce";
    return undefined;
  }

  connected(callSid: string, from: string): void {
    const call = this.#running.get(callSid);
    if (call) call.connected = true;
    else this.#running.set(callSid, { number: this.#hash(from), since: Date.now(), connected: true });
  }

  ended(callSid: string): void {
    const call = this.#running.get(callSid);
    if (!call) return;
    this.#running.delete(callSid);
    this.addSeconds((Date.now() - call.since) / 1000);
  }

  addSeconds(seconds: number): void {
    if (!(seconds > 0)) return;
    this.#today().seconds += seconds;
    this.#tryToWrite();
  }

  countModelRequest(): void {
    this.#today().modelRequests++;
    this.#tryToWrite();
  }

  /** Test calls by invited visitors do not count against their own phone number. */
  forgive(callSid: string): void {
    const number = this.#running.get(callSid)?.number;
    const { numbers } = this.#today();
    if (!number || !numbers[number]) return;
    numbers[number]--;
    this.#tryToWrite();
  }

  #today(): Usage {
    if (this.#usage.day !== today()) this.#usage = newDay();
    return this.#usage;
  }

  #hash(from: string): string {
    const number = isPhoneNumber(from) ? from : "hidden";
    return createHash("sha256").update(this.#today().salt + number).digest("hex").slice(0, 16);
  }

  #read(): Usage | undefined {
    let text: string;
    try {
      text = readFileSync(this.#file, "utf8");
    } catch {
      return undefined;
    }
    try {
      return { ...newDay(), ...JSON.parse(text) };
    } catch {
      console.error(`${this.#file} cannot be read. Today's limits start again at zero.`);
      return undefined;
    }
  }

  #write(): void {
    const temporary = `${this.#file}.new`;
    writeFileSync(temporary, `${JSON.stringify(this.#usage)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#file);
  }

  #tryToWrite(): void {
    try {
      this.#write();
    } catch (error) {
      console.error(`Usage could not be saved: ${error}`);
    }
  }
}

export function isPhoneNumber(from: string): boolean {
  return /^\+\d{7,}$/.test(from);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function newDay(): Usage {
  const salt = randomBytes(16).toString("hex");
  return { day: today(), calls: 0, seconds: 0, modelRequests: 0, salt, numbers: {} };
}

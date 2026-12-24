/**
 * Invited visitors, for example a jury. Each one decides on their own test calls and sees no
 * other call. A visitor signs in with the access code, gets a personal phone code, and enters
 * it on the keypad during the call.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Voice } from "./locales.ts";

export interface Visitor {
  /** Kept in a cookie. Whoever has it is this visitor. */
  readonly token: string;
  readonly phoneCode: string;
  readonly calls: Set<string>;
  readonly expiresAt: number;
  /** What they chose for their own calls. */
  voice?: Voice;
}

export const PHONE_CODE_LENGTH = 6;
export const VISIT_SECONDS = 12 * 60 * 60;
const MAX_VISITORS = 200;

export class Visitors {
  readonly #accessCode: string;
  readonly #byToken = new Map<string, Visitor>();

  constructor(accessCode: string) {
    this.#accessCode = accessCode;
  }

  signIn(accessCode: string): Visitor | undefined {
    if (!timingSafeEqual(digest(accessCode), digest(this.#accessCode))) return undefined;
    const taken = this.#current().map((v) => v.phoneCode);
    let phoneCode: string;
    do {
      phoneCode = String(randomInt(10 ** PHONE_CODE_LENGTH)).padStart(PHONE_CODE_LENGTH, "0");
    } while (taken.includes(phoneCode));
    const visitor: Visitor = {
      token: randomBytes(32).toString("base64url"),
      phoneCode,
      calls: new Set(),
      expiresAt: Date.now() + VISIT_SECONDS * 1000,
    };
    this.#byToken.set(visitor.token, visitor);
    const [oldest] = this.#byToken.keys();
    if (this.#byToken.size > MAX_VISITORS && oldest) this.#byToken.delete(oldest);
    return visitor;
  }

  find(token: string): Visitor | undefined {
    const visitor = this.#byToken.get(token);
    return visitor && visitor.expiresAt > Date.now() ? visitor : undefined;
  }

  /** Gives this call to the visitor with this phone code. */
  claim(phoneCode: string, callSid: string): Visitor | undefined {
    const visitor = this.#current().find((v) => v.phoneCode === phoneCode);
    visitor?.calls.add(callSid);
    return visitor;
  }

  #current(): Visitor[] {
    return [...this.#byToken.values()].filter((v) => v.expiresAt > Date.now());
  }
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

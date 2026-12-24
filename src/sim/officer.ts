/** The person on duty, for local tests. Uses the same HTTP API as the buttons on the pages. */
import { setTimeout as sleep } from "node:timers/promises";
import type { Approval } from "../brake.ts";
import type { ConsoleState } from "../console.ts";

export class FakeOfficer {
  readonly #url: string;
  readonly #name: string;
  readonly #headers: Record<string, string>;

  constructor(dutyUrl: string, name: string, headers: Record<string, string> = {}) {
    this.#url = dutyUrl;
    this.#name = name;
    this.#headers = headers;
  }

  /** An invited visitor, who is on duty for their own test calls only. */
  static async visitor(
    localUrl: string,
    accessCode: string,
    name: string,
    origin = localUrl,
  ): Promise<{ page: FakeOfficer; phoneCode: string }> {
    const response = await fetch(`${localUrl}/try/api/sign-in`, {
      method: "POST",
      headers: { origin, "x-safeline-duty": "1" },
      body: JSON.stringify({ code: accessCode }),
    });
    if (!response.ok) throw new Error(await response.text());
    const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
    const page = new FakeOfficer(`${localUrl}/try`, name, { cookie, origin });
    const { phoneCode } = (await page.state()) as ConsoleState & { phoneCode: string };
    return { page, phoneCode };
  }

  async state(): Promise<ConsoleState> {
    const response = await fetch(`${this.#url}/api/state`, { headers: this.#headers });
    return (await response.json()) as ConsoleState;
  }

  async stop(callSid: string): Promise<number> {
    return this.#post(`/api/calls/${callSid}/stop`, {});
  }

  /** Another voice for a call that is running. */
  async voice(callSid: string, voice: string): Promise<number> {
    return this.#post(`/api/calls/${callSid}/voice`, { voice });
  }

  /** The voice that calls in this language start with. */
  async voiceFor(language: string, voice: string): Promise<number> {
    return this.#post(`/api/voices/${language}`, { voice });
  }

  /** Returns the HTTP status: 200, or 409 if there is nothing left to decide. */
  async decide(approvalId: string, approve: boolean): Promise<number> {
    return this.#post(`/api/approvals/${approvalId}`, { approve });
  }

  async sees(callSid: string, state: Approval["state"]): Promise<Approval> {
    for (let i = 0; i < 400; i++) {
      const { approvals } = await this.state();
      const approval = approvals.find((a) => a.callSid === callSid && a.state === state);
      if (approval) return approval;
      await sleep(10);
    }
    throw new Error(`No approval became ${state}`);
  }

  async #post(path: string, body: Record<string, unknown>): Promise<number> {
    const response = await fetch(this.#url + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-safeline-duty": "1", ...this.#headers },
      body: JSON.stringify({ ...body, by: this.#name }),
    });
    await response.text();
    return response.status;
  }
}

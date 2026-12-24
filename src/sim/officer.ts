/** The person on duty, for local tests. Uses the same HTTP API as the buttons on the console. */
import { setTimeout as sleep } from "node:timers/promises";
import type { Approval } from "../brake.ts";
import type { DutyState } from "../duty.ts";

export class FakeOfficer {
  readonly #url: string;
  readonly #name: string;

  constructor(dutyUrl: string, name: string) {
    this.#url = dutyUrl;
    this.#name = name;
  }

  async state(): Promise<DutyState> {
    const response = await fetch(`${this.#url}/api/state`);
    return (await response.json()) as DutyState;
  }

  async stop(callSid: string): Promise<number> {
    return this.#post(`/api/calls/${callSid}/stop`, {});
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
      headers: { "content-type": "application/json", "x-safeline-duty": "1" },
      body: JSON.stringify({ ...body, by: this.#name }),
    });
    await response.text();
    return response.status;
  }
}

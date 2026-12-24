/**
 * The human brake. Nothing irreversible happens unless the caller agreed to it AND a named
 * person on duty approved it. No answer means no.
 *
 *   awaiting_caller -> awaiting_duty -> approved -> sent
 *         |                 |              |
 *      declined      rejected, expired   failed
 *         |                 |
 *         +---- cancelled --+   (STOP, or the caller changed their mind)
 */
import type { DecisionLog } from "./log.ts";
import { newId } from "./store.ts";

export const ACTION_KINDS = ["authority", "employer", "sms"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export type ApprovalState =
  | "awaiting_caller"
  | "awaiting_duty"
  | "approved"
  | "sent"
  | "declined"
  | "rejected"
  | "expired"
  | "cancelled"
  | "failed";

export interface Proposal {
  kind: ActionKind;
  recipient: string;
  /** The e-mail address behind the recipient, if the line knows one. */
  address?: string;
  /** What will be sent, word for word. It cannot change after the caller has agreed. */
  text: string;
  reportId: string;
  includeName: boolean;
}

export interface Approval extends Readonly<Proposal> {
  readonly id: string;
  readonly callSid: string;
  state: ApprovalState;
  /** Set once the person on duty can see it. */
  expiresAt?: string;
  decidedBy?: string;
  decidedAt?: string;
}

export class BrakeError extends Error {}

export interface BrakeOptions {
  log: DecisionLog;
  /** Anything it returns goes into the log with the message. */
  deliver: (approval: Approval) => Promise<Record<string, unknown> | void>;
  timeoutMs: number;
  onChange: (approval: Approval) => void;
}

export class Brake {
  readonly #options: BrakeOptions;
  readonly #approvals = new Map<string, Approval>();
  readonly #timers = new Map<string, NodeJS.Timeout>();

  constructor(options: BrakeOptions) {
    this.#options = options;
  }

  get list(): Approval[] {
    return [...this.#approvals.values()];
  }

  /** The approval of this call that still waits for somebody, if there is one. */
  open(callSid: string): Approval | undefined {
    return this.list.find(
      (a) => a.callSid === callSid && ["awaiting_caller", "awaiting_duty"].includes(a.state),
    );
  }

  propose(callSid: string, proposal: Proposal): Approval {
    if (this.open(callSid)) throw new BrakeError("Another step is still waiting for a decision");
    const approval: Approval = {
      ...proposal,
      id: newId("AP"),
      callSid,
      state: "awaiting_caller",
    };
    this.#record("approval.proposed", approval, { kind: proposal.kind, report: proposal.reportId });
    this.#approvals.set(approval.id, approval);
    this.#options.onChange(approval);
    return approval;
  }

  callerAgreed(id: string): void {
    const approval = this.#take(id, "awaiting_caller");
    this.#record("approval.caller_agreed", approval);
    approval.expiresAt = new Date(Date.now() + this.#options.timeoutMs).toISOString();
    this.#timers.set(id, setTimeout(() => this.#expire(id), this.#options.timeoutMs));
    this.#move(approval, "awaiting_duty");
  }

  callerDeclined(id: string): void {
    const approval = this.#take(id, "awaiting_caller");
    this.#move(approval, "declined");
    this.#record("approval.caller_declined", approval);
  }

  async decide(id: string, approve: boolean, by: string): Promise<Approval> {
    const name = by.trim();
    if (!name) throw new BrakeError("A decision needs the name of the person who made it");
    const approval = this.#take(id, "awaiting_duty");
    clearTimeout(this.#timers.get(id));
    approval.decidedBy = name;
    approval.decidedAt = new Date().toISOString();

    if (!approve) {
      this.#move(approval, "rejected");
      this.#record("approval.rejected", approval, { by: name });
      return approval;
    }

    // Leaving "awaiting_duty" before anything asynchronous makes a second click harmless.
    approval.state = "approved";
    let details: Record<string, unknown> | void;
    try {
      this.#record("approval.approved", approval, { by: name });
      details = await this.#options.deliver(approval);
    } catch (error) {
      this.#move(approval, "failed");
      this.#record("approval.failed", approval, { error: String(error) });
      return approval;
    }
    this.#move(approval, "sent");
    this.#record("approval.sent", approval, details ?? {});
    return approval;
  }

  /** STOP, or the caller moved on. Whatever was still waiting will never be sent. */
  cancel(callSid: string, reason: string): void {
    const approval = this.open(callSid);
    if (!approval) return;
    clearTimeout(this.#timers.get(approval.id));
    this.#move(approval, "cancelled");
    this.#record("approval.cancelled", approval, { reason });
  }

  close(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
  }

  #expire(id: string): void {
    const approval = this.#approvals.get(id);
    if (approval?.state !== "awaiting_duty") return;
    this.#move(approval, "expired");
    this.#record("approval.expired", approval);
  }

  #take(id: string, expected: ApprovalState): Approval {
    const approval = this.#approvals.get(id);
    if (!approval) throw new BrakeError(`There is no approval ${id}`);
    if (approval.state !== expected) {
      throw new BrakeError(`Approval ${id} is already ${approval.state}`);
    }
    return approval;
  }

  #move(approval: Approval, state: ApprovalState): void {
    approval.state = state;
    this.#options.onChange(approval);
  }

  #record(type: string, approval: Approval, details: Record<string, unknown> = {}): void {
    this.#options.log.append(type, approval.callSid, { approval: approval.id, ...details });
  }
}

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

import { newId } from "./store.js";

export const ACTION_KINDS = ["authority", "employer", "sms"]         ;

export class BrakeError extends Error {}

export class Brake {
           #options              ;
           #approvals = new Map                  ();
           #timers = new Map                        ();

  constructor(options              ) {
    this.#options = options;
  }

  get list()             {
    return [...this.#approvals.values()];
  }

  /** The approval of this call that still waits for somebody, if there is one. */
  open(callSid        )                       {
    return this.list.find(
      (a) => a.callSid === callSid && ["awaiting_caller", "awaiting_duty"].includes(a.state),
    );
  }

  propose(callSid        , proposal          )           {
    if (this.open(callSid)) throw new BrakeError("Another step is still waiting for a decision");
    const approval           = {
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

  callerAgreed(id        )       {
    const approval = this.#take(id, "awaiting_caller");
    this.#record("approval.caller_agreed", approval);
    approval.expiresAt = new Date(Date.now() + this.#options.timeoutMs).toISOString();
    this.#timers.set(id, setTimeout(() => this.#expire(id), this.#options.timeoutMs));
    this.#move(approval, "awaiting_duty");
  }

  callerDeclined(id        )       {
    const approval = this.#take(id, "awaiting_caller");
    this.#move(approval, "declined");
    this.#record("approval.caller_declined", approval);
  }

  async decide(id        , approve         , by        )                    {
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
    let details                                ;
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
  cancel(callSid        , reason        )       {
    const approval = this.open(callSid);
    if (!approval) return;
    clearTimeout(this.#timers.get(approval.id));
    this.#move(approval, "cancelled");
    this.#record("approval.cancelled", approval, { reason });
  }

  close()       {
    for (const timer of this.#timers.values()) clearTimeout(timer);
  }

  #expire(id        )       {
    const approval = this.#approvals.get(id);
    if (approval?.state !== "awaiting_duty") return;
    this.#move(approval, "expired");
    this.#record("approval.expired", approval);
  }

  #take(id        , expected               )           {
    const approval = this.#approvals.get(id);
    if (!approval) throw new BrakeError(`There is no approval ${id}`);
    if (approval.state !== expected) {
      throw new BrakeError(`Approval ${id} is already ${approval.state}`);
    }
    return approval;
  }

  #move(approval          , state               )       {
    approval.state = state;
    this.#options.onChange(approval);
  }

  #record(type        , approval          , details                          = {})       {
    this.#options.log.append(type, approval.callSid, { approval: approval.id, ...details });
  }
}

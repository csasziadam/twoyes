import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface LogEntry {
  seq: number;
  at: string;
  /** For example "approval.approved" or "call.stopped". */
  type: string;
  call: string;
  [detail: string]: unknown;
}

const RECENT = 40;

/**
 * One line per decision, only ever appended.
 * It records who decided what and when. It never holds what the caller said.
 * Writing is synchronous on purpose: if a decision cannot be recorded, `append` throws
 * and the step that depends on it does not happen.
 */
export class DecisionLog {
  readonly file: string;
  /** The newest entries, for the duty console. */
  readonly recent: LogEntry[];
  #seq: number;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.file = join(dataDir, "decisions.jsonl");
    this.recent = this.read().slice(-RECENT);
    this.#seq = this.recent.at(-1)?.seq ?? 0;
  }

  append(type: string, call: string, details: Record<string, unknown> = {}): LogEntry {
    const entry = { seq: this.#seq + 1, at: new Date().toISOString(), type, call, ...details };
    appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    this.#seq = entry.seq;
    this.recent.push(entry);
    if (this.recent.length > RECENT) this.recent.shift();
    return entry;
  }

  read(): LogEntry[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
}

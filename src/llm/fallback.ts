/** Two models behind one client. If the first is slow or fails, the caller gets the second. */
import type { LlmClient, LlmEvent, LlmRequest } from "./types.ts";

/** After a failure every caller goes straight to the backup for this long. */
const REST_MS = 60_000;

export class FallbackClient implements LlmClient {
  readonly name: string;
  readonly #first: LlmClient;
  readonly #backup: LlmClient;
  readonly #firstWordMs: number;
  readonly #restMs: number;
  #restUntil = 0;

  constructor(first: LlmClient, backup: LlmClient, firstWordMs: number, restMs = REST_MS) {
    this.name = `${first.name}, backup: ${backup.name}`;
    this.#first = first;
    this.#backup = backup;
    this.#firstWordMs = firstWordMs;
    this.#restMs = restMs;
  }

  async *stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent> {
    if (Date.now() >= this.#restUntil) {
      const attempt = new AbortController();
      try {
        const events = this.#first
          .stream(request, AbortSignal.any([signal, attempt.signal]))
          [Symbol.asyncIterator]();
        let next = await this.#firstEvent(events, signal);
        // Once the caller has heard something, starting over would repeat it. From here on an
        // error is passed on, and only the next answer comes from the backup.
        while (next && !next.done) {
          yield next.value;
          next = await events.next();
        }
        if (next) return;
      } catch (error) {
        this.#giveRest(error, signal);
        throw error;
      } finally {
        attempt.abort();
      }
    }
    yield* this.#backup.stream(request, signal);
  }

  /** Returns undefined if the backup should answer instead. */
  async #firstEvent(
    events: AsyncIterator<LlmEvent>,
    signal: AbortSignal,
  ): Promise<IteratorResult<LlmEvent> | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const tooLate = new Promise<never>((_, reject) => {
      const problem = new Error(`no answer within ${this.#firstWordMs} ms`);
      timer = setTimeout(() => reject(problem), this.#firstWordMs);
    });
    try {
      const first = await Promise.race([events.next(), tooLate]);
      if (first.done) throw new Error("an empty answer");
      return first;
    } catch (error) {
      if (signal.aborted) throw error;
      this.#giveRest(error, signal);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  #giveRest(error: unknown, signal: AbortSignal): void {
    // The caller spoke, or the call is over. That says nothing about the model.
    if (signal.aborted && signal.reason?.name !== "TimeoutError") return;
    this.#restUntil = Date.now() + this.#restMs;
    console.error(`${this.#first.name}: ${error}. Using ${this.#backup.name} for now.`);
  }
}

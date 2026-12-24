import { randomInt } from "./server-only.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "./server-only.js";
import { join } from "./server-only.js";

import { parseVoice,            } from "./locales.js";
import { withoutName } from "./text.js";

export const CATEGORIES = [
  "accommodation",
  "transport",
  "pay",
  "shift",
  "urgent",
  "other",
]         ;

/** Without letters and digits that are easy to mix up when read aloud. */
const ID_ALPHABET = "2345679ACDEFHJKLMNPQRTUVWXYZ";

export function newId(prefix        )         {
  const pick = () => ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return `${prefix}-${Array.from({ length: 5 }, pick).join("")}`;
}

/** The exact text that would leave the building. The person on duty sees this, word for word. */
export function reportText(report        , includeName         )         {
  const text = (value        ) => (includeName ? value : withoutName(value, report.callerName));
  return [
    `Report ${report.id}`,
    `Subject: ${report.category}`,
    `What happened: ${text(report.summary)}`,
    `Where: ${text(report.location) || "not given"}`,
    `Country: ${text(report.country) || "not given"}`,
    `Employer: ${report.employer || "not given"}`,
    `Caller: ${includeName && report.callerName ? report.callerName : "wants to stay anonymous"}`,
  ].join("\n");
}

/** Plain files, readable only by the user who runs the server. */
export class Store {
           #reports        ;
           #outbox        ;
           #testOutbox        ;
           #voices        ;

  constructor(dataDir        ) {
    this.#reports = join(dataDir, "reports");
    this.#outbox = join(dataDir, "outbox");
    this.#testOutbox = join(dataDir, "test-outbox");
    this.#voices = join(dataDir, "voices.json");
    for (const dir of [this.#reports, this.#outbox, this.#testOutbox]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  saveReport(report        )       {
    this.#write(join(this.#reports, `${report.id}.json`), report);
  }

  /**
   * Keeps every approved message, before it is sent. Whether it went out is in the decision log.
   * Messages from test calls have a folder of their own. They must never be delivered.
   */
  keepMessage(approval          , isTest         )       {
    const { id, kind, recipient, text, reportId, decidedBy, decidedAt } = approval;
    const message = { id, kind, recipient, text, reportId, decidedBy, decidedAt };
    this.#write(join(isTest ? this.#testOutbox : this.#outbox, `${id}.json`), message);
  }

  /** The voice chosen in the browser for each language, by its short id. */
  get voices()                        {
    if (!existsSync(this.#voices)) return {};
    try {
      const saved = Object.entries(JSON.parse(readFileSync(this.#voices, "utf8"))          );
      return Object.fromEntries(
        saved.flatMap(([id, value]) => {
          const voice = parseVoice(value);
          return voice ? [[id, voice]] : [];
        }),
      );
    } catch (error) {
      // A damaged file must not keep the line from starting. Every language has a voice anyway.
      console.error(`The saved voices could not be read: ${error}`);
      return {};
    }
  }

  keepVoice(language        , voice       )       {
    this.#write(this.#voices, { ...this.voices, [language]: voice });
  }

  #write(path        , value         )       {
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  }
}

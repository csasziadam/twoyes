/**
 * Writes docs/line: the line's own code, for the browser. Types are taken out and nothing else is
 * changed. What only a server has (files, Twilio's library) is replaced by site/server-only.js.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, posix } from "node:path";
import { readLocaleFiles } from "../src/locales.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "docs", "line");
const ENTRY = "sim/browser.ts";
const LANGUAGES = ["en", "pl", "hu", "nl"];

/** File name in docs/line, and what is in it. */
export function buildLine(): Map<string, string> {
  const files = new Map<string, string>();
  const add = (path: string): void => {
    const name = path.replace(/\.ts$/, ".js");
    if (files.has(name)) return;
    files.set(name, "");
    const up = "../".repeat(path.split("/").length - 1) || "./";
    const code = stripTypeScriptTypes(readFileSync(join(ROOT, "src", path), "utf8"))
      .replace(/^import\s*\{[\s,]*\}\s*from\s*"[^"]+";$/gm, "")
      .replace(/from "([^"]+)"/g, (_, from: string) => {
        if (!from.startsWith(".")) return `from "${up}server-only.js"`;
        add(posix.join(posix.dirname(path), from));
        return `from "${from.replace(/\.ts$/, ".js")}"`;
      })
      .replace(/[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n");
    files.set(name, code);
  };
  add(ENTRY);
  const all = readLocaleFiles(join(ROOT, "locales"));
  const locales = LANGUAGES.map((id) => all.find((locale) => locale.id === id));
  files.set("locales-data.js", `export default ${JSON.stringify(locales, null, 1)};\n`);
  files.set("server-only.js", readFileSync(join(import.meta.dirname, "server-only.js"), "utf8"));
  return files;
}

if (import.meta.main) {
  rmSync(OUT, { recursive: true, force: true });
  for (const [name, code] of buildLine()) {
    mkdirSync(dirname(join(OUT, name)), { recursive: true });
    writeFileSync(join(OUT, name), code);
  }
}

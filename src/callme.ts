/**
 * Lets the line call you, for a first test with a real phone.
 *
 *   node --env-file=.env src/callme.ts          checks the settings and calls nobody
 *   node --env-file=.env src/callme.ts --call   the same, and after Enter one real call
 */
import { createInterface } from "node:readline/promises";
import { startApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createControl } from "./control.ts";
import { measure } from "./measure.ts";
import { callOnce, checkBeforeCall, twilioAccount } from "./outbound.ts";

// Measuring stores what is said. Visitors have no business in this call.
const config = loadConfig({ ...process.env, MEASURE: "true", TEST_PAGE_CODE: "" });
const { accountSid, authToken } = config.twilio;
if (config.mode !== "live" || !accountSid || !authToken) throw new Error("This needs MODE=live");
const numbers = { from: process.env.CALL_FROM ?? "", to: process.env.CALL_TO ?? "" };

const app = await startApp(config);
const account = twilioAccount(accountSid, authToken);
let running: string | undefined;

/** False if there is nobody to press it, for example because the input is closed. */
async function enterPressed(): Promise<boolean> {
  for await (const _line of createInterface({ input: process.stdin })) return true;
  return false;
}

async function quit(code: number): Promise<never> {
  if (running) {
    await createControl(config)
      .hangUp(running)
      .catch((error) => console.error(`Hang up by hand, the call may still be open: ${error}`));
  }
  await app.close();
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void quit(130));

const checks = await checkBeforeCall(app.line, account, numbers);
for (const { what, problem } of checks) {
  console.log(problem ? `NOT OK  ${what}: ${problem}` : `ok      ${what}`);
}
if (checks.some(({ problem }) => problem)) await quit(1);
if (!process.argv.includes("--call")) {
  console.log("Nobody was called. Add --call for one real call.");
  await quit(0);
}

console.log(`Duty console: ${app.dutyUrl}`);
console.log("Open it and type your name. Then press Enter here, and your phone rings.");
if (!(await enterPressed())) {
  console.log("Nobody was called.");
  await quit(1);
}
let shown = 0;
app.line.on("change", () => {
  const lines = (running && app.line.call(running)?.view.transcript) || [];
  for (; shown < lines.length; shown++) console.log(`${lines[shown]!.who}: ${lines[shown]!.text}`);
});
try {
  const { callSid, status } = await callOnce(app.line, account, numbers, (sid) => {
    running = sid;
    console.log("Calling. Pick up the phone.");
  });
  running = undefined;
  console.log(`\nThe call is over: ${status}`);
  const { recorder } = app.line;
  if (recorder && recorder.marks(callSid).length > 0) {
    console.log(JSON.stringify(measure(recorder.marks(callSid)), null, 2));
    console.log(`Every message: ${recorder.file(callSid)}`);
  }
  await quit(status === "completed" ? 0 : 1);
} catch (error) {
  console.error(running ? `The call broke off: ${error}` : `Twilio did not place the call: ${error}`);
  await quit(1);
}

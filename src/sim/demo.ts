/**
 * A demo at human speed. Calls come in one after another, and you are the person on duty:
 * open the console, approve or reject, and press STOP whenever you like.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { startApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import { ScriptedClient } from "../llm/scripted.ts";
import { CallOver, FakePhone, type PhoneOptions } from "./phone.ts";

interface DemoCall {
  title: string;
  options?: PhoneOptions;
  /** What to wait for, and what the caller then says. A single digit is a key press. */
  script: [RegExp, string][];
}

const CALLS: DemoCall[] = [
  {
    title: "English, unpaid wages. Decide on the console whether the report is sent.",
    script: [
      [/po polsku/i, "They haven't paid me for three weeks."],
      [/Where is this/, "It's a warehouse in Venlo, the company is called Northfield Packing."],
      [/Is that right/, "Yes, that's right."],
      [/What would you like/, "Send it to the labour inspectorate, please."],
      [/Shall I ask them/, "Yes."],
      [/anything else/, "No, thank you."],
    ],
  },
  {
    title: "Polish, an injured colleague. The caller hears 112 at once.",
    script: [
      [/po polsku/i, "2"],
      [/Co się stało/, "Kolega spadł z rusztowania i krwawi z głowy."],
      [/niebezpieczeństwo/, "Nie mogę zadzwonić, jesteśmy na budowie przy Havenstraat w Rotterdamie."],
      [/Zostaję na linii/, "Dobrze, dziękuję, czekam."],
    ],
  },
  {
    title: "English, a dangerous van. Try STOP while SafeLine is speaking.",
    script: [
      [/po polsku/i, "The van to work has no seat belts."],
      [/Where is this/, "Near Breda, and the driver is from the agency."],
      [/Is that right/, "Yes."],
      [/What would you like/, "Just keep it for now, I need to think about it."],
      [/What else happened/, "Nothing."],
    ],
  },
];

const config = loadConfig({ ...process.env, MODE: "local", LLM: "scripted" });
const app = await startApp(config, {
  llm: new ScriptedClient(130),
  control: FakePhone.control,
});
// The simulated phone has no voice, so it waits as long as reading the sentence aloud would take.
const readingTime = (text: string) => text.length * config.timings.msPerCharacter;

console.log(`Open the duty console: ${app.dutyUrl}\nThe first call comes in a few seconds. Stop the demo with Ctrl+C.`);
await sleep(8_000);

for (let i = 0; ; i++) {
  const { title, options, script } = CALLS[i % CALLS.length]!;
  console.log(`\n--- ${title}`);
  const phone = await FakePhone.dial(app.localUrl, {
    ...options,
    onLine: ({ who, text }) => console.log(`${who.padEnd(7)} ${text}`),
  });
  try {
    for (const [waitFor, answer] of script) {
      const heard = await phone.hears(waitFor, 300_000);
      await sleep(Math.min(readingTime(heard.text), 6_000) / 2 + 1_000);
      if (/^\d$/.test(answer)) phone.press(answer);
      else phone.say(answer);
    }
    await sleep(8_000);
    if (phone.finalTwiml === undefined) phone.hangUp();
  } catch (error) {
    if (!(error instanceof CallOver)) throw error;
  }
  await sleep(6_000);
}

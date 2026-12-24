/** Call a running local server from the terminal: type what the caller says. */
import { createInterface } from "node:readline/promises";
import { FakePhone } from "./phone.ts";

const url = process.env.PUBLIC_URL || `http://127.0.0.1:${process.env.PORT || 8080}`;
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const phone = await FakePhone.dial(url, {
  onLine: ({ who, text }) => {
    if (who !== "caller") console.log(`${who}: ${text}`);
  },
});
console.log("Type a sentence, or # and the keys to press (#2, #*123456). An empty line hangs up.\n");

for await (const line of terminal) {
  if (phone.finalTwiml !== undefined) break;
  if (line === "") phone.hangUp();
  else if (/^#[\d*]+$/.test(line)) phone.press(line.slice(1));
  else phone.say(line);
  if (line === "") break;
}
terminal.close();

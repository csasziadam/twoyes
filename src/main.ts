import { startApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
const app = await startApp(config);

console.log(`SafeLine is running in ${config.mode} mode with the ${app.line.llm.name}.`);
console.log(`  Twilio voice URL: ${config.publicUrl}/voice`);
console.log(`  Duty console:     ${app.dutyUrl}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

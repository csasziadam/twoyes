import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Config } from "./config.ts";
import { createDutyServer } from "./duty.ts";
import { Line, type Replaceable } from "./line.ts";
import { createPublicServer } from "./server.ts";

export interface App {
  line: Line;
  /** Where the public server listens on this computer. */
  localUrl: string;
  dutyUrl: string;
  close(): Promise<void>;
}

async function listen(server: Server, port: number, host: string): Promise<string> {
  server.listen(port, host);
  await once(server, "listening");
  return `http://${host}:${(server.address() as AddressInfo).port}`;
}

export async function startApp(config: Config, replace: Replaceable = {}): Promise<App> {
  const line = new Line(config, replace);
  const publicServer = createPublicServer(line);
  const dutyServer = createDutyServer(line);
  const localUrl = await listen(publicServer, config.port, config.host);
  // Port 0 means "any free port". Tests and the simulator use it.
  if (config.port === 0 && config.mode === "local") config.publicUrl = localUrl;
  const dutyUrl = await listen(dutyServer, config.dutyPort, "127.0.0.1");

  return {
    line,
    localUrl,
    dutyUrl,
    async close() {
      line.close();
      for (const server of [publicServer, dutyServer]) {
        server.close();
        server.closeAllConnections();
      }
    },
  };
}
